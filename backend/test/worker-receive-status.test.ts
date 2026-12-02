import { describe, expect, it } from "vitest";
import { ClaimPending } from "../src/worker/claimer.js";
import { harness, ROME, transfer } from "./worker-helpers.js";

// The record of a deposit to Rome. A deposit waits at Confirmed until Rome's root covers it; a Solana wallet's Receive that moved the tokens in the
// same transaction closes the row even when its Rome account already held the token; a flag left by failed reads comes off at the next good visit.

const ON = { receiveEnabled: () => true };
const CLAIMED = `${ROME}/0/4`;
const NO_SERVICE = "No bridge service covers the destination chain, so this message cannot be made ready to claim.";

describe("a deposit to Rome waits at settled until Rome's injected root covers it", () => {
  const covered = { index: 12, blockNumber: 60, timestamp: 2100, injectedAt: 2200 };
  for (const receive of [true, false]) {
    it(`Receive ${receive ? "on" : "off"}: no ready_to_claim, and no claim sent, while Rome has no root at or after the deposit's index; it moves when the root is there`, async () => {
      const h = harness([transfer({ status: "settled" })], { receiveEnabled: () => receive });
      let root: typeof covered | undefined;
      h.reads.injectedLeaf.mockImplementation(async (q: { networkId: number }) => (q.networkId === 0 ? { index: 9, blockNumber: 55, timestamp: 2000, injectedAt: undefined } : root));
      await h.worker.tick();
      expect(h.rows[0]!.status).toBe("settled");
      expect(h.sent).toHaveLength(0);
      root = { ...covered, index: 8 }; // a root from before the deposit does not cover it
      await h.worker.tick();
      expect(h.rows[0]!.status).toBe("settled");
      root = covered;
      await h.worker.tick();
      expect(h.rows[0]!.status).toBe(receive ? "ready_to_claim" : "received");
      expect(h.sent).toHaveLength(receive ? 0 : 1);
      expect(h.calls.attention).toEqual([]);
    });
  }
  it("a deposit the chain already records as claimed moves on without asking for the root", async () => {
    const h = harness([transfer({ status: "settled" })], ON);
    h.reads.injectedLeaf.mockImplementation(async (q: { networkId: number }) => (q.networkId === 0 ? { index: 9, blockNumber: 55, timestamp: 2000, injectedAt: undefined } : undefined));
    h.claimed.add(CLAIMED);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
  });
  it("a read of the root that fails is a failed visit: the row stays settled and is tried again", async () => {
    const h = harness([transfer({ status: "settled" })], ON);
    h.reads.injectedLeaf.mockRejectedValue(new Error("service down"));
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
  });
  it("a deposit to another chain is unchanged: Ethereum is not asked for a root", async () => {
    const h = harness([transfer({ status: "settled", direction: "out", originNetwork: ROME, destinationNetwork: 0 })], ON);
    h.reads.injectedLeaf.mockResolvedValue(undefined);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
  });
});

describe("a Solana wallet that already held the token", () => {
  const amount = 1000n;
  const solana = () => transfer({ status: "ready_to_claim", toSolanaWallet: true, amount: amount.toString() });
  const options = { receiveSettleMs: 30_000, idleMs: 0, waitIdleMs: 0 };

  it("Receive in one transaction (claim and move together) closes the row even though the account held more than the amount before and after", async () => {
    const h = harness([solana()], { ...ON, options });
    h.destination.romeBalance.mockResolvedValue(5000n); // the earlier holding, unchanged by the Receive
    await h.worker.tick(); // before the claim: the count is read
    h.claimed.add(CLAIMED);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim"); // a node can be behind right after a claim: not yet
    h.clock.advance(31_000);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
    expect(h.sent).toHaveLength(0);
    expect(h.worker.tracked()).toEqual({ idle: 0, failing: 0, claims: 0, baselines: 0 });
  });
  it("a claim alone (the move was declined) is still claimed and waits for the move: the amount is in the account on top of the earlier holding", async () => {
    const h = harness([solana()], { ...ON, options });
    let held = 5000n;
    h.destination.romeBalance.mockImplementation(async () => held);
    await h.worker.tick();
    h.claimed.add(CLAIMED);
    held = 6000n; // the claim's credit
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
    expect(h.rows[0]!.stages.claimed?.balance).toBe("6000");
    held = 5000n; // the person's Move
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
  });
  it("the count is read at every visit while the claim is still to come, so a holding that changed before the claim is the one measured against", async () => {
    const h = harness([solana()], { ...ON, options });
    let held = 5000n;
    h.destination.romeBalance.mockImplementation(async () => held);
    await h.worker.tick();
    held = 2000n; // the person spent some of it meanwhile
    await h.worker.tick();
    h.claimed.add(CLAIMED);
    await h.worker.tick();
    h.clock.advance(31_000);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
  });
  it("a read of the count that fails does not fail the visit or flag the row", async () => {
    const h = harness([solana()], { ...ON, options });
    h.destination.romeBalance.mockRejectedValue(new Error("rpc down"));
    await h.worker.tick();
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.calls.attention).toEqual([]);
    expect(h.rows[0]!.needsAttention).toBe(false);
  });
  it("without a count from before the claim (a restart), an account that held nothing still closes as before", async () => {
    const h = harness([solana()], { ...ON, options });
    h.destination.romeBalance.mockResolvedValue(0n);
    h.claimed.add(CLAIMED);
    await h.worker.tick();
    h.clock.advance(31_000);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
  });
});

describe("a flag left by failed reads comes off at the next good visit", () => {
  const waiting = (over = {}) => transfer({ status: "ready_to_claim", toSolanaWallet: true, ...over });
  it("a row flagged after its reads failed is unflagged once a read works, and stays at its status", async () => {
    const h = harness([waiting()], { ...ON, options: { maxAttempts: 2, backoffBaseMs: 1, backoffCapMs: 1, idleMs: 0, waitIdleMs: 0 } });
    h.destination.isClaimed.mockRejectedValue(new Error("rpc down"));
    for (let i = 0; i < 2; i++) { await h.worker.tick(); h.clock.advance(10); }
    expect(h.rows[0]).toMatchObject({ needsAttention: true, status: "ready_to_claim" });
    h.destination.isClaimed.mockResolvedValue(false);
    await h.worker.tick();
    expect(h.rows[0]).toMatchObject({ needsAttention: false, attentionReason: null, status: "ready_to_claim" });
    expect(h.calls.cleared).toEqual([h.rows[0]!.id]);
  });
  it("a row that is not flagged is never written to", async () => {
    const h = harness([waiting()], { ...ON, options: { idleMs: 0, waitIdleMs: 0 } });
    await h.worker.tick();
    expect(h.calls.cleared).toEqual([]);
  });
  it("a flag no read lifts stays: a claim refused for good, and a message no service covers", async () => {
    const refused = waiting({ id: "00000000-0000-4000-8000-0000000000a1", depositCount: 5, needsAttention: true, attentionReason: "RecipientRefused(0), the claim is refused for good: reverted" });
    const message = waiting({ id: "00000000-0000-4000-8000-0000000000a2", depositCount: 6, leafType: 1, toSolanaWallet: false, needsAttention: true, attentionReason: NO_SERVICE });
    const h = harness([refused, message], { ...ON, options: { idleMs: 0, waitIdleMs: 0 } });
    await h.worker.tick();
    expect(h.calls.cleared).toEqual([]);
    expect(h.rows.map((r) => r.needsAttention)).toEqual([true, true]);
  });
});

describe("the count from before the claim survives a restart and other pages, and a claim someone else made is read the same way", () => {
  const amount = 1000n;
  const options = { receiveSettleMs: 30_000, idleMs: 0, waitIdleMs: 0 };
  const readyStage = (balance: string) => ({ ready_to_claim: { txHash: null, at: new Date(0).toISOString(), balance, holder: "", scale: "1" } });

  it("a row that becomes ready to claim for a Solana wallet carries the Rome account's count in its stage; a message's and an EVM wallet's do not", async () => {
    const h = harness([transfer({ status: "settled", toSolanaWallet: true, amount: amount.toString() })], { ...ON, options });
    h.destination.romeBalance.mockResolvedValue(5000n);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.rows[0]!.stages.ready_to_claim?.balance).toBe("5000");
    const evm = harness([transfer({ status: "settled" })], { ...ON, options });
    await evm.worker.tick();
    expect(evm.rows[0]!.status).toBe("ready_to_claim");
    expect(evm.rows[0]!.stages.ready_to_claim?.balance).toBeUndefined();
  });
  it("a read of the count that fails at that moment leaves it out: the row still becomes ready to claim", async () => {
    const h = harness([transfer({ status: "settled", toSolanaWallet: true, amount: amount.toString() })], { ...ON, options });
    h.destination.romeBalance.mockRejectedValue(new Error("rpc down"));
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.rows[0]!.stages.ready_to_claim?.balance).toBeUndefined();
  });
  it("a worker restarted after the person's one-transaction Receive (no count in memory) closes the row from the stage's count, so no Move of the account's other tokens is offered", async () => {
    // The account held 5000 of the token before the Receive and holds 5000 after it (claim and move in one transaction).
    const h = harness([transfer({ status: "ready_to_claim", toSolanaWallet: true, amount: amount.toString(), stages: readyStage("5000") })], { ...ON, options });
    h.destination.romeBalance.mockResolvedValue(5000n);
    h.claimed.add(CLAIMED);
    await h.worker.tick();
    h.clock.advance(31_000);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
  });
  it("a worker restarted after a claim alone (the move was declined) records claimed, so the Move is offered", async () => {
    const h = harness([transfer({ status: "ready_to_claim", toSolanaWallet: true, amount: amount.toString(), stages: readyStage("5000") })], { ...ON, options });
    h.destination.romeBalance.mockResolvedValue(6000n);
    h.claimed.add(CLAIMED);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
    expect(h.rows[0]!.stages.claimed?.balance).toBe("6000");
  });
  it("a stage count counted under another adapter is not used", async () => {
    const stages = { ready_to_claim: { txHash: null, at: new Date(0).toISOString(), balance: "5000", holder: "0xold", scale: "1" } };
    const h = harness([transfer({ status: "ready_to_claim", toSolanaWallet: true, amount: amount.toString(), stages })], { ...ON, options });
    h.destination.romeBalance.mockResolvedValue(6000n); // holder "" now
    h.claimed.add(CLAIMED);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
    expect(h.rows[0]!.stages.claimed?.balance).toBe("6000"); // counted from the amount alone, as before
  });
  it("Receive off: a deposit the person's own Receive claimed and moved (before the switch went off) closes, as the receiver's claim does, and the worker sends nothing", async () => {
    const h = harness([transfer({ status: "ready_to_claim", toSolanaWallet: true, amount: amount.toString() })], { options });
    h.destination.romeBalance.mockResolvedValue(0n);
    h.claimed.add(CLAIMED);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    h.clock.advance(31_000);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
    expect(h.sent).toHaveLength(0);
  });
  it("Receive off: a claim of the worker's own is still recorded by what it did", async () => {
    const h = harness([transfer({ status: "ready_to_claim", toSolanaWallet: true, amount: amount.toString() })], { options });
    let held = 0n;
    h.destination.romeBalance.mockImplementation(async () => held);
    h.claimer.claim.mockImplementation(async (call) => { h.sent.push(call); h.claimed.add(CLAIMED); held = amount; return h.hash(0xc1) as `0x${string}`; });
    await h.worker.tick();
    expect(h.sent).toHaveLength(1);
    expect(h.rows[0]!.status).toBe("claimed");
  });
});

describe("only a visit that sends no claim of its own lifts a flag", () => {
  const failing = { maxAttempts: 2, backoffBaseMs: 1, backoffCapMs: 1, idleMs: 0, waitIdleMs: 0 };
  it("Receive off: a flag left by failed claims stays while the in switch is off or a claim is in flight, and goes when the claim goes through", async () => {
    let inbound = true;
    const h = harness([transfer({ status: "ready_to_claim", toSolanaWallet: false })], { inboundEnabled: () => inbound, options: failing });
    h.claimer.claim.mockRejectedValue(new Error("rpc down"));
    for (let i = 0; i < 2; i++) { await h.worker.tick(); h.clock.advance(10); }
    expect(h.rows[0]).toMatchObject({ needsAttention: true, status: "ready_to_claim" });
    inbound = false; // the claim is skipped, the reads work
    await h.worker.tick();
    expect(h.rows[0]!.needsAttention).toBe(true);
    inbound = true;
    h.claimer.inFlight.mockResolvedValue(true);
    h.clock.advance(10);
    await h.worker.tick();
    expect(h.rows[0]!.needsAttention).toBe(true);
    expect(h.calls.cleared).toEqual([]);
    h.claimer.inFlight.mockResolvedValue(false);
    h.claimer.claim.mockImplementation(async (call) => { h.sent.push(call); h.claimed.add(CLAIMED); return h.hash(0xc1) as `0x${string}`; });
    h.clock.advance(10);
    await h.worker.tick();
    expect(h.rows[0]).toMatchObject({ needsAttention: false, status: "received" });
  });
});

describe("a claim already on the chain while the row is still settled leaves no count from after the claim", () => {
  const amount = 1000n;
  const options = { receiveSettleMs: 30_000, idleMs: 0, waitIdleMs: 0 };
  it("Receive on: a claim alone (someone else's, or the person's, the move declined) lands at settled and is recorded claimed, so the Move is offered, never received", async () => {
    const h = harness([transfer({ status: "settled", toSolanaWallet: true, amount: amount.toString() })], { ...ON, options });
    h.destination.romeBalance.mockResolvedValue(6000n); // 5000 held before, the claim's 1000 on top
    h.claimed.add(CLAIMED);
    await h.worker.tick();
    await h.worker.tick();
    expect(h.rows[0]!.stages.ready_to_claim?.balance).toBeUndefined(); // no count: the read already includes the claim
    expect(h.rows[0]!.status).toBe("claimed");
    expect(h.rows[0]!.stages.claimed?.balance).toBe("6000");
    h.clock.advance(31_000);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed"); // the Move is still to come
    expect(h.sent).toHaveLength(0);
  });
  it("Receive switched off then on while a claim of the worker's is pending at settled: recorded claimed by what the claim did, never received", async () => {
    let receive = false;
    const h = harness([transfer({ status: "settled", toSolanaWallet: true, amount: amount.toString() })], { receiveEnabled: () => receive, options });
    let held = 5000n;
    h.destination.romeBalance.mockImplementation(async () => held);
    h.claimer.claim.mockImplementation(async () => { throw new ClaimPending(h.hash(0xc1)); });
    await h.worker.tick(); // Receive off: the worker's claim goes out and is pending
    expect(h.rows[0]!.status).toBe("settled");
    receive = true; // switched on while the claim is pending
    h.claimed.add(CLAIMED);
    held = 6000n; // the claim's credit
    await h.worker.tick();
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
    expect(h.rows[0]!.stages.claimed?.balance).toBe("6000");
    h.clock.advance(31_000);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("claimed");
  });
});
