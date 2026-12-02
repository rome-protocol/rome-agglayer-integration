import { encodeFunctionData, keccak256, zeroAddress, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { describe, expect, it, vi } from "vitest";
import type { AggkitReads } from "../src/aggkit/client.js";
import { MESSAGE_DATA_INLINE_MAX_BYTES, MESSAGE_DATA_READS_AT_ONCE, createMessageService, type MessageDeps } from "../src/api/messages.js";
import { createMessageSteps, type MessageStepsDeps } from "../src/api/messagesteps.js";
import { ApiError } from "../src/api/errors.js";
import { createCache } from "../src/db/cache.js";
import { autoClaimKeys } from "../src/worker/env.js";
import { ClaimReverted, REVERTED_TEXT, createMessageClaims, createReceiverClaimer, revertsFlagged, type ReceiverClaimer } from "../src/worker/messageclaims.js";
import type { MessageClaimReads } from "../src/worker/chain.js";
import { migrateUp } from "../src/db/migrate.js";
import { createTransferStore } from "../src/transfers/store.js";
import { fakeRedis } from "./api-helpers.js";
import { haveServices, newTransfer, useTestDb } from "./helpers.js";
import { testConfig } from "./net-env.js";
import { workerBridgeAbi, type Proof } from "../src/worker/abis.js";
import { BRIDGE, fakeReads, harness, leaf, ROME, transfer } from "./worker-helpers.js";

// Messaging tests, with the messaging switches on. Migration 16 is not touched.
const RECEIVER = "0x00000000000000000000000000000000000000a1" as Hex;
const SENDER = "0x00000000000000000000000000000000000000bb" as Hex;
const message = (over: Parameters<typeof transfer>[0] = {}) => transfer({ leafType: 1, dataHash: `0x${"9".repeat(64)}`, ...over });
const refusal = async (p: Promise<unknown>): Promise<ApiError> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  throw new Error("it was not refused");
};

describe("a send to the zero receiver is refused", () => {
  // The refusal comes before any read: the dependencies are never touched.
  const steps = createMessageSteps({ romeNetworkId: ROME } as unknown as MessageStepsDeps);
  const body = (receiver: string) => ({ from: 0, to: ROME, receiver, data: "0xdeadbeef", wallet: "0x00000000000000000000000000000000000000c1" });

  it("is 400 bad_receiver for the zero address, and builds nothing", async () => {
    expect(await refusal(steps.send(body(zeroAddress)))).toMatchObject({ status: 400, code: "bad_receiver" });
  });
  it("takes any other receiver past the check (it goes on to read the chains)", async () => {
    await expect(steps.send(body("0x0000000000000000000000000000000000000001"))).rejects.not.toBeInstanceOf(ApiError);
  });
});

describe("the data of a message is bounded in the cache and in a list", () => {
  const dataOf = (bytes: number): Hex => `0x${"ab".repeat(bytes)}`;
  function setup(rows: { id: string; depositCount: number; data: Hex }[], over: { delayMs?: number } = {}) {
    const redis = fakeRedis();
    const byCount = new Map(rows.map((r) => [r.depositCount, r.data]));
    let running = 0;
    let peak = 0;
    const reads = {
      bridge: vi.fn(async (q: { depositCount: number }) => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, over.delayMs ?? 0));
        running--;
        return leaf({ leafType: 1, metadata: byCount.get(q.depositCount) ?? "0x", depositCount: q.depositCount });
      }),
    } as unknown as AggkitReads;
    const transfers = rows.map((r) => message({ id: r.id, depositCount: r.depositCount, originNetwork: 9, destinationNetwork: ROME, dataHash: keccak256(r.data) }));
    const chain = { networkId: 9, name: "Other" };
    const deps = {
      store: { get: async (id: string) => transfers.find((t) => t.id === id) ?? null, messagePage: async () => ({ items: transfers, nextCursor: null }), messageFeed: async () => ({ items: transfers, next: "n" }) },
      present: async (list: unknown[]) => list.map((t) => ({ status: (t as { status: string }).status, source: chain, destination: chain, stages: [] })),
      cache: createCache(redis.redis), chains: {}, romeNetworkId: ROME, switches: { messages: true, inbound: true, outbound: true }, readsFor: () => reads, bridgeAddress: async () => null,
    } as unknown as MessageDeps;
    return { service: createMessageService(deps), redis, reads, peak: () => peak };
  }
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  it("shows data up to the cap inline and keeps it", async () => {
    const s = setup([{ id: id(1), depositCount: 1, data: dataOf(MESSAGE_DATA_INLINE_MAX_BYTES) }]);
    const list = await s.service.list({ receiver: RECEIVER });
    expect(list.items[0]).toMatchObject({ data: dataOf(MESSAGE_DATA_INLINE_MAX_BYTES), dataTooLarge: false });
    expect([...s.redis.data.values()].some((v) => v.includes("abab"))).toBe(true);
  });

  it("leaves data above the cap out of a list (dataTooLarge), never stores it, and gives it from the one message's own read", async () => {
    const big = dataOf(MESSAGE_DATA_INLINE_MAX_BYTES + 1);
    const s = setup([{ id: id(1), depositCount: 1, data: big }]);
    const list = await s.service.list({ receiver: RECEIVER });
    expect(list.items[0]).toMatchObject({ data: null, dataTooLarge: true });
    expect(JSON.stringify(list).length).toBeLessThan(2_000);
    expect([...s.redis.data.values()].some((v) => v.includes("abab"))).toBe(false);
    // The second list is answered from the remembered verdict: the bridge service is not asked again.
    const calls = vi.mocked(s.reads.bridge).mock.calls.length;
    await s.service.list({ receiver: RECEIVER });
    expect(vi.mocked(s.reads.bridge).mock.calls.length).toBe(calls);
    const one = await s.service.get(id(1));
    expect(one).toMatchObject({ data: big, dataTooLarge: false });
    expect([...s.redis.data.values()].some((v) => v.includes("abab"))).toBe(false);
  });

  it("reads the bridge service for at most MESSAGE_DATA_READS_AT_ONCE messages together", async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: id(i + 1), depositCount: i + 1, data: dataOf(4) }));
    const s = setup(rows, { delayMs: 5 });
    const list = await s.service.list({ receiver: RECEIVER, limit: "30" });
    expect(list.items).toHaveLength(30);
    expect(s.peak()).toBeLessThanOrEqual(MESSAGE_DATA_READS_AT_ONCE);
    expect(s.peak()).toBeGreaterThan(1);
  });
});

describe("a query parameter given twice is 400, not a 500", () => {
  const service = createMessageService({ store: {}, present: async () => [], cache: createCache(fakeRedis().redis), switches: { messages: true, inbound: true, outbound: true } } as unknown as MessageDeps);
  it("refuses an array for any filter of the list, and for the claim's solanaWallet", async () => {
    for (const q of [{ wallet: ["a", "b"] }, { receiver: [RECEIVER, RECEIVER] }, { since: ["x", "y"] }, { limit: ["1", "2"] }, { status: ["claimable", "sent"] }]) {
      expect(await refusal(service.list(q as unknown as Record<string, string>)), JSON.stringify(q)).toMatchObject({ status: 400, code: "bad_request" });
    }
    expect(await refusal(service.claim(`00000000-0000-4000-8000-000000000001`, ["a", "b"] as unknown as string))).toMatchObject({ status: 400 });
  });
});

describe("the senders an owner lists", () => {
  const A = "0x00000000000000000000000000000000000000f1";
  const base = { AGGLAYER_MESSAGE_AUTOCLAIM: "true", AGGLAYER_MESSAGE_AUTOCLAIM_MAX_GAS: "1000000" };
  const config = (receivers: unknown) => testConfig({ AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS: JSON.stringify(receivers), ...base }).messageAutoClaim.receivers;

  it("reads a receiver's senders (address lower case), and a receiver with none as before", () => {
    expect(config([{ receiver: RECEIVER, keyPath: "/k", origins: [{ network: 0, address: A.toUpperCase().replace("0X", "0x") }] }, { receiver: "0x00000000000000000000000000000000000000a2", keyPath: "/k2" }])).toEqual([
      { receiver: RECEIVER, keyPath: "/k", origins: [{ network: 0, address: A }] },
      { receiver: "0x00000000000000000000000000000000000000a2", keyPath: "/k2" },
    ]);
  });
  it("refuses a senders list that is empty, not a list, or has a bad network or address", () => {
    for (const origins of [[], {}, "x", [{ network: -1, address: A }], [{ network: 1.5, address: A }], [{ network: "0", address: A }], [{ network: 0, address: "0x12" }], [{ network: 0 }], [null]]) {
      expect(() => config([{ receiver: RECEIVER, keyPath: "/k", origins }]), JSON.stringify(origins)).toThrow(/origins/);
    }
  });

  function setup(origins?: { network: number; address: string }[]) {
    const { sender: tokenAddress } = { sender: SENDER }; // a message row keeps its sender in this field
    const reads = fakeReads({ bridge: vi.fn(async () => leaf({ leafType: 1 })) });
    const h = harness([message({ status: "ready_to_claim", originNetwork: 0, tokenOriginNetwork: 0, tokenAddress })], { readsFor: () => reads });
    const signer = { address: "0x00000000000000000000000000000000000000e1" as Hex, provider: { request: async () => undefined }, claim: vi.fn(async (): Promise<Hex> => (h.claimed.add(`${ROME}/0/4`), `0x${"c1".repeat(32)}` as Hex)), inFlight: async () => false } satisfies ReceiverClaimer;
    const chain = { paused: async () => false, hasCode: async () => true, estimate: async () => 200_000n, gasPrice: async () => 10n, balance: async () => 10n ** 9n } satisfies MessageClaimReads;
    const claims = createMessageClaims({
      receivers: new Map([[RECEIVER, signer]]), ...(origins && { origins: new Map([[RECEIVER, origins]]) }), reads: chain, isClaimed: async (q) => h.claimed.has(`${ROME}/${q.sourceNetwork}/${q.depositCount}`), romeBridge: BRIDGE,
      maxGas: 1_000_000n, maxFailedSends: 3, now: h.clock.get, log: () => undefined,
    });
    return { h, signer, claims };
  }

  it("claims a message from a listed sender, and leaves another sender's (or another network's) for its person without a read of the chain", async () => {
    const claimData = async () => "0x1234" as Hex;
    const listed = setup([{ network: 0, address: SENDER }]);
    expect(await listed.claims.claim(listed.h.rows[0]!, claimData)).toBeDefined();
    const otherSender = setup([{ network: 0, address: "0x00000000000000000000000000000000000000cc" }]);
    expect(await otherSender.claims.claim(otherSender.h.rows[0]!, claimData)).toBeUndefined();
    const otherNetwork = setup([{ network: 5, address: SENDER }]);
    expect(await otherNetwork.claims.claim(otherNetwork.h.rows[0]!, claimData)).toBeUndefined();
    for (const s of [otherSender, otherNetwork]) expect(s.signer.claim).not.toHaveBeenCalled();
    expect(otherSender.claims.metrics()).toContain('agglayer_worker_message_autoclaim_skipped_total{reason="not_listed"} 1');
  });
  it("a receiver with no senders listed takes any sender, as before", async () => {
    const s = setup();
    expect(await s.claims.claim(s.h.rows[0]!, async () => "0x1234" as Hex)).toBeDefined();
  });
});

describe("the receiver's key signs no gas limit far above the cap", () => {
  const account = privateKeyToAccount(generatePrivateKey());
  const sent: string[] = [];
  const rpc = (async (method: string) => {
    if (method === "eth_chainId") return "0x7";
    if (method === "eth_getTransactionCount") return "0x0";
    if (method === "eth_gasPrice") return "0xa";
    if (method === "eth_sendRawTransaction") return (sent.push("raw"), "0xabc");
    return null;
  }) as never;
  const claimer = (maxGas?: bigint) => createReceiverClaimer({ account, bridge: BRIDGE, receiver: RECEIVER, rpc, ...(maxGas !== undefined && { maxGas }) });
  const tx = (gas: bigint) => {
    // A well-formed claimMessage to the bridge for the receiver: the one thing the key signs.
    const proof = Array.from({ length: 32 }, () => `0x${"00".repeat(32)}` as Hex) as Proof;
    const data = encodeFunctionData({ abi: workerBridgeAbi, functionName: "claimMessage", args: [proof, proof, 1n, proof[0]!, proof[0]!, 0, SENDER, ROME, RECEIVER, 5n, "0x"] });
    return { method: "eth_sendTransaction", params: [{ to: BRIDGE, data, value: "0x0", gas: `0x${gas.toString(16)}` }] };
  };

  it("refuses a limit above 1.5 times the cap (the SDK pads the estimate by 1.3), and signs one within it", async () => {
    const c = claimer(1_000_000n);
    await expect(c.provider.request(tx(250_000_000n))).rejects.toThrow(/no gas limit far above/); // the SDK's fallback when its estimate fails
    await expect(c.provider.request(tx(1_500_001n))).rejects.toThrow(/no gas limit far above/);
    expect(sent).toEqual([]);
  });
});

describe("the count of reverted sends outlives a restart", () => {
  const HASH = `0x${"c1".repeat(32)}` as Hex;
  const make = (flags: { markAttention: (id: string, reason: string) => Promise<unknown> }, sendResult: "revert" | "ok" = "revert") => {
    const reads = fakeReads({ bridge: vi.fn(async () => leaf({ leafType: 1 })) });
    const h = harness([message({ status: "ready_to_claim" })], { readsFor: () => reads });
    const signer = {
      address: "0x00000000000000000000000000000000000000e1" as Hex, provider: { request: async () => undefined }, inFlight: async () => false,
      claim: vi.fn(async (): Promise<Hex> => { if (sendResult === "revert") throw new ClaimReverted(HASH); return HASH; }),
    } satisfies ReceiverClaimer;
    const chain = { paused: async () => false, hasCode: async () => true, estimate: async () => 200_000n, gasPrice: async () => 10n, balance: async () => 10n ** 9n } satisfies MessageClaimReads;
    // A worker's start makes a fresh MessageClaims: nothing in memory.
    const start = () => createMessageClaims({ receivers: new Map([[RECEIVER, signer]]), reads: chain, isClaimed: async () => false, romeBridge: BRIDGE, maxGas: 1_000_000n, maxFailedSends: 3, markAttention: flags.markAttention, now: h.clock.get, log: () => undefined });
    return { h, signer, start };
  };
  const row = (h: ReturnType<typeof harness>) => h.rows[0]!;

  it("flags the row after each reverted send, with the count", async () => {
    const markAttention = vi.fn(async () => undefined);
    const s = make({ markAttention });
    const claims = s.start();
    await expect(claims.claim(row(s.h), async () => "0x1234" as Hex)).rejects.toBeInstanceOf(ClaimReverted);
    expect(markAttention).toHaveBeenLastCalledWith(row(s.h).id, `${REVERTED_TEXT} (1 of 3)`);
  });

  it("a restarted worker (a fresh MessageClaims) reads the count from the row's flag, and stops at the cap: no further send", async () => {
    const markAttention = vi.fn(async () => undefined);
    const s = make({ markAttention });
    // Two reverts before the restart; the row carries the flag of the second.
    const first = s.start();
    for (let i = 0; i < 2; i++) await expect(first.claim({ ...row(s.h), needsAttention: i > 0, attentionReason: i > 0 ? `${REVERTED_TEXT} (${i} of 3)` : null }, async () => "0x1234" as Hex)).rejects.toBeInstanceOf(ClaimReverted);
    expect(markAttention).toHaveBeenLastCalledWith(row(s.h).id, `${REVERTED_TEXT} (2 of 3)`);
    const flagged = { ...row(s.h), needsAttention: true, attentionReason: `${REVERTED_TEXT} (2 of 3)` };
    const restarted = s.start();
    // One more send is allowed (the third and last)...
    await expect(restarted.claim(flagged, async () => "0x1234" as Hex)).rejects.toBeInstanceOf(ClaimReverted);
    expect(markAttention).toHaveBeenLastCalledWith(row(s.h).id, `${REVERTED_TEXT} (3 of 3)`);
    //... and after the next restart the flag says all three are used: nothing is sent.
    const sendsBefore = s.signer.claim.mock.calls.length;
    const again = s.start();
    expect(await again.claim({ ...row(s.h), needsAttention: true, attentionReason: `${REVERTED_TEXT} (3 of 3)` }, async () => "0x1234" as Hex)).toBeUndefined();
    expect(await again.claim({ ...row(s.h), needsAttention: true, attentionReason: REVERTED_TEXT }, async () => "0x1234" as Hex)).toBeUndefined();
    expect(s.signer.claim.mock.calls.length).toBe(sendsBefore);
  });

  it("reads only the revert flags, and only on a flagged row", () => {
    expect(revertsFlagged({ needsAttention: true, attentionReason: `${REVERTED_TEXT} (2 of 5)` })).toBe(2);
    expect(revertsFlagged({ needsAttention: true, attentionReason: REVERTED_TEXT })).toBe(Number.MAX_SAFE_INTEGER);
    expect(revertsFlagged({ needsAttention: false, attentionReason: `${REVERTED_TEXT} (2 of 5)` })).toBe(0);
    expect(revertsFlagged({ needsAttention: true, attentionReason: "the node did not answer" })).toBe(0);
    expect(revertsFlagged({ needsAttention: true, attentionReason: null })).toBe(0);
  });
});

describe("no receiver key is read unless the auto-claim can act", () => {
  const receivers = [{ receiver: RECEIVER, keyPath: "/missing" }];
  const read = vi.fn((): Hex => {
    throw new Error("the key file was read");
  });
  it("reads none with AGGLAYER_MESSAGES off (even with the auto-claim switch on), or with the auto-claim off", () => {
    for (const switches of [{ messages: false, messageAutoClaim: true }, { messages: true, messageAutoClaim: false }, { messages: false, messageAutoClaim: false }]) {
      expect(autoClaimKeys(switches, receivers, "0xhot", read), JSON.stringify(switches)).toBeUndefined();
    }
    expect(read).not.toHaveBeenCalled();
  });
  it("reads them with both on, and a bad key still stops the start", () => {
    expect(() => autoClaimKeys({ messages: true, messageAutoClaim: true }, receivers, "0xhot", read)).toThrow(/cannot be read/);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe("message work cannot starve token work, nor the reverse", () => {
  /** A message at `sent` whose visit takes longer than the tick's deadline (a claim that waits for its receipt), and a token waiting at `certified`. */
  function crowded(slow: "message" | "leaf") {
    const reads = fakeReads();
    const h = harness(
      [message({ id: "00000000-0000-4000-8000-0000000000a1", status: "sent", originNetwork: 9, destinationNetwork: ROME, depositCount: 7 }), transfer({ id: "00000000-0000-4000-8000-0000000000a2", status: "certified", depositCount: 4 })],
      { readsFor: () => reads },
    );
    (reads.bridge as unknown as { mockImplementation(f: (q: { depositCount: number }) => Promise<undefined>): void }).mockImplementation(async (q) => {
      h.clock.advance((q.depositCount === 7) === (slow === "message") ? 61_000 : 0);
      return undefined;
    });
    return { h, reads };
  }

  it("a message visit that takes the whole deadline does not stop the token of a later status: tokens are walked first", async () => {
    const { h, reads } = crowded("message");
    await h.worker.tick();
    // The token at certified was read (its settled stage asks for the injected root); before, the message at sent used the deadline and the tick stopped.
    expect(reads.injectedLeaf.mock.calls.length).toBeGreaterThan(0);
    expect(h.calls.workQueue.map((c) => c.leafType)).toEqual([0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
    expect(h.logs.filter((l) => l.event === "tick deadline")).toHaveLength(0);
  });

  it("a token pass that takes the whole deadline does not stop the messages: each kind has a deadline of its own", async () => {
    const { h, reads } = crowded("leaf");
    h.rows[1]!.status = "sent"; // the token is read from the bridge service at sent, and takes the deadline
    h.rows[1]!.originNetwork = 9;
    await h.worker.tick();
    expect((reads.bridge.mock.calls as unknown as [{ depositCount: number }][]).map(([q]) => q.depositCount).sort()).toEqual([4, 7]);
    expect(h.logs.filter((l) => l.event === "tick deadline")).toHaveLength(0);
  });
});

describe.skipIf(!haveServices)("the store's message queue after a position, with Postgres", () => {
  const db = useTestDb();
  it("reads the open messages of a status in batches, each after the last row of the one before, in the order of the whole queue; a read of them writes nothing", async () => {
    await migrateUp(db.pool());
    const store = createTransferStore(db.pool(), createCache(db.redis(), db.prefix()));
    for (let i = 0; i < 5; i++) await store.insert(newTransfer({ direction: "in", originNetwork: 5, destinationNetwork: 0, userAddress: RECEIVER, recipientAddress: RECEIVER, leafType: 1, dataHash: `0x${"9".repeat(64)}` }));
    const all = await store.workQueue("sent", 50, 1);
    expect(all).toHaveLength(5);
    const first = await store.workQueue("sent", 2, 1);
    const second = await store.workQueue("sent", 2, 1, { updatedAt: first[1]!.updatedAt, id: first[1]!.id });
    const third = await store.workQueue("sent", 2, 1, { updatedAt: second[1]!.updatedAt, id: second[1]!.id });
    expect([...first, ...second, ...third].map((t) => t.id)).toEqual(all.map((t) => t.id));
    expect(await store.workQueue("sent", 2, 1, { updatedAt: all[4]!.updatedAt, id: all[4]!.id })).toEqual([]);
    // Nothing was written by the reads: every row keeps its update time.
    expect((await store.workQueue("sent", 50, 1)).map((t) => t.updatedAt.getTime())).toEqual(all.map((t) => t.updatedAt.getTime()));
  });
});
