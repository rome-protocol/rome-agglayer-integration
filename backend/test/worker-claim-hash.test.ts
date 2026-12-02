import { describe, expect, it, vi } from "vitest";
import type { Transfer } from "../src/transfers/types.js";
import { ROME, harness, leaf, transfer } from "./worker-helpers.js";

// AGGLAYER_CLAIM_DETAILS: a claimed or received stage written without a claim transaction asks the destination's bridge service for the claim, once for the row.
const ETH = 0;
const HASH = `0x${"ab".repeat(32)}`;
const GI = 18446744073709551620n;
/** A token transfer out of Rome that someone else has claimed on Ethereum: the chain says claimed, and the record has no claim transaction. */
const row = (over: Partial<Transfer> = {}): Transfer => transfer({ originNetwork: ROME, destinationNetwork: ETH, status: "ready_to_claim", stages: { ready_to_claim: { txHash: null, at: new Date(0).toISOString() } }, ...over });

function setup(rows: Transfer[], o: { on?: boolean; claim?: (q: { networkId: number; globalIndex: bigint }) => Promise<{ txHash: string } | undefined>; noClaimRead?: boolean } = {}) {
  const claim = vi.fn(o.claim ?? (async () => ({ txHash: HASH })));
  const h = harness(rows, { claimDetails: () => o.on !== false });
  const theirs = { ...h.reads, bridge: vi.fn(async () => leaf({ globalIndex: GI, originNetwork: ROME, destinationNetwork: ETH })), ...(o.noClaimRead !== true && { claim }) };
  h.deps.readsFor = () => theirs as never;
  // the chain says every row is claimed
  h.destination.isClaimed.mockResolvedValue(true);
  return { ...h, claim };
}

describe("8.3 the claim hash", () => {
  it("a claim seen without a hash gets one: the claimed stage and the row carry it, the read was for the leaf's global index on the destination, and the attempt is marked", async () => {
    const r = row();
    const s = setup([r]);
    await s.worker.tick();
    expect(s.claim).toHaveBeenCalledTimes(1);
    expect(s.claim).toHaveBeenCalledWith({ networkId: ETH, globalIndex: GI });
    expect(r.status).toBe("received");
    expect(r.claimTxHash).toBe(HASH);
    expect(r.stages.claimed).toMatchObject({ txHash: HASH, hashRead: "found" });
    expect(r.stages.received?.txHash).toBe(HASH);
  });

  it("a failed read leaves the stage as it was (no hash) and marks the row", async () => {
    const r = row();
    const s = setup([r], { claim: async () => { throw new Error("the bridge service did not answer"); } });
    await s.worker.tick();
    expect(r.status).toBe("received");
    expect(r.claimTxHash).toBeNull();
    expect(r.stages.claimed).toMatchObject({ txHash: null, hashRead: "failed" });
    expect(s.claim).toHaveBeenCalledTimes(1);
  });

  it("a read that finds none marks the row, and the next write (received) does not ask again", async () => {
    const r = row();
    const s = setup([r], { claim: async () => undefined });
    await s.worker.tick();
    expect(r.stages.claimed).toMatchObject({ txHash: null, hashRead: "none" });
    expect(r.stages.received?.txHash).toBeNull();
    expect(s.claim).toHaveBeenCalledTimes(1);
  });

  it("a marked row is not read again on any later pass, found or not", async () => {
    // a row at claimed whose stage is marked, waiting for the received write
    const marked = row({ status: "claimed", stages: { claimed: { txHash: null, at: new Date(0).toISOString(), hashRead: "none" } as never } });
    const s = setup([marked]);
    await s.worker.tick();
    await s.worker.tick();
    expect(marked.status).toBe("received");
    expect(s.claim).not.toHaveBeenCalled();
  });

  it("a row that has a hash is not read", async () => {
    const r = row({ claimTxHash: HASH });
    const s = setup([r]);
    await s.worker.tick();
    expect(r.status).toBe("received");
    expect(s.claim).not.toHaveBeenCalled();
  });

  it("a row first seen at claimed with no hash and no mark is read once, at the received write", async () => {
    const r = row({ status: "claimed", stages: { claimed: { txHash: null, at: new Date(0).toISOString() } } });
    const s = setup([r]);
    await s.worker.tick();
    expect(s.claim).toHaveBeenCalledTimes(1);
    expect(r.stages.received).toMatchObject({ txHash: HASH, hashRead: "found" });
    expect(r.claimTxHash).toBe(HASH);
  });

  it("the switch OFF changes nothing: no read, no mark, the stage as today", async () => {
    const r = row();
    const s = setup([r], { on: false });
    await s.worker.tick();
    expect(s.claim).not.toHaveBeenCalled();
    expect(r.stages.claimed).toEqual({ txHash: null, at: expect.any(String) });
    expect(r.claimTxHash).toBeNull();
  });

  it("a destination whose bridge service has no claims read is not asked, and the row is not marked", async () => {
    const r = row();
    const s = setup([r], { noClaimRead: true });
    await s.worker.tick();
    expect(r.status).toBe("received");
    expect(r.stages.claimed).toEqual({ txHash: null, at: expect.any(String) });
  });
});

// The window (AGGLAYER_CLAIM_HASH_WINDOW_SECONDS): the bridge service may not have indexed a claim in the seconds after it, so a miss is no mark while the window is open.
const WINDOW_MS = 120_000;
function windowed(rows: Transfer[], o: { windowMs?: number; claim?: (q: { networkId: number; globalIndex: bigint }) => Promise<{ txHash: string } | undefined> } = {}) {
  const claim = vi.fn(o.claim ?? (async () => undefined));
  const h = harness(rows, { claimDetails: () => true, options: { batchSize: 50, tickTimeoutMs: 60_000, maxAttempts: 3, backoffBaseMs: 1000, backoffCapMs: 4000, proofIntervalMs: 500, visiblePolls: 3, pollMs: 10, idleMs: 0, waitIdleMs: 0, claimHashWindowMs: o.windowMs ?? WINDOW_MS } });
  const theirs = { ...h.reads, bridge: vi.fn(async () => leaf({ globalIndex: GI, originNetwork: ROME, destinationNetwork: ETH })), claim };
  h.deps.readsFor = () => theirs as never;
  h.destination.isClaimed.mockResolvedValue(true);
  // a stage is written at the clock's time, as the store writes it, so the window is measured from the claimed stage
  const advance = h.store.advance.getMockImplementation()!;
  h.store.advance.mockImplementation(async (id, status, patch = {}) => advance(id, status, { ...patch, at: patch.at ?? new Date(h.clock.get()) }));
  return { ...h, claim };
}
const settled = (over: Partial<Transfer> = {}): Transfer => transfer({ originNetwork: ROME, destinationNetwork: ETH, status: "settled", ...over });

describe("the claim hash window", () => {
  it("a settled row whose claim has no hash yet ends at Claimed (not Ready to claim), unmarked, and is asked again on the next visit", async () => {
    const r = settled();
    const s = windowed([r]);
    await s.worker.tick();
    expect(r.status).toBe("claimed");
    expect(r.stages.claimed).toEqual({ txHash: null, at: expect.any(String) });
    expect(r.stages.ready_to_claim).toBeUndefined();
    // into claimed, the received step in the same visit, and the Claimed queue's visit later in the same tick: asked each time
    const first = s.claim.mock.calls.length;
    expect(first).toBeGreaterThanOrEqual(2);
    await s.worker.tick();
    expect(s.claim.mock.calls.length).toBeGreaterThan(first);
    expect(r.status).toBe("claimed");
  });

  it("a read that misses on both steps and then hits, on a later visit, writes the hash on the received stage as found (the claimed stage keeps no hash)", async () => {
    let n = 0;
    const r = row();
    const s = windowed([r], { claim: async () => (++n < 4 ? undefined : { txHash: HASH }) });
    await s.worker.tick();
    expect(r.status).toBe("claimed");
    expect(r.stages.claimed).toEqual({ txHash: null, at: expect.any(String) });
    s.clock.advance(15_000);
    await s.worker.tick();
    expect(s.claim).toHaveBeenCalledTimes(4);
    expect(r.status).toBe("received");
    expect(r.claimTxHash).toBe(HASH);
    expect(r.stages.received).toMatchObject({ txHash: HASH, hashRead: "found" });
    expect(r.stages.claimed).toMatchObject({ txHash: null });
  });

  it("a hit on the step into claimed carries the hash and marks it found, as the first-try rows do", async () => {
    const r = row();
    const s = windowed([r], { claim: async () => ({ txHash: HASH }) });
    await s.worker.tick();
    expect(s.claim).toHaveBeenCalledTimes(1);
    expect(r.stages.claimed).toMatchObject({ txHash: HASH, hashRead: "found" });
    expect(r.status).toBe("received");
  });

  it("a read that never hits holds the row at Claimed for the window, then marks none and moves on to received", async () => {
    const r = row();
    const s = windowed([r]);
    await s.worker.tick();
    s.clock.advance(WINDOW_MS - 1_000);
    await s.worker.tick();
    expect(r.status).toBe("claimed");
    s.clock.advance(1_000);
    await s.worker.tick();
    expect(r.status).toBe("received");
    expect(r.claimTxHash).toBeNull();
    expect(r.stages.received).toMatchObject({ txHash: null, hashRead: "none" });
    const asked = s.claim.mock.calls.length;
    await s.worker.tick();
    expect(s.claim).toHaveBeenCalledTimes(asked);
  });

  it("a read that throws inside the window holds the row at Claimed like a miss, and past it marks the row failed", async () => {
    const r = row();
    const s = windowed([r], { claim: async () => { throw new Error("the bridge service did not answer"); } });
    await s.worker.tick();
    expect(r.status).toBe("claimed");
    expect(r.stages.claimed).toEqual({ txHash: null, at: expect.any(String) });
    s.clock.advance(WINDOW_MS);
    await s.worker.tick();
    expect(r.status).toBe("received");
    expect(r.stages.received).toMatchObject({ txHash: null, hashRead: "failed" });
  });

  it("a row first seen at Claimed with no claimed time to measure from is marked at once, as without a window", async () => {
    const r = row({ status: "claimed", stages: { claimed: { txHash: null, at: "not a time" } } });
    const s = windowed([r]);
    await s.worker.tick();
    expect(r.status).toBe("received");
    expect(r.stages.received).toMatchObject({ hashRead: "none" });
  });

  it("window 0 is today's behaviour exactly: a miss on the step into claimed is the mark, the row goes on to received, and nothing is asked again", async () => {
    const r = settled();
    const s = windowed([r], { windowMs: 0 });
    await s.worker.tick();
    expect(r.status).toBe("received");
    expect(r.stages.claimed).toMatchObject({ txHash: null, hashRead: "none" });
    expect(s.claim).toHaveBeenCalledTimes(1);
    await s.worker.tick();
    expect(s.claim).toHaveBeenCalledTimes(1);
  });

  it("a marked or hashed row is not held, whatever the window says", async () => {
    const marked = row({ id: "00000000-0000-4000-8000-0000000000b1", status: "claimed", stages: { claimed: { txHash: null, at: new Date(1_000_000).toISOString(), hashRead: "none" } as never } });
    const hashed = row({ id: "00000000-0000-4000-8000-0000000000b2", claimTxHash: HASH });
    const s = windowed([marked, hashed]);
    await s.worker.tick();
    expect(marked.status).toBe("received");
    expect(hashed.status).toBe("received");
    expect(s.claim).not.toHaveBeenCalled();
  });

  it("claimDetails off: no read, no hold, whatever the window says", async () => {
    const r = row();
    const s = windowed([r]);
    s.deps.claimDetails = () => false;
    await s.worker.tick();
    expect(s.claim).not.toHaveBeenCalled();
    expect(r.status).toBe("received");
  });

  it("a Solana wallet's row to Rome is never held at Claimed (Ready to move): the step into claimed is written unmarked, and the move reads once more in that visit and marks a miss at once", async () => {
    // Ready to claim on Rome for a Solana wallet, the receiver's own claim on the chain; the Rome account held 4000 before it, shows 5000 after the claim, and drops by the amount on the move.
    const r = transfer({ status: "ready_to_claim", toSolanaWallet: true, amount: "1000", stages: { ready_to_claim: { txHash: null, at: new Date(0).toISOString(), balance: "4000", holder: "", scale: "1" } as never } });
    const s = windowed([r]);
    s.deps.receiveEnabled = () => true;
    s.deps.readsFor = () => ({ ...s.reads, bridge: vi.fn(async () => leaf({ globalIndex: GI })), claim: s.claim }) as never;
    s.destination.romeBalance.mockImplementation(async () => (r.status === "ready_to_claim" ? 5000n : 4000n));
    await s.worker.tick();
    // the claimed stage was written with no mark (never held: the chain says it is claimed)...
    expect(s.store.advance.mock.calls.filter((c) => c[1] === "claimed")).toHaveLength(1);
    expect(r.stages.claimed).toEqual(expect.not.objectContaining({ hashRead: expect.anything() }));
    //... and the move read once more, found none, and marked it in the same visit: no hold
    expect(s.claim).toHaveBeenCalledTimes(2);
    expect(r.status).toBe("received");
    expect(r.stages.received).toMatchObject({ txHash: null, hashRead: "none" });
  });

  it("a Solana wallet's row to Rome found at Claimed is never held either: a miss marks it at once", async () => {
    // Claimed on Rome to a Solana wallet's account: the move shows as the account's balance going down.
    const r = transfer({ status: "claimed", toSolanaWallet: true, amount: "1000", stages: { claimed: { txHash: null, at: new Date(1_000_000).toISOString(), balance: "6000" } } });
    const s = windowed([r]);
    s.deps.readsFor = () => ({ ...s.reads, bridge: vi.fn(async () => leaf({ globalIndex: GI })), claim: s.claim }) as never;
    await s.worker.tick();
    expect(s.claim).toHaveBeenCalledTimes(1);
    expect(r.status).toBe("received");
    expect(r.stages.received).toMatchObject({ txHash: null, hashRead: "none" });
  });

  it("a claimed time ahead of the worker's clock is no time to measure: the miss is marked at once, as with no claimed time", async () => {
    const r = row({ status: "claimed", stages: { claimed: { txHash: null, at: new Date(10_000_000).toISOString() } } });
    const s = windowed([r]);
    expect(s.clock.get()).toBeLessThan(10_000_000);
    await s.worker.tick();
    expect(r.status).toBe("received");
    expect(r.stages.received).toMatchObject({ hashRead: "none" });
  });
});
