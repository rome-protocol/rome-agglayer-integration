// The index of tokens on a Rome chain that are a bridge copy of a foreign token. Every token a claim brought to Rome that the bridge did not know gets a default ERC-20 and a
// NewWrappedToken event (agglayer-contracts at the pin, AgglayerBridge.sol:147 and:652), so the bridge's events name every candidate. They are read here the way the factory's are (foreign.ts): in windows of the chain's own cap
// (logWindow, LOG_WINDOW by default: 1,000,000 blocks), a batch of windows at a time, from the bridge's deploy block, with how far they have been read saved in Postgres in the same transaction as the tokens they named. A restart carries on from there.
// They are read only up to the Rome chain's FINALIZED block (eth_getBlockByNumber "finalized", asked once a run, as AggKit's Rome syncers do). A block at or below it can no longer be replaced, so a saved position never sits on a block that could change, and nothing is read again behind it. If the node does not give a finalized block the run reads nothing, records why, and the list is not ready: the latest block is never a fallback.
// One index runs per Rome chain (romeNetworkId, its bridge, its factory, its deploy block): everything it saves is keyed by that chain's network id, and nothing here names a chain or assumes there is only one.
// Each candidate is then confirmed against what the chain says now, never against the event alone: the bridge's mapping for its origin (a token the owner remapped is not a copy any more; one the bridge maps nothing for, from a node that is behind, is hidden and checked again each rotation), the factory's adapter
// (set up) and the factory's pending setup (begun). The confirmation is bounded per run and goes oldest first, so a change shows within one rotation of the list. Requests never come here: they read what this wrote (api/rometokens.ts).
import { decodeAbiParameters, decodeEventLog, encodeEventTopics, zeroAddress, type Abi, type Hex } from "viem";
import type { RomeScope, RomeTokenRow, RomeTokenState, RomeTokenStore, NewRomeTokenRow } from "../api/rometokens.js";
import { cleanText } from "../text.js";
import { bridgeAbi, bridgeEventsAbi, splFactoryAbi } from "./abis.js";
import { pooled, scanLogs, tokenKeyOf } from "./foreign.js";
import { CallReverted, FinalizedRefused, type RouteReads } from "./reader.js";

type Read = <T>(networkId: number, to: Hex, abi: Abi, functionName: string, args: readonly unknown[]) => Promise<T>;

/** Batches of windows one run reads at most (a batch is six windows of the chain's log window, 1,000,000 blocks each by default: 120 million blocks). A longer gap is read by the runs that follow, so a first scan never holds the refresh. */
export const MAX_BATCHES_PER_RUN = 20;
/** Candidates one run confirms at most. Each costs two or three reads (a pending setup, six), so a run is at most about 1,000 reads. */
export const MAX_CHECKS_PER_RUN = 300;
const READS_AT_ONCE = 8;

/** A run read as many batches as it may; the next one carries on. */
class Enough extends Error {}

export function createRomeTokenIndex(o: {
  store: RomeTokenStore;
  reads: Pick<RouteReads, "logs" | "finalizedBlock">;
  read: Read;
  romeNetworkId: number;
  /** Rome's bridge, as the route facts say. */
  bridge: () => Promise<Hex>;
  factory: Hex;
  /** Book mode: the factory is v2, which has no `pendingOverride` (no setup is the owner's there): the read is not made. */
  book?: boolean;
  /** The bridge's deploy block on Rome: where the first read of its events starts. */
  fromBlock: number;
  /** The most blocks this Rome chain's proxy answers in one eth_getLogs that names an address. Unset: LOG_WINDOW (1,000,000). */
  logWindow?: number;
  now?: () => number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
  maxBatches?: number;
  maxChecks?: number;
}) {
  const now = o.now ?? Date.now;
  const emit = o.log ?? ((event: string, fields: Record<string, unknown> = {}) => console.error(JSON.stringify({ level: "error", time: Date.now(), event, ...fields })));
  // Every line says which Rome chain it is about.
  const log = (event: string, fields: Record<string, unknown> = {}) => emit(event, { romeNetworkId: o.romeNetworkId, ...fields });
  const maxBatches = o.maxBatches ?? MAX_BATCHES_PER_RUN;
  const maxChecks = o.maxChecks ?? MAX_CHECKS_PER_RUN;
  const topics = encodeEventTopics({ abi: bridgeEventsAbi, eventName: "NewWrappedToken" }) as Hex[];
  const view = <T>(to: Hex, abi: Abi, fn: string, args: readonly unknown[] = []) => o.read<T>(o.romeNetworkId, to, abi, fn, args);

  /** What an event names, or null for the one kind the index leaves out (said in the log): a token whose origin is the zero address, which no claim makes a copy of. An event that does not decode is not left out: the bridge's own claim decoded the same bytes before it emitted them, so a log that does not is a bad read, and the run fails, keeps its position and reads it again. */
  function candidate(l: { topics: Hex[]; data: Hex; block?: number | undefined; index?: number | undefined }): NewRomeTokenRow | null {
    // Where the event is orders the list and its cursor: a log with no place cannot be saved, and the run fails so the next one reads it again.
    if (!Number.isSafeInteger(l.block) || !Number.isSafeInteger(l.index)) throw new Error("the node gave no block or index for a log");
    const a = decodeEventLog({ abi: bridgeEventsAbi, eventName: "NewWrappedToken", data: l.data, topics: l.topics as [Hex, ...Hex[]] }).args as { originNetwork: number; originTokenAddress: Hex; wrappedTokenAddress: Hex; metadata: Hex };
    // The metadata the bridge's own claim decoded to name the token: abi.encode(name, symbol, decimals).
    const [name, symbol, decimals] = decodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], a.metadata);
    if (a.originTokenAddress === zeroAddress) {
      log("rome token index: event skipped", { block: l.block, index: l.index, reason: "the origin token is the zero address" });
      return null;
    }
    return { wrapped: a.wrappedTokenAddress.toLowerCase(), originNetwork: a.originNetwork, originToken: a.originTokenAddress.toLowerCase(), name: cleanText(name), symbol: cleanText(symbol), decimals, block: l.block as number, index: l.index as number };
  }

  /** The Rome chain's finalized block, read once a run. A node that refuses the tag (or gives no block) is recorded: the run reads nothing and the list is not ready. */
  async function finalizedHead(scope: RomeScope): Promise<number> {
    if (!o.reads.finalizedBlock) throw new Error("this node reader cannot read the finalized block");
    try {
      const head = await o.reads.finalizedBlock.call(o.reads, o.romeNetworkId);
      await o.store.finalizedRead(scope, null);
      return head;
    } catch (e) {
      if (e instanceof FinalizedRefused) {
        log("rome token index: the node gave no finalized block", { reason: e.message });
        await o.store.finalizedRead(scope, e.message);
      }
      throw e;
    }
  }

  /** Reads the events since the saved position, up to the finalized block and a bounded number of batches, saving the tokens and the position of each batch together. True when the position reached the finalized block. */
  async function scan(scope: RomeScope, bridge: Hex): Promise<boolean> {
    const saved = await o.store.checkpoint(scope);
    const head = await finalizedHead(scope);
    // A position of 0 is no position (a refusal recorded before any batch was read).
    const from = saved && saved.next > 0 ? saved.next : o.fromBlock;
    let reached = from > head;
    let batches = 0;
    try {
      await scanLogs({ reads: o.reads, romeNetworkId: o.romeNetworkId, address: bridge, topics, from, head, window: o.logWindow }, async (logs, next) => {
        const rows: NewRomeTokenRow[] = [];
        for (const l of logs) {
          const row = candidate(l);
          if (row) rows.push(row);
        }
        await o.store.add(scope, rows, next);
        reached = next > head;
        batches += 1;
        if (batches >= maxBatches && !reached) throw new Enough();
      });
    } catch (e) {
      if (!(e instanceof Enough)) throw e;
    }
    return reached;
  }

  /** What the chain says of one candidate now. `unmapped`: the bridge maps nothing for its origin now (a node that is behind): never listed, and checked again each rotation. */
  async function stateOf(row: RomeTokenRow, bridge: Hex, expiry: () => Promise<number>): Promise<RomeTokenState> {
    const key = tokenKeyOf(row.originNetwork, row.originToken as Hex);
    const [adapter, mapped] = await Promise.all([
      view<Hex>(o.factory, splFactoryAbi, "adapterOf", [key]),
      view<Hex>(bridge, bridgeAbi, "getTokenWrappedAddress", [row.originNetwork, row.originToken]),
    ]);
    const to = mapped.toLowerCase();
    if (adapter !== zeroAddress) return to === adapter.toLowerCase() ? "set_up" : "remapped";
    if (to === zeroAddress) return "unmapped";
    if (to !== row.wrapped) return "remapped";
    // The copy must tell the origin the event named.
    const [network, token] = await view<readonly [number, Hex]>(bridge, bridgeAbi, "wrappedTokenToTokenInfo", [row.wrapped]);
    if (network !== row.originNetwork || token.toLowerCase() !== row.originToken) return "remapped";
    const pending = await view<Hex>(o.factory, splFactoryAbi, "pending", [key]);
    if (pending === zeroAddress) return "eligible";
    // The owner's setup is the owner's to finish. A stranger's, older than the expiry, is replaced by the next begin, so the token is open again.
    if (o.book !== true && (await view<boolean>(o.factory, splFactoryAbi, "pendingOverride", [key]))) return "pending";
    const [since, wait] = await Promise.all([view<bigint>(o.factory, splFactoryAbi, "pendingSince", [key]), expiry()]);
    return now() / 1000 >= Number(since) + wait ? "eligible" : "pending";
  }

  /** Confirms the candidates most in need of it. A read that fails is said and the others go on: the candidate stays unsettled and is checked again next time, and what was settled is kept. */
  async function confirm(scope: RomeScope, bridge: Hex): Promise<void> {
    const due = await o.store.due(scope, maxChecks);
    let wait: Promise<number> | undefined;
    const expiry = () => (wait ??= view<bigint>(o.factory, splFactoryAbi, "pendingExpiry").then(Number));
    const failures: unknown[] = [];
    await pooled(due, READS_AT_ONCE, async (row) => {
      try {
        await o.store.settle(scope, row.wrapped, await stateOf(row, bridge, expiry), new Date(now()));
      } catch (e) {
        // A revert is an answer about this token alone (a call the contract refuses); anything else is the node, and the run says so.
        if (e instanceof CallReverted) log("rome token index: a read reverted", { wrapped: row.wrapped });
        else failures.push(e);
      }
    });
    if (failures.length) log("rome token index: checks not answered, tried again next time", { failed: failures.length, of: due.length, reason: (failures[0] instanceof Error ? failures[0].message : String(failures[0])).slice(0, 200) });
  }

  async function run(): Promise<void> {
    const bridge = (await o.bridge()).toLowerCase() as Hex;
    // Only a factory that holds the bridge-manager role of Rome's own bridge can set a token up: a factory of another bridge (a factory of another bridge) makes none of these eligible.
    const managed = (await view<Hex>(o.factory, splFactoryAbi, "bridge")).toLowerCase();
    if (managed !== bridge) {
      log("rome token index: factory is not this bridge's manager", { factory: o.factory.toLowerCase(), factoryBridge: managed, bridge });
      return;
    }
    const scope: RomeScope = { networkId: o.romeNetworkId, key: `${bridge}:${o.factory.toLowerCase()}` };
    const reached = await scan(scope, bridge);
    await confirm(scope, bridge);
    // The list is complete (the page says "ready") once the events are read to the chain's finalized block and no token waits for its first confirmation.
    if (reached && (await o.store.unchecked(scope)) === 0) await o.store.caughtUp(scope, new Date(now()));
  }

  /** A run in flight is shared: two overlapping runs would each read the same windows. */
  let running: Promise<void> | null = null;
  return {
    /** Reads the new events and confirms the candidates most in need of it. Called by the background refresh, never by a request. */
    refresh(): Promise<void> {
      return (running ??= run().finally(() => { running = null; }));
    },
  };
}

export type RomeTokenIndex = ReturnType<typeof createRomeTokenIndex>;
