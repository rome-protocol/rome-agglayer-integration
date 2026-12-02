// One route builder per direction. A quote returns the exact steps to sign; the single-purpose routes (wrapper create, move to wallet)
// have their own endpoint. Reads that decide what to skip happen here, at quote time, and are cached for the quote's 30 s.
import { pubkeyToBytes32, syntheticAddress } from "@rome-protocol/sdk";
import { AbiDecodingZeroDataError, BaseError, decodeErrorResult, formatUnits, keccak256, zeroAddress, type Hex } from "viem";
import type { Config } from "../config.js";
import type { Cache } from "../db/cache.js";
import type { BookService } from "../api/book.js";
import type { ChainService, ChainView } from "../api/chains.js";
import { loadChainRecords, mergeChains, type ChainRecord, type MergedChain } from "../api/chainrecords.js";
import { createCoinService, isCoinOrigin } from "../api/coins.js";
import { AccountEmpty, ApiError, assertAmountFits, UpstreamError, viaUpstream } from "../api/errors.js";
import { revertAnswer } from "../api/reverts.js";
import { clientKey, createRateLimiter } from "../api/ratelimit.js";
import { readAgglayerRecord, type RegistrySource } from "../api/registry.js";
import { isSolanaAddress, USDC_MINTS } from "../api/solana.js";
import { calledOn, scaleOf, type TokenEntry, type TokenService } from "../api/tokens.js";
import { HELPER_ADDRESS, bridgeAbi, e1Abi, erc20Abi, factoryAbi, helperAbi, splFactoryAbi, wrapperAbi } from "./abis.js";
import { createBegun } from "./begun.js";
import { catchUpReady, foreignFactoryOf, loadForeignTokens, splAmountOf, type AdapterFacts, type ScanState } from "./foreign.js";
import { createMintFacts, parseMint, type PreviewVerdict } from "./mint.js";
import { accountStateOf, g10Stop, stopWords, type G10Step, type G10Stop } from "./accounts.js";
import type { WormholeOrigins } from "../api/wormhole.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { deriveAuthorityPda } from "@rome-protocol/sdk";
import { CallReverted, createRouteReads, READ_RETRY_MS, readContract, type RouteReads, type SolanaReads } from "./reader.js";
import { romeTokenOfOrigin } from "../worker/chain.js";
import { workerAdapterAbi } from "../worker/abis.js";
import { receiveSteps, type ReceivePlanSteps } from "./receive.js";
import type { AtaRepair } from "./atarepair.js";
import { inSteps, migrateStep, moveToWalletSteps, outSteps, programOf, tokenAccountOf, wrapperCreateSteps, type Step, type StepFee, type Where } from "./steps.js";

export type RouteKind = "out" | "in" | "wrapper-create" | "move-to-wallet" | "update";
export type { Step } from "./steps.js";

/** Reads behind a route are a snapshot like the quote: thirty seconds (the quote's own TTL, api/quote.ts). */
const STEPS_TTL_SECONDS = 30;
/** Which token on the source chain an inbound Rome token is (the bridges' own mapping): five minutes, and a day as the last good copy. */
const RESOLVE_TTL_SECONDS = 300;
const RESOLVE_LAST_GOOD_SECONDS = 86_400;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** Uncached /v1/route builds accepted per client address per minute. */
export const ROUTE_LIMIT = { max: 30, windowMs: 60_000 };
const ZERO32 = `0x${"0".repeat(64)}`;

/** The chain facts every route needs, from the registry. Nothing is hard-coded. The node URLs are the registry's own; the env overrides
 * (which usually carry keys) are applied when a read runs and are never stored in Redis. */
interface Facts {
  romeBridge: Hex;
  factory: Hex;
  programId: string;
  romeRpc: string | null;
  solanaRpc: string | null;
  ethereumBridge: Hex | null;
  /** The flat bridge fee's recipient (a Solana address) from the registry's AggLayer record; null while the fee is off. */
  feeRecipient?: string | null;
  /** The other chains' records, for the bridge of a chain the deployment config describes only in part (api/chainrecords.ts). Absent in a copy kept before they were read. */
  chainRecords?: ChainRecord[];
}

export interface StepsRequest {
  direction: "out" | "in";
  amount: bigint;
  token: Hex;
  /** Out: the Rome token's list entry, if listed. */
  listed: TokenEntry | null;
  source: ChainView;
  destination: ChainView;
  /** Where the token was born (the quote's own values; the source network itself when the token is native there). */
  originNetwork: number;
  originToken: string;
  account?: string | undefined;
  solanaWallet?: string | undefined;
  recipient?: string | undefined;
}

export interface StepsResult {
  steps: Step[] | null;
  /** Why there are no steps, in the API's own words (for Details). */
  unavailable?: string;
  /** Why there are no steps, as a code the page words: `unknown_token`, `stopped`, `bridge_unknown`, `no_node`, `no_recipient`. */
  why?: "unknown_token" | "stopped" | "bridge_unknown" | "no_node" | "no_recipient";
  /** The account-state check (AGGLAYER_TOKEN2022_OUT): the account-level state that stops the steps, with the issuer to link for a frozen account (the mint's freeze authority). */
  stop?: G10Stop & { issuer?: string };
}

type Wallet = { kind: "evm"; owner: Hex } | { kind: "solana"; pubkey: string; owner: Hex };

function pickWallet(q: { account?: string | undefined; solanaWallet?: string | undefined }): Wallet | null {
  if (q.account && q.solanaWallet) throw new ApiError(400, "bad_wallet", "Give either account or solanaWallet, not both.");
  if (q.account) {
    if (!ADDRESS.test(q.account)) throw new ApiError(400, "bad_wallet", "account must be a 0x address.");
    return { kind: "evm", owner: q.account.toLowerCase() as Hex };
  }
  if (q.solanaWallet) {
    if (!isSolanaAddress(q.solanaWallet)) throw new ApiError(400, "bad_wallet", "solanaWallet must be a Solana address.");
    return { kind: "solana", pubkey: q.solanaWallet, owner: syntheticAddress(q.solanaWallet).toLowerCase() as Hex };
  }
  return null;
}

/** The wrapper factory's refusals by the name of the error `preview` reverts with: the reason Add a token answers with. AlreadyRegistered is not a refusal: the wrapper factory holds the wrapper. */
export const E1_REFUSALS = { NoName: "no_name", ExternalPointer: "external_pointer", BadName: "bad_name", BadSymbol: "bad_symbol", Grandfathered: "grandfathered" } as const;
const E1_ERROR_NAMES = /\b(AlreadyRegistered|Grandfathered|NoName|BadName|BadSymbol|ExternalPointer)\b/;

/** The name of the wrapper factory error a revert carries: from its data when the node gives it, else from the words of its message. Undefined for a revert that is none of the wrapper factory's. */
function e1ErrorOf(e: CallReverted): string | undefined {
  if (e.data) {
    try {
      return decodeErrorResult({ abi: e1Abi, data: e.data }).errorName;
    } catch {
      // not one of the wrapper factory's errors
    }
  }
  return E1_ERROR_NAMES.exec(e.message)?.[1];
}

/**
 * What Add a token refuses a mint for, ONE list (the page owns the words; each line here is for Details). The answer carries `reason` for every one; the wrapper factory's reasons are also the code, the rest ride on `token_not_supported`.
 */
const REFUSAL_DETAILS: Record<string, string> = {
  no_name: "E1 NoName: the mint has no name.",
  external_pointer: "E1 ExternalPointer: the name sits in another account.",
  bad_name: "E1 BadName: the name is not valid.",
  bad_symbol: "E1 BadSymbol: the symbol is not valid.",
  grandfathered: "E1 Grandfathered: the mint already has a wrapper from the earlier factory.",
  moves_by_issuer: "The book routes this mint by its issuer.",
  wormhole_origin: "The mint is a Wormhole copy of a token from a chain Solgate serves.",
  token_2022_not_carried: "Token-2022 mints are not carried.",
  armed_hook: "The mint has an armed transfer hook.",
  non_transferable: "The mint is non-transferable.",
};

export function createRouteService(deps: {
  config: Config; registry: RegistrySource; cache: Cache; chains: ChainService; tokens:
    TokenService; solana: SolanaReads; reads?: RouteReads; /** Book mode: the asset book (api/book.ts). */ book?: BookService;
  /** Book mode: where a mint's Wormhole origin is read from (api/wormhole.ts). */ wormholeOrigins?: WormholeOrigins;
  /** AGGLAYER_ATA_REPAIR: makes a blocked token account before a claim is offered or an out-leg quote is built (routes/atarepair.ts). Absent: nothing is read or sent. */
  ataRepair?: AtaRepair;
  /** A warning line (api/services.ts): the foreign list says when a token is left out or shows stand-in strings. */
  warn?: (event: string, fields?: Record<string, unknown>) => void;
  /** The wait before the first new try of a foreign-list read the node failed for a moment (default READ_RETRY_MS, doubling); a test sets it short. */
  retryMs?: number;
}) {
  const romeNetworkId = deps.config.romeNetworkId as number;
  /** Foreign tokens as SPL: the factory, whenever it is set (the switch gates only the worker's setups, not a read). Undefined: every route is what it was. */
  const foreignFactory = foreignFactoryOf(deps.config.foreignSpl);
  /** How far the factory's events have been read (kept in Redis, so a restart or a failed refresh carries on), and the facts of each bound adapter (kept in memory). One factory's progress is never another's. */
  const scanOf = (factory: string) => {
    const scanKey = `foreign-scan:${deps.config.romeChainId}:${factory}`;
    return { load: async () => (await deps.cache.copy<ScanState | null>(scanKey, async () => null)).value, save: async (state: ScanState) => void (await deps.cache.refresh(scanKey, async () => state)) };
  };
  const foreignScan = scanOf(foreignFactory ?? "none");
  const adapterFacts = new Map<string, AdapterFacts>();
  /** The entry each foreign token was last listed with (per factory, origin network and token): a token the node would not answer for a moment keeps it, never dropped. */
  const keptEntries = new Map<string, TokenEntry>();
  const routeLimit = createRateLimiter(ROUTE_LIMIT);
  const address = (v: string | undefined, what: string): Hex => {
    if (!v || !ADDRESS.test(v)) throw new Error(`the registry has no ${what}`);
    return v.toLowerCase() as Hex;
  };

  async function loadFacts(): Promise<Facts> {
    const [chain, contracts, record] = await Promise.all([deps.registry.chain(), deps.registry.contracts(), deps.registry.agglayer()]);
    // With the fee on, the record must name its recipient: a registry without one fails this load, so the last good facts stand and no step is built without it.
    const { rome: side, l1, feeRecipient, l1ChainId } = readAgglayerRecord(record, { feeRequired: deps.config.fee.lamports !== "0" });
    // The live E1 wrapper factory is the registry's version whose status is "live" (a legacy version has status "deprecated" and replacedBy). A legacy version stays callable but no step names it.
    const factory = contracts.find((c) => c.name === "ERC20SPLFactory")?.versions?.find((v) => v.status === "live")?.address;
    const rpc = deps.config.rpc;
    const romeRpc = chain.rpcUrl ?? null;
    const solanaRpc = chain.solana?.rpc ?? null;
    if (!chain.romeEvmProgramId || !(rpc.rome ?? romeRpc) || !(rpc.solana ?? solanaRpc)) throw new Error("the registry chain record lacks the program id or a node URL");
    return {
      romeBridge: address(side.bridge?.proxy, "Rome bridge"), factory: address(factory, "live token factory"),
      programId: chain.romeEvmProgramId, romeRpc, solanaRpc, ethereumBridge: l1.bridge ? address(l1.bridge, "Ethereum bridge") : null, feeRecipient, chainRecords: await loadChainRecords(deps.registry, l1ChainId, deps.config.chains.map((c) => c.networkId), romeNetworkId),
    };
  }
  /** The flat bridge fee: the setting and the registry's recipient. Null while the fee is off. A fee on with no recipient in the facts (a copy from before the record named one) is never silently dropped: it throws, so the steps say they are not ready. */
  const feeOf = (f: Facts): StepFee | null => {
    const lamports = deps.config.fee.lamports;
    if (lamports === "0") return null;
    if (!f.feeRecipient) throw new Error("the route facts have no fee recipient");
    return { lamports, recipient: f.feeRecipient };
  };
  // A request never reads the registry: the background refresh keeps this copy in Redis (see refresh below). With no copy yet
  // (a cold start, or a registry with no AggLayer record) there are no facts, and the quote says why there are no steps.
  const factsKey = `route-facts:${deps.config.romeChainId}`;
  const noFacts = async (): Promise<Facts> => {
    throw new Error("the route facts are not loaded yet");
  };
  const facts = async (): Promise<Facts> => (await deps.cache.copy(factsKey, noFacts)).value;

  /** The node of a chain: the env override or the registry's URL for Rome, the config's for another chain. Never published. */
  const rpcFor = async (id: number): Promise<string | null> =>
    id === romeNetworkId ? (deps.config.rpc.rome ?? (await facts()).romeRpc) : (deps.config.chains.find((c) => c.networkId === id)?.rpcUrl ?? null);
  const reads: RouteReads =
    deps.reads ??
    createRouteReads({
      rpcFor,
      solanaRpc: async () => {
        const url = deps.config.rpc.solana ?? (await facts()).solanaRpc;
        if (!url) throw new Error("no Solana node");
        return url;
      },
    });
  const read = <T>(networkId: number, to: string, abi: Parameters<typeof readContract>[2]["abi"], functionName: string, args: readonly unknown[], from?: string) =>
    readContract<T>(reads, networkId, { to, abi, functionName, args, ...(from && { from }) });
  /** An allowance read that reverts (no account yet) means nothing is granted. */
  const orZero = (p: Promise<bigint>) => p.catch((e: unknown) => (e instanceof CallReverted ? 0n : Promise.reject(e)));

  async function romeWhere(): Promise<Where> {
    const { chain } = await deps.chains.get(romeNetworkId);
    return { networkId: romeNetworkId, name: chain?.name ?? "Rome" };
  }

  /** The mint as the Helper reports it: its token program (base58) and whether a transfer hook is armed. */
  async function mintInfo(mint32: Hex): Promise<{ tokenProgram: string; hookArmed: boolean }> {
    let info: readonly unknown[];
    try {
      info = await read<readonly unknown[]>(romeNetworkId, HELPER_ADDRESS, helperAbi, "mint_info", [mint32]);
    } catch (e) {
      if (e instanceof CallReverted) throw new ApiError(400, "bad_mint", "That mint was not found on Solana.");
      throw e;
    }
    return { tokenProgram: programOf(info[0] as Hex), hookArmed: info[2] !== ZERO32 };
  }

  /** A Token-2022 mint with an armed transfer hook cannot go out: its wrapper refuses a plain transferFrom. Answers the mint's token program. */
  async function assertNoArmedHook(mint32: Hex): Promise<string> {
    const info = await mintInfo(mint32);
    if (info.hookArmed) throw new ApiError(400, "token_not_supported", REFUSAL_DETAILS["armed_hook"]!, { reason: "armed_hook" });
    return info.tokenProgram;
  }

  /** A wrapper the list does not carry yet (one just made in the flow): its mint is read from it, and it counts only if the live factory made it. */
  async function factoryWrapper(token: Hex, f: Facts): Promise<{ address: Hex; mint: string; symbol: string } | null> {
    try {
      const mint32 = await read<Hex>(romeNetworkId, token, wrapperAbi, "mint_id", []);
      if ((await read<Hex>(romeNetworkId, f.factory, factoryAbi, "token_by_mint", [mint32])).toLowerCase() !== token) return null;
      const symbol = await read<string>(romeNetworkId, token, wrapperAbi, "symbol", []);
      return { address: token, mint: programOf(mint32), symbol };
    } catch (e) {
      // Not a wrapper at all (no such call, or an answer that does not decode) gets no steps; an outage is not an answer.
      if (e instanceof CallReverted || e instanceof BaseError) return null;
      throw e;
    }
  }

  /**
 * The account-state check (AGGLAYER_TOKEN2022_OUT on): the token accounts at the ends of the steps, read from Solana, and what stops the first of them, if anything (api/accounts.ts). The wallet's own account is a Solana wallet's; the Rome account is the one `w`'s
 * Rome address owns; the escrow is the wrapper's (the token account of the wrapper's own Rome account), read only for a step that moves into it (a send) or out of it (a release). A frozen account names the mint's freeze authority, the issuer
 * to link. Off: nothing is read.
 */
  async function g10(steps: G10Step[], mint: string, tokenProgram: string, w: Wallet, programId: string, wrapper?: string): Promise<(G10Stop & { issuer?: string }) | null> {
    if (!deps.config.switches.token2022Out) return null;
    const mintKey = new PublicKey(mint);
    const program = new PublicKey(tokenProgram);
    const ataOf = (owner: string): string => getAssociatedTokenAddressSync(mintKey, deriveAuthorityPda(owner, programId), true, program).toBase58();
    const wantsWallet = w.kind === "solana" && steps.some((s) => s === "fund-move" || s === "move");
    const wantsEscrow = wrapper !== undefined && steps.some((s) => s === "send" || s === "release");
    const [rome, wallet, escrow] = await Promise.all([
      deps.solana.account(ataOf(w.owner)),
      wantsWallet ? deps.solana.account(tokenAccountOf((w as { pubkey: string }).pubkey, mint, tokenProgram)) : Promise.resolve(null),
      wantsEscrow ? deps.solana.account(ataOf(wrapper as string)) : Promise.resolve(null),
    ]);
    const ends = { rome: accountStateOf(rome), wallet: accountStateOf(wallet), escrow: accountStateOf(escrow) };
    const stop = steps.map((step) => g10Stop(step, ends)).find((x) => x !== null) ?? null;
    if (!stop) return null;
    if (stop.code !== "account_frozen") return stop;
    const issuer = parseMint(mint, await deps.solana.account(mint))?.freezeAuthority;
    return issuer ? { ...stop, issuer } : stop;
  }

  /** The 409 of a step that the account-state check stops: the plain line, and for a frozen account the issuer in the body. */
  const stopped = (stop: G10Stop & { issuer?: string }): ApiError => new ApiError(409, stop.code, stopWords(stop), { account: stop.where, ...(stop.issuer ? { issuer: stop.issuer } : {}) });

  /** The legacy row at an address (book mode), when the list does not carry it: the exit-only token. */
  const legacyAt = async (address: string): Promise<TokenEntry | null> => (deps.book ? deps.tokens.legacyByAddress(address) : null);

  /** Whether an error is a contract's "no such call" (a revert, or an empty answer); any other is an outage and is thrown. */
  const notThere = (e: unknown): boolean => e instanceof CallReverted || e instanceof AbiDecodingZeroDataError;

  /** The Solana mint a Rome token stands for: a wrapper's own, an adapter's wrapper's. Null for a token that is neither (the bridge's default ERC-20, the gas token) or an adapter with no wrapper yet. */
  async function splMintOf(asset: Hex): Promise<string | null> {
    const mintOf = async (wrapper: Hex): Promise<string | null> => {
      try {
        const mint32 = await read<Hex>(romeNetworkId, wrapper, wrapperAbi, "mint_id", []);
        return /^0x0{64}$/.test(mint32) ? null : programOf(mint32);
      } catch (e) {
        if (notThere(e)) return null;
        throw e;
      }
    };
    const own = await mintOf(asset);
    if (own) return own;
    let wrapper: Hex;
    try {
      wrapper = await read<Hex>(romeNetworkId, asset, workerAdapterAbi, "wrapper", []);
    } catch (e) {
      if (notThere(e)) return null;
      throw e;
    }
    return wrapper === zeroAddress ? null : mintOf(wrapper);
  }

  /** The token account a Rome address's tokens sit in for a mint (the associated account of its external-authority PDA, the SDK's derivation, as the check reads it), made when someone blocked it. */
  async function ensureAccount(mint: string, tokenProgram: string, owner: string, f: Facts): Promise<void> {
    if (!deps.ataRepair) return;
    const authority = deriveAuthorityPda(owner, f.programId);
    const address = getAssociatedTokenAddressSync(new PublicKey(mint), authority, true, new PublicKey(tokenProgram)).toBase58();
    await deps.ataRepair.ensure({ address, mint, owner: authority.toBase58(), programId: tokenProgram });
  }

  async function out(req: StepsRequest, w: Wallet, f: Facts, recipient: Hex): Promise<StepsResult> {
    // Book mode: the list is the only door; otherwise a wrapper made in the flow, which the live factory vouches for, is built too.
    const found = req.listed ?? (deps.book ? null : await factoryWrapper(req.token, f));
    if (!found) return { steps: null, unavailable: "That token is not on the list, so its steps are not built.", why: "unknown_token" };
    // USDC is out: Circle's own bridge carries it, and the factory may still hold a wrapper for its mint.
    if (USDC_MINTS.has(found.mint)) throw new ApiError(400, "usdc_not_supported", "USDC is carried by Circle's own bridge.");
    // A foreign token's amount is in the origin's units: a whole number of SPL units, or the adapter refuses it.
    const adapter = "adapter" in found ? (found.adapter as Hex | undefined) : undefined;
    const foreign = adapter ? { adapter, scale: scaleOf(found as TokenEntry), spl: splAmountOf(found as TokenEntry, req.amount) } : null;
    if (!foreign) assertAmountFits(req.amount, true);
    const { address: wrapper, mint, symbol } = found;
    const rome = await romeWhere();
    const mint32 = pubkeyToBytes32(mint);
    const wrapperAddr = wrapper as Hex;
    const solana = w.kind === "solana";
    const [tokenProgram, spl, bridgeAllowance, held] = await Promise.all([
      assertNoArmedHook(mint32),
      orZero(read<bigint>(romeNetworkId, HELPER_ADDRESS, helperAbi, "allowance_of", [w.owner, wrapper, mint32])),
      orZero(read<bigint>(romeNetworkId, wrapper, erc20Abi, "allowance", [w.owner, foreign?.adapter ?? f.romeBridge])),
      solana ? read<bigint>(romeNetworkId, wrapper, erc20Abi, "balanceOf", [w.owner]) : 0n,
    ]);
    // A send moves the tokens into the wrapper's escrow account, which anyone can block with lamports: it is made first when it is.
    await ensureAccount(mint, tokenProgram, wrapper, f);
    // The account-state check: the accounts at the ends of the fund move (a Solana wallet short in its Rome account) and of the send (the Rome account's tokens into the wrapper's escrow).
    // The send moves the Rome account's tokens into the wrapper's escrow, so the escrow is checked with it; a wallet short of the amount funds its Rome account first.
    const stop = await g10([...(solana && held < req.amount / (foreign?.scale ?? 1n) ? (["fund-move"] as const) : []), "send"], mint, tokenProgram, w, f.programId, wrapper);
    if (stop) return { steps: null, unavailable: stopWords(stop), why: "stopped", stop };
    return {
      steps: outSteps({
        rome, wrapper: wrapperAddr, mint, symbol, bridge: f.romeBridge, destinationNetwork: req.destination.networkId, recipient, amount: req.amount, owner: w.owner,
        solana: w.kind === "solana" ? { wallet: w.pubkey, programId: f.programId, chainId: deps.config.romeChainId, held, tokenProgram } : null,
        splAllowance: spl, bridgeAllowance, ...(foreign && { adapter: foreign.adapter, scale: foreign.scale }), fee: solana ? feeOf(f) : null,
      }),
    };
  }

  /** the deployment config's part of each chain with the registry's record under it (api/chainrecords.ts). */
  const mergedChains = (f: Facts): MergedChain[] => mergeChains(deps.config.chains, f.chainRecords ?? [], romeNetworkId);
  /** The bridge of a source chain: the one the deployment config names, else the registry record's, else (for Ethereum) the AggLayer record's. */
  const bridgeOf = (source: ChainView, f: Facts): Hex | null => (mergedChains(f).find((c) => c.networkId === source.networkId)?.bridge as Hex | null | undefined) ?? (source.networkId === 0 ? f.ethereumBridge : null);

  /** An inbound token as Rome knows it, mapped to the token on the source chain and to where it was born. */
  async function resolveInbound(token: Hex, source: ChainView): Promise<{ token: Hex; originNetwork: number; originToken: string }> {
    const f = await facts();
    // A token born elsewhere and set up as SPL is listed by its wrapper, and the list says where it was born.
    const listed = foreignFactory ? (await deps.tokens.byAddress(token)).token ?? (await legacyAt(token)) : null;
    // Rome's bridge knows where a token it wrapped was born; a token it did not wrap was born on Rome.
    // A listed entry's origin is taken as given: ETH set up as SPL was born on Ethereum with the zero address, which is the coin there.
    const [net, orig] = listed?.originNetwork !== undefined ? ([listed.originNetwork, listed.originToken as Hex] as const) : await read<readonly [number, Hex]>(romeNetworkId, f.romeBridge, bridgeAbi, "wrappedTokenToTokenInfo", [token]);
    const born = listed?.originNetwork === undefined && orig === zeroAddress ? { network: romeNetworkId, token } : { network: Number(net), token: orig.toLowerCase() as Hex };
    // The source chain's own coin (its bridge's gas token, say OKB on X Layer) is the zero address there and goes as value; ETH on a chain whose coin is not ETH is the bridge's WETH token.
    // A chain whose bridge we do not know has no coin to read: its steps say so (`into`), and the quote is what it was.
    const coin = await coins.coinOf(source.networkId).catch((e: unknown) => (e instanceof ApiError && e.code === "chain_not_set_up" ? null : Promise.reject(e)));
    if (coin && isCoinOrigin(coin, born)) return { token: zeroAddress, originNetwork: born.network, originToken: born.token };
    if (coin && born.network === 0 && born.token === zeroAddress) {
      if (!coin.weth) throw new ApiError(400, "token_not_supported", `ETH is not on ${source.name}.`, { reason: "eth_not_on_chain", chain: source.name });
      return { token: coin.weth, originNetwork: 0, originToken: zeroAddress };
    }
    // Born on the source chain: the source token is the origin itself.
    if (born.network === source.networkId) return { token: born.token, originNetwork: born.network, originToken: born.token };
    // Born elsewhere: the source chain holds the bridge's wrapped copy.
    // Without a bridge or a node for the chain the answer is our setup, not the token and not an outage.
    const bridge = bridgeOf(source, f);
    if (!bridge || !deps.config.chains.find((c) => c.networkId === source.networkId)?.rpcUrl) throw new ApiError(400, "chain_not_set_up", `${source.name} is not set up for that token yet.`, { chain: source.name });
    const wrapped = await read<Hex>(source.networkId, bridge, bridgeAbi, "getTokenWrappedAddress", [born.network, born.token]).catch((e: unknown) => (e instanceof CallReverted ? zeroAddress : Promise.reject(e)));
    if (wrapped === zeroAddress) throw new ApiError(400, "token_not_supported", `This token has not been bridged between Rome and ${source.name} yet.`, { reason: "unmapped", chain: source.name, rome: deps.config.chains.find((c) => c.networkId === romeNetworkId)?.name });
    return { token: wrapped.toLowerCase() as Hex, originNetwork: born.network, originToken: born.token };
  }

  /** The account-state check for the claim of a token born on Solana (its origin is the Rome chain: the wrapper is the origin token): the escrow it is released from and the recipient's Rome account it goes into. None with the switch off or for any other token. */
  async function releaseStop(req: Pick<StepsRequest, "originNetwork" | "originToken">, recipient: Hex, f: Facts): Promise<(G10Stop & { issuer?: string }) | null> {
    if (!deps.config.switches.token2022Out || req.originNetwork !== romeNetworkId) return null;
    const { token } = await deps.tokens.byAddress(req.originToken, { catchUp: false });
    if (!token || token.adapter) return null;
    const { tokenProgram } = await mintInfo(pubkeyToBytes32(token.mint));
    return g10(["release"], token.mint, tokenProgram, { kind: "evm", owner: recipient }, f.programId, token.address);
  }

  async function into(req: StepsRequest, w: Wallet, f: Facts, recipient: Hex): Promise<StepsResult> {
    const cfg = deps.config.chains.find((c) => c.networkId === req.source.networkId);
    const bridge = bridgeOf(req.source, f);
    if (!bridge) return { steps: null, unavailable: `${req.source.name}'s bridge is not known to us yet.`, why: "bridge_unknown" };
    const coin = req.token === zeroAddress;
    const own = await coins.coinOf(req.source.networkId);
    if (!coin && !cfg?.rpcUrl) return { steps: null, unavailable: `${req.source.name} has no node we can ask, so we cannot check what is already allowed.`, why: "no_node" };
    // The account-state check: a Solana-born token coming home is released from the wrapper's escrow into the recipient's Rome account by its claim. A frozen escrow or account would fail that claim after the tokens were burned on the source chain, so it stops here.
    const stop = await releaseStop(req, recipient, f);
    if (stop) return { steps: null, unavailable: stopWords(stop), why: "stopped", stop };
    // A token born on another network is on this chain as the bridge's own wrapped token, which the bridge burns: no approval, and no allowance to read.
    // The token is that wrapped token only if the source bridge says so (getTokenWrappedAddress).
    // ETH on a chain whose coin is not ETH is the bridge's WETH token, which it burns too.
    let burns = own.weth !== null && req.token === own.weth;
    if (!coin && !burns && req.originNetwork !== req.source.networkId) {
      const wrapped = await read<Hex>(req.source.networkId, bridge, bridgeAbi, "getTokenWrappedAddress", [req.originNetwork, req.originToken]).catch((e: unknown) => (e instanceof CallReverted ? zeroAddress : Promise.reject(e)));
      burns = wrapped.toLowerCase() === req.token;
    }
    const allowance = coin || burns ? 0n : await orZero(read<bigint>(req.source.networkId, req.token, erc20Abi, "allowance", [w.owner, bridge]));
    // The coin's own symbol; ETH sent as the chain's WETH token is still ETH to the person.
    // A token Rome has set up from another chain is named by the origin's own strings here: this is the origin's side.
    const isWeth = own.weth !== null && req.token === own.weth;
    const setUp = coin || isWeth ? null : await deps.tokens.byOrigin(req.originNetwork, req.originToken).catch(() => null);
    const symbol = coin ? own.symbol : isWeth ? "ETH" : setUp ? calledOn(setUp, "origin").symbol : null;
    return { steps: inSteps({ source: { networkId: req.source.networkId, name: req.source.name }, bridge, romeNetworkId, token: req.token, symbol, amount: req.amount, sender: w.owner, recipient, allowance, burns }) };
  }

  /** The steps' chain reads are tried twice. A failure after that is a 503 (UpstreamError, never cached) for the page to show with a Try again, never a quote that says steps are "not ready" and is kept for 30 s. A revert is not tried again (it would revert the same way); it is a 503 too. The errors we word (api/reverts.ts) are answered where the page shows the API's line (the Add a token path), never in a quote's steps. */
  const soft = async (job: () => Promise<StepsResult>): Promise<StepsResult> => {
    for (let n = 1; ; n++) {
      try {
        return await job();
      } catch (e) {
        // An ApiError is an answer already worded (a refusal, a repair that failed or is busy): it is never tried again, and it goes out as it is.
        if (e instanceof ApiError) throw e;
        if (n >= 2 || e instanceof CallReverted) throw new UpstreamError(e);
        await new Promise((resolve) => setTimeout(resolve, deps.retryMs ?? READ_RETRY_MS));
      }
    }
  };

  /** The factory's wrapper for a mint (token_by_mint), read live; null when none. */
  async function wrapperOf(mint32: Hex): Promise<Hex | null> {
    const f = await facts();
    const found = await read<Hex>(romeNetworkId, f.factory, factoryAbi, "token_by_mint", [mint32]);
    return found === zeroAddress ? null : (found.toLowerCase() as Hex);
  }
  /** A given factory's wrapper for a mint (token_by_mint), read live on that factory; null when none. The answer is that factory's, whatever the route facts name by the time it comes. */
  async function wrapperAt(mint32: Hex, factory: Hex): Promise<Hex | null> {
    const found = await read<Hex>(romeNetworkId, factory, factoryAbi, "token_by_mint", [mint32]);
    return found === zeroAddress ? null : (found.toLowerCase() as Hex);
  }
  /** The wrapper factory's wrapper kind of a mint (0 none, 1 cached, 2 Token-2022 hooked), read live from the live factory. */
  async function wrapperKind(mint32: Hex): Promise<number> {
    return Number(await read<number>(romeNetworkId, (await facts()).factory, factoryAbi, "wrapper_kind_by_mint", [mint32]));
  }
  /** The wrapper factory's verdict on a mint: `preview` by eth_call on the live factory, the same path `read-mint` uses for MintReader. Its own errors are answers; any other revert, and no answer, are thrown (a 503, never a verdict). */
  async function preview(mint32: Hex): Promise<PreviewVerdict> {
    const f = await facts();
    try {
      const [name, symbol] = await read<readonly [string, string]>(romeNetworkId, f.factory, e1Abi, "preview", [mint32]);
      return { ok: true, name, symbol };
    } catch (e) {
      if (e instanceof CallReverted) {
        const error = e1ErrorOf(e);
        if (error === "AlreadyRegistered") return { registered: true };
        if (error !== undefined && error in E1_REFUSALS) return { ok: false, reason: E1_REFUSALS[error as keyof typeof E1_REFUSALS] };
        // The wrapper factory's Metaplex read failed (MetaplexUnreadable): not a verdict on the mint, so the page is told to try again (a 409 with its own code, never kept, never a 503).
        const answer = revertAnswer(e);
        if (answer) throw answer;
      }
      throw e;
    }
  }

  const mints = createMintFacts({
    solana: deps.solana, wrapperOf: (mint32) => wrapperOf(mint32), preview, tokens:
      deps.tokens, cache: deps.cache, romeChainId: deps.config.romeChainId, ...(deps.book && { book: deps.book }),
    ...(deps.config.switches.token2022Out && { cards: true }), ...(deps.book && deps.wormholeOrigins && { wormhole: deps.wormholeOrigins }),
  });

  /** What a wrapper says about itself: the mint it wraps, its name and symbol, and its decimals. A contract that is not a wrapper answers null. */
  async function wrapperInfo(wrapper: Hex): Promise<{ mint: string; name: string; symbol: string; decimals: number } | null> {
    try {
      const [mint32, name, symbol, decimals] = await Promise.all([
        read<Hex>(romeNetworkId, wrapper, wrapperAbi, "mint_id", []), read<string>(romeNetworkId, wrapper, wrapperAbi, "name", []),
        read<string>(romeNetworkId, wrapper, wrapperAbi, "symbol", []), read<number>(romeNetworkId, wrapper, wrapperAbi, "decimals", []),
      ]);
      return { mint: programOf(mint32), name, symbol, decimals };
    } catch (e) {
      if (e instanceof CallReverted || e instanceof BaseError) return null;
      throw e;
    }
  }

  async function wrapperCreate(mint: string, w: Wallet): Promise<{ steps: Step[]; wrapper?: string }> {
    const f = await facts();
    // The wrapper factory decides: the mint's facts carry its verdict (`preview`), taken from nothing else.
    const m = await mints.get(mint);
    const input = async (over: { skipAdd?: boolean } = {}) => ({ rome: await romeWhere(), factory: f.factory, mint, fromSolana: w.kind === "solana", symbol: m.symbol, ...(deps.book && { book: await deps.book.address() }), ...over });
    if (m.status === "listed") return { steps: [], wrapper: m.wrapper as string };
    if (m.status === "added") {
      // Book mode: the wrapper factory holds the wrapper; the book may not record it yet, and recording is the one step left. A token already recorded needs none.
      if (deps.book && !(await viaUpstream(deps.book.recorded(mint, m.wrapper as string)))) return { steps: wrapperCreateSteps(await input({ skipAdd: true })), wrapper: m.wrapper as string };
      return { steps: [], wrapper: m.wrapper as string };
    }
    if (m.status === "refused") {
      if (m.reason === "not_a_mint") throw new ApiError(400, "bad_mint", "That mint was not found on Solana.");
      if (m.reason === "usdc") throw new ApiError(400, "usdc_not_supported", "USDC is carried by Circle's own bridge.");
      if (m.reason === "not_verified") throw new ApiError(403, "listing_closed", "Adding is not open to this token yet.");
      if (m.reason !== null && Object.values(E1_REFUSALS).includes(m.reason as never)) throw new ApiError(400, m.reason, REFUSAL_DETAILS[m.reason] ?? m.reason, { reason: m.reason });
      const reason = m.reason === "armed_hook" || (m.reason !== null && m.reason in REFUSAL_DETAILS) ? m.reason : "non_transferable";
      throw new ApiError(400, "token_not_supported", REFUSAL_DETAILS[reason] ?? reason, { reason });
    }
    return { steps: wrapperCreateSteps(await input()) };
  }

  /** What a wallet's Rome address holds of the bridge's default ERC-20 for a foreign token (claimed before the token was set up), and which contract that is. */
  async function legacyHolding(token: TokenEntry, owner: Hex): Promise<{ legacy: Hex; held: bigint }> {
    const f = await facts();
    const legacy = (await read<Hex>(romeNetworkId, f.romeBridge, bridgeAbi, "computeTokenProxyAddress", [token.originNetwork, token.originToken])).toLowerCase() as Hex;
    // The default ERC-20 may never have been deployed: an address with no code answers nothing, which is zero held.
    const held = await read<bigint>(romeNetworkId, legacy, erc20Abi, "balanceOf", [owner]).catch((e: unknown) => (e instanceof CallReverted || e instanceof AbiDecodingZeroDataError ? 0n : Promise.reject(e)));
    return { legacy, held };
  }

  /** The legacy ERC-20 balance that migrates in whole SPL units; what is below one unit cannot become SPL and stays. */
  const migratable = (token: TokenEntry, held: bigint): bigint => held - (held % scaleOf(token));

  /** What the account holds when it holds less than the move needs: nothing is said plainly, and a part is said in the token's own units. */
  function notEnough(held: bigint, decimals: number | undefined, symbol: string): ApiError {
    if (held === 0n) return new AccountEmpty("There is nothing in your account to move.", { sym: symbol });
    return new ApiError(409, "not_in_account", `Only ${decimals === undefined ? held : `${formatUnits(held, decimals)} ${symbol}`} is in your account to move.`, { sym: symbol, held: held.toString(), ...(decimals === undefined ? {} : { decimals }) });
  }

  /** The token account a migrate mints into (the holder's Rome account for the token's mint), made when someone blocked it (AGGLAYER_ATA_REPAIR). */
  async function migrateAccount(token: Pick<TokenEntry, "mint">, owner: string): Promise<void> {
    if (!deps.ataRepair) return;
    const { tokenProgram } = await mintInfo(pubkeyToBytes32(token.mint));
    await ensureAccount(token.mint, tokenProgram, owner, await facts());
  }

  async function moveToWallet(token: { address: string; mint: string; symbol: string } & Partial<TokenEntry>, amount: bigint, w: Wallet & { kind: "solana" }): Promise<{ steps: Step[] }> {
    let move = amount;
    let first: Step[] = [];
    const entry = token.adapter ? (token as TokenEntry) : null;
    if (entry) {
      // A foreign token: the amount is in the origin's units and a claim minted whole SPL units, so the move is the whole units below it. SPL missing from the wrapper
      // is made from the legacy ERC-20 first, in the same signed flow.
      const scale = scaleOf(entry);
      move = amount / scale;
      if (move === 0n) throw new ApiError(400, "bad_amount", "That amount is too small to move.", { reason: "too_small", sym: entry.symbol, min: scale.toString(), decimals: entry.decimals });
      assertAmountFits(move, true);
      const [spl, old] = await Promise.all([read<bigint>(romeNetworkId, token.address, erc20Abi, "balanceOf", [w.owner]), legacyHolding(entry, w.owner)]);
      const short = move > spl ? (move - spl) * scale : 0n;
      if (short > migratable(entry, old.held)) throw notEnough(spl * scale + migratable(entry, old.held), entry.decimals, token.symbol);
      // The migrate mints the missing SPL into the wallet's Rome account through the adapter: a blocked account would revert it, so it is made first when it is.
      if (short > 0n) await migrateAccount(entry, w.owner);
      if (short > 0n) first = [migrateStep({ rome: await romeWhere(), bridge: (await facts()).romeBridge, legacy: old.legacy, amount: short, symbol: token.symbol, solana: true, skipWhen: { wrapper: token.address as Hex, owner: w.owner, atLeast: move } })];
    } else {
      const held = await read<bigint>(romeNetworkId, token.address, erc20Abi, "balanceOf", [w.owner]);
      if (held < amount) throw notEnough(held, token.decimals, token.symbol);
    }
    // The wallet's token account lives under the mint's own token program (classic SPL or Token-2022).
    const { tokenProgram } = await mintInfo(pubkeyToBytes32(token.mint));
    // The account-state check: both ends of the move, the Rome account out of which it moves and the wallet's own account.
    const stop = await g10(["move"], token.mint, tokenProgram, w, (await facts()).programId);
    if (stop) throw stopped(stop);
    const accountExists = await reads.solanaAccountExists(tokenAccountOf(w.pubkey, token.mint, tokenProgram));
    return { steps: [...first, ...moveToWalletSteps({ rome: await romeWhere(), mint: token.mint, symbol: token.symbol, amount: move, wallet: w.pubkey, accountExists, tokenProgram })] };
  }

  /**
 * Receive: the steps of a Solana wallet that claims its own deposit on Rome and takes the tokens to its wallet. `claim` is the claim's calldata; `amount` is
 * the deposit's, in the token's origin units. The token is the one the list carries, found by where it was born; a token Rome has not set up is not received (409).
 */
  async function receive(req: { originNetwork: number; originToken: string; claim: Hex; amount: bigint; solanaWallet: string }): Promise<ReceivePlanSteps> {
    const w = pickWallet({ solanaWallet: req.solanaWallet }) as Wallet & { kind: "solana" };
    const f = await facts();
    let token: { address: string; mint: string; symbol: string } & Partial<TokenEntry> | null;
    if (req.originNetwork === romeNetworkId) {
      // Born on Rome: its own address, from the list or, if it was just made in the flow, the live factory's wrapper.
      const address = req.originToken.toLowerCase() as Hex;
      token = (await deps.tokens.byAddress(address)).token ?? (deps.book ? null : await factoryWrapper(address, f));
    } else {
      token = await deps.tokens.byOrigin(req.originNetwork, req.originToken);
    }
    if (!token) throw new ApiError(409, "token_not_set_up", "This token is not set up here yet, so it cannot be claimed yet. It waits safely in the bridge.");
    // A foreign token's amount is in the origin's units and the adapter's mint rounds to whole SPL units: the move is the whole units below it.
    let move = req.amount;
    if (token.adapter) {
      move = req.amount / scaleOf(token as TokenEntry);
      if (move === 0n) throw new ApiError(400, "bad_amount", "This amount is too small to arrive on Solana.", { reason: "too_small", chain: "Solana", sym: token.symbol, min: scaleOf(token as TokenEntry).toString(), decimals: token.decimals });
    }
    assertAmountFits(move, true);
    const tokenProgram = await assertNoArmedHook(pubkeyToBytes32(token.mint));
    // The account-state check: the claim releases the tokens from the wrapper's escrow into the wallet's Rome account, and the move takes them from there to the wallet: every end, before the two are put in one transaction.
    const stop = await g10(["release", "move"], token.mint, tokenProgram, w, f.programId, token.address);
    if (stop) throw stopped(stop);
    const accountExists = await reads.solanaAccountExists(tokenAccountOf(w.pubkey, token.mint, tokenProgram));
    return receiveSteps({ rome: await romeWhere(), bridge: f.romeBridge, claim: req.claim, mint: token.mint, symbol: token.symbol, amount: move, wallet: w.pubkey, tokenProgram, accountExists, programId: f.programId, chainId: deps.config.romeChainId, chainAccount: deps.config.receiveChainAccount as string, fee: feeOf(f) });
  }

  /** "Update", for an EVM wallet: the default ERC-20 it holds of a token set up since becomes the SPL token, by itself. Nothing held, nothing to sign. */
  async function update(token: TokenEntry, w: Wallet): Promise<{ steps: Step[] }> {
    const old = await legacyHolding(token, w.owner);
    const amount = migratable(token, old.held);
    if (amount > 0n) await migrateAccount(token, w.owner);
    return { steps: amount === 0n ? [] : [migrateStep({ rome: await romeWhere(), bridge: (await facts()).romeBridge, legacy: old.legacy, amount, symbol: token.symbol, solana: false })] };
  }

  /** A chain's bridge contract. Null when unknown. */
  async function bridgeAddress(networkId: number): Promise<Hex | null> {
    const configured = deps.config.chains.find((c) => c.networkId === networkId)?.bridge as Hex | null | undefined;
    if (configured) return configured;
    const f = (await deps.cache.copy(factsKey, noFacts)).value;
    if (networkId === romeNetworkId) return f.romeBridge;
    return (mergedChains(f).find((c) => c.networkId === networkId)?.bridge as Hex | null | undefined) ?? (networkId === 0 ? f.ethereumBridge : null);
  }
  const coins = createCoinService({ chains: deps.chains, bridgeAddress, read });

  return {
    rpcFor,
    /** The node reader the routes use (eth_call, logs, storage): the refusal events and a pasted token's proxy slot are read through it. */
    reads,
    /** The balances read (api/balances.ts) asks the chains the same way a route does: one typed contract read, the mint's token program, Rome's bridge. */
    read,
    /** The Rome chain's gas price and the estimate of a call on it, for the live quote of a setup step's cost (api/setupsteps.ts). Absent when the reads (a test's) give neither. */
    ...(reads.gasPrice && reads.estimateGas && { gas: { price: reads.gasPrice.bind(reads), estimate: reads.estimateGas.bind(reads) } }),
    mintInfo,
    /** A pasted mint's facts (api/addtoken.ts serves them), the factory's wrapper for a mint and what a wrapper says about itself. */
    mints,
    wrapperOf: (mint: string): Promise<Hex | null> => wrapperOf(pubkeyToBytes32(mint)),
    /** The live factory, and a given factory's wrapper for a mint (api/tokens.ts keeps an added row only when the live factory names its wrapper, each answer under the factory it came from). */
    liveFactory: async (): Promise<Hex> => (await facts()).factory,
    wrapperAt: (mint: string, factory: string): Promise<Hex | null> => wrapperAt(pubkeyToBytes32(mint), factory as Hex),
    /** The wrapper factory's wrapper kind of a mint (api/tokens.ts keeps only the cached kind with the claim guards on). */
    wrapperKind: (mint: string): Promise<number> => wrapperKind(pubkeyToBytes32(mint)),
    wrapperInfo,
    romeBridge: async (): Promise<Hex> => (await facts()).romeBridge,
    /** A chain's bridge contract: the one the deployment config names, else the registry's (Rome's and Ethereum's from the AggLayer record, another chain's from its chain record). Null when unknown. */
    bridgeAddress,
    /** Each chain's own coin and WETH token, read from its bridge once (api/coins.ts). */
    coins,

    /** Foreign tokens as SPL: the tokens our factory has set up that the bridge maps to its adapters, with the wrapper's name and symbol (what Rome and Solana show), the origin's own name and symbol (what the origin's chain shows) and the origin's decimals. Only with a factory set. */
    foreignTokens: foreignFactory ? async (opts?: { incremental?: boolean; previous?: readonly TokenEntry[] }): Promise<TokenEntry[]> => loadForeignTokens({ read, reads, romeNetworkId, bridge: (await facts()).romeBridge, factory: foreignFactory, fromBlock: deps.config.foreignSpl.fromBlock ?? 0, scan: foreignScan, facts: adapterFacts, kept: keptEntries, incremental: opts?.incremental, previous: opts?.previous, log: deps.warn, retryMs: deps.retryMs }) : undefined,

    /** Book mode: the same read for an earlier factory version (the registry's legacySplAdapterFactories), from its own deploy block with its own saved position. Only with a factory set. */
    foreignTokensOf: foreignFactory ? async (f: { factory: Hex; fromBlock: number }, opts?: { incremental?: boolean; previous?: readonly TokenEntry[] }): Promise<TokenEntry[]> => loadForeignTokens({ read, reads, romeNetworkId, bridge: (await facts()).romeBridge, factory: f.factory, fromBlock: f.fromBlock, scan: scanOf(f.factory), facts: adapterFacts, kept: keptEntries, incremental: opts?.incremental, previous: opts?.previous, log: deps.warn, retryMs: deps.retryMs }) : undefined,

    /** Who began each setup of the factory, from its Begun events. Only with a factory set. */
    begun: foreignFactory ? createBegun({ cache: deps.cache, key: `begun-scan:${deps.config.romeChainId}:${foreignFactory}`, reads, romeNetworkId, factory: foreignFactory, fromBlock: deps.config.foreignSpl.fromBlock ?? 0, owner: () => read<Hex>(romeNetworkId, foreignFactory, splFactoryAbi, "owner", []) }) : undefined,

    /** The same reader for an earlier factory version (the registry's legacySplAdapterFactories), from its own deploy block with its own saved position. Only with a factory set. */
    begunOf: foreignFactory ? (f: { factory: Hex; fromBlock: number }) => createBegun({ cache: deps.cache, key: `begun-scan:${deps.config.romeChainId}:${f.factory}`, reads, romeNetworkId, factory: f.factory, fromBlock: f.fromBlock, owner: () => read<Hex>(romeNetworkId, f.factory, splFactoryAbi, "owner", []) }) : undefined,

    /** Whether a request's catch-up may run (see `catchUpReady`): a saved scan position, and a gap of one batch of windows at most. Only with a factory set. */
    foreignCatchUpReady: foreignFactory ? (): Promise<boolean> => catchUpReady({ reads, romeNetworkId, scan: foreignScan }) : undefined,

    /** The account-state check for the plain claim of a Solana-born token coming home (api/claim.ts asks it before the claim step is built). Null with the switch off, for any other token and when nothing stops it. */
    async releaseStop(origin: { originNetwork: number; originToken: string }, recipient: Hex): Promise<(G10Stop & { issuer?: string }) | null> {
      return releaseStop(origin, recipient, await facts());
    },

    /** Whether the bridge maps an origin token to an SplAdapter (it answers `wrapper`): the one kind of token whose mint the book's route guards. The default ERC-20, the gas token and a token with no copy yet are not. */
    async mapsToAdapter(originNetwork: number, originToken: string): Promise<boolean> {
      const f = await facts();
      const asset = await romeTokenOfOrigin(read, romeNetworkId, f.romeBridge, originNetwork, originToken);
      if (asset === zeroAddress) return false;
      try {
        await read<Hex>(romeNetworkId, asset, workerAdapterAbi, "wrapper", []);
        return true;
      } catch (e) {
        if (notThere(e)) return false;
        throw e;
      }
    },

    /**
 * AGGLAYER_ATA_REPAIR: before a claim to a Rome recipient is offered, the token account its tokens will land in is made if someone blocked it. The mint is read from the Rome token the bridge maps the origin to
 * (a wrapper's own mint, or an adapter's wrapper's), so a legacy or blocked-but-listed row is checked like any other; a Rome token that is not an SPL wrapper or adapter has no account to check. Nothing with the switch off.
 */
    async ensureClaimAccount(origin: { originNetwork: number; originToken: string }, recipient: Hex): Promise<void> {
      if (!deps.ataRepair) return;
      const f = await facts();
      const romeAsset = await romeTokenOfOrigin(read, romeNetworkId, f.romeBridge, origin.originNetwork, origin.originToken);
      if (romeAsset === zeroAddress) return;
      const mint = await splMintOf(romeAsset);
      if (!mint) return;
      const { tokenProgram } = await mintInfo(pubkeyToBytes32(mint));
      await ensureAccount(mint, tokenProgram, recipient, f);
    },

    /** The flat bridge fee, as a quote shows it. Null while it is off; rejects when it is on and the facts are not loaded yet. */
    async fee(): Promise<StepFee | null> {
      return deps.config.fee.lamports === "0" ? null : feeOf(await facts());
    },

    /** Receive's steps, cached 30 s like the other routes (keyed by the wallet, the token, the amount and the claim itself). */
    receive(req: { originNetwork: number; originToken: string; claim: Hex; amount: bigint; solanaWallet: string }): Promise<ReceivePlanSteps> {
      const key = `route:receive:${deps.config.romeChainId}:${req.solanaWallet}:${req.originNetwork}:${req.originToken.toLowerCase()}:${req.amount}:${keccak256(req.claim)}`;
      return viaUpstream(deps.cache.getOrLoad(key, STEPS_TTL_SECONDS, () => receive(req))) as Promise<ReceivePlanSteps>;
    },

    /** Reloads the route facts (bridge, factory, program id, the registry's node URLs) from the registry into Redis. Called by the background refresh, never by a request. */
    async refresh(): Promise<void> {
      await deps.cache.refresh(factsKey, loadFacts);
    },

    /**
 * Inbound: the page names the token as Rome lists it. Answers the token on the source chain and its origin; unmapped is `token_not_supported`. The zero address is the quote's name for ETH:
 * the source chain's coin where that is ETH, else the chain's WETH token. A listed token whose origin is the chain's own coin (OKB on X Layer) is the coin: the zero address, sent as value.
 */
    async resolveInbound(token: Hex, source: ChainView): Promise<{ token: Hex; originNetwork: number; originToken: string }> {
      if (token === zeroAddress) {
        const coin = await viaUpstream(coins.coinOf(source.networkId));
        if (coin.isEth) return { token, originNetwork: 0, originToken: zeroAddress };
        if (coin.weth) return { token: coin.weth, originNetwork: 0, originToken: zeroAddress };
        throw new ApiError(400, "token_not_supported", `ETH is not on ${source.name}.`, { reason: "eth_not_on_chain", chain: source.name });
      }
      // The mapping rarely changes: kept five minutes, with the last good copy for a day, so a short outage of Rome or the source node does not stop the quote. Only mapped tokens are stored.
      return (await viaUpstream(deps.cache.getOrLoadStale(`resolve-in:${deps.config.romeChainId}:${source.networkId}:${token}`, RESOLVE_TTL_SECONDS, () => resolveInbound(token, source), RESOLVE_LAST_GOOD_SECONDS))).value;
    },

    /** The steps of a quote: out of Rome or in to Rome. Needs a wallet to read; without one there are none. */
    async steps(req: StepsRequest): Promise<StepsResult> {
      const w = pickWallet(req);
      if (!w) return { steps: null };
      if (req.direction === "in" && w.kind !== "evm") throw new ApiError(400, "bad_wallet", "Sending from another chain needs an EVM wallet on that chain.");
      // Validate before the key is made, so only checked text reaches Redis. A recipient still being typed costs the steps, not the quote.
      let recipient: Hex | null = null;
      if (req.recipient) {
        if (ADDRESS.test(req.recipient)) recipient = req.recipient.toLowerCase() as Hex;
        else if (req.direction === "in" && isSolanaAddress(req.recipient)) recipient = syntheticAddress(req.recipient).toLowerCase() as Hex;
        else throw new ApiError(400, "bad_recipient", req.direction === "out" ? "recipient must be a 0x address on the destination chain." : "recipient must be a 0x address on Rome or a Solana address.");
      }
      if (recipient === zeroAddress) throw new ApiError(400, "bad_recipient", "recipient must not be the zero address: nothing sent there reaches anyone.");
      if (!recipient) return { steps: null, unavailable: "Add the recipient to see the steps.", why: "no_recipient" };
      const key = `steps:${req.direction}:${req.source.networkId}:${req.destination.networkId}:${req.token}:${req.originNetwork}:${req.originToken}:${req.amount}:${w.kind}:${w.owner}:${recipient}`;
      return (await deps.cache.getOrLoad(key, STEPS_TTL_SECONDS, () => soft(async () => (req.direction === "out" ? out(req, w, await facts(), recipient) : into(req, w, await facts(), recipient))))) as StepsResult;
    },

    /** The two single-purpose routes. Wrapper create is part of sending out, so the outbound switch gates it. */
    async route(kind: string, q: Record<string, string | undefined>, ip?: string): Promise<{ kind: RouteKind; steps: Step[]; wrapper?: string }> {
      /** The cached route, counted per client only when it misses (each miss reads the chains). `ip` unset: not counted (a caller inside the service). */
      const cached = (key: string, load: () => Promise<object>) =>
        viaUpstream(deps.cache.getOrLoad(key, STEPS_TTL_SECONDS, async () => {
          if (ip !== undefined && !routeLimit(clientKey(ip))) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
          return load();
        }));
      if (kind !== "wrapper-create" && kind !== "move-to-wallet" && !(kind === "update" && foreignFactory)) {
        throw new ApiError(400, "bad_kind", foreignFactory ? "kind must be wrapper-create, move-to-wallet or update." : "kind must be wrapper-create or move-to-wallet.");
      }
      if (kind === "wrapper-create" && !deps.config.switches.outbound) throw new ApiError(403, "outbound_disabled", "Sending out is switched off.");
      const w = pickWallet(q);
      if (!w) throw new ApiError(400, "bad_wallet", "Give account or solanaWallet.");
      // Each kind checks only what it reads, then builds its key from the checked values, so only checked text reaches Redis.
      if (kind === "wrapper-create") {
        const mint = q["mint"] ?? "";
        if (!isSolanaAddress(mint)) throw new ApiError(400, "invalid_mint", "That is not a Solana mint address.");
        if (USDC_MINTS.has(mint)) throw new ApiError(400, "usdc_not_supported", "USDC is carried by Circle's own bridge.");
        // A request names no name and no symbol: the wrapper factory takes both from the mint.
        const key = `route:wrapper-create:${w.kind}:${w.owner}:${mint}`;
        return { kind, ...(await cached(key, () => wrapperCreate(mint, w))) } as { kind: RouteKind; steps: Step[]; wrapper?: string };
      }
      if (kind === "update") {
        if (w.kind !== "evm") throw new ApiError(400, "bad_wallet", "Updating is for an EVM wallet: give account.");
        const given = (q["token"] ?? "").toLowerCase();
        if (!ADDRESS.test(given)) throw new ApiError(400, "unknown_token", "That token is not on the list.");
        // A legacy row (book mode) migrates too: the default ERC-20 it holds becomes the token it can then exit with.
        const token = (await deps.tokens.byAddress(given)).token ?? (await legacyAt(given));
        if (!token?.adapter) throw new ApiError(400, "unknown_token", "That token is not on the list.");
        return { kind, ...(await cached(`route:update:${w.owner}:${token.address}`, () => update(token, w))) } as { kind: RouteKind; steps: Step[]; wrapper?: string };
      }
      if (w.kind !== "solana") throw new ApiError(400, "bad_wallet", "Moving to a wallet is for a Solana wallet: give solanaWallet.");
      const given = q["token"] ?? "";
      // A foreign token's amount is in the origin's units (18 decimals is common): up to 78 digits, and moveToWallet holds the amount that must fit a token account (in SPL units).
      const foreign = Boolean(foreignFactory) && ADDRESS.test(given) && Boolean(((await deps.tokens.byAddress(given)).token ?? (await legacyAt(given)))?.adapter);
      if (!new RegExp(`^\\d{1,${foreign ? 78 : 20}}$`).test(q["amount"] ?? "") || /^0+$/.test(q["amount"] ?? "")) throw new ApiError(400, "bad_amount", "amount must be a whole number of base units above zero.", { reason: "zero" });
      const amount = BigInt(q["amount"] as string);
      if (!foreign) assertAmountFits(amount, true);
      if (!ADDRESS.test(given)) throw new ApiError(400, "unknown_token", "That token is not on the list.");
      const address = given.toLowerCase() as Hex;
      // The list's entry, else a wrapper the live factory made (one just made in the flow); anything else is not a token we move.
      // Book mode adds one form: a legacy row, which moves to the wallet like any token (the exit).
      const listed = (await deps.tokens.byAddress(address)).token ?? (await legacyAt(address));
      // Book mode: the list is the only door; a wrapper not on it is not carried.
      const target = listed ?? (deps.book ? null : await viaUpstream(facts().then((f) => factoryWrapper(address, f))));
      if (!target && deps.book) throw new ApiError(409, "token_not_carried", "This token is not carried here.", { chain: "Solana" });
      if (!target) throw new ApiError(400, "unknown_token", "That token is not on the list.");
      const key = `route:move-to-wallet:${w.kind}:${w.owner}:${address}:${amount}`;
      return { kind, ...(await cached(key, () => moveToWallet(target, amount, w))) } as { kind: RouteKind; steps: Step[]; wrapper?: string };
    },
  };
}

export type RouteService = ReturnType<typeof createRouteService>;
