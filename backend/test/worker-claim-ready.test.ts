import { describe, expect, it } from "vitest";
import { ROME, fakeReads, harness, leaf, transfer } from "./worker-helpers.js";

// Lesson 2 of the AggLayer bridge study: "Ready to claim" on another L2 means the destination has injected a global exit root that covers the deposit.
// Ethereum (network 0) and Rome keep what they had. The destination here is network 9, the origin is Rome (7), the deposit's L1 info tree index is 9.
const out = (over: Parameters<typeof transfer>[0] = {}) => transfer({ direction: "out", originNetwork: ROME, destinationNetwork: 9, status: "settled", ...over });

/** The origin's service is `own`; network 9 has a service of its own (`theirs`) unless a test takes it away. */
function twoServices(o: { theirs?: ReturnType<typeof fakeReads> | undefined } = {}) {
  const own = fakeReads({ bridge: async () => leaf({ originNetwork: ROME, destinationNetwork: 9 }) });
  const theirs = "theirs" in o ? o.theirs : fakeReads();
  return { own, theirs, readsFor: (n: number) => (n === 9 ? theirs : own) };
}

describe("settled to ready to claim, on a chain that is neither Ethereum nor Rome", () => {
  it("waits while the destination's bridge service has injected no root at or after the deposit's index, then moves on", async () => {
    const s = twoServices();
    s.theirs!.injectedLeaf.mockResolvedValue(undefined);
    const h = harness([out()], { readsFor: s.readsFor });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
    expect(h.calls.attention).toHaveLength(0);
    // Asked of the destination's own service, at the deposit's L1 info tree index (9 in the fake).
    expect(s.theirs!.injectedLeaf).toHaveBeenCalledWith({ networkId: 9, leafIndex: 9 });
    // The destination injects it: the same row, the next visit.
    s.theirs!.injectedLeaf.mockResolvedValue({ index: 12, blockNumber: 60, timestamp: 2100, injectedAt: 2200 });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
  });

  it("a claim already on the chain wins: the row moves on whatever the destination has injected", async () => {
    const s = twoServices();
    s.theirs!.injectedLeaf.mockResolvedValue(undefined);
    const h = harness([out()], { readsFor: s.readsFor });
    h.claimed.add(`9/${ROME}/4`);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
  });

  it("a chain that claims for the user still stays settled until its bridge says claimed", async () => {
    const s = twoServices();
    const h = harness([out()], { readsFor: s.readsFor, autoClaim: (n) => n === 9 });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
  });

  it("Ethereum is unchanged: ready to claim at once, and no injection is asked of anyone", async () => {
    const s = twoServices();
    const h = harness([out({ destinationNetwork: 0 })], { readsFor: s.readsFor });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(s.own.injectedLeaf).not.toHaveBeenCalled();
    expect(s.theirs!.injectedLeaf).not.toHaveBeenCalled();
  });

  it("Rome is unchanged: with Receive on, the receiver's row is ready to claim at once", async () => {
    const s = twoServices();
    const h = harness([transfer({ originNetwork: 9, destinationNetwork: ROME, status: "settled" })], { readsFor: s.readsFor, receiveEnabled: () => true });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(s.theirs!.injectedLeaf).not.toHaveBeenCalled();
  });

  it("an injected leaf older than the deposit's index is not enough", async () => {
    const s = twoServices();
    s.theirs!.injectedLeaf.mockResolvedValue({ index: 8, blockNumber: 60, timestamp: 2100, injectedAt: 2200 });
    const h = harness([out()], { readsFor: s.readsFor });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
  });

  it("a row that comes up from sent to settled to ready to claim in one visit is held at settled the same way", async () => {
    const s = twoServices();
    s.theirs!.injectedLeaf.mockResolvedValue(undefined);
    const h = harness([out({ status: "certified" })], { readsFor: s.readsFor });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
  });
});

describe("a destination whose bridge service cannot answer: the row is held, never marked ready", () => {
  it("no bridge service for the destination: held, because the claim route could not build the claim without it", async () => {
    const s = twoServices({ theirs: undefined });
    const h = harness([out()], { readsFor: s.readsFor });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
    expect(s.own.injectedLeaf).not.toHaveBeenCalled();
  });

  it("a read that fails is never a yes: the row stays settled and the failure is counted", async () => {
    const s = twoServices();
    s.theirs!.injectedLeaf.mockRejectedValue(new Error("bridge service unreachable"));
    const h = harness([out()], { readsFor: s.readsFor });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
    expect(h.logs.some((l) => l.event === "transfer failed")).toBe(true);
  });

  it("the origin's own read failing is held too", async () => {
    const s = twoServices();
    s.own.l1InfoTreeIndex.mockRejectedValue(new Error("origin service down"));
    const h = harness([out()], { readsFor: s.readsFor });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
  });
});
