import { AggkitError, type AggkitClient } from "../aggkit/client.js";
import type { Switches } from "../config.js";
import { workerClaims, type AutoClaimRule } from "./autoclaimrule.js";
import type { Cache } from "../db/cache.js";
import type { RouteService, Step, StepsResult } from "../routes/index.js";
import type { ChainService, ChainView } from "./chains.js";
import type { OriginService } from "./origin.js";
import { pausedMessage } from "./bridgepause.js";
import { toHex, type Hex } from "viem";
import { ApiError, assertAmountFits, viaUpstream } from "./errors.js";
import { clientKey, createRateLimiter } from "./ratelimit.js";
import { isSolanaAddress } from "./solana.js";
import { arrivalOf, splAmountOf, type Arrives } from "../routes/foreign.js";
import { calledOn, type TokenEntry, type TokenService } from "./tokens.js";
import type { Guards } from "./guards.js";

/** A quote is a snapshot of gas prices: thirty seconds. */
export const QUOTE_TTL_SECONDS = 30;
/**
 * How long the last good copy of a quote is kept for an outage. Quote keys come from the user (a token address, an origin token),
 * so the window is short: Redis holds at most ten minutes of them.
 */
export const QUOTE_LAST_GOOD_SECONDS = 600;

export interface CostLine {
  gasUnits: number;
  /** Wei of the chain's gas token, a decimal string. */
  cost: string;
  symbol: string | null;
}

type RouteStepsStop = StepsResult["stop"];

export interface Quote {
  direction: "out" | "in";
  amount: string;
  /** `symbol` is the token as the source chain calls it: out of Rome it is the held wrapper's ("DAI"; "roDAI" for an earlier factory's form), into Rome it is the origin's own ("DAI"). The destination's leg is `receives` (into Rome). */
  token: { address: string; symbol: string | null; decimals: number | null; originNetwork: number; originToken: string };
  source: { networkId: number; name: string };
  destination: { networkId: number; name: string };
  /** What the sender pays on the source chain to send. */
  sourceGas: (CostLine & { mechanism: string }) | null;
  /** What claiming costs on the destination chain. */
  claimCost: (CostLine & { applicable: string }) | null;
  /** Why a line is null. */
  unavailable: { sourceGas?: string; claimCost?: string; steps?: string };
  /** Why the steps are null, as a code the page words (the web owns the words). Absent when they are not null. */
  why?: NonNullable<StepsResult["why"]>;
  /** The exact steps the wallet signs, in order, with what is already done left out. Null until the quote names a wallet and a recipient (or when `unavailable.steps` says why not). */
  steps: Step[] | null;
  /** The account-state check (AGGLAYER_TOKEN2022_OUT): the account-level state that stops the steps (a frozen account, a memo, the CPI guard), with the issuer to link for a frozen account. Absent when nothing stops them. */
  stop?: NonNullable<RouteStepsStop>;
  /** Our own measured transfer time for this direction (out of Rome to the chain, or into Rome from it). Null until measured. */
  etaSeconds: number | null;
  /** True when an upstream failed and an earlier quote, token list or chain config was served instead. */
  stale: boolean;
  /** An inbound token born elsewhere and set up as SPL (switch on): the SPL token the receiver gets on Rome. */
  receives?: { symbol: string; name: string; mint: string; address: string };
  /**
 * A token set up from another chain with fewer places on Solana: the exact amount that arrives (in the origin's units) and what stays with the bridge. A send is refused unless it is whole Solana units, so
 * the remainder of a quote is 0; it is carried so the page shows what the API says and not what it typed. Absent for a token with no step and for a token Rome has not set up (no Solana amount is promised).
 */
  arrives?: Arrives;
  /**
 * The flat bridge fee a Solana wallet carries: lamports of SOL to the recipient, inside the wallet's own transaction. Out: on a Solana wallet's send. In, with Receive on: on the
 * Receive step, paid by a Solana receiver, so it shows when the recipient is a Solana address or not named yet. Null while the fee is off, for a send from an EVM wallet (it pays Rome gas) and for an
 * EVM receiver (it claims on Rome with its own wallet): the card then says "none".
 */
  fee: { lamports: string; recipient: string; symbol: "SOL" } | null;
  /**
 * AGGLAYER_AUTOCLAIM_DEPOSITS on: the worker will claim this deposit (from Ethereum, into Rome, a mapped token, an amount over the floor, an EVM recipient), so the person makes no claim and the send card shows none. Only when true; the caps, the key's balance and Rome's gas price are
 * not known in advance, so a deposit past one of them still gets the ordinary Claim button at Ready to claim.
 */
  autoClaim?: true;
}

export interface QuoteRequest {
  direction: string;
  amount: string;
  token: string;
  /** Out: the destination network id. In: the Rome chain it goes to (optional; when given it must be the Rome chain this service bridges). */
  destination?: string;
  /** In: the source network id, and where the token comes from. Out: the Rome chain it leaves (optional; the same rule). */
  source?: string;
  originNetwork?: string;
  originToken?: string;
  /** The signing EVM wallet (on Rome for out, on the source chain for in), or a Solana wallet: one of the two, for the steps. */
  account?: string;
  solanaWallet?: string;
  /** Out: an address on the destination chain. In: an address on Rome or a Solana address. */
  recipient?: string;
}

interface Priced {
  sourceGas: Quote["sourceGas"];
  claimCost: Quote["claimCost"];
  unavailable: Quote["unavailable"];
}

/**
 * What the quote calls AggKit's figure for a send from the Rome chain: the gas of recent sends, a forecast. AggKit's own label for it (`erc20_lock`) is wrong there: an adapter token's units are parked, not locked (bridge model, 2.3), and which a token is
 * depends on where it was born. The label of a send priced from the proxy's estimate of this send is `estimate` (a Rome call's gas is the proxy's estimate of that call).
 */
const SEND_FROM_ROME = "recent_sends";
const ESTIMATE = "estimate";

/**
 * The quote's rate limit, per client address : since rc4 each uncached quote asks Sepolia for about 800 calls (a 60 s cache), and the backend had none. A page reads a quote
 * as the person types an amount and again before it signs, so 30 a minute is well above a send's worth and a loop is held.
 */
export const QUOTE_LIMIT = { max: 30, windowMs: 60_000 };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const NETWORK = /^\d{1,10}$/;
const NO_SERVICE = (chain: ChainView) => `${chain.name} has no bridge service we can ask.`;

export function createQuoteService(deps: {
  /** Foreign tokens as SPL is on (the switch and the factory): the list carries such tokens and the quote names the SPL token a receiver gets. */
  foreign?: boolean;
  switches: Switches;
  romeNetworkId: number;
  /** The bridge-service URL that covers a network: ours for Ethereum and Rome, the chain's own for another (config.ts `bridgeServiceUrlFor`). Server-side only. */
  bridgeServiceUrlFor: (networkId: number) => string | null;
  aggkitFor: (url: string) => AggkitClient;
  /** A send's cost read from the source chain's own node (its set gas units times `eth_gasPrice`), for a chain whose bridge service has no fee-estimate endpoint. Null when the chain has no units set or the node does not answer. Absent: never asked. */
  nodeSourceGas?: (networkId: number) => Promise<{ gasUnits: number; cost: string } | null>;
  /** The Rome chain's `eth_estimateGas` of a call and `eth_gasPrice`, for pricing a send from Rome from the proxy's own estimate of it. Absent: the figure is AggKit's. */
  rome?: { estimateGas(call: { to: string; data: Hex; from: string; value?: Hex }): Promise<bigint>; gasPrice(): Promise<bigint> };
  chains: ChainService;
  tokens: TokenService;
  routes: RouteService;
  /** Where a token on a source chain was truly born, from that chain's own bridge (api/origin.ts). */
  origin: Pick<OriginService, "bornOn" | "allow">;
  cache: Cache;
  /** Whether a chain's bridge is paused (api/bridgepause.ts). Absent: never said. */
  paused?(networkId: number): Promise<boolean>;
  /** Book mode: a token the list does not carry is not quoted, in either direction. */
  book?: boolean;
  /** AGGLAYER_CLAIM_GUARDS: present only while the switch is on. An inbound quote of a token the book has stopped is refused. */
  guards?: Guards;
  /** AGGLAYER_AUTOCLAIM_DEPOSITS: present only while the switch is on. The settings of the dust floor, and whether Rome's bridge maps the origin token (a first claim of an unmapped token is the sender's). */
  autoClaim?: AutoClaimRule;
  rateLimit?: { max: number; windowMs: number; now?: () => number };
}) {
  const { romeNetworkId } = deps;
  const limit = createRateLimiter(deps.rateLimit ?? QUOTE_LIMIT);

  /** The bridge service that can price a chain: its own, or ours for Ethereum and Rome. */
  const serviceFor = (chain: ChainView): AggkitClient | null => {
    const url = deps.bridgeServiceUrlFor(chain.networkId);
    return url ? deps.aggkitFor(url) : null;
  };

  async function chainByNetwork(id: string, field: "bad_destination" | "bad_source"): Promise<{ chain: ChainView; stale: boolean }> {
    if (!NETWORK.test(id)) throw new ApiError(400, field, `${field === "bad_source" ? "source" : "destination"} must be a network id.`);
    const { chain, stale } = await deps.chains.get(Number(id));
    if (!chain) throw new ApiError(400, "unknown_chain", `No AggLayer chain has network id ${id}.`);
    return { chain, stale };
  }

  async function price(args: { source: ChainView; destination: ChainView; tokenOnSource: string; originNetwork: number; originToken: string }): Promise<Priced> {
    const { source, destination } = args;
    const sourceService = serviceFor(source);
    const claimService = serviceFor(destination);
    const unavailable: Priced["unavailable"] = {};
    // The two estimates are independent: ask both at once, and keep one when the other fails.
    const [bridge, claim] = await Promise.allSettled([
      sourceService ? sourceService.bridgeFeeEstimate({ networkId: source.networkId, tokenAddress: args.tokenOnSource }) : null,
      claimService ? claimService.claimFeeEstimate({ networkId: destination.networkId, originNetwork: args.originNetwork, originTokenAddress: args.originToken }) : null,
    ]);
    if (!sourceService) unavailable.sourceGas = NO_SERVICE(source);
    if (!claimService) unavailable.claimCost = NO_SERVICE(destination);
    const failures = [bridge, claim].filter((r): r is PromiseRejectedResult => r.status === "rejected").map((r) => r.reason);
    // Every estimate we asked for failed without an answer (network, timeout): there is nothing to say, so serve an earlier quote or a 503.
    const asked = [sourceService, claimService].filter(Boolean).length;
    if (asked > 0 && failures.length === asked && failures.every((e) => !(e instanceof AggkitError && e.status !== undefined))) throw failures[0];
    // The chain's own bridge service may predate the fee-estimate endpoints (it answers 404): the send is then priced from the chain's own node.
    const noEndpoint = !sourceService || (bridge.status === "rejected" && bridge.reason instanceof AggkitError && bridge.reason.status === 404);
    const fromNode = noEndpoint && deps.nodeSourceGas ? await deps.nodeSourceGas(source.networkId).catch(() => null) : null;
    const line = <T>(r: PromiseSettledResult<T | null>, field: "sourceGas" | "claimCost"): T | null => {
      if (r.status === "fulfilled") return r.value;
      // An answer with a status is said in Solgate's own words, never the service's: its explanation of what the bridge can or cannot do is not checked against the bridge model (it once said no bridge deposit can deliver ETH to Ethereum),
      // and it never carries a URL. No answer at all is said as that.
      unavailable[field] = r.reason instanceof AggkitError && r.reason.status !== undefined ? (field === "claimCost" ? "The claim cost could not be priced." : "The network fee could not be priced.") : "The bridge service did not answer.";
      return null;
    };
    const b = line(bridge, "sourceGas");
    const c = line(claim, "claimCost");
    if (fromNode) delete unavailable.sourceGas;
    return {
      sourceGas: b ? { gasUnits: b.estimate.gasUnits, cost: b.estimate.cost, symbol: source.nativeSymbol, mechanism: source.networkId === romeNetworkId ? SEND_FROM_ROME : b.mechanism } : fromNode && { gasUnits: fromNode.gasUnits, cost: fromNode.cost, symbol: source.nativeSymbol, mechanism: "node" },
      claimCost: c && { gasUnits: c.estimate.gasUnits, cost: c.estimate.cost, symbol: destination.nativeSymbol, applicable: c.applicable },
      unavailable,
    };
  }

  /** The send step's gas from the proxy: `eth_estimateGas` of the exact send call from the signing wallet times `eth_gasPrice`. Null with no wallet or no send step yet, when the call cannot be estimated, or when the estimate fails (Rome answers an emulation that fails with an error, never with 21,000: 21,000 is the floor of one that succeeded, and is priced like any estimate). An estimate is kept as long as a quote; a failed one is not. */
  async function sendEstimate(account: string | undefined, steps: Step[] | null): Promise<{ gasUnits: number; cost: string } | null> {
    const send = steps?.find((x) => x.id === "send" && x.kind === "evm-tx");
    if (!deps.rome || !account || !ADDRESS.test(account) || !send?.to || !send.data) return null;
    const rome = deps.rome;
    const value = BigInt(send.value);
    const call = { to: send.to, data: send.data, from: account.toLowerCase(), ...(value > 0n && { value: toHex(value) }) };
    try {
      // An estimate is kept for the quote's own time, so a page that polls does not cost the proxy one more estimate each time. A failed estimate is not kept: the wallet may be able to make the call a moment later.
      const got = await deps.cache.getOrLoad<{ gasUnits: string; cost: string }>(`quote-send-gas:${romeNetworkId}:${call.from}:${call.to}:${value}:${call.data}`, QUOTE_TTL_SECONDS, async () => {
        const units = await rome.estimateGas(call);
        return { gasUnits: units.toString(), cost: (units * (await rome.gasPrice())).toString() };
      });
      return got ? { gasUnits: Number(got.gasUnits), cost: got.cost } : null;
    } catch {
      return null;
    }
  }

  const autoClaims = (network: number, token: string, amount: bigint): Promise<boolean> => workerClaims(deps.autoClaim, deps.tokens, network, token, amount);

  return {
    async quote(req: QuoteRequest, ip = ""): Promise<Quote> {
      if (req.direction !== "out" && req.direction !== "in") throw new ApiError(400, "bad_direction", "direction must be out or in.");
      // The switch comes first: with outbound off nothing outbound is quoted, cached or not, and nothing upstream is asked.
      if (req.direction === "out" && !deps.switches.outbound) throw new ApiError(403, "outbound_disabled", "Sending out is switched off.");
      if (req.direction === "in" && !deps.switches.inbound) throw new ApiError(403, "inbound_disabled", "Sending in is switched off.");
      if (!/^\d{1,78}$/.test(req.amount ?? "") || /^0+$/.test(req.amount)) throw new ApiError(400, "bad_amount", "amount must be a whole number of base units above zero.", { reason: "zero" });
      const amount = req.amount.replace(/^0+/, "");
      const bucket = amount.length;
      assertAmountFits(BigInt(amount), false);
      if (!ADDRESS.test(req.token ?? "")) throw new ApiError(400, "bad_token", "token must be a 0x address.");
      let token = req.token.toLowerCase();

      const rome = (await deps.chains.get(romeNetworkId)).chain as ChainView;
      // The page names the Rome chain it is on. This service bridges one (its config): any other is refused, never quietly priced as this one.
      const otherRome = (id: string | undefined): boolean => id !== undefined && id !== String(romeNetworkId);
      let source: ChainView;
      let destination: ChainView;
      let listed: TokenEntry | null = null;
      let originNetwork: number;
      let originToken: string;
      let key: string;
      let stale: boolean;
      let receives: Quote["receives"];
      let arrives: Arrives | undefined;
      // An inbound token Rome has set up as SPL: its source leg is on the origin's side, so the quote names it by the origin's own symbol.
      let sourceSymbol: string | undefined;
      if (req.direction === "out") {
        if (otherRome(req.source)) throw new ApiError(400, "unknown_chain", "This service does not bridge that Rome chain.");
        const dest = await chainByNetwork(req.destination ?? "", "bad_destination");
        if (dest.chain.networkId === romeNetworkId) throw new ApiError(400, "bad_destination", "Pick a chain other than Rome.");
        // A wrapper that is not in the list (made in the flow, or by anyone through the open factory) is quoted too: AggKit prices by address.
        const found = await deps.tokens.byAddress(token);
        listed = found.token;
        // Book mode: the list is the only door. A wrapper made in the flow, or by anyone through a factory, is not quoted. The one other form is a legacy row: a token the book routes by its issuer now, which only goes home, to the chain it came from.
        if (deps.book && !listed) {
          const old = await deps.tokens.legacyByAddress(token);
          if (!old) throw new ApiError(409, "token_not_carried", "This token is not carried here.", { chain: dest.chain.name });
          if (old.originNetwork !== dest.chain.networkId) throw new ApiError(409, "legacy_exit_only", "This token has been retired here: it can only go back to the chain it came from.", { origin: (await deps.chains.get(old.originNetwork!).then((r) => r.chain?.name).catch(() => undefined)) ?? `Network ${old.originNetwork}` });
          listed = old;
        }
        // A listed wrapper is SPL-backed. One made in the flow is checked where its steps are built, once the factory has vouched for it.
        // A foreign token's amount is in the origin's units: it must be a whole number of SPL units.
        if (listed?.adapter) { splAmountOf(listed, BigInt(amount)); arrives = arrivalOf(listed, BigInt(amount)); }
        else if (listed) assertAmountFits(BigInt(amount), true);
        source = rome;
        destination = dest.chain;
        // A foreign token was born elsewhere, and the bridge sends its adapter.
        originNetwork = listed?.originNetwork ?? romeNetworkId;
        originToken = listed?.originToken ?? token;
        key = `quote:out:${romeNetworkId}:${token}:${destination.networkId}:${bucket}`;
        stale = dest.stale || found.stale;
      } else {
        if (otherRome(req.destination)) throw new ApiError(400, "unknown_chain", "This service does not bridge that Rome chain.");
        const src = await chainByNetwork(req.source ?? "", "bad_source");
        if (src.chain.networkId === romeNetworkId) throw new ApiError(400, "bad_source", "Pick a source chain other than Rome.");
        source = src.chain;
        destination = rome;
        // The page's way: the token as Rome lists it, which it sends with no origin or with Rome as the origin and the token itself. A source chain's
        // copy of a Rome token sits at another address, so that pair can never describe a source-chain token.
        const romeSide = req.originNetwork === String(romeNetworkId) && req.originToken?.toLowerCase() === token;
        if ((req.originNetwork === undefined && req.originToken === undefined) || romeSide) {
          // Book mode: a legacy row takes nothing in: it only goes home. Its deposits already made are claimed as ever.
          if (deps.book && (await deps.tokens.legacyByAddress(token))) throw new ApiError(409, "token_not_carried", "This token is not carried here.", { chain: rome.name });
          // The source-chain token and its origin come from the bridges.
          ({ token, originNetwork, originToken } = await deps.routes.resolveInbound(token as `0x${string}`, source));
        } else {
          // The token is its address on the source chain (the page pasted it there). Where it was born is asked of that chain's own bridge, whatever the request says: a token that is the
          // bridge's copy of one born elsewhere (on Rome, or a third chain) is that token, and the source chain is only where it sits. The request's origin is not used.
          if (!deps.origin.allow(ip)) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
          const origin = await deps.origin.bornOn(source.networkId, token);
          originNetwork = origin.network;
          originToken = origin.token.toLowerCase();
        }
        // A Rome-born token coming back is a wrapper of a Solana mint.
        assertAmountFits(BigInt(amount), originNetwork === romeNetworkId);
        // Claim guards: a token whose route the book closed is not sent in (live read, and said as stopped rather than as not carried).
        if (deps.guards) await deps.guards.assertOriginOpen(originNetwork, originToken);
        // Book mode: a token the list does not carry is not sent in. Its deposits already made are claimed as ever (the claim is never filtered).
        if (deps.book) {
          let carried: TokenEntry | null;
          if (originNetwork === romeNetworkId) carried = (await deps.tokens.byAddress(originToken, { catchUp: false })).token;
          else carried = await deps.tokens.byOrigin(originNetwork, originToken);
          if (!carried) throw new ApiError(409, "token_not_carried", "This token is not carried here.", { chain: rome.name });
        }
        key = `quote:in:${source.networkId}:${token}:${originNetwork}:${originToken}:${destination.networkId}:${bucket}`;
        stale = src.stale;
        if (deps.foreign) {
          // Found by where the token was born, so ETH (the zero address) is found too.
          const t = await deps.tokens.byOrigin(originNetwork, originToken);
          if (t) {
            // The adapter's mint rounds a claim down to whole SPL units, so the page builds sends in multiples.
            splAmountOf(t, BigInt(amount), "origin");
            receives = { symbol: t.symbol, name: t.name, mint: t.mint, address: t.address };
            sourceSymbol = calledOn(t, "origin").symbol;
            arrives = arrivalOf(t, BigInt(amount));
          }
        }
      }

      // A paused bridge refuses the send on its source and the claim on its destination: say so before anything is priced or signed.
      if (deps.paused) {
        const [sourcePaused, destinationPaused] = await Promise.all([deps.paused(source.networkId), deps.paused(destination.networkId)]);
        if (sourcePaused) throw new ApiError(409, "bridge_paused", pausedMessage(source.name), { chain: source.name });
        if (destinationPaused) throw new ApiError(409, "bridge_paused", pausedMessage(destination.name), { chain: destination.name });
      }

      // Only a quote that misses the cache and is about to ask the bridge services is counted (like the origin lookup's): a cached one costs nothing upstream, and clients behind one shared address are not held for it.
      if ((await deps.cache.peek(key)) === null && !limit(clientKey(ip))) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      const priced = await viaUpstream(
        deps.cache.getOrLoadStale(key, QUOTE_TTL_SECONDS, () => price({ source, destination, tokenOnSource: listed?.adapter ?? token, originNetwork, originToken }), QUOTE_LAST_GOOD_SECONDS),
      );
      const other = req.direction === "out" ? destination : source;
      // Shown from the start (before a wallet or a recipient is named), but never to an EVM wallet. Facts not loaded yet: no fee shown, and no steps either.
      const carriesFee = req.direction === "out" ? !req.account : deps.switches.receive && (!req.recipient || isSolanaAddress(req.recipient));
      const fee = carriesFee ? await deps.routes.fee().catch(() => null) : null;
      const built = await deps.routes.steps({
        direction: req.direction, amount: BigInt(amount), token: token as `0x${string}`, listed, source, destination, originNetwork, originToken, account: req.account, solanaWallet: req.solanaWallet, recipient: req.recipient,
      });
      // Outside the cached price (its key holds only the amount's digit count): the floor is an exact amount. A Solana recipient keeps its own claim.
      const autoClaim = req.direction === "in" && source.networkId === 0 && !(req.recipient !== undefined && isSolanaAddress(req.recipient)) && (await autoClaims(originNetwork, originToken, BigInt(amount)));
      // A send from the Rome chain is priced from the proxy's estimate of this very send, from the signing wallet, when it can be asked (a wallet that cannot make the call yet, such as one still to approve, has none); else AggKit's figure of recent sends stands.
      // Outside the cached price: it follows the wallet, the recipient and the exact amount.
      const own = req.direction === "out" && source.networkId === romeNetworkId ? await sendEstimate(req.account, built.steps) : null;
      const sourceGas = own ? { ...own, symbol: source.nativeSymbol, mechanism: ESTIMATE } : priced.value.sourceGas;
      const unavailableGas = own ? { ...priced.value.unavailable } : priced.value.unavailable;
      if (own) delete unavailableGas.sourceGas;
      return {
        direction: req.direction,
        amount,
        token: { address: token, symbol: listed?.symbol ?? sourceSymbol ?? null, decimals: listed?.decimals ?? null, originNetwork, originToken },
        source: { networkId: source.networkId, name: source.name },
        destination: { networkId: destination.networkId, name: destination.name },
        ...priced.value,
        sourceGas,
        unavailable: built.unavailable ? { ...unavailableGas, steps: built.unavailable } : unavailableGas,
        steps: built.steps,
        ...(built.why && { why: built.why }),
        ...(built.stop && { stop: built.stop }),
        // Per direction; a chain with one old time for both, or a copy cached before the two fields existed, answers with that.
        etaSeconds: (req.direction === "out" ? other.etaOutSeconds : other.etaInSeconds) ?? other.etaSeconds ?? null,
        stale: stale || priced.stale,
        ...(receives && { receives }),
        ...(arrives && { arrives }),
        fee: fee && { ...fee, symbol: "SOL" },
        ...(autoClaim && { autoClaim: true as const }),
      };
    },
  };
}

export type QuoteService = ReturnType<typeof createQuoteService>;
