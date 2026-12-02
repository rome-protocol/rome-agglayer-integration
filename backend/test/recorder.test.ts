import { encodeAbiParameters, encodeEventTopics, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { ApiError, UpstreamError } from "../src/api/errors.js";
import { BRIDGE_EVENT } from "../src/api/record.js";
import type { ScanPositions } from "../src/db/scanpositions.js";
import { createDepositRecorder, RECORD_MAX_TRIES } from "../src/worker/recorder.js";
import type { Transfer } from "../src/transfers/types.js";

const ROME = 7;
const SEPOLIA = 9;
const BRIDGE = "0x00000000000000000000000000000000000000b1" as Hex;
const ZERO = "0x0000000000000000000000000000000000000000";
const tx = (n: number): Hex => `0x${n.toString(16).padStart(64, "0")}`;

interface Ev { leafType?: number; destination: number; count: number }
/** A BridgeEvent log as the node returns it, in a block, in a transaction. */
function logOf(block: number | undefined, hash: Hex, e: Ev) {
  const data = encodeAbiParameters(BRIDGE_EVENT.inputs, [e.leafType ?? 0, 1, ZERO as Hex, e.destination, ZERO as Hex, 10n, "0x", e.count]);
  return { topics: encodeEventTopics({ abi: [BRIDGE_EVENT] }) as Hex[], data, ...(block !== undefined && { block }), index: 0, tx: hash } as { topics: Hex[]; data: Hex; block?: number; index: number; tx: Hex };
}

function memoryPositions(initial: Record<string, number> = {}): ScanPositions & { map: Map<string, number> } {
  const map = new Map(Object.entries(initial));
  return { map, load: async (k) => map.get(k), save: async (k, n) => void map.set(k, n) };
}

/** One chain with a head and logs by block; `calls` are the (from, to) windows asked for. */
function setup(o: {
  logs?: ReturnType<typeof logOf>[];
  head?: number;
  known?: Hex[];
  record?: (network: number, hash: Hex) => Promise<void>;
  enabled?: (id: number) => boolean;
  messages?: boolean;
  positions?: ScanPositions & { map: Map<string, number> };
  networks?: number[];
  maxBlocksPerPass?: number;
  window?: number;
  lookbackBlocks?: number;
  marginBlocks?: number;
} = {}) {
  const calls: { networkId: number; fromBlock: number; toBlock: number }[] = [];
  const logs = o.logs ?? [];
  const reads = {
    blockNumber: async () => o.head ?? 1000,
    logs: async (networkId: number, q: { fromBlock: number; toBlock: number }) => {
      calls.push({ networkId, fromBlock: q.fromBlock, toBlock: q.toBlock });
      return logs.filter((l) => l.block === undefined || (l.block >= q.fromBlock && l.block <= q.toBlock));
    },
  };
  const positions = o.positions ?? memoryPositions();
  const record = vi.fn(o.record ?? (async () => undefined));
  const lines: { event: string; fields: Record<string, unknown> | undefined }[] = [];
  const rows = (hash: Hex): Transfer[] => (o.known ?? []).includes(hash) ? ([{ originNetwork: ROME, depositCount: Number(BigInt(hash)) }] as Transfer[]) : [];
  const recorder = createDepositRecorder({
    store: { bySourceTx: async (h: string) => rows(h as Hex) },
    record, reads, romeNetworkId: ROME, networks: () => o.networks ?? [ROME], bridgeOf: async () => BRIDGE, enabled: o.enabled ?? (() => true), messages: () => o.messages ?? false,
    positions, log: (event, fields) => void lines.push({ event, fields }),
    ...(o.maxBlocksPerPass !== undefined && { maxBlocksPerPass: o.maxBlocksPerPass }), ...(o.window !== undefined && { window: o.window }), ...(o.lookbackBlocks !== undefined && { lookbackBlocks: o.lookbackBlocks }),
    // The tests read to the head unless they test the margin.
    marginBlocks: o.marginBlocks ?? 0,
  });
  return { recorder, record, positions, calls, lines };
}

const KEY = `deposits:${ROME}:${BRIDGE}`;

describe("the deposit recorder", () => {
  it("records a send out of Rome the store does not have, and leaves one it already has alone", async () => {
    const t = setup({ logs: [logOf(990, tx(1), { destination: SEPOLIA, count: 1 }), logOf(995, tx(2), { destination: SEPOLIA, count: 2 })], known: [tx(1)] });
    await t.recorder.pass();
    expect(t.record.mock.calls).toEqual([[ROME, tx(2)]]);
    expect(t.recorder.metrics()).toMatch(/deposits_recorded_total 1/);
    expect(t.recorder.metrics()).toMatch(/deposits_known_total 1/);
  });

  it("takes from another chain only a deposit to Rome, and from Rome only a send to another chain", async () => {
    const t = setup({ networks: [SEPOLIA], logs: [logOf(990, tx(1), { destination: ROME, count: 1 }), logOf(991, tx(2), { destination: 3, count: 2 })] });
    await t.recorder.pass();
    expect(t.record.mock.calls).toEqual([[SEPOLIA, tx(1)]]);
    const rome = setup({ logs: [logOf(990, tx(3), { destination: ROME, count: 3 }), logOf(991, tx(4), { destination: SEPOLIA, count: 4 })] });
    await rome.recorder.pass();
    expect(rome.record.mock.calls).toEqual([[ROME, tx(4)]]);
  });

  it("reads nothing and keeps no place for a direction whose switch is off, and catches up from the kept place when it goes on", async () => {
    let on = false;
    const positions = memoryPositions({ [KEY]: 900 });
    const t = setup({ positions, enabled: () => on, logs: [logOf(950, tx(1), { destination: SEPOLIA, count: 1 })] });
    await t.recorder.pass();
    expect([t.calls, t.record.mock.calls, positions.map.get(KEY)]).toEqual([[], [], 900]);
    on = true;
    await t.recorder.pass();
    expect(t.record.mock.calls).toEqual([[ROME, tx(1)]]);
    expect(positions.map.get(KEY)).toBe(1001);
  });

  it("starts a chain with no kept place at the lookback behind the head, keeps the place after each pass and goes on from it", async () => {
    const t = setup({ head: 1000, lookbackBlocks: 100, logs: [logOf(850, tx(1), { destination: SEPOLIA, count: 1 }), logOf(950, tx(2), { destination: SEPOLIA, count: 2 })] });
    await t.recorder.pass();
    expect(t.calls[0]?.fromBlock).toBe(900);
    expect(t.record.mock.calls).toEqual([[ROME, tx(2)]]);
    expect(t.positions.map.get(KEY)).toBe(1001);
    t.calls.length = 0;
    await t.recorder.pass();
    // Nothing new: no read at all.
    expect(t.calls).toEqual([]);
  });

  it("bounds a pass to maxBlocksPerPass and reads in windows no wider than the window, a catch-up taking several passes", async () => {
    const positions = memoryPositions({ [KEY]: 0 });
    const t = setup({ positions, head: 1000, maxBlocksPerPass: 400, window: 150, logs: [logOf(900, tx(1), { destination: SEPOLIA, count: 1 })] });
    await t.recorder.pass();
    expect(Math.max(...t.calls.map((c) => c.toBlock - c.fromBlock + 1))).toBeLessThanOrEqual(150);
    expect(Math.max(...t.calls.map((c) => c.toBlock))).toBe(399);
    expect(positions.map.get(KEY)).toBe(400);
    expect(t.record).not.toHaveBeenCalled();
    await t.recorder.pass();
    expect(positions.map.get(KEY)).toBe(800);
    await t.recorder.pass();
    expect(t.record.mock.calls).toEqual([[ROME, tx(1)]]);
    expect(positions.map.get(KEY)).toBe(1001);
    expect(t.recorder.metrics()).toMatch(/blocks_behind\{network="7"\} 0/);
  });

  it("holds the place at a transaction the node could not answer for, tries it again, and records it once the node does", async () => {
    let up = false;
    const positions = memoryPositions({ [KEY]: 900 });
    const t = setup({ positions, logs: [logOf(950, tx(1), { destination: SEPOLIA, count: 1 }), logOf(960, tx(2), { destination: SEPOLIA, count: 2 })], record: async (_n, h) => {
      if (h === tx(1) && !up) throw new UpstreamError(new Error("node down"));
    } });
    await t.recorder.pass();
    // tx(2) is recorded, the place stays at tx(1)'s block, the failure is said.
    expect(t.record.mock.calls.map((c) => c[1])).toEqual([tx(1), tx(2)]);
    expect(positions.map.get(KEY)).toBe(950);
    expect(t.lines.map((l) => l.event)).toContain("deposit record failed");
    up = true;
    await t.recorder.pass();
    expect(positions.map.get(KEY)).toBe(1001);
  });

  it("gives up on a transaction after its tries (said), so one never holds the place for good", async () => {
    const positions = memoryPositions({ [KEY]: 900 });
    const t = setup({ positions, logs: [logOf(950, tx(1), { destination: SEPOLIA, count: 1 })], record: async () => { throw new ApiError(404, "tx_not_found", "not mined"); } });
    for (let i = 0; i < RECORD_MAX_TRIES - 1; i++) {
      await t.recorder.pass();
      expect(positions.map.get(KEY)).toBe(950);
    }
    await t.recorder.pass();
    expect(positions.map.get(KEY)).toBe(1001);
    expect(t.lines.map((l) => l.event)).toContain("deposit given up");
  });

  it("retries a node that cannot answer without limit, the place held and the failure counted, and gives up only on a 404", async () => {
    const positions = memoryPositions({ [KEY]: 900 });
    const t = setup({ positions, logs: [logOf(950, tx(1), { destination: SEPOLIA, count: 1 })], record: async () => { throw new UpstreamError(new Error("receipt node 503")); } });
    for (let i = 0; i < RECORD_MAX_TRIES * 2; i++) await t.recorder.pass();
    expect(positions.map.get(KEY)).toBe(950);
    expect(t.lines.map((l) => l.event)).not.toContain("deposit given up");
    expect(t.recorder.metrics()).toMatch(new RegExp(`deposit_record_failures_total ${RECORD_MAX_TRIES * 2}`));
  });

  it("reads only to the head less the margin, so blocks a lagging log replica lacks are never passed", async () => {
    const positions = memoryPositions({ [KEY]: 900 });
    const t = setup({ positions, head: 1000, marginBlocks: 10, logs: [logOf(995, tx(1), { destination: SEPOLIA, count: 1 })] });
    await t.recorder.pass();
    expect(Math.max(...t.calls.map((c) => c.toBlock))).toBe(990);
    expect(positions.map.get(KEY)).toBe(991);
    expect(t.record).not.toHaveBeenCalled();
    expect(t.recorder.metrics()).toMatch(/blocks_behind\{network="7"\} 0/);
  });

  it("waits a pass for a head a little behind the kept place, and starts again from the lookback only for a place far beyond the head", async () => {
    const positions = memoryPositions({ [KEY]: 1003 });
    const head = 1000;
    const t = setup({ positions, head, lookbackBlocks: 100, marginBlocks: 2, logs: [logOf(1001, tx(1), { destination: SEPOLIA, count: 1 })] });
    await t.recorder.pass();
    // The head (1000) is behind the kept place (1003): nothing is read, the place stays, no deposit is read again.
    expect([t.calls, positions.map.get(KEY), t.lines.map((l) => l.event)]).toEqual([[], 1003, []]);
    const far = setup({ positions: memoryPositions({ [KEY]: 5000 }), head, lookbackBlocks: 100, marginBlocks: 2, logs: [logOf(950, tx(2), { destination: SEPOLIA, count: 2 })] });
    await far.recorder.pass();
    expect(far.calls[0]?.fromBlock).toBe(898);
    expect(far.record.mock.calls).toEqual([[ROME, tx(2)]]);
  });

  it("holds the place at the start of the window for a failed log that has no block number, never at block 0", async () => {
    const positions = memoryPositions({ [KEY]: 900 });
    const t = setup({ positions, logs: [logOf(undefined, tx(1), { destination: SEPOLIA, count: 1 })], record: async () => { throw new UpstreamError(new Error("node down")); } });
    await t.recorder.pass();
    expect(positions.map.get(KEY)).toBe(900);
  });

  it("skips and says a transaction the record path refuses as not a deposit it takes (a 400), and goes on", async () => {
    const positions = memoryPositions({ [KEY]: 900 });
    const t = setup({ positions, logs: [logOf(950, tx(1), { destination: SEPOLIA, count: 1 }), logOf(951, tx(2), { destination: SEPOLIA, count: 2 })], record: async (_n, h) => {
      if (h === tx(1)) throw new ApiError(400, "bad_tx", "That transaction is not one deposit.");
    } });
    await t.recorder.pass();
    expect(positions.map.get(KEY)).toBe(1001);
    expect(t.lines.find((l) => l.event === "deposit not recorded")?.fields).toMatchObject({ tx: tx(1), reason: "That transaction is not one deposit." });
    expect(t.record).toHaveBeenCalledTimes(2);
  });

  it("takes a message leaf only with messages on, and records a token and its message of one transaction once", async () => {
    const logs = [logOf(950, tx(1), { destination: SEPOLIA, count: 1 }), logOf(950, tx(1), { leafType: 1, destination: SEPOLIA, count: 2 }), logOf(951, tx(2), { leafType: 1, destination: SEPOLIA, count: 3 })];
    const off = setup({ logs });
    await off.recorder.pass();
    expect(off.record.mock.calls).toEqual([[ROME, tx(1)]]);
    const on = setup({ logs, messages: true });
    await on.recorder.pass();
    expect(on.record.mock.calls).toEqual([[ROME, tx(1)], [ROME, tx(2)]]);
  });

  it("a chain that fails to read is said and does not stop the next chain", async () => {
    const lines: string[] = [];
    const record = vi.fn(async () => undefined);
    const recorder = createDepositRecorder({
      store: { bySourceTx: async () => [] }, record, romeNetworkId: ROME, networks: () => [SEPOLIA, ROME], bridgeOf: async () => BRIDGE, enabled: () => true, messages: () => false, positions: memoryPositions({ [KEY]: 900 }),
      reads: { blockNumber: async () => 1000, logs: async (id: number) => (id === SEPOLIA ? Promise.reject(new Error("node down")) : [logOf(990, tx(1), { destination: SEPOLIA, count: 1 })]) },
      log: (event) => void lines.push(event),
    });
    await recorder.pass();
    expect(lines).toContain("deposit recorder pass failed");
    expect(record.mock.calls).toEqual([[ROME, tx(1)]]);
  });
});
