// Foreign tokens as SPL (shape A, switch AGGLAYER_FOREIGN_SPL_ENABLED): which tokens born on other chains our factory has set up,
// read from the factory and the bridge, never from a list of our own. The factory's SetUp events name the candidates; every candidate is then checked
// live: the factory's current adapter for the origin token, our own adapter, and the bridge's mapping pointing at it.
// Rome's proxy refuses an eth_getLogs that names an address, as every read here does, over 1,000,000 blocks (Rome's blocks are Solana slots; on the Rome test chain since 2026-11-04 the cap is 1,000,000 for a call that names an address, 50,000 earlier that day and 12,000 before, and it is still 12,000 without an address; measured on the Rome test chain on 2026-11-04), so the events are read in windows
// from the factory's first block, and how far they have been read is kept, so each refresh reads only the new blocks.
import { decodeEventLog, encodeEventTopics, encodePacked, formatUnits, keccak256, zeroAddress, type Abi, type Hex } from "viem";
import type { TokenEntry } from "../api/tokens.js";
import { calledOn, scaleOf, type Where } from "../api/tokens.js";
import { ApiError, assertAmountFits } from "../api/errors.js";
import { splAdapterAbi, splFactoryAbi, bridgeAbi, wrapperAbi } from "./abis.js";
import { CallReverted, retried, type RouteReads } from "./reader.js";
import { programOf } from "./steps.js";

type Read = <T>(networkId: number, to: Hex, abi: Abi, functionName: string, args: readonly unknown[]) => Promise<T>;

/**
 * The factory every API read of foreign tokens goes by: the address alone, set or not. AGGLAYER_FOREIGN_SPL_ENABLED does not gate any read (it gates only the
 * worker's setups), so with the switch off a token that was set up keeps its listing, balances, Move and Update. No factory set: undefined, and every answer is what it was.
 */
export const foreignFactoryOf = (foreignSpl: { factory: string | undefined }): Hex | undefined => (foreignSpl.factory ? (foreignSpl.factory as Hex) : undefined);

/** Blocks per eth_getLogs: the 1,000,000 the proxy allows for a call that names an address, never above (a range of 1,000,001 is refused with -32005 "max 1000000"; measured on the Rome test chain on 2026-11-04). Every read here names the factory. */
export const LOG_WINDOW = 1_000_000;
export const WINDOWS_AT_ONCE = 6;
/** The most a request's catch-up reads: one batch of windows. A larger gap is left to the background refresh. */
const CATCH_UP_MAX_BLOCKS = WINDOWS_AT_ONCE * LOG_WINDOW;
/** Tokens read at once: few, so the loader does not make the node's own upstream failures worse (each token reads several things in parallel). */
const READS_AT_ONCE = 4;

/** How far the factory's SetUp events have been read, and which origin tokens they named. Kept between refreshes (and restarts). */
export interface ScanState {
  next: number;
  origins: { network: number; token: Hex }[];
}
export interface ScanStore {
  load(): Promise<ScanState | null>;
  save(state: ScanState): Promise<void>;
}

/**
 * What an adapter says about itself once it is bound: it never changes. `name` and `symbol` are the WRAPPER's own (the token people hold on Rome and Solana, W(R)), and `originName` and `originSymbol` are the adapter's, which hold the origin token's own on-chain strings ("DAI" · DAI; for ETH "Ether" · ETH)
 * because the bridge copies them into the exit leaves. Both are read from chain, never written here. The "ro" symbol prefix is dropped and the name kept: a token set up by the current factory has the symbol of its origin on every side
 * ("Dai Stablecoin (Rome)" · DAI on Rome and Solana, "Dai Stablecoin" · DAI on Ethereum); only a form an earlier factory made (v2/v3) still reads "roDAI" on Rome and Solana, which is why the two sets are kept apart.
 */
export interface AdapterFacts {
  mint: Hex;
  wrapper: Hex;
  name: string;
  symbol: string;
  /** The origin's own strings; absent only on a token whose adapter strings could not be read just now (the entry then shows the wrapper's on every side, and the facts are not kept, so the next refresh reads them again). */
  originName?: string;
  originSymbol?: string;
  decimals: number;
  splDecimals: number;
}

/** ETH is native on its chain: it has no ERC-20 to read, and its adapter carries these two strings (finishEth). */
const ETH_STRINGS = { name: "Ether", symbol: "ETH" } as const;

/** `s` cut to at most `max` bytes of UTF-8, on a character boundary, as the factory cuts (MplMetadata.cut). */
export function cutBytes(s: string, max: number): string {
  const b = Buffer.from(s);
  if (b.length <= max) return s;
  let end = max;
  while (end > 0 && ((b[end] as number) & 0xc0) === 0x80) end--;
  return b.subarray(0, end).toString("utf8");
}

/**
 * The strings of the token a holder has on Rome and Solana, by the current factory's own rule: "<origin name cut to 25 bytes> (Rome)" and the origin's symbol cut to 10 bytes (the Metaplex limit), with no "ro". Used only when the wrapper's own
 * strings cannot be read. In book mode a still-mapped row of an earlier factory (services.ts reads those too) can reach it: for one refresh it is listed by this rule, which for a v2 or v3 adapter reads "DAI" where the chain holds "roDAI".
 */
export const wrapperStringsOf = (originName: string, originSymbol: string): { name: string; symbol: string } => ({ name: `${cutBytes(originName, 25)} (Rome)`, symbol: cutBytes(originSymbol, 10) });

export async function pooled<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let at = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (at < items.length) {
        const i = at++;
        out[i] = await fn(items[i] as T);
      }
    }),
  );
  return out;
}

/**
 * Whether a request's catch-up may run: a position is saved, and the chain is not more than one batch of windows past it. Asked before the catch-up touches the
 * list, so a refused one changes nothing (the copy is not marked stale) and reads only what this needs: the saved position, then the latest block.
 */
export async function catchUpReady(o: { reads: Pick<RouteReads, "blockNumber">; romeNetworkId: number; scan: ScanStore }): Promise<boolean> {
  const { blockNumber } = o.reads;
  if (!blockNumber) return false;
  const saved = await o.scan.load();
  if (!saved) return false;
  const latest = await blockNumber.call(o.reads, o.romeNetworkId);
  return latest - saved.next + 1 <= CATCH_UP_MAX_BLOCKS;
}

/**
 * Reads one event of the factory in windows of LOG_WINDOW blocks, from `from` to `head` (unset: the latest block), a batch of windows at a time. `onBatch` gets each batch's logs and the next block to read, so the
 * caller can save how far it got. An incremental read (a request's catch-up) stops short of more than one batch of windows.
 */
export async function scanLogs(o: { reads: Pick<RouteReads, "logs" | "blockNumber">; romeNetworkId: number; address: Hex; topics: Hex[]; from: number; /** The last block to read. Unset: the chain's latest block, asked once here. */ head?: number | undefined; incremental?: boolean | undefined; /** The most blocks one call may span; unset is LOG_WINDOW. */ window?: number | undefined }, onBatch: (logs: { topics: Hex[]; data: Hex; block?: number | undefined; index?: number | undefined; tx?: Hex | undefined }[], next: number) => Promise<void>): Promise<void> {
  const { logs, blockNumber } = o.reads;
  if (!logs || (o.head === undefined && !blockNumber)) throw new Error("this node reader cannot read logs");
  const latest = o.head ?? (await blockNumber!.call(o.reads, o.romeNetworkId));
  const width = o.window ?? LOG_WINDOW;
  if (!Number.isSafeInteger(width) || width < 1) throw new Error("the log window must be a whole number of at least 1");
  let next = o.from;
  if (o.incremental && latest - next + 1 > CATCH_UP_MAX_BLOCKS) throw new Error("too far behind for a catch-up: the background refresh reads it");
  while (next <= latest) {
    const batch: [number, number][] = [];
    for (let from = next; from <= latest && batch.length < WINDOWS_AT_ONCE; from += width) batch.push([from, Math.min(from + width - 1, latest)]);
    // Every window is settled before any is judged: the windows that were read from the start of the batch up to the first one that failed are handed on (so the caller saves that progress), then the failure is thrown.
    const got = await Promise.allSettled(batch.map(([fromBlock, toBlock]) => logs.call(o.reads, o.romeNetworkId, { address: o.address, topics: o.topics, fromBlock, toBlock })));
    const failed = got.findIndex((g) => g.status === "rejected");
    const done = failed === -1 ? got.length : failed;
    if (done > 0) {
      next = (batch[done - 1] as [number, number])[1] + 1;
      await onBatch(got.slice(0, done).flatMap((g) => (g as PromiseFulfilledResult<Awaited<ReturnType<typeof logs>>>).value), next);
    }
    if (failed !== -1) throw (got[failed] as PromiseRejectedResult).reason;
  }
}

/** The key of a token in the factory's maps: its origin network and address. */
export const tokenKeyOf = (network: number, token: Hex): Hex => keccak256(encodePacked(["uint32", "address"], [network, token]));

/** The origin tokens the factory's SetUp events name, read in windows from where the last read stopped (else `fromBlock`), saving how far it got after each batch of windows. */
async function scanSetUps(o: { reads: Pick<RouteReads, "logs" | "blockNumber">; romeNetworkId: number; factory: Hex; fromBlock: number; scan: ScanStore; incremental?: boolean | undefined }): Promise<{ network: number; token: Hex }[]> {
  if (!o.reads.logs || !o.reads.blockNumber) throw new Error("this node reader cannot read logs");
  const saved = await o.scan.load();
  // An incremental read (a request's catch-up) never runs the history: it needs the saved position, and stops short of more than one batch of windows.
  if (o.incremental && !saved) throw new Error("no saved scan position: the background refresh makes the first scan");
  const found = new Map((saved?.origins ?? []).map((x) => [`${x.network}:${x.token}`, x]));
  const topics = encodeEventTopics({ abi: splFactoryAbi, eventName: "SetUp" }) as Hex[];
  await scanLogs({ ...o, address: o.factory, topics, from: saved?.next ?? o.fromBlock }, async (list, next) => {
    for (const l of list) {
      const { originNetwork, originToken } = decodeEventLog({ abi: splFactoryAbi, eventName: "SetUp", data: l.data, topics: l.topics as [Hex, ...Hex[]] }).args;
      const token = originToken.toLowerCase() as Hex;
      found.set(`${originNetwork}:${token}`, { network: originNetwork, token });
    }
    await o.scan.save({ next, origins: [...found.values()] });
  });
  return [...found.values()];
}

/** How many factory set-ups the list reads before the process says so (once): each costs three chain reads a refresh, and the list has no cap. */
export const SET_UPS_WARNING_AT = 300;
let setUpsWarned = false;
/** Test only: the set-up warning is once per process. */
export function resetSetUpsWarning(): void {
  setUpsWarned = false;
}

export async function loadForeignTokens(o: {
  read: Read;
  reads: Pick<RouteReads, "logs" | "blockNumber">;
  romeNetworkId: number;
  bridge: Hex;
  factory: Hex;
  /** The factory's deploy block: where the first read of its events starts. */
  fromBlock: number;
  scan: ScanStore;
  /** The facts of each adapter already bound, kept between refreshes. */
  facts: Map<string, AdapterFacts>;
  /** Read only the blocks since the saved scan position (a request's catch-up); with no saved position, or a long gap, fail instead of scanning. */
  incremental?: boolean | undefined;
  /** Said when a token is left out or shows strings the chain was not asked for just now (a warning line: never a silent drop). Unset: nothing is said. */
  log?: ((event: string, fields?: Record<string, unknown>) => void) | undefined;
  /** The wait before the first new try of a read that failed for a moment (default READ_RETRY_MS, doubling); a test sets 0. */
  retryMs?: number | undefined;
  /** The entry each token was last listed with, kept between refreshes by the caller (like `facts`). A token whose reads stay unanswered for a moment keeps its last entry; the loader keeps it up to date. */
  kept?: Map<string, TokenEntry> | undefined;
  /** The list as it stood before this refresh (the cached copy), for a process that has just started and keeps nothing yet: a token whose reads stay unanswered keeps its entry from it. */
  previous?: readonly TokenEntry[] | undefined;
}): Promise<TokenEntry[]> {
  const rome = o.romeNetworkId;
  const say = (event: string, fields: Record<string, unknown>): void => o.log?.(event, fields);
  const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 200);
  /** Every read of the loader is tried again when the node fails it for a moment (anything but a revert: a revert is an answer). */
  const readOn = <T>(network: number, to: Hex, abi: Abi, fn: string, args: readonly unknown[] = []) => retried(() => o.read<T>(network, to, abi, fn, args), { waitMs: o.retryMs });
  const view = <T>(to: Hex, abi: Abi, fn: string, args: readonly unknown[] = []) => readOn<T>(rome, to, abi, fn, args);
  /** The tokens whose reads the node would not answer (after the tries), and had no earlier entry to keep: they are left off this list, said, and read again on the next refresh. */
  const unread: { token: string; reason: string }[] = [];
  const origins = await scanSetUps(o);
  if (!setUpsWarned && origins.length > SET_UPS_WARNING_AT) {
    setUpsWarned = true;
    say("foreign list: many set-ups, each costs three chain reads a refresh and the list has no cap", { setUps: origins.length, warningAt: SET_UPS_WARNING_AT });
  }
  const entries = await pooled(origins, READS_AT_ONCE, async ({ network, token }): Promise<TokenEntry | null> => {
    const where = { originNetwork: network, originToken: token };
    const keptKey = `${o.factory.toLowerCase()}:${network}:${token}`;
    try {
      // ETH (the zero address of network 0) is the bridge's WETH on Rome; every other token is the bridge's mapping.
      const eth = network === 0 && token === zeroAddress;
      if (token === zeroAddress && !eth) return null;
      const key = tokenKeyOf(network, token);
      const adapter = (await view<Hex>(o.factory, splFactoryAbi, "adapterOf", [key])).toLowerCase() as Hex;
      if (adapter === zeroAddress) return null;
      const [ours, mapped] = await Promise.all([
        view<boolean>(o.factory, splFactoryAbi, "isAdapter", [adapter]),
        eth ? view<Hex>(o.bridge, bridgeAbi, "WETHToken") : view<Hex>(o.bridge, bridgeAbi, "getTokenWrappedAddress", [network, token]),
      ]);
      if (!ours || mapped.toLowerCase() !== adapter) return null; // the bridge maps the token to something else now
      let facts = o.facts.get(adapter);
      if (!facts) {
        const [mint, wrapper, decimals, splDecimals] = await Promise.all([
          view<Hex>(adapter, splAdapterAbi, "mintId"), view<Hex>(adapter, splAdapterAbi, "wrapper"), view<number>(adapter, splAdapterAbi, "decimals"), view<number>(adapter, splAdapterAbi, "splDecimals"),
        ]);
        if (wrapper === zeroAddress) return null; // not bound yet
        // The origin's own strings, as the adapter holds them; ETH has no ERC-20 to name it and is "Ether" · ETH. A read that fails is not the token's end: the origin token's own name and symbol on its own chain (another node) stand in; if those fail too, the entry shows the wrapper's strings on every side for now (said below), and the facts are read again next time.
        let complete = true;
        let originStrings: { name: string; symbol: string } | undefined = eth ? ETH_STRINGS : undefined;
        if (!originStrings) {
          try {
            originStrings = { name: await view<string>(adapter, splAdapterAbi, "name"), symbol: await view<string>(adapter, splAdapterAbi, "symbol") };
          } catch (e) {
            complete = false;
            say("foreign list: origin names not read from the adapter", { ...where, adapter, reason: reason(e) });
            try {
              originStrings = { name: await readOn<string>(network, token, wrapperAbi, "name"), symbol: await readOn<string>(network, token, wrapperAbi, "symbol") };
            } catch (e2) {
              say("foreign list: origin names not read from the origin chain either, shown as the wrapper names", { ...where, adapter, reason: reason(e2) });
            }
          }
        }
        // Rome and Solana show the strings of the token the holder has there: the wrapper's own, for ETH and every other token alike.
        let held: { name: string; symbol: string };
        try {
          held = { name: await view<string>(wrapper, wrapperAbi, "name"), symbol: await view<string>(wrapper, wrapperAbi, "symbol") };
        } catch (e) {
          // The factory writes the wrapper's strings by a rule of the origin's, so the origin's strings give the same ones: the token stays listed with them, and the chain is asked again next time.
          // With neither set of strings there is nothing to show: the error goes up (the token keeps its last entry, or with none it is left off this list and read again next time) instead of naming the token a revert it did not make.
          if (!originStrings) throw e;
          complete = false;
          held = wrapperStringsOf(originStrings.name, originStrings.symbol);
          say("foreign list: wrapper names not read, shown by the factory rule from the origin names", { ...where, adapter, wrapper, reason: reason(e) });
        }
        const next: AdapterFacts = { mint, wrapper, name: held.name, symbol: held.symbol, ...(originStrings && { originName: originStrings.name, originSymbol: originStrings.symbol }), decimals, splDecimals };
        // Kept only when the chain answered every string: a stand-in is read again on the next refresh.
        if (complete) o.facts.set(adapter, next);
        facts = next;
      }
      const entry: TokenEntry = { address: facts.wrapper.toLowerCase(), mint: programOf(facts.mint), symbol: facts.symbol, name: facts.name, ...(facts.originName !== undefined && facts.originSymbol !== undefined && { originName: facts.originName, originSymbol: facts.originSymbol }), decimals: facts.decimals, addedBy: "rome", adapter, originNetwork: network, originToken: token, splDecimals: facts.splDecimals };
      o.kept?.set(keptKey, entry);
      return entry;
    } catch (e) {
      if (e instanceof CallReverted) {
        // A revert on the reads above is "not ours, not bound, or mapped elsewhere": an answer, and the token is left out (said).
        o.kept?.delete(keptKey);
        say("foreign list: left out, a read reverted", { ...where, reason: reason(e) });
        return null;
      }
      // The node would not answer after the tries (a bad moment, not an answer): a token already listed stays. It keeps the entry it was last listed with; with none (new, or a start that kept nothing), it is left off this list and read again next time.
      // A cached entry carries the book's marks (legacy, stopped) from the last partition: they are stripped so the book decides them afresh, as it does for a kept (raw) entry.
      const cached = o.previous?.find((p) => p.originNetwork === network && p.originToken?.toLowerCase() === token);
      const last = o.kept?.get(keptKey) ?? (cached && withoutBookMarks(cached));
      if (last) {
        say("foreign list: reads unanswered, the token keeps its last entry", { ...where, reason: reason(e) });
        return last;
      }
      unread.push({ token: `${network}:${token}`, reason: reason(e) });
      return null;
    }
  });
  // One token the node would not answer for never holds back the others: the rest are listed, and the next refresh reads this one again (said, never silent).
  if (unread.length) say("foreign list: tokens not read, left off this list until the next refresh", { unread: unread.map((u) => u.token), reason: unread[0]?.reason });
  return entries.filter((e): e is TokenEntry => e !== null);
}

/** An entry as the loader makes it: without the marks the book adds when it sorts the list. */
function withoutBookMarks(t: TokenEntry): TokenEntry {
  const raw = { ...t };
  delete raw.legacy;
  delete raw.stopped;
  return raw;
}

/**
 * The SPL amount of a send of `amount` origin units: the adapter refuses anything that is not a whole multiple of 10^(d - m), and a Solana
 * token account holds a u64. Refused here so a quote never asks for an amount the adapter would revert on.
 */
export function splAmountOf(token: TokenEntry, amount: bigint, where: Where = "rome"): bigint {
  const scale = scaleOf(token);
  if (amount % scale !== 0n) {
    throw new ApiError(400, "bad_amount", `${calledOn(token, where).symbol} can be sent in steps of ${formatUnits(scale, token.decimals)} only.`, { reason: "step", sym: calledOn(token, where).symbol, unit: scale.toString(), decimals: token.decimals, rounded: (amount - (amount % scale)).toString() });
  }
  assertAmountFits(amount / scale, true);
  return amount / scale;
}

/** What arrives of a deposit or send of `amount` origin units, and what stays with the bridge. */
export interface Arrives { amount: string; remainder: string }

/**
 * What arrives of `amount` (origin units) for a token set up from another chain with fewer places on Solana: the adapter's mint pays whole Solana units, so
 * the amount cut down to them arrives and the rest stays booked with the bridge. Undefined for a token with no step (6 of 6, born on Solana): all of it arrives, and the API says nothing of it.
 */
export function arrivalOf(token: Pick<TokenEntry, "decimals" | "splDecimals">, amount: bigint): Arrives | undefined {
  const scale = scaleOf(token);
  if (scale === 1n) return undefined;
  const received = amount - (amount % scale);
  return { amount: received.toString(), remainder: (amount - received).toString() };
}
