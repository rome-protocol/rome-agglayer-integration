import { syntheticAddress } from "@rome-protocol/sdk";
import type { Hex } from "viem";
import type { ReceiptReads } from "../routes/reader.js";
import { decodeCursor, type ActivityFilter, type TokenKey, type TransferStore } from "../transfers/store.js";
import { STATUSES, type Transfer, type TransferStatus } from "../transfers/types.js";
import { BRIDGE_BY_RECORD_KIND, type BridgeView, type ChainService, type ChainView } from "./chains.js";
import { recordDeposit } from "./record.js";
import type { Switches } from "../config.js";
import { isCoinOrigin, type CoinService } from "./coins.js";
import { createClaimService, type ClaimDeps, type ClaimSteps } from "./claim.js";
import { ApiError, viaUpstream } from "./errors.js";
import { workerBridgeAbi } from "../worker/abis.js";
import { clientKey, createRateLimiter } from "./ratelimit.js";
import { isSolanaAddress } from "./solana.js";
import { calledOn, type TokenService } from "./tokens.js";
import { arrivalOf, type Arrives } from "../routes/foreign.js";
import type { Guards, Stop } from "./guards.js";
import { createArrival, type Arrival } from "./arrival.js";
import { workerClaims, type AutoClaimRule } from "./autoclaimrule.js";
import { autoClaimScope } from "../worker/autoclaim.js";

const MESSAGE_LEAF = 1;
/** A deposit that has not been claimed yet: a stopped token holds it from the moment it is sent, not only once it is ready to claim. */
const OPEN_DEPOSIT: readonly TransferStatus[] = ["sent", "certified", "settled", "ready_to_claim"];
const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
export const LIST_DEFAULT_LIMIT = 20;
export const LIST_MAX_LIMIT = 50;
/** How long the destination bridge's answer to "claimed already?" for a row that waits for its claim is kept: a page that polls reads the chain once per window. */
export const CLAIMED_READ_TTL_SECONDS = 10;
/** Sends accepted per client address per minute. */
export const CREATE_LIMIT = { max: 30, windowMs: 60_000 };
/** Reads of one record or of a wallet's list accepted per client address per minute (the page polls a record while it is open). */
export const READ_LIMIT = { max: 120, windowMs: 60_000 };

export interface PublicStage {
  status: TransferStatus;
  txHash: string | null;
  at: string;
  explorerUrl: string | null;
}

/** What the app reads: the stored row with the chains named, the token described and each stage's explorer link. */
export interface PublicTransfer {
  id: string;
  direction: "out" | "in";
  source: { networkId: number; name: string };
  destination: { networkId: number; name: string };
  /**
 * The token. Absent for a message (it carries none; `message` says what it carries). AGGLAYER_ACTIVITY_FILTERS only, on a list row: `listedKey` is the bridgeable token's one key (`<network>:<address>`, lowercase: its origin when born on another chain, else its wrapper on Rome)
 * when the row's stored token is that token under any of its keys (an earlier wrapper, its Rome copy); `legacy` marks a legacy wrapper that no listed token replaces. Neither is on a token the list does not know. The Token filter's menu is built from them: one line per token, never one for a legacy wrapper.
 */
  token?: { originNetwork: number; address: string; symbol: string | null; decimals: number | null; listedKey?: string; legacy?: true } | null;
  /** For a token, its amount; for a message, its value (the chain's coin the message carries, often 0), in base units. */
  amount: string;
  /**
 * A message (AGGLAYER_MESSAGES on), and only a message: where it came from (the network and the contract or wallet that called bridgeMessage), the hash of its data (the leaf holds only the hash), and, when it was sent in the same
 * transaction as a token, `claimAfter`: the deposit count (on the source network) of the token, which is claimed first. A token row never carries `message`.
 */
  message?: { origin: { networkId: number; name: string; address: string }; dataHash: string; claimAfter?: number };
  /**
 * An inbound deposit of a token set up from another chain with fewer places on Solana: what arrives (whole Solana units, in the origin's units) and what stays with the bridge. For an EVM receiver only while its claim is ahead (a deposit claimed before the token was set up arrived whole). Absent for every other transfer
 * (a token that keeps its places, an outbound transfer, a coin, a token Rome has not set up).
 */
  arrives?: Arrives;
  /**
 * The token as the chain the amount LANDS on calls it, for a token that has two sets of strings (a token set up from another chain, and ETH when adapted): the held wrapper's on a deposit (Rome and Solana: "DAI", or "roDAI" for an earlier factory's form), "DAI" on a send out of Rome (an AggLayer chain). Absent for a token with one set of strings.
 * How a transfer row's fields are chosen (each chain shows its own strings): `token.symbol` is the token as the chain the amount was SENT from calls it (a deposit: the origin's own, "DAI"; a send out of Rome: the wrapper's, "DAI", or "roDAI" for an earlier factory's form); `receives.symbol` is the destination's name;
 * `token.decimals` and `amount` are in the origin's units either way; `arrives` (with its dust line) only on a deposit still to be claimed. The page names a row's amount, the Arriving panel's head and the "is on Rome" line by `receives.symbol` (where the amount lands and is claimed), and the dust line's remainder by `token.symbol`.
 */
  receives?: { symbol: string };
  recipient: string;
  /** AGGLAYER_CLAIM_GUARDS: the book has stopped this token, so its claim is not offered (the reason and the link are the book's). Only on a deposit into Rome that has not been claimed yet, at any stage from sent. */
  stopped?: Stop;
  /** A Solana wallet's deposit into Rome whose claim (its Receive) is on the chain while the record is still ready_to_claim: nothing to receive or move; the worker records where the tokens are within a minute. */
  recording?: true;
  /** AGGLAYER_AUTOCLAIM_DEPOSITS: the worker will claim this deposit (from Ethereum, a mapped token, over the floor, to an EVM wallet the page posted), so there is no claim countdown. Only on such a deposit before it is Ready to claim, and only when true. */
  autoClaim?: true;
  status: TransferStatus;
  needsAttention: boolean;
  /** The receiver is a Solana wallet: after the claim, the tokens still have to leave its Rome account (status stays claimed until then). */
  toSolanaWallet: boolean;
  /** An outbound transfer sent from a Solana wallet, so a reopened one opens on the Solana tab. */
  fromSolanaWallet: boolean;
  /** The bridge this transfer went over, from its own record (fixed when it was recorded). Null when its kind has no name here. */
  bridge: BridgeView | null;
  stages: PublicStage[];
  /**
 * AGGLAYER_ARRIVED_ACTIONS, and only on a read of one transfer (GET /v1/transfers/:id): where the token is on the EVM chain it arrived on, for a token transfer that has arrived at an EVM wallet (status claimed or received, not a Solana wallet's).
 * `null`: the token has no address there to list (the chain's own coin, a token the bridge has not made there, a node that does not answer). Never kept as null, and never on a list row. Absent with the switch off.
 */
  arrival?: Arrival | null;
  createdAt: string;
  updatedAt: string;
}

export interface TransferDeps {
  store: Pick<TransferStore, "insert" | "get" | "history" | "claimablePage" | "markSolanaWallet" | "markFromSolanaWallet" | "markPosted" | "bySourceTx">;
  receipts: ReceiptReads;
  /** A chain's bridge contract (the registry's or the config's); null when unknown. */
  bridgeAddress(networkId: number): Promise<Hex | null>;
  chains: ChainService;
  /** Each chain's own coin (api/coins.ts), to name a transfer's token. */
  coins: Pick<CoinService, "coinOf">;
  tokens: TokenService;
  /**
 * A token born on Rome that the token list does not hold (one with no Solana path) is named from the chain: its own symbol and decimals, read through the Rome node, best effort and kept. Left out, such a row has no name.
 */
  names?: { nameOf(networkId: number, address: string): Promise<{ symbol: string; decimals: number } | null> };
  romeNetworkId: number;
  /** A record is taken only for a direction whose switch is on, like a quote and a route. */
  switches: Switches;
  /** What the claim route reads and builds with (api/claim.ts). */
  claim: Omit<ClaimDeps, "romeNetworkId" | "chains" | "bridgeAddress" | "guards">;
  /** AGGLAYER_CLAIM_GUARDS: present only while the switch is on; the claim service uses the same guards. */
  guards?: Guards;
  /** AGGLAYER_AUTOCLAIM_DEPOSITS: present only while the switch is on; a row is marked `autoClaim` by the worker's scope and the test the quote asks (api/autoclaimrule.ts). */
  autoClaim?: AutoClaimRule;
  rateLimit?: { max: number; windowMs: number; now?: () => number };
}

const badRequest = (message: string) => new ApiError(400, "bad_request", message);

const NETWORK_MAX = 4_294_967_295;
const NETWORK_ID = /^\d{1,10}$/;
const TOKEN_KEY = /^(\d{1,10}):(0x[0-9a-fA-F]{40})$/;
/** The Activity filters as the query string carries them (each may be absent). */
export interface ListFilters { from?: string | undefined; to?: string | undefined; token?: string | undefined }

/** A filter's end: a network id (digits, up to 4,294,967,295) or "solana". */
function endOf(name: "from" | "to", v: unknown): number | "solana" {
  if (v === "solana") return v;
  if (typeof v !== "string" || !NETWORK_ID.test(v) || Number(v) > NETWORK_MAX) throw badRequest(`${name} must be a network id or solana.`);
  return Number(v);
}

/** The filters of a list, checked: values are only digits, "solana" and a lowercase address, so none is ever a user string in a query. Undefined when none is given. */
function activityFilterOf(f: ListFilters): ActivityFilter | undefined {
  const out: ActivityFilter = {};
  if (f.from !== undefined) out.from = endOf("from", f.from);
  if (f.to !== undefined) out.to = endOf("to", f.to);
  if (f.token !== undefined) {
    const m = typeof f.token === "string" ? TOKEN_KEY.exec(f.token) : null;
    if (!m || Number(m[1]) > NETWORK_MAX) throw badRequest("token must be <origin network>:<0x address>.");
    out.token = { network: Number(m[1]), address: (m[2] as string).toLowerCase() };
  }
  return out.from === undefined && out.to === undefined && out.token === undefined ? undefined : out;
}

/** A wallet as the app names it: an EVM address, or a Solana public key (its Rome address is what the rows hold). */
export function romeAddressOf(wallet: string): string {
  if (ADDRESS.test(wallet)) return wallet.toLowerCase();
  if (isSolanaAddress(wallet)) return syntheticAddress(wallet).toLowerCase();
  throw new ApiError(400, "bad_wallet", "wallet must be a 0x address or a Solana address.");
}

export function createTransferService(deps: TransferDeps) {
  const { romeNetworkId } = deps;
  const limit = createRateLimiter(deps.rateLimit ?? CREATE_LIMIT);
  const claimLimit = createRateLimiter(deps.rateLimit ?? CREATE_LIMIT);
  const readLimit = createRateLimiter(deps.rateLimit ?? READ_LIMIT);
  // AGGLAYER_ARRIVED_ACTIONS: where an arrived token is on its chain (api/arrival.ts), read from the destination's bridge. Absent with the switch off: nothing is read and the record is what it was.
  const arrivals = deps.switches.arrivedActions ? createArrival({ romeNetworkId, chains: deps.chains, bridgeAddress: deps.bridgeAddress, coins: deps.coins, read: deps.claim.read, names: deps.names ?? { nameOf: async () => null }, cache: deps.claim.cache }) : undefined;
  const claims = createClaimService({ romeNetworkId, chains: deps.chains, bridgeAddress: deps.bridgeAddress, ...deps.claim, ...(deps.guards && { guards: deps.guards }) });

  /**
 * The reads every record needs, made once for a list. A chain's own coin is read only for a row the token list cannot name (a chain's own coin, OKB sent from X Layer), and only of that row's two
 * chains, so a slow or down node never slows another chain's rows: Sepolia's and Rome's rows ask nothing new.
 */
  const lookups = async (rows: Transfer[], keyed = false) => {
    const { chains } = await viaUpstream(deps.chains.list());
    const { tokens } = await viaUpstream(deps.tokens.list());
    const named = (t: Transfer): boolean =>
      t.leafType === MESSAGE_LEAF || BigInt(t.tokenAddress) === 0n || t.tokenOriginNetwork === romeNetworkId || tokens.some((x) => x.adapter && x.originNetwork === t.tokenOriginNetwork && x.originToken?.toLowerCase() === t.tokenAddress.toLowerCase());
    const ids = new Set(rows.filter((t) => !named(t)).flatMap((t) => [t.originNetwork, t.destinationNetwork]).filter((id) => chains.some((c) => c.networkId === id && c.kind === "agglayer")));
    // A chain whose bridge does not answer is left out: the token is then named only if the list has it.
    const coins = (await Promise.all([...ids].map((id) => deps.coins.coinOf(id).then((x) => x, () => null)))).flatMap((c) => (c ? [c] : []));
    // AGGLAYER_ACTIVITY_FILTERS, a list: which stored token keys are one token (from the list's copy and the registry's legacy rows, kept five minutes).
    const identities = keyed ? await viaUpstream(deps.tokens.keys(romeNetworkId)) : undefined;
    // The marks that need a read run beside each other, never one after another: a response waits for the slowest, not the sum.
    const [marks, autoClaims, claimed, chainNames] = await Promise.all([guardMarks(rows), autoClaimMarks(rows), claimedOnChain(rows), romeNames(rows, tokens)]);
    return { chains, tokens, coins, identities, marks, autoClaims, claimed, chainNames };
  };

  /** How long a read of an unlisted Rome token's own name may take: a row is shown without a name rather than late. */
  const NAME_READ_MS = 2000;
  /**
 * The own names (symbol and decimals, read from the Rome chain) of the tokens born on Rome that the list does not hold, for the rows that carry one. Best effort: a token that does not say, or a node that is slow, leaves the row unnamed.
 */
  const romeNames = async (rows: Transfer[], tokens: { address: string }[]): Promise<Map<string, { symbol: string; decimals: number }>> => {
    const names = new Map<string, { symbol: string; decimals: number }>();
    const reader = deps.names;
    if (!reader) return names;
    const listed = new Set(tokens.map((x) => x.address.toLowerCase()));
    const wanted = new Set(rows.filter((t) => t.leafType !== MESSAGE_LEAF && t.tokenOriginNetwork === romeNetworkId && BigInt(t.tokenAddress) !== 0n && !listed.has(t.tokenAddress.toLowerCase())).map((t) => t.tokenAddress.toLowerCase()));
    await Promise.all([...wanted].map(async (address) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const slow = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), NAME_READ_MS); });
      const got = await Promise.race([reader.nameOf(romeNetworkId, address), slow]).catch(() => null);
      clearTimeout(timer);
      if (got) names.set(address, got);
    }));
    return names;
  };

  /**
 * The chain's word beats the stored status: a row still `ready_to_claim` whose claim the destination's bridge already records (`isClaimed`: the person's own claim, a chain's bot, another page) is shown as `claimed`, so no claim is offered
 * for it (the worker moves the stored row on at its next visit, up to a minute later). A read that fails or says no leaves the stored status: the claim route reads the chain again and fails closed.
 */
  const claimedOnChain = async (rows: Transfer[]): Promise<Set<string>> => {
    const done = new Set<string>();
    await Promise.all(rows.filter((t) => t.status === "ready_to_claim").map(async (t) => {
      try {
        const bridge = await deps.bridgeAddress(t.destinationNetwork);
        if (!bridge) return;
        const claimed = await deps.claim.cache.getOrLoad<boolean>(`transfer-claimed:${t.destinationNetwork}:${t.originNetwork}:${t.depositCount}`, CLAIMED_READ_TTL_SECONDS, async () => {
          const r = await deps.claim.read<boolean>(t.destinationNetwork, bridge, workerBridgeAbi, "isClaimed", [t.depositCount, t.originNetwork]);
          return r === true ? true : r === false ? false : null;
        });
        if (claimed === true) done.add(t.id);
      } catch {
        // the stored status stands
      }
    }));
    return done;
  };

  /**
 * AGGLAYER_CLAIM_GUARDS: what a row that has not been claimed into Rome yet carries (sent, certified, settled or ready to claim), read live (kept thirty seconds): the book's stop of its token. A read that fails marks nothing: the claim route says it again, and fails closed.
 */
  const guardMarks = async (rows: Transfer[]): Promise<Map<string, { stopped?: Stop }>> => {
    const marks = new Map<string, { stopped?: Stop }>();
    const guards = deps.guards;
    if (!guards) return marks;
    await Promise.all(rows.filter((t) => t.destinationNetwork === romeNetworkId && t.leafType !== MESSAGE_LEAF && OPEN_DEPOSIT.includes(t.status)).map(async (t) => {
      try {
        const stopped = await guards.originStop(t.tokenOriginNetwork, t.tokenAddress);
        if (stopped) marks.set(t.id, { stopped });
      } catch {
        // nothing is marked
      }
    }));
    return marks;
  };

  /**
 * AGGLAYER_AUTOCLAIM_DEPOSITS: the rows the worker will claim, before they are Ready to claim: the worker's own scope (worker/autoclaim.ts autoClaimScope: a token deposit from Ethereum to an EVM wallet on Rome that the page posted), with the In switch on
 * (the worker claims nothing without it), a token the book has not stopped, and the quote's test (workerClaims: mapped, over the floor). The Arriving view drops the claim countdown for these rows and for no other.
 * Any read that fails marks nothing, the stop read included: the row keeps its countdown (the worker leaves such a row to its person too). The mapping read is kept (services.ts), so a poll costs no Rome call.
 */
  const autoClaimMarks = async (rows: Transfer[]): Promise<Set<string>> => {
    const auto = new Set<string>();
    const rule = deps.autoClaim;
    if (!rule || !deps.switches.inbound) return auto;
    const before: readonly TransferStatus[] = ["sent", "certified", "settled"];
    await Promise.all(rows.filter((t) => before.includes(t.status) && autoClaimScope(t, romeNetworkId) === null).map(async (t) => {
      try {
        if (rule.stopped && (await rule.stopped(t.tokenOriginNetwork, t.tokenAddress))) return;
      } catch {
        return;
      }
      if (await workerClaims(rule, deps.tokens, t.tokenOriginNetwork, t.tokenAddress, BigInt(t.amount))) auto.add(t.id);
    }));
    return auto;
  };

  /**
 * A request that names a Solana wallet (a list for it, a read or a claim with solanaWallet) settles the receiver's kind for a deposit the record has without the hint: one made outside the page, or whose record post never came.
 * The wallet counts only when its Rome address is the row's receiver, as for the page's own post (api/record.ts); the store flags a row once and only before its claim. Any other row, and a failed write, is left as it was.
 */
  async function namedBy(t: Transfer, solanaWallet: string | undefined): Promise<Transfer> {
    if (solanaWallet === undefined || t.toSolanaWallet || t.direction !== "in" || t.leafType === MESSAGE_LEAF || t.destinationNetwork !== romeNetworkId || !OPEN_DEPOSIT.includes(t.status)) return t;
    if (!isSolanaAddress(solanaWallet) || syntheticAddress(solanaWallet).toLowerCase() !== t.recipientAddress.toLowerCase()) return t;
    try {
      return (await deps.store.markSolanaWallet(t.id)) ?? t;
    } catch {
      return t;
    }
  }

  /** A message row as the app reads it: no token, the value as the amount, and the message's own facts (origin, data hash, the token to claim first). */
  function presentMessage(t: Transfer, stages: PublicStage[], named: (id: number) => { networkId: number; name: string }, mark: { stopped?: Stop } | undefined, status: TransferStatus): PublicTransfer {
    return {
      id: t.id, direction: t.direction, source: named(t.originNetwork), destination: named(t.destinationNetwork), amount: t.amount,
      message: { origin: { ...named(t.tokenOriginNetwork), address: t.tokenAddress }, dataHash: t.dataHash ?? "", ...(typeof t.claimAfter === "number" && { claimAfter: t.claimAfter }) },
      recipient: t.recipientAddress, ...mark, status, needsAttention: t.needsAttention, toSolanaWallet: false, fromSolanaWallet: t.fromSolanaWallet, bridge: BRIDGE_BY_RECORD_KIND[t.bridgeKind] ?? null,
      stages, createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
    };
  }

  /** AGGLAYER_ACTIVITY_FILTERS, a list row: what the token's stored key is (see `PublicTransfer.token`). Nothing when the switch is off or the list does not know the token. */
  function tokenIdentityOf(identities: Awaited<ReturnType<typeof lookups>>["identities"], t: Transfer): { listedKey?: string; legacy?: true } {
    if (!identities) return {};
    const id = identities.of(t.tokenOriginNetwork, t.tokenAddress);
    return id.listed !== null ? { listedKey: id.listed } : id.legacy ? { legacy: true } : {};
  }

  function present(t: Transfer, { chains, tokens, coins, identities, marks, autoClaims, claimed, chainNames }: Awaited<ReturnType<typeof lookups>>): PublicTransfer {
    // A Solana wallet's deposit into Rome whose claim is on the chain is its own Receive (the claim and the move in one transaction): never shown as claimed, which reads as "to move" for it.
    // It is `recording` until the worker has read where the tokens are (the claim route answers `recording` for the same row).
    const recording = claimed.has(t.id) && t.toSolanaWallet && t.destinationNetwork === romeNetworkId;
    const status: TransferStatus = claimed.has(t.id) && !recording ? "claimed" : t.status;
    const chain = (id: number): ChainView | undefined => chains.find((c) => c.networkId === id);
    const named = (id: number) => ({ networkId: id, name: chain(id)?.name ?? `Network ${id}` });
    // The chain a stage's transaction is on: the deposit on its source, the settlement on Ethereum, the claim on the destination.
    const stageNetwork: Record<TransferStatus, number> = {
      sent: t.originNetwork, certified: t.originNetwork, settled: 0, ready_to_claim: t.destinationNetwork, claimed: t.destinationNetwork,
      in_rome_account: t.destinationNetwork, received: t.destinationNetwork,
    };
    const stages = STATUSES.flatMap((status): PublicStage[] => {
      const s = t.stages[status];
      if (!s) return [];
      const base = chain(stageNetwork[status])?.explorerUrl;
      return [{ status, txHash: s.txHash, at: s.at, explorerUrl: s.txHash && base ? `${base}/tx/${s.txHash}` : null }];
    });
    // Each chain shows its own strings: a transfer row names the token as its SOURCE chain calls it, because that is the chain the amount was sent on. A deposit from the origin's chain or any other AggLayer chain says the origin's own symbol ("DAI",
    // "ETH"); a send out of Rome says the held wrapper's (the same symbol for a token the current factory set up; "roDAI" for an earlier factory's form). A token with one set of strings (born on Rome or Solana, or not set up) says that. The amount is in the origin's units either way.
    // The zero address is the coin of the chain it names (ETH on network 0): the chain's own symbol and decimals, written where the chain is described, never "ETH, 18" by default.
    // A token born on Rome is in the list, and so is one born elsewhere that was set up as SPL; a chain's own coin sent from that chain carries its gas token's origin, and is named by that chain's coin.
    const mark = marks.get(t.id);
    if (t.leafType === MESSAGE_LEAF) return presentMessage(t, stages, named, mark, status);
    let symbol: string | null = null;
    let decimals: number | null = null;
    let arrives: Arrives | undefined;
    let receives: PublicTransfer["receives"];
    const sentFromRome = t.originNetwork === romeNetworkId;
    const callAs = sentFromRome ? "rome" : "origin";
    // The other end: the chain the amount lands on calls the token the other way (a deposit lands on Rome or Solana: the wrapper's, "DAI" or an earlier form's "roDAI"; a send out of Rome lands on an AggLayer chain: "DAI").
    const destCalls = sentFromRome ? "origin" : "rome";
    // An EVM address's deposit is cut to whole Solana units only when it is claimed after the token's setup, which the row cannot tell: a deposit claimed before it (the Rome-first path: bridge, claim, then make the token bridgeable) arrived whole.
    // So the API says what arrives only while the claim is ahead. A Solana receiver's deposit is always the set-up token's.
    const claimAhead = t.toSolanaWallet || status === "sent" || status === "certified" || status === "settled" || status === "ready_to_claim";
    if (BigInt(t.tokenAddress) === 0n) {
      const origin = chain(t.tokenOriginNetwork);
      symbol = origin?.nativeSymbol ?? null;
      decimals = origin?.nativeDecimals ?? null;
      // A coin set up as SPL (ETH: network 0's zero address, the ETH adapter, 18 of 9) arrives in whole Solana units like any other token born elsewhere, and out of Rome it is the held wrapper's name.
      const adapted = tokens.find((x) => x.adapter && x.originNetwork === t.tokenOriginNetwork && x.originToken !== undefined && BigInt(x.originToken) === 0n);
      if (adapted) symbol = sentFromRome ? calledOn(adapted, "rome").symbol : symbol;
      if (adapted && t.direction === "in" && claimAhead) arrives = arrivalOf(adapted, BigInt(t.amount));
      if (adapted && (arrives || adapted.originSymbol !== undefined)) receives = { symbol: calledOn(adapted, destCalls).symbol };
    } else if (t.tokenOriginNetwork === romeNetworkId) {
      const token = tokens.find((x) => x.address === t.tokenAddress.toLowerCase());
      const own = token ? undefined : chainNames.get(t.tokenAddress.toLowerCase());
      if (token) {
        ({ symbol, decimals } = token);
        // 8.7 (AGGLAYER_CLAIM_DETAILS): the Rome wrapper of an adapted token (ETH) sent as itself is in the wrapper's own places; the entry's `decimals` are the origin's. No adapter: the entry's decimals are its own.
        if (deps.switches.claimDetails && token.adapter && token.splDecimals !== undefined) decimals = token.splDecimals;
      } else if (own) ({ symbol, decimals } = own);
    } else {
      // A token born elsewhere and set up as SPL (a factory is set, so the list carries it): named by where it was born, as the inbound quote finds it, in the origin's units.
      const origin = t.tokenAddress.toLowerCase();
      const token = tokens.find((x) => x.adapter && x.originNetwork === t.tokenOriginNetwork && x.originToken?.toLowerCase() === origin);
      const coin = coins.find((c) => isCoinOrigin(c, { network: t.tokenOriginNetwork, token: origin }));
      if (token) {
        ({ decimals } = token);
        symbol = calledOn(token, callAs).symbol;
        if (t.direction === "in" && claimAhead) arrives = arrivalOf(token, BigInt(t.amount));
        if (arrives || token.originSymbol !== undefined) receives = { symbol: calledOn(token, destCalls).symbol };
      } else if (coin) ({ symbol, decimals } = coin);
    }
    return {
      id: t.id, direction: t.direction, source: named(t.originNetwork), destination: named(t.destinationNetwork),
      token: { originNetwork: t.tokenOriginNetwork, address: t.tokenAddress, symbol, decimals, ...tokenIdentityOf(identities, t) }, amount: t.amount, ...(arrives && { arrives }), ...(receives && { receives }), recipient: t.recipientAddress, ...mark,
      status, ...(recording && { recording: true as const }), ...(autoClaims.has(t.id) && { autoClaim: true as const }), needsAttention: t.needsAttention, toSolanaWallet: t.toSolanaWallet, fromSolanaWallet: t.fromSolanaWallet, bridge: BRIDGE_BY_RECORD_KIND[t.bridgeKind] ?? null, stages, createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
    };
  }

  return {
    /** Whether this client may send another record now. */
    allow: (ip: string): boolean => limit(clientKey(ip)),

    /** Whether this client may read another record or list now (its own count, so reading never uses up the sends). */
    allowRead: (ip: string): boolean => readLimit(clientKey(ip)),

    /** Whether this client may ask for another claim's steps now (its own count, so claiming never uses up the sends). */
    allowClaim: (ip: string): boolean => claimLimit(clientKey(ip)),

    /**
 * Records a deposit from its transaction: everything but the label comes from the receipt's one BridgeEvent from the source chain's bridge.
 * `wallets` is only a hint for the row (a Solana receiver); it never changes an amount or a destination.
 */
    async create(body: unknown): Promise<{ created: boolean; transfer: PublicTransfer; transfers?: PublicTransfer[] }> {
      const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
      const { networkId, txHash, wallets } = b;
      if (typeof networkId !== "number" || !Number.isInteger(networkId) || networkId < 0) throw badRequest("networkId must be a whole number.");
      if (typeof txHash !== "string" || !TX_HASH.test(txHash)) throw badRequest("txHash must be 0x and 64 hex digits.");
      // Recording follows the switches like the quote does: with the direction's switch off, no node is read and nothing is written.
      const direction = networkId === romeNetworkId ? "out" : "in";
      if (direction === "out" && !deps.switches.outbound) throw new ApiError(403, "outbound_disabled", "Sending out is switched off.");
      if (direction === "in" && !deps.switches.inbound) throw new ApiError(403, "inbound_disabled", "Sending in is switched off.");
      let solana: string | undefined;
      if (wallets !== undefined) {
        const w = (wallets && typeof wallets === "object" ? wallets : null) as { evm?: unknown; solana?: unknown } | null;
        if (!w || (w.evm !== undefined && !(typeof w.evm === "string" && ADDRESS.test(w.evm))) || (w.solana !== undefined && !(typeof w.solana === "string" && isSolanaAddress(w.solana)))) {
          throw badRequest("wallets.evm must be a 0x address and wallets.solana a Solana address.");
        }
        solana = w.solana as string | undefined;
      }

      // This route keeps the shapes it has always taken (legacy); the messages API and the worker's recorder take up to MAX_LEAVES.
      const rows = await recordDeposit(deps, { networkId, txHash, legacy: true, posted: true, ...(solana !== undefined && { solana }) });
      const all = rows.map((r) => r.transfer);
      const ctx = await lookups(all);
      const presented = all.map((t) => present(t, ctx));
      // A transaction with a message answers all its rows (`transfers`, the token first); `transfer` stays the first, as it always was.
      return { created: rows.some((r) => r.created), transfer: presented[0] as PublicTransfer, ...(all.some((t) => t.leafType === MESSAGE_LEAF) && { transfers: presented }) };
    },

    /** Rows as the lists read them (the chains named, a claim the chain already holds shown as claimed): the one presentation the messages API builds its own view on. */
    async presentRows(rows: Transfer[]): Promise<PublicTransfer[]> {
      if (rows.length === 0) return [];
      const ctx = await lookups(rows);
      return rows.map((t) => present(t, ctx));
    },

    async get(id: string, solanaWallet?: string): Promise<PublicTransfer> {
      const found = await viaUpstream(deps.store.get(id));
      if (!found) throw new ApiError(404, "not_found", "No transfer has that id.");
      const t = await namedBy(found, solanaWallet);
      const row = present(t, await lookups([t], deps.switches.activityFilters));
      // The arrival fact is asked of a token transfer that has arrived at an EVM wallet only (the chain's word on the claim counts: `row.status`; the worker moves an EVM receiver's row on to received at once, so both count).
      if (arrivals && t.leafType !== MESSAGE_LEAF && (row.status === "claimed" || row.status === "received") && !t.toSolanaWallet) return { ...row, arrival: await arrivals.of(t) };
      return row;
    },

    /** What the person signs to finish a transfer: the claim on its destination, or the move to their Solana wallet. No switch gates it: it finishes what they started. */
    async claim(id: string, solanaWallet?: string): Promise<{ transfer: PublicTransfer } & ClaimSteps> {
      const t = await viaUpstream(deps.store.get(id));
      if (!t) throw new ApiError(404, "not_found", "No transfer has that id.");
      const named = await namedBy(t, solanaWallet);
      const { steps, fallback, state, message } = await claims.steps(named, solanaWallet);
      // The state is what the page words ("Arrived", "Already claimed on Rubicon."): an answer with no steps and no state would read as "nothing to do".
      return { transfer: present(named, await lookups([named])), steps, ...(fallback && { fallback }), ...(state && { state }), ...(message && { message }) };
    },

    /**
 * One wallet's transfers, newest first, a page at a time: the rows the wallet acts on and the rows addressed to it (a send out of Rome to that wallet on another chain). `cursor` is the `next` of the page before; `next` is null on the last page.
 * With AGGLAYER_MESSAGES on, a message is listed under its receiver for a deposit and under its sender's account for a send; `tx` lists one deposit transaction's rows (one page, `next` null). With status=claimable, only those that need the person (a claim, or a Solana receiver's move).
 */
    async list(wallet: string | undefined, limit: string | undefined, status?: string, tx?: string, cursor?: string, filters: ListFilters = {}): Promise<{ items: PublicTransfer[]; next: string | null }> {
      // AGGLAYER_ACTIVITY_FILTERS: from, to and token are for Activity only. Off, any of them is refused, so a client never mistakes an unfiltered list for a filtered one; on, status and tx never go with them (Claim is never filtered).
      const asked = filters.from !== undefined || filters.to !== undefined || filters.token !== undefined;
      if (asked && !deps.switches.activityFilters) throw badRequest("Filters are not on.");
      if (asked && (status !== undefined || tx !== undefined)) throw badRequest("Filters are for Activity only.");
      // AGGLAYER_MESSAGES on: a deposit transaction's rows (a token, a message, or both). Off, `tx` is not read at all.
      if (deps.switches.messages && tx !== undefined) {
        if (wallet !== undefined || status !== undefined || limit !== undefined || cursor !== undefined) throw badRequest("Give tx alone, or wallet.");
        if (!TX_HASH.test(tx)) throw badRequest("tx must be 0x and 64 hex digits.");
        const rows = await viaUpstream(deps.store.bySourceTx(tx));
        const ctx = await lookups(rows);
        return { items: rows.map((t) => present(t, ctx)), next: null };
      }
      if (!wallet) throw new ApiError(400, "bad_wallet", "Give wallet.");
      if (status !== undefined && status !== "claimable") throw badRequest("status can only be claimable.");
      const n = limit === undefined ? LIST_DEFAULT_LIMIT : /^\d+$/.test(limit) ? Number(limit) : 0;
      if (n < 1 || n > LIST_MAX_LIMIT) throw badRequest(`limit must be from 1 to ${LIST_MAX_LIMIT}.`);
      if (cursor !== undefined) {
        try {
          decodeCursor(cursor);
        } catch {
          throw badRequest("cursor is not one this list gave.");
        }
      }
      const filter = activityFilterOf(filters);
      const rome = romeAddressOf(wallet);
      // The token filter matches the token under every key it is stored by (its bridgeable key, its legacy wrappers, its Rome copy); a key the list does not know matches itself only. A Solana wallet's list says so, so its unmarked open deposit reads as to Solana in the filter (GAP 4).
      if (filter?.token) {
        const asked = filter.token as TokenKey;
        const k = (await viaUpstream(deps.tokens.keys(romeNetworkId))).of(asked.network, asked.address).keys;
        if (k.length > 1) filter.token = k;
      }
      if (filter && !ADDRESS.test(wallet)) filter.solana = { recipient: rome, romeNetwork: romeNetworkId };
      const { items: rows, nextCursor } = await viaUpstream(status === "claimable" ? deps.store.claimablePage(rome, { limit: n, cursor: cursor ?? null }) : deps.store.history(rome, { limit: n, cursor: cursor ?? null, ...(filter && { filter }) }));
      // A list for a Solana wallet names it: its deposits recorded without the hint become its Receive rows.
      const named = ADDRESS.test(wallet) ? rows : await Promise.all(rows.map((t) => namedBy(t, wallet)));
      const ctx = await lookups(named, deps.switches.activityFilters && status === undefined);
      // The claimable list offers only what still needs the person: a claim the chain already records is not one (a Solana receiver's move is).
      return { items: named.map((t) => present(t, ctx)).filter((t) => status !== "claimable" || t.status !== "claimed" || t.toSolanaWallet), next: nextCursor ?? null };
    },
  };
}

export type TransferService = ReturnType<typeof createTransferService>;
