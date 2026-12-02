import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeFunctionData, encodeFunctionData, toFunctionSelector, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, describe, expect, it, vi } from "vitest";
import { CallReverted, NodeRefused, NodeTransient } from "../src/routes/reader.js";
import { CLAIM_ASSET, CLAIM_MESSAGE, workerBridgeAbi, type Proof } from "../src/worker/abis.js";
import type { MessageClaimReads } from "../src/worker/chain.js";
import { ClaimPending, type Rpc } from "../src/worker/claimer.js";
import { readReceiverKeys } from "../src/worker/env.js";
import { createWorker, DEFAULT_OPTIONS } from "../src/worker/index.js";
import { assertMessageClaim, ClaimReverted, createMessageClaims, createReceiverClaimer, requiredBalance, SKIP_LOG_EVERY_MS, type ReceiverClaimer } from "../src/worker/messageclaims.js";
import { BRIDGE, fakeReads, harness, leaf, ROME, transfer } from "./worker-helpers.js";

// The message auto-claim (AGGLAYER_MESSAGE_AUTOCLAIM): a message into Rome to a listed receiver is claimed by the worker from that receiver's own claim key, never from the hot key.
const RECEIVER = "0x00000000000000000000000000000000000000a1" as Hex; // the harness's recipient
const OTHER_RECEIVER = "0x00000000000000000000000000000000000000a2" as Hex;
const KEY_ADDRESS = "0x00000000000000000000000000000000000000e1" as Hex;
const CLAIMED = `${ROME}/0/4`; // the harness's key for the row's deposit on Rome
const HASH = `0x${"c1".repeat(32)}` as Hex;
const message = (over: Parameters<typeof transfer>[0] = {}) => transfer({ leafType: 1, dataHash: `0x${"9".repeat(64)}`, ...over });
const msgLeaf = (over: Parameters<typeof leaf>[0] = {}) => leaf({ leafType: 1, ...over });

function setup(rows = [message({ status: "ready_to_claim" })], o: { receivers?: Hex[]; maxGas?: bigint; maxFailedSends?: number; leafOver?: Parameters<typeof leaf>[0] } = {}) {
  const reads = fakeReads({ bridge: vi.fn(async () => msgLeaf(o.leafOver)) });
  const h = harness(rows, { readsFor: () => reads });
  const signer = {
    address: KEY_ADDRESS,
    provider: { request: async () => undefined },
    claim: vi.fn(async (call: { to: Hex; data: Hex }): Promise<Hex> => {
      h.sent.push(call);
      h.claimed.add(CLAIMED);
      return HASH;
    }),
    inFlight: vi.fn(async () => false),
  } satisfies ReceiverClaimer;
  const chain = {
    paused: vi.fn(async () => false),
    hasCode: vi.fn(async () => true),
    estimate: vi.fn(async (): Promise<bigint> => 200_000n),
    gasPrice: vi.fn(async () => 10n),
    balance: vi.fn(async () => 10n ** 9n),
  } satisfies MessageClaimReads;
  const logs: { event: string; fields?: Record<string, unknown> }[] = [];
  const claims = createMessageClaims({
    receivers: new Map((o.receivers ?? [RECEIVER]).map((r) => [r.toLowerCase(), signer])), reads: chain, isClaimed: async (q) => h.claimed.has(`${ROME}/${q.sourceNetwork}/${q.depositCount}`), romeBridge: BRIDGE,
    maxGas: o.maxGas ?? 1_000_000n, maxFailedSends: o.maxFailedSends ?? 3, now: h.clock.get, log: (event, fields) => void logs.push({ event, ...(fields && { fields }) }),
  });
  const spy = { claim: vi.spyOn(claims, "claim"), forget: vi.spyOn(claims, "forget") };
  const make = () => createWorker({ ...h.deps, messageClaims: claims });
  return { ...h, worker: make(), make, signer, chain, claims, logs, spy, reads };
}
type Setup = ReturnType<typeof setup>;
const metric = (text: string, name: string): number => Number(new RegExp(`^${name.replace(/[{}"=]/g, "\\$&")} (\\S+)$`, "m").exec(text)?.[1] ?? NaN);
const skips = (s: Setup, reason: string) => metric(s.worker.metrics(), `agglayer_worker_message_autoclaim_skipped_total{reason="${reason}"}`);
const skipLogs = (s: Setup) => s.logs.filter((l) => l.event === "message auto-claim skipped");
const nothingSent = (s: Setup) => {
  expect(s.signer.claim).not.toHaveBeenCalled();
  expect(s.sent).toEqual([]);
};

describe("the auto-claim of a message to a listed receiver", () => {
  it("claims it from the receiver's key within the visit, and the row reaches received with the claim hash", async () => {
    const s = setup([message({ status: "sent" })]);
    await s.worker.tick();
    expect(s.signer.claim).toHaveBeenCalledTimes(1);
    expect(s.rows[0]!.status).toBe("received");
    expect(s.rows[0]!.claimTxHash).toBe(HASH);
    expect(s.rows[0]!.stages["claimed"]).toMatchObject({ txHash: HASH });
    const call = s.sent[0]!;
    expect(call.to).toBe(BRIDGE);
    expect(decodeFunctionData({ abi: workerBridgeAbi, data: call.data as Hex }).functionName).toBe("claimMessage");
    expect(s.calls.attention).toEqual([]);
    expect(metric(s.worker.metrics(), "agglayer_worker_message_autoclaim_sent_total")).toBe(1);
    expect(metric(s.worker.metrics(), "agglayer_worker_message_autoclaim_failed_total")).toBe(0);
  });

  it("estimates from the key's own address, and the hot key never sends or checks anything for it", async () => {
    const s = setup();
    await s.worker.tick();
    expect(s.chain.estimate).toHaveBeenCalledWith(expect.objectContaining({ from: KEY_ADDRESS, to: BRIDGE }));
    expect(s.signer.claim).toHaveBeenCalledTimes(1);
    expect(s.claimer.claim).not.toHaveBeenCalled();
    expect(s.claimer.inFlight).not.toHaveBeenCalled();
  });

  it("the hot key sends no message claim in any case: skipped, failed, token-first, claimed by someone else", async () => {
    const cases: ((s: Setup) => void)[] = [
      (s) => s.chain.balance.mockResolvedValue(0n),
      (s) => s.chain.estimate.mockRejectedValue(new CallReverted("execution reverted")),
      (s) => s.signer.claim.mockRejectedValue(new ClaimReverted(HASH)),
      (s) => void s.claimed.add(CLAIMED),
    ];
    for (const arrange of cases) {
      const s = setup([message({ status: "settled", claimAfter: 3 })]);
      arrange(s);
      for (let i = 0; i < 4; i++) {
        s.clock.advance(5000);
        await s.worker.tick();
      }
      expect(s.claimer.claim).not.toHaveBeenCalled();
      expect(s.claimer.inFlight).not.toHaveBeenCalled();
    }
  });

  it("with the claim already on the chain (someone else's), it sends nothing and the existing path moves the row on", async () => {
    const s = setup();
    s.claimed.add(CLAIMED);
    await s.worker.tick();
    nothingSent(s);
    expect(s.spy.claim).not.toHaveBeenCalled();
    expect(s.rows[0]!.status).toBe("received");
  });

  it("checks in order and stops at the first that fails: claimed, paused, token first, code, call data, estimate, cap, balance", async () => {
    const order: string[] = [];
    const s = setup();
    s.chain.paused.mockImplementation(async () => (order.push("paused"), false));
    s.chain.hasCode.mockImplementation(async () => (order.push("code"), true));
    s.chain.estimate.mockImplementation(async () => (order.push("estimate"), 200_000n));
    s.chain.gasPrice.mockImplementation(async () => (order.push("gasPrice"), 10n));
    s.chain.balance.mockImplementation(async () => (order.push("balance"), 10n ** 9n));
    s.destination.isClaimed.mockImplementation(async () => (order.push("claimed"), false));
    s.reads.claimProof.mockImplementation(async () => (order.push("proof"), undefined));
    await s.worker.tick();
    expect(order).toEqual(["claimed", "paused", "code", "proof"]); // no proof yet: the row waits, nothing is estimated
    nothingSent(s);
  });
});

describe("what the auto-claim leaves for the person, and says", () => {
  it("a receiver that is not listed: not_listed, no read of the chain for it, the row waits and its claim step still works", async () => {
    const s = setup([message({ status: "ready_to_claim" })], { receivers: [OTHER_RECEIVER] });
    await s.worker.tick();
    nothingSent(s);
    expect(s.chain.paused).not.toHaveBeenCalled();
    expect(s.chain.estimate).not.toHaveBeenCalled();
    expect(s.chain.balance).not.toHaveBeenCalled();
    expect(s.rows[0]!.status).toBe("ready_to_claim");
    expect(skips(s, "not_listed")).toBe(1);
    expect(skipLogs(s).map((l) => l.fields?.["reason"])).toEqual(["not_listed"]);
    expect(s.calls.attention).toEqual([]);
    // The person's own claim still moves it on.
    s.claimed.add(CLAIMED);
    await s.worker.tick();
    expect(s.rows[0]!.status).toBe("received");
  });

  it("a key that cannot cover the claim: key_short, and the claim goes out once the key is funded", async () => {
    const s = setup();
    s.chain.balance.mockResolvedValue(requiredBalance(200_000n, 10n) - 1n);
    await s.worker.tick();
    nothingSent(s);
    expect(skips(s, "key_short")).toBe(1);
    expect(s.rows[0]!.status).toBe("ready_to_claim");
    s.chain.balance.mockResolvedValue(requiredBalance(200_000n, 10n));
    s.clock.advance(10 * 60_000); // a short key rests ten minutes before the row is read again
    await s.worker.tick();
    expect(s.signer.claim).toHaveBeenCalledTimes(1);
    expect(s.rows[0]!.status).toBe("received");
  });

  it("the balance needed is the estimate at the gas price with a tenth on top", () => {
    expect(requiredBalance(200_000n, 10n)).toBe(2_200_000n);
    expect(requiredBalance(3n, 1n)).toBe(4n); // 3.3 rounds up
  });

  it("an estimate above the cap: over_cap; at the cap it goes", async () => {
    const s = setup(undefined, { maxGas: 200_000n });
    s.chain.estimate.mockResolvedValue(200_001n);
    await s.worker.tick();
    nothingSent(s);
    expect(skips(s, "over_cap")).toBe(1);
    expect(s.chain.balance).not.toHaveBeenCalled();
    s.chain.estimate.mockResolvedValue(200_000n);
    s.clock.advance(60 * 60_000);
    await s.worker.tick();
    expect(s.signer.claim).toHaveBeenCalledTimes(1);
  });

  it("a row skipped as would_fail, over_cap or key_short is not read again within the minute, nor (would_fail, over_cap) within the hour", async () => {
    const arranged: [string, (s: Setup) => void, number][] = [
      ["would_fail", (s) => s.chain.estimate.mockRejectedValue(new CallReverted("execution reverted")), 60 * 60_000],
      ["over_cap", (s) => s.chain.estimate.mockResolvedValue(2_000_000n), 60 * 60_000],
      ["key_short", (s) => s.chain.balance.mockResolvedValue(0n), 10 * 60_000],
    ];
    for (const [, arrange, rest] of arranged) {
      const s = setup();
      arrange(s);
      await s.worker.tick();
      expect(s.reads.claimProof).toHaveBeenCalledTimes(1);
      s.clock.advance(61_000);
      await s.worker.tick();
      expect(s.reads.claimProof).toHaveBeenCalledTimes(1);
      s.clock.advance(rest - 61_000);
      await s.worker.tick();
      expect(s.reads.claimProof).toHaveBeenCalledTimes(2);
    }
  });

  it("a claim that would fail (a revert, a node's refusal, no code in the receiver): would_fail, and no transaction is sent", async () => {
    const reasons = [
      (s: Setup) => s.chain.estimate.mockRejectedValue(new CallReverted("execution reverted")),
      (s: Setup) => s.chain.estimate.mockRejectedValue(new NodeRefused("eth_estimateGas: the node refused the call", "Too many CU for atomic transaction are needed")),
      (s: Setup) => s.chain.hasCode.mockResolvedValue(false),
    ];
    for (const arrange of reasons) {
      const s = setup();
      arrange(s);
      await s.worker.tick();
      nothingSent(s);
      expect(skips(s, "would_fail")).toBe(1);
      expect(s.chain.balance).not.toHaveBeenCalled();
      expect(s.rows[0]!.status).toBe("ready_to_claim");
      expect(s.calls.attention).toEqual([]);
    }
  });

  it("a node that cannot answer is an outage, not a verdict: the visit fails and backs off, nothing is sent and nothing is counted as a skip", async () => {
    const s = setup();
    s.chain.estimate.mockRejectedValue(new NodeTransient("eth_estimateGas: the node could not answer just now"));
    await s.worker.tick();
    nothingSent(s);
    expect(skips(s, "would_fail")).toBe(0);
    expect(s.worker.tracked().failing).toBe(1);
  });

  it("a paused bridge: paused, and nothing else is read", async () => {
    const s = setup();
    s.chain.paused.mockResolvedValue(true);
    await s.worker.tick();
    nothingSent(s);
    expect(skips(s, "paused")).toBe(1);
    expect(s.chain.hasCode).not.toHaveBeenCalled();
    expect(s.chain.estimate).not.toHaveBeenCalled();
  });

  it("a message sent with a token waits for the token's claim, with no skip counted, then goes", async () => {
    const s = setup([message({ status: "ready_to_claim", claimAfter: 3 })]);
    await s.worker.tick();
    await s.worker.tick();
    nothingSent(s);
    expect(s.chain.estimate).not.toHaveBeenCalled();
    for (const r of ["not_listed", "key_short", "over_cap", "would_fail", "paused"]) expect(skips(s, r), r).toBe(0);
    s.claimed.add(`${ROME}/0/3`);
    await s.worker.tick();
    expect(s.signer.claim).toHaveBeenCalledTimes(1);
  });

  it("each skip of a row is logged and counted once an hour, however often the row is visited", async () => {
    const s = setup();
    s.chain.balance.mockResolvedValue(0n);
    for (let i = 0; i < 10; i++) {
      s.clock.advance(60_000);
      await s.worker.tick();
    }
    expect(skipLogs(s)).toHaveLength(1);
    expect(skips(s, "key_short")).toBe(1);
    s.clock.advance(SKIP_LOG_EVERY_MS);
    await s.worker.tick();
    expect(skipLogs(s)).toHaveLength(2);
    expect(skips(s, "key_short")).toBe(2);
    // A second reason of the same row has its own line.
    s.chain.balance.mockResolvedValue(10n ** 9n);
    s.chain.estimate.mockRejectedValue(new CallReverted("execution reverted"));
    s.clock.advance(10 * 60_000);
    await s.worker.tick();
    expect(skips(s, "would_fail")).toBe(1);
  });

  it("every reason, and sent and failed, are on the worker's metrics from the start", () => {
    const s = setup();
    for (const r of ["not_listed", "key_short", "over_cap", "would_fail", "paused"]) expect(skips(s, r), r).toBe(0);
    expect(metric(s.worker.metrics(), "agglayer_worker_message_autoclaim_sent_total")).toBe(0);
    expect(metric(s.worker.metrics(), "agglayer_worker_message_autoclaim_failed_total")).toBe(0);
  });
});

describe("a claim in flight, a failed send and a restart", () => {
  it("a claim of the key still in the pool is waited for: nothing is estimated or sent, and the claim goes when the pool is clear", async () => {
    const s = setup();
    s.signer.inFlight.mockResolvedValue(true);
    await s.worker.tick();
    await s.worker.tick();
    nothingSent(s);
    expect(s.chain.estimate).not.toHaveBeenCalled();
    s.signer.inFlight.mockResolvedValue(false);
    await s.worker.tick();
    expect(s.signer.claim).toHaveBeenCalledTimes(1);
  });

  it("no double send after a restart with the claim in flight, and the hash is found on the chain once it lands", async () => {
    const s = setup();
    s.signer.claim.mockImplementation(async () => {
      throw new ClaimPending(HASH);
    });
    await s.worker.tick();
    expect(s.signer.claim).toHaveBeenCalledTimes(1); // sent, no receipt yet
    expect(s.rows[0]!.status).toBe("ready_to_claim");
    // The process restarts: a new worker with no memory, the claim still in the pool.
    s.signer.inFlight.mockResolvedValue(true);
    const again = s.make();
    await again.tick();
    await again.tick();
    expect(s.signer.claim).toHaveBeenCalledTimes(1);
    // The claim lands.
    s.claimed.add(CLAIMED);
    await again.tick();
    expect(s.rows[0]!.status).toBe("received");
    expect(s.signer.claim).toHaveBeenCalledTimes(1);
    expect(s.claimer.claim).not.toHaveBeenCalled();
  });

  it("a ClaimPending in the same run keeps the hash for the record", async () => {
    const s = setup();
    s.signer.claim.mockImplementation(async () => {
      throw new ClaimPending(HASH);
    });
    await s.worker.tick();
    s.claimed.add(CLAIMED);
    await s.worker.tick();
    expect(s.rows[0]!.claimTxHash).toBe(HASH);
    expect(s.signer.claim).toHaveBeenCalledTimes(1);
  });

  it("a send that fails is a failed try: counted, backed off, and after the limit no further claim of that row is sent", async () => {
    const s = setup(undefined, { maxFailedSends: 2 });
    s.signer.claim.mockRejectedValue(new ClaimReverted(HASH));
    for (let i = 0; i < 6; i++) {
      s.clock.advance(60_000);
      await s.worker.tick();
    }
    expect(s.signer.claim).toHaveBeenCalledTimes(2);
    expect(metric(s.worker.metrics(), "agglayer_worker_message_autoclaim_failed_total")).toBe(2);
    expect(skips(s, "would_fail")).toBe(1);
    expect(s.rows[0]!.status).toBe("ready_to_claim");
  });

  it("errors that sent nothing (a lock, a refused estimate, a dropped connection, a refused send) never count against the row: after many, a good send still goes out", async () => {
    const s = setup(undefined, { maxFailedSends: 3 });
    const patient = createWorker({ ...s.deps, messageClaims: s.claims, options: { ...s.deps.options, maxAttempts: 50 } }); // the worker's own attention limit is not what is tested here
    const errs = [
      new NodeRefused("eth_estimateGas: the node refused the call", "Account is locked: 4Nd1mYbQvJjKcVN4FyZFj8ZpPbc4Z5uXkXkTpwUJwV7Q Some(rw: 9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin)"),
      new NodeTransient("eth_estimateGas: the node could not answer just now"),
      new Error("eth_sendRawTransaction: code 3 upstream error"),
      new Error("fetch failed"),
      new Error("eth_sendRawTransaction: the proxy refused the transaction"),
    ];
    for (const e of errs) s.signer.claim.mockRejectedValueOnce(e);
    for (let i = 0; i < 12 && s.sent.length === 0; i++) {
      s.clock.advance(11 * 60_000);
      await patient.tick();
    }
    expect(s.signer.claim).toHaveBeenCalledTimes(6);
    expect(metric(s.worker.metrics(), "agglayer_worker_message_autoclaim_failed_total")).toBe(0);
    expect(skips(s, "would_fail")).toBe(0);
    expect(s.rows[0]!.status).toBe("received");
  });

  it("a lock at the route reader's estimate is a wait for the worker, not a would_fail skip", async () => {
    const s = setup();
    s.chain.estimate.mockRejectedValue(new NodeRefused("eth_estimateGas: the node refused the call", "Account is locked: 4Nd1mYbQvJjKcVN4FyZFj8ZpPbc4Z5uXkXkTpwUJwV7Q Some(rw: 9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin)"));
    await s.worker.tick();
    nothingSent(s);
    expect(skips(s, "would_fail")).toBe(0);
  });

  it("a lock at the route reader's estimate is a wait for the worker's own backoff: never needs attention, and the locks are counted", async () => {
    const s = setup(); // the worker's attention limit is 3 tries
    s.chain.estimate.mockRejectedValue(new NodeRefused("eth_estimateGas: the node refused the call", "Account is locked: 4Nd1mYbQvJjKcVN4FyZFj8ZpPbc4Z5uXkXkTpwUJwV7Q Some(rw: 9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin)"));
    const workerLogs: { event: string; fields?: Record<string, unknown> }[] = [];
    const worker = createWorker({ ...s.deps, messageClaims: s.claims, log: (event, fields) => void workerLogs.push({ event, ...(fields && { fields }) }) });
    for (let i = 0; i < 5; i++) {
      await worker.tick();
      s.clock.advance(10 * 60_000);
    }
    nothingSent(s);
    expect(s.calls.attention).toEqual([]);
    expect(metric(worker.metrics(), "agglayer_worker_account_locked_total")).toBeGreaterThan(0);
    expect(workerLogs.find((l) => l.event === "transfer waits on an account lock")?.fields).toMatchObject({ account: "4Nd1mYbQvJjKcVN4FyZFj8ZpPbc4Z5uXkXkTpwUJwV7Q", holder: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" });
  });

  it("the in switch off stops it too: no claim is sent on Rome", async () => {
    const s = setup();
    const off = createWorker({ ...s.deps, inboundEnabled: () => false, messageClaims: s.claims });
    await off.tick();
    nothingSent(s);
    expect(s.rows[0]!.status).toBe("ready_to_claim");
  });
});

describe("only a message into Rome gets one, and a closed row leaves nothing behind", () => {
  it("a token to Rome is claimed by the hot key as ever, never by a receiver's key", async () => {
    const s = setup([transfer({ status: "settled" })]);
    await s.worker.tick();
    expect(s.claimer.claim).toHaveBeenCalledTimes(1);
    expect(s.spy.claim).not.toHaveBeenCalled();
    expect(s.signer.claim).not.toHaveBeenCalled();
  });

  it("a message out of Rome to another chain is not auto-claimed", async () => {
    const own = fakeReads({ bridge: async () => msgLeaf({ originNetwork: ROME, destinationNetwork: 9 }) });
    const s = setup([message({ direction: "out", originNetwork: ROME, destinationNetwork: 9, status: "ready_to_claim" })]);
    const worker = createWorker({ ...s.deps, readsFor: () => own, messageClaims: s.claims });
    await worker.tick();
    expect(s.spy.claim).not.toHaveBeenCalled();
    nothingSent(s);
  });

  it("a received row is forgotten by the auto-claim", async () => {
    const s = setup();
    s.chain.balance.mockResolvedValue(0n);
    await s.worker.tick();
    expect(s.claims.tracked()).toBeGreaterThan(0);
    s.claimed.add(CLAIMED);
    s.clock.advance(10 * 60_000);
    await s.worker.tick();
    expect(s.rows[0]!.status).toBe("received");
    expect(s.spy.forget).toHaveBeenCalledWith(s.rows[0]!.id);
    expect(s.claims.tracked()).toBe(0);
  });
});

describe("the switch off", () => {
  it("the worker behaves as it always did: a message waits at ready_to_claim, no claim of any key, and no auto-claim metric", async () => {
    const reads = fakeReads({ bridge: vi.fn(async () => msgLeaf()) });
    const h = harness([message({ status: "sent" })], { readsFor: () => reads });
    for (let i = 0; i < 4; i++) await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.claimer.claim).not.toHaveBeenCalled();
    expect(h.claimer.inFlight).not.toHaveBeenCalled();
    expect(h.worker.metrics()).not.toContain("autoclaim");
    expect(reads.claimProof).not.toHaveBeenCalled();
  });
});

describe("the claim-only signer", () => {
  const proof = Array.from({ length: 32 }, () => `0x${"00".repeat(32)}` as Hex) as Proof;
  const callData = (fn: "claimAsset" | "claimMessage", destination: Hex = RECEIVER): Hex =>
    encodeFunctionData({ abi: workerBridgeAbi, functionName: fn, args: [proof, proof, 1n, proof[0]!, proof[0]!, 0, OTHER_RECEIVER, ROME, destination, 5n, "0x"] });
  const rig = (over: Record<string, (p: unknown[]) => unknown> = {}) => {
    const account = privateKeyToAccount(generatePrivateKey());
    const signTx = vi.spyOn(account, "signTransaction");
    const signMsg = vi.spyOn(account, "signMessage");
    const calls: string[] = [];
    const handlers: Record<string, (p: unknown[]) => unknown> = {
      eth_chainId: () => "0x30d4a", eth_getTransactionCount: () => "0x3", eth_gasPrice: () => "0x5", eth_estimateGas: () => "0x186a0",
      eth_getBlockByNumber: () => ({ baseFeePerGas: "0x4" }), eth_maxPriorityFeePerGas: () => "0x1", eth_sendRawTransaction: () => `0x${"ab".repeat(32)}`, eth_getTransactionReceipt: () => ({ status: "0x1" }), ...over,
    };
    const rpc: Rpc = async <T>(method: string, params: unknown[] = []) => {
      calls.push(method);
      const h = handlers[method];
      if (!h) throw new Error(`unexpected ${method}`);
      return h(params) as T;
    };
    return { key: createReceiverClaimer({ account, bridge: BRIDGE, receiver: RECEIVER, rpc, pollMs: 1, receiptTimeoutMs: 30 }), account, signTx, signMsg, calls };
  };

  it("signs and sends a claimMessage to the Rome bridge for its receiver, with no value, from its own key", async () => {
    const r = rig();
    expect(await r.key.claim({ to: BRIDGE, data: callData("claimMessage") })).toBe(`0x${"ab".repeat(32)}`);
    expect(r.signTx).toHaveBeenCalledTimes(1);
    expect(r.signTx.mock.calls[0]![0]).toMatchObject({ to: BRIDGE, value: 0n, gas: 130_000n });
    expect(r.calls.indexOf("eth_estimateGas")).toBeLessThan(r.calls.indexOf("eth_sendRawTransaction"));
    expect(r.key.address).toBe(r.account.address);
  });

  it("signs nothing else: another selector (claimAsset), another target, a value, another receiver's claim, garbage, a message, a raw send", async () => {
    const r = rig();
    const send = (tx: object) => r.key.provider.request({ method: "eth_sendTransaction", params: [tx] });
    await expect(r.key.claim({ to: BRIDGE, data: callData("claimAsset") })).rejects.toThrow(/claimMessage only/);
    await expect(r.key.claim({ to: OTHER_RECEIVER, data: callData("claimMessage") })).rejects.toThrow(/Rome bridge only/);
    await expect(r.key.claim({ to: BRIDGE, data: callData("claimMessage", OTHER_RECEIVER) })).rejects.toThrow(/its own receiver/);
    await expect(r.key.claim({ to: BRIDGE, data: `${toFunctionSelector(CLAIM_MESSAGE)}00` as Hex })).rejects.toThrow(/well-formed/);
    await expect(r.key.claim({ to: BRIDGE, data: "0x" })).rejects.toThrow(/claimMessage only/);
    await expect(send({ to: BRIDGE, data: callData("claimMessage"), value: "0x1" })).rejects.toThrow(/no value/);
    await expect(send({ to: BRIDGE, data: callData("claimAsset") })).rejects.toThrow(/claimMessage only/);
    await expect(r.key.provider.request({ method: "eth_sendRawTransaction", params: ["0x00"] })).rejects.toThrow(/a claim only/);
    await expect(r.key.provider.request({ method: "personal_sign", params: [] })).rejects.toThrow(/a claim only/);
    expect(r.signTx).not.toHaveBeenCalled();
    expect(r.signMsg).not.toHaveBeenCalled();
    expect(r.calls).not.toContain("eth_sendRawTransaction");
  });

  it("the guard alone: claimMessage to the bridge with no value passes, anything else throws", () => {
    expect(() => assertMessageClaim({ to: BRIDGE, data: callData("claimMessage"), value: "0x0" }, BRIDGE, RECEIVER)).not.toThrow();
    expect(() => assertMessageClaim({ to: BRIDGE, data: callData("claimMessage") }, BRIDGE)).not.toThrow();
    expect(() => assertMessageClaim({ to: BRIDGE, data: callData("claimAsset") }, BRIDGE)).toThrow();
    expect(toFunctionSelector(CLAIM_ASSET)).not.toBe(toFunctionSelector(CLAIM_MESSAGE));
  });

  it("a claim that would fail is not sent (it is estimated first), and a claim with no receipt yet is ClaimPending", async () => {
    const failing = rig({ eth_estimateGas: () => { throw new Error("eth_estimateGas: execution reverted"); } });
    await expect(failing.key.claim({ to: BRIDGE, data: callData("claimMessage") })).rejects.toThrow(/reverted/);
    expect(failing.calls).not.toContain("eth_sendRawTransaction");
    const slow = rig({ eth_getTransactionReceipt: () => null });
    await expect(slow.key.claim({ to: BRIDGE, data: callData("claimMessage") })).rejects.toBeInstanceOf(ClaimPending);
    const reverted = rig({ eth_getTransactionReceipt: () => ({ status: "0x0" }) });
    await expect(reverted.key.claim({ to: BRIDGE, data: callData("claimMessage") })).rejects.toThrow(/reverted/);
  });

  it("is in flight while its own pool has a transaction, or a send has not ended", async () => {
    const clear = rig();
    expect(await clear.key.inFlight()).toBe(false);
    const pooled = rig({ eth_getTransactionCount: (p) => (p[1] === "pending" ? "0x4" : "0x3") });
    expect(await pooled.key.inFlight()).toBe(true);
  });

  it("the whole worker path with the real signer: the claim is signed by the receiver's key, and the row reaches received", async () => {
    const r = rig();
    const reads = fakeReads({ bridge: vi.fn(async () => msgLeaf()) });
    const h = harness([message({ status: "sent" })], { readsFor: () => reads });
    // The signer's send makes the claim visible on the chain, as the real one does.
    const sendRaw = vi.fn(() => {
      h.claimed.add(CLAIMED);
      return `0x${"ab".repeat(32)}`;
    });
    const rr = rig({ eth_sendRawTransaction: sendRaw });
    const chain: MessageClaimReads = { paused: async () => false, hasCode: async () => true, estimate: async () => 100_000n, gasPrice: async () => 5n, balance: async () => 10n ** 9n };
    const claims = createMessageClaims({ receivers: new Map([[RECEIVER, rr.key]]), reads: chain, isClaimed: async (q) => h.claimed.has(`${ROME}/${q.sourceNetwork}/${q.depositCount}`), romeBridge: BRIDGE, maxGas: 1_000_000n, maxFailedSends: 3, now: h.clock.get, log: () => undefined });
    await createWorker({ ...h.deps, messageClaims: claims }).tick();
    expect(sendRaw).toHaveBeenCalledTimes(1);
    expect(rr.signTx).toHaveBeenCalledTimes(1);
    expect(h.rows[0]!.status).toBe("received");
    expect(h.rows[0]!.claimTxHash).toBe(`0x${"ab".repeat(32)}`);
    expect(h.claimer.claim).not.toHaveBeenCalled();
    expect(r.signTx).not.toHaveBeenCalled();
  });
});

describe("reading the receivers' key files at the start", () => {
  const dir = mkdtempSync(join(tmpdir(), "autoclaim-keys-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const keyFile = (name: string, key: string = generatePrivateKey()): string => {
    const path = join(dir, name);
    writeFileSync(path, `${key}\n`);
    return path;
  };
  const hot = generatePrivateKey();

  it("reads each receiver's own key", () => {
    const a = generatePrivateKey();
    const b = generatePrivateKey();
    const keys = readReceiverKeys([{ receiver: RECEIVER, keyPath: keyFile("a", a) }, { receiver: OTHER_RECEIVER, keyPath: keyFile("b", b) }], hot);
    expect(keys).toEqual([{ receiver: RECEIVER, key: a }, { receiver: OTHER_RECEIVER, key: b }]);
  });

  it("stops the start, naming the entry and never the key, for an unreadable file, a file with no key, the hot key and a key two receivers share", () => {
    expect(() => readReceiverKeys([{ receiver: RECEIVER, keyPath: join(dir, "missing") }], hot)).toThrow(/\[0\].*cannot be read/);
    expect(() => readReceiverKeys([{ receiver: RECEIVER, keyPath: keyFile("junk", "not a key") }], hot)).toThrow(/does not hold a 32-byte hex key/);
    let message = "";
    try {
      readReceiverKeys([{ receiver: RECEIVER, keyPath: keyFile("hot", hot) }], hot);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/hot key/);
    expect(message).not.toContain(hot);
    // The hot key's file may name the key without the 0x prefix.
    expect(() => readReceiverKeys([{ receiver: RECEIVER, keyPath: keyFile("hot0x", hot.slice(2)) }], hot)).toThrow(/hot key/);
    const shared = keyFile("shared");
    expect(() => readReceiverKeys([{ receiver: RECEIVER, keyPath: shared }, { receiver: OTHER_RECEIVER, keyPath: shared }], hot)).toThrow(/\[1\].*also the key of entry 0/);
  });
});

describe("rows at a long rest do not keep newer rows out of the batch", () => {
  const ID = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const rest = (n: number, over: Parameters<typeof message>[0] = {}) => message({ id: ID(n), depositCount: 3 + n, status: "ready_to_claim", ...over });

  it("two would_fail rows at their hour-long rest, a newer unlisted row: the person's claim on it is recorded within the minute (batch of two)", async () => {
    const s = setup([rest(1), rest(2), rest(3, { recipientAddress: OTHER_RECEIVER })]);
    s.chain.estimate.mockRejectedValue(new CallReverted("execution reverted"));
    const worker = createWorker({ ...s.deps, messageClaims: s.claims, options: { ...s.deps.options, batchSize: 2 } });
    await worker.tick();
    s.clock.advance(60_000);
    await worker.tick(); // the third is read, with nothing to record yet
    expect(s.rows.map((r) => r.status)).toEqual(["ready_to_claim", "ready_to_claim", "ready_to_claim"]);
    s.claimed.add(`${ROME}/0/6`); // the person claims the third
    // The walk of the three rows is two batches (two ticks): the third is read again within a lap.
    for (let i = 0; i < 2; i++) {
      s.clock.advance(60_000);
      await worker.tick();
    }
    expect(s.rows[2]!.status).toBe("received");
    expect(s.rows[0]!.status).toBe("ready_to_claim");
  });

  it("with the switch off, two messages older than the idle time and a fresh one: the fresh one's claim is recorded within the minute (batch of two)", async () => {
    const s = setup([rest(1), rest(2), rest(3, { createdAt: new Date(1_000_000) })]);
    const worker = createWorker({ ...s.deps, options: { ...s.deps.options, batchSize: 2, messageIdleAfterMs: 10 * 60_000 } }); // no messageClaims: the person claims
    await worker.tick();
    s.clock.advance(60_000);
    await worker.tick(); // the third is read, with nothing to record yet
    expect(s.rows.map((r) => r.status)).toEqual(["ready_to_claim", "ready_to_claim", "ready_to_claim"]);
    s.claimed.add(`${ROME}/0/6`);
    for (let i = 0; i < 2; i++) {
      s.clock.advance(60_000);
      await worker.tick();
    }
    expect(s.rows[2]!.status).toBe("received");
    expect(s.rows[0]!.status).toBe("ready_to_claim");
  });

  it("production timings (a 5 s tick, auto-claim off, a message two days old at the hourly rest): the row is never written by a look that moves nothing, so the feed does not repeat it", async () => {
    const s = setup([rest(1, { createdAt: new Date(-2 * 24 * 60 * 60_000) })]);
    const worker = createWorker({ ...s.deps, options: { ...DEFAULT_OPTIONS, batchSize: 50 } }); // no messageClaims: the person claims
    const before = s.rows[0]!.updatedAt;
    for (let i = 0; i < 24; i++) {
      await worker.tick();
      s.clock.advance(5_000);
    }
    expect(s.calls.touch).toEqual([]);
    expect(s.rows[0]!.updatedAt).toBe(before);
  });
});
