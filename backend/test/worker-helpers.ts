import { vi } from "vitest";
import type { BridgeLeaf, AggkitReads, InfoLeaf, ClaimProof, Settlement } from "../src/aggkit/client.js";
import { STATUSES, type StageRecord, type Transfer, type TransferStatus } from "../src/transfers/types.js";
import { createWorker, type Destination, type WorkerDeps } from "../src/worker/index.js";

export const ROME = 7;
export const BRIDGE = "0x00000000000000000000000000000000000000b1" as const;
const idx = (s: TransferStatus) => STATUSES.indexOf(s);

export function transfer(over: Partial<Transfer> = {}): Transfer {
  return {
    id: "00000000-0000-4000-8000-000000000001", direction: "in", originNetwork: 0, destinationNetwork: ROME, depositCount: 4, userAddress: "0x00000000000000000000000000000000000000a1",
    recipientAddress: "0x00000000000000000000000000000000000000a1", tokenOriginNetwork: 0, tokenAddress: "0x0000000000000000000000000000000000000000", amount: "1000",
    sourceTxHash: "0x5001", toSolanaWallet: false, fromSolanaWallet: false, bridgeKind: "agglayer", status: "sent", needsAttention: false, attentionReason: null, claimTxHash: null, stages: {}, createdAt: new Date(0), updatedAt: new Date(0), ...over,
  };
}

/** The store as the worker uses it, in memory: only forward moves apply, like the SQL's `status < new`. */
export function memoryStore(rows: Transfer[]) {
  const calls = { workQueue: [] as { status: TransferStatus; limit: number; leafType?: 0 | 1; after?: { updatedAt: Date; id: string } }[], advance: [] as { id: string; status: TransferStatus; from: TransferStatus | undefined; patch: unknown }[], attention: [] as { id: string; reason: string }[], cleared: [] as string[], touch: [] as string[] };
  // Oldest write first, like the SQL's ORDER BY updated_at: a write (an advance, an attention flag, a touch) sends a row to the back of the queue.
  const stamp = (r: Transfer | undefined) => void (r && (r.updatedAt = new Date(++clock)));
  let clock = 0;
  const store = {
    workQueue: vi.fn(async (status: TransferStatus, limit: number, leafType?: 0 | 1, after?: { updatedAt: Date; id: string }) => {
      calls.workQueue.push({ status, limit, ...(leafType !== undefined && { leafType }), ...(after && { after }) });
      // A row's place in the queue is the clock of its last write (updatedAt, which every write below sets), then its place in the list: the SQL's ORDER BY updated_at, id. `after` is a place the worker read: the rows beyond it.
      const place = (r: Transfer) => r.updatedAt.getTime() * 1000 + rows.indexOf(r);
      const beyond = after ? (r: Transfer) => place(r) > after.updatedAt.getTime() * 1000 + rows.findIndex((x) => x.id === after.id) : () => true;
      return rows.filter((r) => r.status === status && status !== "received" && (leafType === undefined || (r.leafType ?? 0) === leafType) && beyond(r)).sort((a, b) => place(a) - place(b)).slice(0, limit);
    }),
    advance: vi.fn(async (id: string, status: TransferStatus, patch: { claimTxHash?: string; txHash?: string | null; at?: Date; extra?: Record<string, string> } = {}) => {
      const r = rows.find((x) => x.id === id);
      calls.advance.push({ id, status, from: r?.status, patch });
      if (!r || idx(r.status) >= idx(status)) return null;
      const stage: StageRecord = { txHash: patch.txHash === undefined ? (patch.claimTxHash ?? null) : patch.txHash, at: (patch.at ?? new Date(0)).toISOString(), ...patch.extra };
      stamp(r);
      Object.assign(r, { status, needsAttention: false, attentionReason: null, claimTxHash: patch.claimTxHash ?? r.claimTxHash, stages: { ...r.stages, [status]: stage } });
      return r;
    }),
    markAttention: vi.fn(async (id: string, reason: string) => {
      calls.attention.push({ id, reason });
      const r = rows.find((x) => x.id === id);
      stamp(r);
      if (r) Object.assign(r, { needsAttention: true, attentionReason: reason });
      return r ?? null;
    }),
    clearAttention: vi.fn(async (id: string) => {
      calls.cleared.push(id);
      const r = rows.find((x) => x.id === id);
      stamp(r);
      if (r) Object.assign(r, { needsAttention: false, attentionReason: null });
      return r ?? null;
    }),
    touch: vi.fn(async (id: string) => {
      calls.touch.push(id);
      stamp(rows.find((x) => x.id === id));
    }),
  };
  return { store, calls, rows };
}

export const leaf = (over: Partial<BridgeLeaf> = {}): BridgeLeaf => ({
  depositCount: 4, txHash: "0x5001", blockTimestamp: 1000, blockFinalized: true, leafType: 0, globalIndex: 4n, originNetwork: 0, originAddress: "0x00000000000000000000000000000000000000bb",
  destinationNetwork: ROME, destinationAddress: "0x00000000000000000000000000000000000000a1", amount: 1000n, metadata: "0x", ...over,
});
const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as const;
export const proof = (): ClaimProof => ({ proofLocal: Array.from({ length: 32 }, () => hash(1)), proofRollup: Array.from({ length: 32 }, () => hash(2)), mainnetExitRoot: hash(3), rollupExitRoot: hash(4) });

/** An AggKit service that has indexed everything, until a test says otherwise. */
export function fakeReads(over: Partial<AggkitReads> = {}) {
  const l1: InfoLeaf = { index: 9, blockNumber: 55, timestamp: 2000, injectedAt: undefined };
  const injected: InfoLeaf = { index: 12, blockNumber: 60, timestamp: 2100, injectedAt: 2200 };
  const base = {
    bridge: vi.fn(async (): Promise<BridgeLeaf | undefined> => leaf()),
    l1InfoTreeIndex: vi.fn(async () => 9 as number | undefined),
    injectedLeaf: vi.fn(async (q: { networkId: number }) => (q.networkId === 0 ? l1 : injected) as InfoLeaf | undefined),
    claimProof: vi.fn(async () => proof() as ClaimProof | undefined),
    settlements: vi.fn(async (): Promise<Settlement[]> => [{ txHash: hash(0x5e), blockNumber: 55, blockTimestamp: 2000 }]),
  };
  return { ...base, ...over } as typeof base;
}

export function harness(rows: Transfer[], over: Partial<WorkerDeps> = {}) {
  const m = memoryStore(rows);
  const reads = fakeReads();
  const claimed = new Set<string>();
  const key = (q: { networkId: number; sourceNetwork: number; depositCount: number }) => `${q.networkId}/${q.sourceNetwork}/${q.depositCount}`;
  const destination = {
    isClaimed: vi.fn(async (q: Parameters<Destination["isClaimed"]>[0]) => claimed.has(key(q))),
    romeBalance: vi.fn(async (): Promise<bigint | undefined> => 5000n),
  };
  const sent: { to: string; data: string }[] = [];
  const claimer = {
    claim: vi.fn(async (call: { to: `0x${string}`; data: `0x${string}` }) => {
      sent.push(call);
      claimed.add(`${ROME}/0/4`);
      return hash(0xc1) as `0x${string}`;
    }),
    inFlight: vi.fn(async () => false),
  };
  let now = 1_000_000;
  const logs: { event: string; fields?: Record<string, unknown> }[] = [];
  const deps: WorkerDeps = {
    store: m.store, romeNetworkId: ROME, romeBridge: BRIDGE, inboundEnabled: () => true, autoClaim: () => null, readsFor: () => reads, destination, claimer,
    now: () => now, sleep: async (ms) => void (now += ms), log: (event, fields) => void logs.push({ event, ...(fields && { fields }) }),
    options: { batchSize: 50, tickTimeoutMs: 60_000, maxAttempts: 3, backoffBaseMs: 1000, backoffCapMs: 4000, proofIntervalMs: 500, visiblePolls: 3, pollMs: 10, idleMs: 0, waitIdleMs: 0 }, ...over,
  };
  const worker = createWorker(deps);
  return { ...m, reads, destination, claimer, sent, worker, deps, claimed, logs, clock: { advance: (ms: number) => void (now += ms), get: () => now }, hash };
}
