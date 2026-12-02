// Who began each setup: the factory's Begun events name the adapter, the token's origin and the caller of `begin`.
// They are read like the SetUp events (foreign.ts): in windows of the proxy's 1,000,000-block cap (LOG_WINDOW in foreign.ts) from the factory's deploy block, with how far they have been read kept in Redis, by the
// background refresh; a request reads the saved copy, so an adapter begun since the last refresh (every 150 s) is not known to it yet, except where a request asks for a refresh itself (the logo upload's first answer).
import { decodeEventLog, encodeEventTopics, type Hex } from "viem";
import type { Cache } from "../db/cache.js";
import { splFactoryAbi } from "./abis.js";
import { scanLogs } from "./foreign.js";
import type { RouteReads } from "./reader.js";

export interface BegunEntry {
  /** Lowercase. */
  adapter: Hex;
  network: number;
  token: Hex;
  /** Who called `begin` (or `ownerBegin`), lowercase: an EVM wallet's address, or a Solana wallet's Rome address. */
  caller: Hex;
  /** Where the event is: its block and its index in the block. */
  block: number;
  index: number;
}
/** An OwnershipTransferred event: who owned the factory before it and after it. */
interface Transfer {
  block: number;
  index: number;
  previous: Hex;
  next: Hex;
}
interface BegunState {
  next: number;
  entries: BegunEntry[];
  /** How far the OwnershipTransferred events have been read, and the transfers (in the order they came). */
  ownersNext?: number;
  transfers?: Transfer[];
  /**
 * Set when a whole run has finished (both reads): up to this block (exclusive) every Begun and ownership event is read, and `owner` is the owner read before that run began, which is the owner
 * at every position before `to` when no transfer was read. An event from a block at or past `to` has no owner here yet: no provenance is given for it until a run finishes.
 */
  done?: { to: number; owner: Hex };
}

export function createBegun(o: {
  cache: Cache; key: string; reads: Pick<RouteReads, "logs" | "blockNumber">; romeNetworkId: number; factory: Hex; fromBlock: number;
  /** The factory's owner, as the chain says now. */
  owner: () => Promise<Hex>;
}) {
  const topics = encodeEventTopics({ abi: splFactoryAbi, eventName: "Begun" }) as Hex[];
  const ownerTopics = encodeEventTopics({ abi: splFactoryAbi, eventName: "OwnershipTransferred" }) as Hex[];
  const load = async (): Promise<BegunState | null> => (await o.cache.peek<BegunState>(o.key))?.value ?? null;
  /** Where a log is. An event without a position cannot be put in order with the ownership events: the read fails, and its position is not saved, so the next run reads it again. */
  const placed = (l: { block?: number | undefined; index?: number | undefined }): { block: number; index: number } => {
    if (!Number.isSafeInteger(l.block) || !Number.isSafeInteger(l.index)) throw new Error("the node gave no block or index for a log");
    return { block: l.block as number, index: l.index as number };
  };

  /**
 * Reads the events since the saved positions (all of them from the deploy block when none is saved) and saves how far it got after each batch: the Begun events, then the factory's
 * OwnershipTransferred events, so that the owner at each Begun event is known. The owner now is read first and kept (`done`) only when the whole run succeeds.
 */
  async function scan(): Promise<void> {
    const ownerBefore = (await o.owner()).toLowerCase() as Hex;
    let state: BegunState = (await load()) ?? { next: o.fromBlock, entries: [] };
    const save = (next: BegunState) => o.cache.refresh(o.key, async () => (state = next));
    const found = new Map<Hex, BegunEntry>(state.entries.map((e) => [e.adapter, e]));
    await scanLogs({ reads: o.reads, romeNetworkId: o.romeNetworkId, address: o.factory, topics, from: state.next }, async (logs, next) => {
      for (const l of logs) {
        const at = placed(l);
        try {
          const a = decodeEventLog({ abi: splFactoryAbi, eventName: "Begun", data: l.data, topics: l.topics as [Hex, ...Hex[]] }).args as { originNetwork: number; originToken: Hex; adapter: Hex; caller: Hex };
          found.set(a.adapter.toLowerCase() as Hex, { adapter: a.adapter.toLowerCase() as Hex, network: a.originNetwork, token: a.originToken.toLowerCase() as Hex, caller: a.caller.toLowerCase() as Hex, ...at });
        } catch {
          // An event of another shape (a factory from before the caller was named) names nobody.
        }
      }
      await save({ ...state, next, entries: [...found.values()] });
    });
    const transfers = [...(state.transfers ?? [])];
    await scanLogs({ reads: o.reads, romeNetworkId: o.romeNetworkId, address: o.factory, topics: ownerTopics, from: state.ownersNext ?? o.fromBlock }, async (logs, next) => {
      for (const l of logs) {
        const a = decodeEventLog({ abi: splFactoryAbi, eventName: "OwnershipTransferred", data: l.data, topics: l.topics as [Hex, ...Hex[]] }).args as { previousOwner: Hex; newOwner: Hex };
        transfers.push({ ...placed(l), previous: a.previousOwner.toLowerCase() as Hex, next: a.newOwner.toLowerCase() as Hex });
      }
      await save({ ...state, ownersNext: next, transfers: [...transfers] });
    });
    await save({ ...state, done: { to: Math.min(state.next, state.ownersNext ?? o.fromBlock), owner: ownerBefore } });
  }

  /** The factory's owner when an event at this position was emitted: the new owner of the last transfer before it, else the owner before the first transfer, else the owner the run began with. */
  const ownerAt = (e: { block: number; index: number }, transfers: Transfer[], first: Hex): string => {
    const sorted = [...transfers].sort((x, y) => x.block - y.block || x.index - y.index);
    const before = sorted.filter((t) => t.block < e.block || (t.block === e.block && t.index < e.index));
    return before.length ? (before[before.length - 1] as Transfer).next : (sorted[0]?.previous ?? first);
  };
  /** A run in flight is shared: two overlapping runs would each save over the other's position. */
  let running: Promise<void> | null = null;

  const hit = (s: BegunState | null, adapter: string) => s?.entries.find((e) => e.adapter === adapter);

  return {
    /** Reads the new events into the copy requests read. Called by the background refresh, and by the logo upload when it must know an adapter begun a moment ago. */
    refresh(): Promise<void> {
      return (running ??= scan().finally(() => { running = null; }));
    },
    /**
 * What the saved copy says, with no read of the chain: for each adapter, who began it and who owned the factory at that event. The owner is null (no provenance) for an event the last finished
 * run did not cover: a Begun event saved by a run that then failed on the ownership events, or one in a block past it, is not compared with an owner that may be a later one.
 */
    async snapshot(): Promise<Map<string, { caller: Hex; owner: string | null }>> {
      const state = await load().catch(() => null);
      const done = state?.done;
      return new Map((state?.entries ?? []).map((e) => [e.adapter, { caller: e.caller, owner: done && e.block < done.to ? ownerAt(e, state?.transfers ?? [], done.owner) : null }]));
    },
    /** The Begun event of an adapter, from the saved copy: undefined when it names none (an owner setup in one transaction emits none, or the adapter is newer than the last refresh). Never reads the chain. */
    async find(adapter: string): Promise<BegunEntry | undefined> {
      return hit(await load().catch(() => null), adapter.toLowerCase());
    },
    /** The Begun events a wallet's address called (an EVM wallet's own, or a Solana wallet's Rome address), newest first, from the saved copy. Never reads the chain. */
    async byCaller(caller: string): Promise<BegunEntry[]> {
      const mine = ((await load().catch(() => null))?.entries ?? []).filter((e) => e.caller === caller.toLowerCase());
      return mine.sort((x, y) => y.block - x.block || y.index - x.index);
    },
  };
}

export type Begun = ReturnType<typeof createBegun>;

/** A Begun event with the earlier factory version that emitted it. */
export interface EarlierEntry extends BegunEntry { factory: Hex }

/**
 * The Begun events of the registry's earlier factory versions, each read from its own deploy block with its own saved position, so a token a wallet set up through a factory that has moved on stays its own.
 * `open` makes the reader of one factory (kept, so a run in flight is shared).
 */
export function createEarlierBegun(o: { factories: () => Promise<{ address: Hex; deployBlock: number }[]>; open: (f: { factory: Hex; fromBlock: number }) => Pick<Begun, "refresh" | "byCaller"> }) {
  const readers = new Map<string, Pick<Begun, "refresh" | "byCaller">>();
  const readerOf = (f: { address: Hex; deployBlock: number }) => {
    const key = f.address.toLowerCase();
    let r = readers.get(key);
    if (!r) readers.set(key, (r = o.open({ factory: key as Hex, fromBlock: f.deployBlock })));
    return r;
  };
  return {
    /** Reads the new events of every earlier factory; one that fails does not stop the others, and the failure is thrown after them. Called by the background refresh, never by a request. */
    async refresh(): Promise<void> {
      const done = await Promise.allSettled((await o.factories()).map((f) => readerOf(f).refresh()));
      const failed = done.filter((d): d is PromiseRejectedResult => d.status === "rejected");
      if (failed.length) throw new AggregateError(failed.map((f) => f.reason), "earlier factories' Begun scan failed");
    },
    /** The Begun events a wallet's address called through the earlier factories, newest first, from the saved copies. Never reads the chain. */
    async byCaller(caller: string): Promise<EarlierEntry[]> {
      const all = await Promise.all((await o.factories()).map(async (f) => (await readerOf(f).byCaller(caller)).map((e) => ({ ...e, factory: f.address.toLowerCase() as Hex }))));
      return all.flat().sort((x, y) => y.block - x.block || y.index - x.index);
    },
  };
}

export type EarlierBegun = ReturnType<typeof createEarlierBegun>;
