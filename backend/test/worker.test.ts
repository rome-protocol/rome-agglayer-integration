import { decodeFunctionData, toFunctionSelector } from "viem";
import { describe, expect, it, vi } from "vitest";
import { createWorker } from "../src/worker/index.js";
import { workerBridgeAbi } from "../src/worker/abis.js";
import { romeRpc } from "../src/worker/env.js";
import { BRIDGE, ROME, fakeReads, harness, leaf, transfer } from "./worker-helpers.js";

const tickUntilQuiet = async (h: ReturnType<typeof harness>, n = 3) => {
  for (let i = 0; i < n; i++) await h.worker.tick();
};

describe("claim worker: inbound to Rome", () => {
  it("claims a ready transfer once, then moves it to claimed and received", async () => {
    const h = harness([transfer()]);
    await tickUntilQuiet(h);
    expect(h.sent).toHaveLength(1);
    expect(h.rows[0]).toMatchObject({ status: "received", claimTxHash: h.hash(0xc1) });
    expect(h.rows[0]!.stages.claimed?.txHash).toBe(h.hash(0xc1));
    expect(h.rows[0]!.stages.settled).toMatchObject({ txHash: "0x5001" });
    expect(h.sent[0]!.to).toBe(BRIDGE);
    expect(decodeFunctionData({ abi: workerBridgeAbi, data: h.sent[0]!.data as `0x${string}` }).functionName).toBe("claimAsset");
  });

  it("builds the claim from the first injected leaf at or after the deposit's index, not the deposit's own", async () => {
    const h = harness([transfer({ status: "settled" })]);
    await h.worker.tick();
    expect(h.reads.injectedLeaf).toHaveBeenCalledWith({ networkId: ROME, leafIndex: 9 });
    expect(h.reads.claimProof).toHaveBeenCalledWith({ networkId: 0, leafIndex: 12, depositCount: 4 });
    const { args } = decodeFunctionData({ abi: workerBridgeAbi, data: h.sent[0]!.data as `0x${string}` });
    expect(args![2]).toBe(4n); // the global index from /bridges
    expect(args![9]).toBe(1000n);
  });

  it("sends a message leaf as claimMessage", async () => {
    const h = harness([transfer({ status: "settled" })]);
    h.reads.bridge.mockResolvedValue(leaf({ leafType: 1 }));
    await h.worker.tick();
    expect(decodeFunctionData({ abi: workerBridgeAbi, data: h.sent[0]!.data as `0x${string}` }).functionName).toBe("claimMessage");
  });

  it("a deposit from another AggLayer chain reads that chain's bridge service, with the injection from ours", async () => {
    const own = fakeReads();
    const theirs = fakeReads({ bridge: async () => leaf({ originNetwork: 9, depositCount: 4 }) });
    const h = harness([transfer({ originNetwork: 9, status: "settled" })], { readsFor: (n) => (n === 9 ? theirs : own) });
    await h.worker.tick();
    expect(theirs.claimProof).toHaveBeenCalledWith({ networkId: 9, leafIndex: 12, depositCount: 4 });
    expect(own.injectedLeaf).toHaveBeenCalledWith({ networkId: ROME, leafIndex: 9 });
    expect(own.claimProof).not.toHaveBeenCalled();
  });

  it("waits, with no claim and no failure, while the proof is not ready", async () => {
    const h = harness([transfer({ status: "settled" })]);
    h.reads.injectedLeaf.mockResolvedValue(undefined);
    await tickUntilQuiet(h);
    expect(h.sent).toHaveLength(0);
    expect(h.calls.attention).toHaveLength(0);
    expect(h.rows[0]!.status).toBe("settled");
  });

  it("a restart mid-claim does not claim twice: the chain already says claimed", async () => {
    const h = harness([transfer({ status: "settled" })]);
    // The first process sends the claim and dies before it can write the stage.
    h.store.advance.mockRejectedValueOnce(new Error("process killed"));
    await h.worker.tick();
    expect(h.sent).toHaveLength(1);
    // A new process, no memory of the first.
    const restarted = createWorker(h.deps);
    await restarted.tick();
    await restarted.tick();
    expect(h.sent).toHaveLength(1);
    expect(h.rows[0]!.status).toBe("received");
  });

  it("a restart while the claim is still in the pool waits for it", async () => {
    const h = harness([transfer({ status: "settled" })]);
    h.claimer.inFlight.mockResolvedValue(true);
    await tickUntilQuiet(h);
    expect(h.sent).toHaveLength(0);
    expect(h.calls.attention).toHaveLength(0);
  });

  it("waits until the claim is visible on the chain before it writes claimed (a stale node right after the claim)", async () => {
    const h = harness([transfer({ status: "settled" })]);
    let reads = 0;
    h.destination.isClaimed.mockImplementation(async () => (reads++ > 2));
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
    expect(reads).toBeGreaterThan(3);
    // Never visible in time: the stage waits for the next tick instead of failing.
    const slow = harness([transfer({ status: "settled" })]);
    slow.destination.isClaimed.mockResolvedValue(false);
    await slow.worker.tick();
    expect(slow.rows[0]!.status).toBe("settled");
    expect(slow.calls.attention).toHaveLength(0);
    slow.destination.isClaimed.mockResolvedValue(true);
    await slow.worker.tick();
    expect(slow.rows[0]).toMatchObject({ status: "received", claimTxHash: slow.hash(0xc1) });
    expect(slow.rows[0]!.stages.claimed?.txHash).toBe(slow.hash(0xc1));
  });

  it("retries a failed claim with backoff, then flags needs attention without a URL in the reason, and keeps trying", async () => {
    const h = harness([transfer({ status: "settled" })]);
    h.claimer.claim.mockRejectedValue(new Error("eth_estimateGas: HTTP 500 from https://rome.example/rpc?key=SECRET"));
    await h.worker.tick();
    expect(h.claimer.claim).toHaveBeenCalledTimes(1);
    await h.worker.tick(); // inside the backoff: not tried
    expect(h.claimer.claim).toHaveBeenCalledTimes(1);
    h.clock.advance(1000);
    await h.worker.tick();
    expect(h.claimer.claim).toHaveBeenCalledTimes(2);
    expect(h.calls.attention).toHaveLength(0);
    h.clock.advance(2000);
    await h.worker.tick();
    expect(h.claimer.claim).toHaveBeenCalledTimes(3);
    expect(h.rows[0]).toMatchObject({ needsAttention: true, status: "settled" });
    expect(h.rows[0]!.attentionReason).toContain("[url]");
    expect(h.rows[0]!.attentionReason).not.toMatch(/SECRET|rome\.example/);
    // Still tried, at the capped interval; a success clears the flag.
    h.claimer.claim.mockImplementation(async () => { h.claimed.add(`${ROME}/0/4`); return h.hash(0xc1); });
    h.clock.advance(4000);
    await h.worker.tick();
    expect(h.rows[0]).toMatchObject({ needsAttention: false, status: "received" });
  });

  // The Rome proxy's shape: code 3, the message holds the revert's arguments with no selector and no 0x, and the selector is only in `data`. romeRpc carries the data on.
  const proxyError = async (args: string, selector = toFunctionSelector("RecipientRefused(address)")): Promise<Error> => {
    const doFetch = (async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: 3, message: `execution reverted: ${args}`, data: `${selector}${args}` } }))) as unknown as typeof fetch;
    return (await romeRpc("https://rome.example", doFetch)("eth_estimateGas", [{}]).then(() => null, (e: unknown) => e)) as Error;
  };
  const ZERO_WORD = "0".repeat(64);

  it("a claim to the zero address, as the Rome proxy words it (message: the argument only; data: selector and argument), is permanent: flagged at once, never tried again, however long it waits", async () => {
    const log = vi.fn();
    const h = harness([transfer({ status: "settled" })], { log });
    h.claimer.claim.mockRejectedValue(await proxyError(ZERO_WORD));
    await h.worker.tick();
    expect(h.claimer.claim).toHaveBeenCalledTimes(1);
    expect(h.rows[0]).toMatchObject({ needsAttention: true, status: "settled" });
    expect(h.rows[0]!.attentionReason).toContain("RecipientRefused");
    expect(log).toHaveBeenCalledWith("transfer refused for good", expect.objectContaining({ id: h.rows[0]!.id }));
    for (let i = 0; i < 6; i++) {
      h.clock.advance(60 * 60_000);
      await h.worker.tick();
    }
    expect(h.claimer.claim).toHaveBeenCalledTimes(1);
    expect(h.worker.metrics()).toMatch(/agglayer_worker_failures_total 1\b/);
  });

  it("a revert that only has a zero argument (another custom error) is the ordinary failure, and so is a RecipientRefused for another address", async () => {
    for (const err of [await proxyError(ZERO_WORD, toFunctionSelector("SomethingElse(uint256)")), await proxyError(`${"0".repeat(39)}1`.padStart(64, "0")), new Error(`eth_estimateGas: execution reverted: ${ZERO_WORD}`)]) {
      const h = harness([transfer({ status: "settled" })]);
      h.claimer.claim.mockRejectedValue(err);
      await h.worker.tick();
      h.clock.advance(1000);
      await h.worker.tick();
      expect(h.claimer.claim).toHaveBeenCalledTimes(2);
      expect(h.calls.attention).toHaveLength(0);
    }
  });

  it("rows refused for good do not hold the work queue: with more of them than a batch, a later good row is still claimed", async () => {
    const refused = Array.from({ length: 51 }, (_, i) => transfer({ id: `00000000-0000-4000-8000-${(i + 10).toString().padStart(12, "0")}`, status: "settled", depositCount: 100 + i }));
    const good = transfer({ id: "00000000-0000-4000-8000-000000000999", status: "settled", depositCount: 4 });
    const h = harness([...refused, good]);
    const refusal = await proxyError(ZERO_WORD);
    // The refused rows are the oldest and each is claimed once (then it is out of the retries); the good one is the 52nd claim.
    let calls = 0;
    h.claimer.claim.mockImplementation(async () => {
      if (++calls <= 51) throw refusal;
      h.claimed.add(`${ROME}/0/4`);
      return h.hash(0xc1);
    });
    for (let i = 0; i < 6 && h.rows.find((r) => r.id === good.id)?.status !== "received"; i++) {
      await h.worker.tick();
      h.clock.advance(1000);
    }
    expect(h.rows.filter((r) => r.needsAttention)).toHaveLength(51);
    expect(h.rows.find((r) => r.id === good.id)).toMatchObject({ status: "received", needsAttention: false });
  });

  it("an AccountLocked claim waits with a backoff, never counts toward maxAttempts, is counted, and logs the locked account and its holder, as the real error words them", async () => {
    const log = vi.fn();
    const h = harness([transfer({ status: "settled" })], { log });
    h.claimer.claim.mockRejectedValue(new Error("eth_estimateGas: the node did not answer (upstream error: Account is locked: 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU Some(rw: 4Nd1mYQzvgvJFjUjSGP1SnJkQHsJAHLCrPTLVNkkxLoj))"));
    await h.worker.tick();
    await h.worker.tick(); // inside the backoff: not tried
    expect(h.claimer.claim).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 8; i++) {
      h.clock.advance(60_000);
      await h.worker.tick();
    }
    expect(h.claimer.claim.mock.calls.length).toBeGreaterThan(5);
    expect(h.calls.attention).toHaveLength(0);
    expect(h.rows[0]).toMatchObject({ needsAttention: false, status: "settled" });
    expect(log).toHaveBeenCalledWith("transfer waits on an account lock", expect.objectContaining({ account: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", holder: "4Nd1mYQzvgvJFjUjSGP1SnJkQHsJAHLCrPTLVNkkxLoj" }));
    const text = h.worker.metrics();
    expect(text).toMatch(/agglayer_worker_account_locked_total [1-9]/);
    expect(text).toContain("agglayer_worker_failures_total 0");
    // The lock clears: the claim goes through.
    h.claimer.claim.mockImplementation(async () => { h.claimed.add(`${ROME}/0/4`); return h.hash(0xc1); });
    h.clock.advance(60_000);
    await h.worker.tick();
    expect(h.rows[0]).toMatchObject({ status: "received" });
  });

  it("does nothing on Rome while the in switch is off, and claims when it is switched on", async () => {
    let on = false;
    const h = harness([transfer({ status: "settled" })], { inboundEnabled: () => on });
    await tickUntilQuiet(h);
    expect(h.claimer.claim).not.toHaveBeenCalled();
    expect(h.claimer.inFlight).not.toHaveBeenCalled();
    expect(h.rows[0]!.status).toBe("settled");
    on = true;
    await tickUntilQuiet(h);
    expect(h.sent).toHaveLength(1);
  });

  it("moves a Solana wallet's transfer to received only after its Rome-account balance falls by the amount (Move to my wallet)", async () => {
    const h = harness([transfer({ status: "settled", toSolanaWallet: true })]);
    h.destination.romeBalance.mockResolvedValueOnce(5000n).mockResolvedValue(6000n); // before the claim, then with it
    await tickUntilQuiet(h);
    expect(h.rows[0]).toMatchObject({ status: "claimed" });
    expect(h.rows[0]!.stages.claimed?.balance).toBe("6000");
    h.destination.romeBalance.mockResolvedValue(5500n);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
    h.destination.romeBalance.mockResolvedValue(5000n);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
    expect(h.worker.tracked()).toEqual({ idle: 0, failing: 0, claims: 0, baselines: 0 });
  });

  it("does not write claimed for a Solana wallet while the balance read after the claim is stale, so the baseline is never the pre-claim balance", async () => {
    const h = harness([transfer({ status: "settled", toSolanaWallet: true })]);
    let reads = 0;
    // before the claim: 5000; then three stale reads (the claim's polls); then the claim shows.
    h.destination.romeBalance.mockImplementation(async () => (++reads <= 4 ? 5000n : 6000n));
    await h.worker.tick();
    expect(h.sent).toHaveLength(1);
    expect(h.rows[0]!.status).toBe("settled");
    expect(h.calls.attention).toHaveLength(0);
    await h.worker.tick();
    expect(h.rows[0]).toMatchObject({ status: "claimed" });
    expect(h.rows[0]!.stages.claimed?.balance).toBe("6000");
    expect(h.sent).toHaveLength(1);
    // The user's Move brings the balance back to what it was: that is received.
    h.destination.romeBalance.mockResolvedValue(5000n);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
  });

  it("after a restart with the claim already on the chain, a Solana wallet needs a read of at least the amount", async () => {
    const h = harness([transfer({ status: "settled", toSolanaWallet: true })]);
    h.claimed.add(`${ROME}/0/4`);
    h.destination.romeBalance.mockResolvedValue(900n);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
    h.destination.romeBalance.mockResolvedValue(1500n);
    await h.worker.tick();
    expect(h.rows[0]).toMatchObject({ status: "claimed" });
    expect(h.rows[0]!.stages.claimed?.balance).toBe("1500");
    expect(h.sent).toHaveLength(0);
  });

  it("a token with no contract on Rome yet counts as nothing held before the claim", async () => {
    const h = harness([transfer({ status: "settled", toSolanaWallet: true })]);
    let reads = 0;
    h.destination.romeBalance.mockImplementation(async () => (++reads === 1 ? undefined : 1000n));
    await h.worker.tick();
    expect(h.rows[0]!.stages.claimed?.balance).toBe("1000");
  });
});

describe("claim worker: outbound from Rome", () => {
  const out = (over = {}) => transfer({ direction: "out", originNetwork: ROME, destinationNetwork: 9, status: "sent", ...over });

  it("moves sent, certified, settled and ready to claim from the bridge service, then claimed and received when the destination says so", async () => {
    const h = harness([out()], { readsFor: () => h.reads });
    h.reads.bridge.mockResolvedValue(undefined);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("sent");
    h.reads.bridge.mockResolvedValue(leaf({ blockFinalized: false }));
    h.reads.l1InfoTreeIndex.mockResolvedValue(undefined);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("sent");
    h.reads.bridge.mockResolvedValue(leaf({ originNetwork: ROME, blockTimestamp: 1500 }));
    h.reads.l1InfoTreeIndex.mockResolvedValue(undefined);
    await h.worker.tick();
    expect(h.rows[0]).toMatchObject({ status: "certified" });
    expect(h.rows[0]!.stages.certified).toMatchObject({ txHash: "0x5001" });
    h.reads.l1InfoTreeIndex.mockResolvedValue(9);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.rows[0]!.stages.settled).toMatchObject({ txHash: h.hash(0x5e), at: new Date(2000 * 1000).toISOString() });
    expect(h.sent).toHaveLength(0);
    h.claimed.add(`9/${ROME}/4`);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
    expect(h.rows[0]!.stages.claimed).toBeDefined();
  });

  it("certified needs the service to say the block is final: an omitted flag waits, and an L1 info tree index means certified and settled", async () => {
    const h = harness([out()], { readsFor: () => h.reads });
    h.reads.bridge.mockResolvedValue(leaf({ originNetwork: ROME, blockFinalized: undefined }));
    h.reads.l1InfoTreeIndex.mockResolvedValue(undefined);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("sent");
    h.reads.l1InfoTreeIndex.mockResolvedValue(9);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.rows[0]!.stages.certified).toBeDefined();
    expect(h.rows[0]!.stages.settled).toBeDefined();
    const final = harness([out()], { readsFor: () => final.reads });
    final.reads.bridge.mockResolvedValue(leaf({ originNetwork: ROME, blockFinalized: true }));
    final.reads.l1InfoTreeIndex.mockResolvedValue(undefined);
    await final.worker.tick();
    expect(final.rows[0]!.status).toBe("certified");
  });

  it("a chain that claims for the user stays settled until its bridge says claimed", async () => {
    const h = harness([out({ status: "settled" })], { autoClaim: (n) => n === 9 });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
    h.claimed.add(`9/${ROME}/4`);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
  });

  it("Ethereum never claims for the user: a settled deposit to it is ready to claim", async () => {
    const h = harness([out({ destinationNetwork: 0, status: "settled" })], { autoClaim: () => true });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
  });

  it("keeps working while the in switch is off, and never sends a claim for it", async () => {
    const h = harness([out({ status: "settled" })], { inboundEnabled: () => false });
    h.claimed.add(`9/${ROME}/4`);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
    expect(h.claimer.claim).not.toHaveBeenCalled();
  });
});

describe("claim worker: ticks", () => {
  it("rows that cannot move yet do not hide the rows behind them: a row past the batch is reached", async () => {
    const batch = 5;
    const rows = Array.from({ length: batch + 10 }, (_, i) => transfer({ id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, "0")}`, depositCount: i, direction: "out", originNetwork: ROME, destinationNetwork: 9, status: "ready_to_claim" }));
    const h = harness(rows, { options: { ...harness([]).deps.options, batchSize: batch, idleMs: 1000 } });
    h.claimed.add(`9/${ROME}/${rows.length - 1}`); // only the last can move
    for (let i = 0; i < 3 && rows.at(-1)!.status !== "received"; i++) {
      await h.worker.tick();
      h.clock.advance(1000);
    }
    expect(rows.at(-1)!.status).toBe("received");
    expect(rows.slice(0, -1).every((r) => r.status === "ready_to_claim")).toBe(true);
    expect(h.calls.touch.length).toBeGreaterThanOrEqual(batch);
  });

  it("a closed row leaves nothing in the worker's memory", async () => {
    const h = harness([transfer()]);
    await tickUntilQuiet(h);
    expect(h.rows[0]!.status).toBe("received");
    expect(h.worker.tracked()).toEqual({ idle: 0, failing: 0, claims: 0, baselines: 0 });
  });

  it("stages only move forward: every write is to a later status than the row's, and a row never goes back", async () => {
    const h = harness([transfer({ status: "ready_to_claim" }), transfer({ id: "00000000-0000-4000-8000-000000000002", status: "claimed", depositCount: 5 })]);
    h.reads.bridge.mockResolvedValue(undefined);
    h.reads.l1InfoTreeIndex.mockResolvedValue(undefined);
    await tickUntilQuiet(h);
    const order = ["sent", "certified", "settled", "ready_to_claim", "claimed", "in_rome_account", "received"];
    expect(h.calls.advance.length).toBeGreaterThan(0);
    for (const a of h.calls.advance) expect(order.indexOf(a.status)).toBeGreaterThan(order.indexOf(a.from!));
    expect(h.rows.map((r) => r.status)).toEqual(["ready_to_claim", "received"]);
  });

  it("reads only open statuses, a bounded batch each, and never asks for received", async () => {
    const h = harness([transfer()], { options: { ...harness([]).deps.options, batchSize: 7 } });
    await h.worker.tick();
    // each status twice: the token rows, then the message rows (a batch of each)
    const asked = h.calls.workQueue.filter((c) => c.leafType === 0).map((c) => c.status);
    expect(asked).toEqual(["sent", "certified", "settled", "ready_to_claim", "claimed"]);
    expect(h.calls.workQueue.filter((c) => c.leafType === 1).map((c) => c.status)).toEqual(asked);
    expect(h.calls.workQueue.every((c) => c.limit === 7)).toBe(true);
  });

  it("stops a tick at its deadline", async () => {
    const rows = [1, 2, 3].map((n) => transfer({ id: `00000000-0000-4000-8000-00000000000${n}`, depositCount: n, status: "settled" }));
    const h = harness(rows, { options: { ...harness([]).deps.options, tickTimeoutMs: 100 } });
    h.claimer.inFlight.mockImplementation(async () => { h.clock.advance(150); return true; });
    await h.worker.tick();
    expect(h.claimer.inFlight).toHaveBeenCalledTimes(1);
  });

  it("limits proof fetches per source chain, not across chains", async () => {
    const waits: number[] = [];
    const rows = [1, 2].map((n) => transfer({ id: `00000000-0000-4000-8000-00000000000${n}`, depositCount: n, status: "settled" }));
    const h = harness(rows, { sleep: async (ms) => void waits.push(ms) });
    h.claimer.claim.mockImplementation(async () => { h.claimed.add(`${ROME}/0/1`); h.claimed.add(`${ROME}/0/2`); return h.hash(1); });
    h.destination.isClaimed.mockImplementation(async (q) => h.claimed.has(`${q.networkId}/${q.sourceNetwork}/${q.depositCount}`));
    await h.worker.tick();
    expect(h.reads.claimProof).toHaveBeenCalledTimes(1);
    expect(waits.filter((w) => w >= 400)).toHaveLength(0);
    // Two fetches for one source chain inside the interval: the second one waits for the gap.
    const h2 = harness(rows.map((r) => ({ ...r, status: "settled" as const })), { sleep: async (ms) => void waits.push(ms) });
    h2.claimer.claim.mockResolvedValue(h2.hash(2));
    h2.destination.isClaimed.mockResolvedValue(false);
    await h2.worker.tick();
    expect(waits).toContain(500);
  });

  it("does not ask the chain again about a row that is waiting, until its idle time has passed", async () => {
    const h = harness([transfer({ status: "settled" })], { options: { ...harness([]).deps.options, idleMs: 1000 } });
    h.reads.injectedLeaf.mockResolvedValue(undefined);
    await h.worker.tick();
    await h.worker.tick();
    expect(h.reads.injectedLeaf).toHaveBeenCalledTimes(1);
    h.clock.advance(1000);
    h.reads.injectedLeaf.mockImplementation(async () => ({ index: 12, blockNumber: 60, timestamp: 2100, injectedAt: 2200 }));
    await h.worker.tick();
    expect(h.sent).toHaveLength(1);
  });

  it("a row that waits on the person is asked again after the longer wait, a row that waits on the network after the shorter one", async () => {
    const options = { ...harness([]).deps.options, idleMs: 1000, waitIdleMs: 10_000 };
    // An outbound row ready to claim on another chain: only the person's claim moves it.
    const out = harness([transfer({ direction: "out", originNetwork: ROME, destinationNetwork: 9, status: "ready_to_claim" })], { options });
    await out.worker.tick();
    expect(out.destination.isClaimed).toHaveBeenCalledTimes(1);
    out.clock.advance(1000);
    await out.worker.tick();
    expect(out.destination.isClaimed).toHaveBeenCalledTimes(1);
    out.clock.advance(9000);
    await out.worker.tick();
    expect(out.destination.isClaimed).toHaveBeenCalledTimes(2);
    // A settled row waits on the network: the short wait.
    const net = harness([transfer({ status: "settled" })], { options });
    net.reads.injectedLeaf.mockResolvedValue(undefined);
    await net.worker.tick();
    net.clock.advance(1000);
    await net.worker.tick();
    expect(net.reads.injectedLeaf).toHaveBeenCalledTimes(2);
  });

  it("a claimed row to a Solana wallet waits on the person (Move to my wallet) with the longer wait too", async () => {
    const options = { ...harness([]).deps.options, idleMs: 1000, waitIdleMs: 10_000 };
    const h = harness([transfer({ status: "claimed", toSolanaWallet: true, stages: { claimed: { txHash: "0xc1", at: new Date(0).toISOString(), balance: "0" } } })], { options });
    h.destination.romeBalance.mockResolvedValue(1000n);
    await h.worker.tick();
    const reads = h.destination.romeBalance.mock.calls.length;
    h.clock.advance(1000);
    await h.worker.tick();
    expect(h.destination.romeBalance.mock.calls.length).toBe(reads);
    h.clock.advance(9000);
    await h.worker.tick();
    expect(h.destination.romeBalance.mock.calls.length).toBeGreaterThan(reads);
  });

  it("a full batch of Solana-wallet rows waiting on the user does not use up the tick before a settled inbound row is claimed", async () => {
    const batch = 5;
    const waiting = Array.from({ length: batch }, (_, i) => transfer({ id: `00000000-0000-4000-8000-0000000002${String(i).padStart(2, "0")}`, depositCount: 100 + i, status: "claimed", toSolanaWallet: true, stages: { claimed: { txHash: "0xc1", at: new Date(0).toISOString(), balance: "6000" } } }));
    const h = harness([...waiting, transfer({ status: "settled" })], { options: { ...harness([]).deps.options, batchSize: batch, tickTimeoutMs: 1000 } });
    h.destination.romeBalance.mockImplementation(async () => { h.clock.advance(600); return 6000n; }); // a slow node: the batch alone is longer than the tick
    await h.worker.tick();
    expect(h.sent).toHaveLength(1);
    expect(h.rows.at(-1)!.status).toBe("received");
    expect(waiting.every((r) => r.status === "claimed")).toBe(true);
  });

  it("a tick that fails outright is not a finished tick: the lag grows, and the failure is counted", async () => {
    const h = harness([transfer()]);
    await h.worker.tick();
    h.store.workQueue.mockRejectedValue(new Error("database down"));
    for (let i = 0; i < 5; i++) {
      h.clock.advance(60_000);
      await h.worker.tick();
    }
    expect(h.worker.metrics()).toMatch(/agglayer_worker_lag_seconds 300(\.\d+)?\n/);
    expect(h.worker.metrics()).toMatch(/agglayer_worker_failures_total 5\n/);
  });

  it("a tick that stops at its deadline still counts as finished", async () => {
    const rows = [1, 2].map((n) => transfer({ id: `00000000-0000-4000-8000-00000000000${n}`, depositCount: n, status: "settled" }));
    const h = harness(rows, { options: { ...harness([]).deps.options, tickTimeoutMs: 100 } });
    h.claimer.inFlight.mockImplementation(async () => { h.clock.advance(150); return true; });
    await h.worker.tick();
    expect(h.worker.metrics()).toMatch(/agglayer_worker_lag_seconds 0\n/);
  });

  it("exports the worker's lag and its counts as metrics", async () => {
    const h = harness([transfer()]);
    expect(h.worker.metrics()).toContain("agglayer_worker_lag_seconds");
    await h.worker.tick();
    h.clock.advance(12_000);
    expect(h.worker.metrics()).toMatch(/agglayer_worker_lag_seconds 12(\.\d+)?\n/);
    expect(h.worker.metrics()).toMatch(/agglayer_worker_open_rows_seen 1\n/);
  });
});
