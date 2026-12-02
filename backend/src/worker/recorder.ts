// The deposit recorder: a send the page never recorded (the tab closed, the 60 seconds ran out, another device, a contract call) still gets its row, so it shows in Activity and Claim and the worker moves it on.
//
// It reads the BridgeEvent logs of the Rome chain's bridge (sends out of Rome) and of each other chain's bridge (deposits, of which only those to Rome are taken), in bounded steps from a kept place, and records each transaction it
// does not already know through the same path as POST /v1/transfers (api/record.ts: the receipt is read, the amounts come from the event, the insert is once per origin network and deposit count). A row the page recorded first is left alone.
//
// Follows the switches like the quote and the record do: a direction whose switch is off is not read at all (nothing is recorded, the place does not move), so with the switches off it is inert, and when one goes on it catches up from
// where it stopped. The first read of a chain with no kept place starts `lookbackBlocks` behind the chain's head.
//
// Reads go to the head less a margin (RECORD_MARGIN_BLOCKS), never to the head itself: a load-balanced node can serve the head from one replica and the logs from another a few blocks behind, and a place saved past blocks that replica
// lacks would skip their deposits silently. A kept place past the head (a replica a little behind) waits for the next pass; only one more than the lookback beyond the head counts as a chain reset.
//
// A transaction the node cannot answer for (not mined on the node yet, the node down) is tried again on the next passes, and the kept place stays at its block until it is recorded; one the node says is not mined (404) is given up after
// MAX_TRIES passes, one it cannot answer for at all is retried without limit with the failure said and counted (said, never silent).
// A transaction that is not a deposit we record (a bad shape, a network we do not carry) is skipped and said. What it cannot know from the chain is the wallet kind: a row recorded here has no Solana-wallet hint (the page's own later record can still add the receiver's, until the claim).
import { decodeEventLog, type Hex } from "viem";
import { ApiError } from "../api/errors.js";
import { BRIDGE_EVENT, BRIDGE_EVENT_TOPIC } from "../api/record.js";
import type { ScanPositions } from "../db/scanpositions.js";
import { scanLogs } from "../routes/foreign.js";
import type { RouteReads } from "../routes/reader.js";
import { scrub } from "../text.js";
import type { TransferStore } from "../transfers/store.js";

export const RECORD_EVERY_MS = 15_000;
/** Blocks behind the head where a chain with no kept place is first read. */
export const RECORD_LOOKBACK_BLOCKS = 50_000;
/** Blocks left unread behind the head: a load-balanced node may answer eth_blockNumber from one replica and eth_getLogs from one a few blocks behind, and a place saved past blocks the log replica lacks would skip their deposits for good. A margin also lets the page record a send first. */
export const RECORD_MARGIN_BLOCKS = 10;
/** The most blocks one eth_getLogs call spans (a public node refuses a wide one). */
export const RECORD_WINDOW_BLOCKS = 5_000;
/** The most blocks one chain is read for in one pass: a long catch-up takes several passes. */
export const RECORD_MAX_BLOCKS_PER_PASS = 60_000;
/** The passes a transaction the node says is not mined (404) is tried before it is given up (said), so one never holds the place for good. A node that cannot answer at all (an upstream error) is retried without limit, the place held and the failure said and counted. */
export const RECORD_MAX_TRIES = 20;

const ASSET_LEAF = 0;
const MESSAGE_LEAF = 1;

type RawLog = { topics: Hex[]; data: Hex; block?: number | undefined; index?: number | undefined; tx?: Hex | undefined };
/** The deposits of one transaction; `block` is undefined when the node gave the log no block number (the place then holds at the start of its window). */
type Group = { tx: Hex; block: number | undefined; counts: number[] };

export interface DepositRecorderOptions {
  store: Pick<TransferStore, "bySourceTx">;
  /** Records the deposit of a transaction (api/record.ts, with the receipt read from the chain). Throws ApiError: 400 for a transaction that is not a deposit we record, anything else for a moment's trouble. */
  record(networkId: number, txHash: Hex): Promise<void>;
  reads: Pick<RouteReads, "logs" | "blockNumber">;
  romeNetworkId: number;
  /** The chains whose bridge is read: the Rome chain and the other AggLayer chains the settings carry. */
  networks(): number[];
  /** A chain's bridge contract; null when unknown (the chain is left out of the pass and said). */
  bridgeOf(networkId: number): Promise<Hex | null>;
  /** Whether this chain's direction is on: a send out of Rome follows the out switch, a deposit to Rome the in switch. */
  enabled(networkId: number): boolean;
  /** AGGLAYER_MESSAGES: a message leaf is recorded only when on. */
  messages(): boolean;
  positions: ScanPositions;
  lookbackBlocks?: number;
  /** Blocks left unread behind the head (RECORD_MARGIN_BLOCKS). */
  marginBlocks?: number;
  window?: number;
  maxBlocksPerPass?: number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
}

export function createDepositRecorder(o: DepositRecorderOptions) {
  const log = o.log ?? ((event: string, fields?: Record<string, unknown>) => console.log(JSON.stringify({ level: "info", time: Date.now(), event, ...fields })));
  const lookback = o.lookbackBlocks ?? RECORD_LOOKBACK_BLOCKS;
  const margin = o.marginBlocks ?? RECORD_MARGIN_BLOCKS;
  const window = o.window ?? RECORD_WINDOW_BLOCKS;
  const maxBlocks = o.maxBlocksPerPass ?? RECORD_MAX_BLOCKS_PER_PASS;
  const tries = new Map<string, number>();
  const stats = { recorded: 0, known: 0, skipped: 0, failed: 0, gaveUp: 0, passFailures: 0 };
  /** Per chain: blocks between the place kept and the head, at the last pass. */
  const behind = new Map<number, number>();

  /** The deposits of a window's logs that this chain takes: from Rome to any chain, or to Rome from another chain; grouped by transaction, in block order. */
  function groups(networkId: number, logs: RawLog[]): Group[] {
    const byTx = new Map<string, Group>();
    for (const l of logs) {
      if (!l.tx) {
        // The node gave no transaction for the log: it cannot be recorded from here.
        stats.skipped++;
        log("deposit not recorded", { networkId, reason: "the node's log has no transaction hash", block: l.block });
        continue;
      }
      let e;
      try {
        e = decodeEventLog({ abi: [BRIDGE_EVENT], data: l.data, topics: l.topics as [Hex, ...Hex[]] }).args;
      } catch {
        stats.skipped++;
        log("deposit not recorded", { networkId, reason: "the bridge event could not be read", tx: l.tx });
        continue;
      }
      const taken = networkId === o.romeNetworkId ? e.destinationNetwork !== networkId : e.destinationNetwork === o.romeNetworkId;
      const leaf = e.leafType === ASSET_LEAF || (e.leafType === MESSAGE_LEAF && o.messages());
      if (!taken || !leaf) {
        stats.skipped++;
        continue;
      }
      const key = l.tx.toLowerCase();
      const g = byTx.get(key) ?? { tx: l.tx, block: l.block, counts: [] };
      g.counts.push(e.depositCount);
      byTx.set(key, g);
    }
    return [...byTx.values()].sort((a, b) => (a.block ?? 0) - (b.block ?? 0));
  }

  /** One transaction: left alone when every one of its deposits is already recorded, else recorded. Returns false when it failed for a moment (the place must not pass it). */
  async function one(networkId: number, g: Group): Promise<boolean> {
    const id = `${networkId}:${g.tx.toLowerCase()}`;
    try {
      const rows = await o.store.bySourceTx(g.tx);
      if (g.counts.every((c) => rows.some((r) => r.originNetwork === networkId && r.depositCount === c))) {
        stats.known++;
        tries.delete(id);
        return true;
      }
      await o.record(networkId, g.tx);
      stats.recorded++;
      tries.delete(id);
      log("deposit recorded", { networkId, tx: g.tx, block: g.block });
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 400) {
        // Not a deposit we record: a verdict, not a failure to try again.
        stats.skipped++;
        tries.delete(id);
        log("deposit not recorded", { networkId, tx: g.tx, reason: e.message });
        return true;
      }
      const n = (tries.get(id) ?? 0) + (e instanceof ApiError && e.status === 404 ? 1 : 0);
      stats.failed++;
      if (n >= RECORD_MAX_TRIES) {
        stats.gaveUp++;
        tries.delete(id);
        log("deposit given up", { networkId, tx: g.tx, tries: n, reason: scrub(e), action: "not recorded; the page's own record (POST /v1/transfers) can still add it" });
        return true;
      }
      tries.set(id, n);
      log("deposit record failed", { networkId, tx: g.tx, attempt: n, reason: scrub(e) });
      return false;
    }
  }

  /** One chain: reads from the kept place, at most `maxBlocks`, records what it finds and keeps the place (never past a transaction that failed for a moment). */
  async function chain(networkId: number): Promise<void> {
    const bridge = await o.bridgeOf(networkId);
    if (!bridge) {
      log("deposit recorder skipped a chain", { networkId, why: "no bridge address for it" });
      return;
    }
    const key = `deposits:${networkId}:${bridge.toLowerCase()}`;
    const latest = await o.reads.blockNumber!.call(o.reads, networkId);
    // Only up to the head less the margin is read, so a replica behind the one that gave the head never makes the place skip blocks it lacks.
    const safe = latest - margin;
    const kept = await o.positions.load(key);
    // A kept place past what is safe to read: the node answered from a replica a little behind, so wait for the next pass. Only a place far beyond the head (more than the lookback) means the chain was reset: start again from the lookback.
    if (kept !== undefined && kept > safe + 1 && kept <= latest + 1 + lookback) {
      behind.set(networkId, 0);
      return;
    }
    let from = kept !== undefined && kept <= safe + 1 ? kept : Math.max(0, safe - lookback);
    if (from > safe) {
      behind.set(networkId, 0);
      return;
    }
    const head = Math.min(safe, from + maxBlocks - 1);
    const hold: { at?: number } = {};
    await scanLogs({ reads: o.reads, romeNetworkId: networkId, address: bridge, topics: [BRIDGE_EVENT_TOPIC], from, head, window }, async (logs, next) => {
      for (const g of groups(networkId, logs)) {
        // A transaction earlier than a failed one is still tried: only the place is held back.
        if (!(await one(networkId, g))) hold.at = Math.min(hold.at ?? (g.block ?? from), g.block ?? from);
      }
      from = hold.at ?? next;
      // Once something is held the place stays at it; the rest of this pass still records what it can.
      if (hold.at === undefined) await o.positions.save(key, next);
    });
    if (hold.at !== undefined) await o.positions.save(key, hold.at);
    behind.set(networkId, Math.max(0, safe - from + 1));
  }

  return {
    /** One pass over every chain that is on. A chain that fails is said and does not stop the others. */
    async pass(): Promise<void> {
      for (const networkId of o.networks()) {
        if (!o.enabled(networkId)) continue;
        try {
          await chain(networkId);
        } catch (e) {
          stats.passFailures++;
          log("deposit recorder pass failed", { networkId, reason: scrub(e) });
        }
      }
    },
    async run(stop: AbortSignal, everyMs = RECORD_EVERY_MS, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
      while (!stop.aborted) {
        await this.pass();
        await sleep(everyMs);
      }
    },
    /** Prometheus text: what it recorded, found already recorded, skipped and failed since start, and how far behind each chain's head its place is. */
    metrics(): string {
      const g = (name: string, type: "gauge" | "counter", help: string, v: number) => `# HELP ${name} ${help}\n# TYPE ${name} ${type}\n${name} ${v}\n`;
      return (
        g("agglayer_worker_deposits_recorded_total", "counter", "Deposits the recorder found on a bridge and recorded since start (the page never had).", stats.recorded) +
        g("agglayer_worker_deposits_known_total", "counter", "Deposits the recorder found already recorded since start.", stats.known) +
        g("agglayer_worker_deposits_skipped_total", "counter", "Bridge events the recorder did not record (not a deposit it takes, or a shape it does not record) since start.", stats.skipped) +
        g("agglayer_worker_deposit_record_failures_total", "counter", "Failed tries to record a deposit (the node did not answer) since start.", stats.failed) +
        g("agglayer_worker_deposits_given_up_total", "counter", "Deposits the recorder gave up on after its tries since start.", stats.gaveUp) +
        g("agglayer_worker_deposit_recorder_pass_failures_total", "counter", "Passes of the recorder over a chain that failed since start.", stats.passFailures) +
        `# HELP agglayer_worker_deposit_recorder_blocks_behind Blocks between the recorder's place and the chain's head, per chain.\n# TYPE agglayer_worker_deposit_recorder_blocks_behind gauge\n` +
        [...behind].map(([id, n]) => `agglayer_worker_deposit_recorder_blocks_behind{network="${id}"} ${n}\n`).join("")
      );
    },
  };
}
