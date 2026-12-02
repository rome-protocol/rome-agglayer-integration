import { keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import type { TxReceipt } from "../src/routes/reader.js";
import { ApiError } from "../src/api/errors.js";
import { MAX_LEAVES, recordDeposit, type RecordDeps } from "../src/api/record.js";
import { testConfig } from "./net-env.js";
import { CHAINS, OTHER, OTHER_BRIDGE, RECEIVER, ROME, ROME_BRIDGE, SENDER, SEPOLIA, ETH_BRIDGE, TOKEN, bridgeLog, hash, makeService, memoryStore, receiptOf } from "./messages-helpers.js";

const DATA = "0xdeadbeef01" as const;
// A message from Sepolia into Rome, a send from Rome to the other chain, a token into Rome, and the pair (a token and a message of one transaction).
const msgIn = (count: number, over: Partial<Parameters<typeof bridgeLog>[1]> = {}) => bridgeLog(ETH_BRIDGE, { leafType: 1, origin: SEPOLIA, from: SENDER, destination: ROME, to: RECEIVER, amount: 0n, metadata: DATA, count, ...over });
const tokenIn = (count: number, over: Partial<Parameters<typeof bridgeLog>[1]> = {}) => bridgeLog(ETH_BRIDGE, { origin: SEPOLIA, from: TOKEN, destination: ROME, to: SENDER, amount: 500n, count, ...over });
const msgOut = (count: number) => bridgeLog(ROME_BRIDGE, { leafType: 1, origin: ROME, from: RECEIVER, destination: OTHER, to: SENDER, amount: 7n, metadata: DATA, count });

function setup(messages: boolean, puts: [number, TxReceipt][] = []) {
  const receipts = new Map<string, TxReceipt>(puts.map(([n, r]) => [`${n}:${r.transactionHash}`, r]));
  return makeService({ messages, receipts });
}
const refusal = async (p: Promise<unknown>): Promise<{ status: number; code: string; message: string }> => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(ApiError);
  const a = e as ApiError;
  return { status: a.status, code: a.code, message: a.message };
};

describe("AGGLAYER_MESSAGES: the switch", () => {
  it("is off unless the setting says exactly true", () => {
    expect(testConfig({}).switches.messages).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false"]) expect(testConfig({ AGGLAYER_MESSAGES: other }).switches.messages, other).toBe(false);
    expect(testConfig({ AGGLAYER_MESSAGES: "true" }).switches.messages).toBe(true);
  });
});

describe("AGGLAYER_MESSAGES off: a message deposit is refused as it always was, and nothing else changes", () => {
  it("refuses a message with today's words, and writes nothing", async () => {
    const tx = hash(1);
    const t = setup(false, [[SEPOLIA, receiptOf(tx, [msgIn(11)])]]);
    expect(await refusal(t.service.create({ networkId: SEPOLIA, txHash: tx }))).toEqual({ status: 400, code: "bad_tx", message: "Only token transfers are recorded." });
    expect(t.store.inserts).toEqual([]);
  });

  it("records the token of a token and a message of one transaction (the message is left out), and refuses an outbound message with today's words", async () => {
    const tx = hash(2);
    const out = hash(3);
    const t = setup(false, [[SEPOLIA, receiptOf(tx, [tokenIn(12), msgIn(13)])], [ROME, receiptOf(out, [msgOut(14)])]]);
    const res = await t.service.create({ networkId: SEPOLIA, txHash: tx });
    expect(res.created).toBe(true);
    expect(t.store.inserts).toHaveLength(1);
    expect(t.store.inserts[0]).not.toHaveProperty("leafType");
    expect(await refusal(t.service.create({ networkId: ROME, txHash: out }))).toEqual({ status: 400, code: "bad_tx", message: "Only token transfers are recorded." });
    expect(t.store.inserts).toHaveLength(1);
  });

  it("records a token exactly as before: the insert carries no message field, the row is a token, the answer has no message and no list of rows", async () => {
    const tx = hash(4);
    const t = setup(false, [[SEPOLIA, receiptOf(tx, [tokenIn(15)])]]);
    const res = await t.service.create({ networkId: SEPOLIA, txHash: tx });
    expect(res.created).toBe(true);
    expect(Object.keys(res).sort()).toEqual(["created", "transfer"]);
    expect(Object.keys(t.store.inserts[0] ?? {})).not.toEqual(expect.arrayContaining(["leafType"]));
    expect(t.store.inserts[0]).not.toHaveProperty("dataHash");
    expect(t.store.inserts[0]).not.toHaveProperty("claimAfter");
    expect(res.transfer).not.toHaveProperty("message");
    expect(res.transfer).toMatchObject({ direction: "in", amount: "500", recipient: SENDER, status: "sent" });
    expect(res.transfer.token).toBeDefined();
  });

  it("ignores ?tx= on a list: with no wallet it is today's 'Give wallet.'", async () => {
    const t = setup(false);
    expect(await refusal(t.service.list(undefined, undefined, undefined, hash(4)))).toMatchObject({ status: 400, code: "bad_wallet", message: "Give wallet." });
  });
});

describe("AGGLAYER_MESSAGES on: message deposits are recorded in both directions", () => {
  it("records an inbound message: no token, the value as the amount, the origin and the hash of the data, the receiver as the owner of the row", async () => {
    const tx = hash(20);
    const t = setup(true, [[SEPOLIA, receiptOf(tx, [msgIn(21, { amount: 100n })])]]);
    const res = await t.service.create({ networkId: SEPOLIA, txHash: tx });
    expect(res.created).toBe(true);
    expect(res.transfer).toMatchObject({
      direction: "in", source: { networkId: SEPOLIA, name: "Sepolia" }, destination: { networkId: ROME }, amount: "100", recipient: RECEIVER, status: "sent", toSolanaWallet: false,
      message: { origin: { networkId: SEPOLIA, address: SENDER }, dataHash: keccak256(DATA) },
    });
    expect(res.transfer.message).not.toHaveProperty("claimAfter");
    expect(res.transfer).not.toHaveProperty("token");
    expect(t.store.rows[0]).toMatchObject({ leafType: 1, userAddress: RECEIVER, claimAfter: null, dataHash: keccak256(DATA) });
    // a message alone answers its row in `transfers` too
    expect(res.transfers).toHaveLength(1);
  });

  it("records an outbound message from Rome to the account that sent it", async () => {
    const tx = hash(22);
    const t = setup(true, [[ROME, receiptOf(tx, [msgOut(23)], { from: SENDER })]]);
    const res = await t.service.create({ networkId: ROME, txHash: tx });
    expect(res.transfer).toMatchObject({ direction: "out", destination: { networkId: OTHER }, amount: "7", recipient: SENDER, message: { origin: { networkId: ROME, address: RECEIVER }, dataHash: keccak256(DATA) } });
    expect(t.store.rows[0]).toMatchObject({ leafType: 1, userAddress: SENDER, originNetwork: ROME });
  });

  it("records a token and a message of one transaction as two rows, the token first; the message names the token's deposit to claim first", async () => {
    const tx = hash(24);
    // the message's event comes first in the receipt: the order of the rows does not follow it
    const t = setup(true, [[SEPOLIA, receiptOf(tx, [msgIn(31), tokenIn(30)])]]);
    const res = await t.service.create({ networkId: SEPOLIA, txHash: tx });
    expect(res.created).toBe(true);
    expect(t.store.rows.map((r) => [r.leafType, r.depositCount, r.claimAfter])).toEqual([[0, 30, null], [1, 31, 30]]);
    expect(res.transfer.token).toBeDefined();
    expect(res.transfer).not.toHaveProperty("message");
    expect(res.transfers?.map((x) => [x.token === undefined ? "message" : "token", x.message?.claimAfter])).toEqual([["token", undefined], ["message", 30]]);
    expect(res.transfers?.[0]?.id).toBe(res.transfer.id);
  });

  it("answers the same rows again for the same transaction (created false) and writes no second row", async () => {
    const tx = hash(25);
    const t = setup(true, [[SEPOLIA, receiptOf(tx, [tokenIn(40), msgIn(41)])]]);
    const first = await t.service.create({ networkId: SEPOLIA, txHash: tx });
    const again = await t.service.create({ networkId: SEPOLIA, txHash: tx });
    expect([first.created, again.created]).toEqual([true, false]);
    expect(again.transfers?.map((x) => x.id)).toEqual(first.transfers?.map((x) => x.id));
    expect(t.store.rows).toHaveLength(2);
  });

  it("still records a plain token alone, as a token (the answer is as before)", async () => {
    const tx = hash(26);
    const t = setup(true, [[SEPOLIA, receiptOf(tx, [tokenIn(50)])]]);
    const res = await t.service.create({ networkId: SEPOLIA, txHash: tx });
    expect(Object.keys(res).sort()).toEqual(["created", "transfer"]);
    expect(t.store.rows[0]).toMatchObject({ leafType: 0, dataHash: null, claimAfter: null });
  });

  it("refuses two tokens, two messages, three events, a pair to two networks, an unknown leaf type, and a message to a network we do not carry", async () => {
    const cases: [string, TxReceipt][] = [
      ["two tokens", receiptOf(hash(60), [tokenIn(61), tokenIn(62)])],
      ["two messages", receiptOf(hash(63), [msgIn(64), msgIn(65)])],
      ["three events", receiptOf(hash(66), [tokenIn(67), msgIn(68), msgIn(69)])],
      ["two networks", receiptOf(hash(70), [tokenIn(71), msgIn(72, { destination: OTHER })])],
      ["unknown leaf", receiptOf(hash(73), [msgIn(74, { leafType: 2 })])],
      ["not Rome", receiptOf(hash(75), [msgIn(76, { destination: OTHER })])],
    ];
    const t = setup(true, cases.map(([, r]) => [SEPOLIA, r] as [number, TxReceipt]));
    for (const [name, r] of cases) expect(await refusal(t.service.create({ networkId: SEPOLIA, txHash: r.transactionHash })), name).toMatchObject({ status: 400, code: "bad_tx" });
    expect(t.store.rows).toEqual([]);
  });

  it("takes a message only while its direction's switch is on: it is no way round them, and no node is read", async () => {
    const tx = hash(80);
    const out = hash(82);
    const receipts = new Map([[`${SEPOLIA}:${tx}`, receiptOf(tx, [msgIn(81)])], [`${ROME}:${out}`, receiptOf(out, [msgOut(83)])]]);
    const noIn = makeService({ messages: true, receipts, switches: { inbound: false } });
    expect(await refusal(noIn.service.create({ networkId: SEPOLIA, txHash: tx }))).toMatchObject({ status: 403, code: "inbound_disabled" });
    const noOut = makeService({ messages: true, receipts, switches: { outbound: false } });
    expect(await refusal(noOut.service.create({ networkId: ROME, txHash: out }))).toMatchObject({ status: 403, code: "outbound_disabled" });
    expect(noIn.store.rows.length + noOut.store.rows.length).toBe(0);
  });

  it("looks a deposit transaction up by its hash (the token first), and a wallet's rows by address in both directions", async () => {
    const tx = hash(90);
    const out = hash(91);
    const t = setup(true, [[SEPOLIA, receiptOf(tx, [msgIn(92), tokenIn(93)])], [ROME, receiptOf(out, [msgOut(94)])]]);
    await t.service.create({ networkId: SEPOLIA, txHash: tx });
    await t.service.create({ networkId: ROME, txHash: out });
    const byTx = (await t.service.list(undefined, undefined, undefined, tx)).items;
    expect(byTx.map((x) => x.token === undefined ? "message" : "token")).toEqual(["token", "message"]);
    // by address: the receiver's contract for a deposit, the sender for a send out of Rome
    expect(((await t.service.list(RECEIVER, undefined)).items).map((x) => x.message?.dataHash)).toEqual([keccak256(DATA)]);
    expect(((await t.service.list(SENDER, undefined)).items).map((x) => x.direction).sort()).toEqual(["in", "out"]);
    expect(await refusal(t.service.list(SENDER, undefined, undefined, tx))).toMatchObject({ status: 400, code: "bad_request" });
    expect(await refusal(t.service.list(undefined, undefined, undefined, "0x12"))).toMatchObject({ status: 400, code: "bad_request" });
  });
});

// The messages API and the worker's recorder take a transaction of up to MAX_LEAVES leaves in any mix; POST /v1/transfers keeps its shapes (above).
describe("AGGLAYER_MESSAGES on: a transaction of many leaves (recordDeposit)", () => {
  function recorder(messages: boolean, receipts: [number, TxReceipt][], claimDetails = false) {
    const store = memoryStore();
    const byKey = new Map(receipts.map(([n, r]) => [`${n}:${r.transactionHash}`, r]));
    const deps: RecordDeps = {
      store, receipts: { receipt: async (n: number, tx: string) => byKey.get(`${n}:${tx}`) ?? null },
      bridgeAddress: async (n: number) => ({ [ROME]: ROME_BRIDGE, [OTHER]: OTHER_BRIDGE, [SEPOLIA]: ETH_BRIDGE })[n] as `0x${string}` ?? null,
      chains: { get: async (n: number) => ({ chain: CHAINS.find((c) => c.networkId === n) ?? null, stale: false }) }, romeNetworkId: ROME, switches: { messages, ...(claimDetails && { claimDetails }) },
    };
    return { store, deps };
  }
  const out = (leafType: number, count: number, destination = OTHER, over: Partial<Parameters<typeof bridgeLog>[1]> = {}) =>
    bridgeLog(ROME_BRIDGE, { leafType, origin: ROME, from: leafType === 1 ? RECEIVER : TOKEN, destination, to: SENDER, amount: leafType === 1 ? 3n : 500n, metadata: leafType === 1 ? DATA : "0x", count, ...over });
  const shape = (store: ReturnType<typeof memoryStore>) => store.rows.map((r) => [r.leafType, r.depositCount, r.claimAfter]);

  it("records three or more leaves of one transaction in deposit order, each message naming the nearest token before it that goes to the same network", async () => {
    const tx = hash(100);
    // the receipt lists the leaves out of order: the rows follow the deposit count
    const logs = [out(1, 14), out(0, 11), out(1, 12), out(1, 13), out(0, 15), out(1, 16)];
    const r = recorder(true, [[ROME, receiptOf(tx, logs, { from: SENDER })]]);
    const rows = await recordDeposit(r.deps, { networkId: ROME, txHash: tx });
    expect(rows.map((x) => x.created)).toEqual([true, true, true, true, true, true]);
    expect(shape(r.store)).toEqual([[0, 11, null], [1, 12, 11], [1, 13, 11], [1, 14, 11], [0, 15, null], [1, 16, 15]]);
    expect(r.store.rows.every((x) => x.sourceTxHash === tx && x.userAddress === SENDER)).toBe(true);
    // again: the same rows, nothing new
    expect((await recordDeposit(r.deps, { networkId: ROME, txHash: tx })).map((x) => x.created)).toEqual([false, false, false, false, false, false]);
    expect(r.store.rows).toHaveLength(6);
  });

  it("pairs a message only with a token to the same network: a token to another network is not waited for", async () => {
    const tx = hash(101);
    const r = recorder(true, [[ROME, receiptOf(tx, [out(0, 20, OTHER), out(1, 21, SEPOLIA), out(1, 22, OTHER), out(0, 23, SEPOLIA), out(1, 24, SEPOLIA)], { from: SENDER })]]);
    await recordDeposit(r.deps, { networkId: ROME, txHash: tx });
    expect(shape(r.store)).toEqual([[0, 20, null], [1, 21, null], [1, 22, 20], [0, 23, null], [1, 24, 23]]);
  });

  it("takes two messages, two tokens and a message alone, which POST /v1/transfers refuses; a message before any token waits for none", async () => {
    const tx = hash(102);
    const r = recorder(true, [[ROME, receiptOf(tx, [out(1, 30), out(1, 31), out(0, 32), out(0, 33)], { from: SENDER })]]);
    await recordDeposit(r.deps, { networkId: ROME, txHash: tx });
    expect(shape(r.store)).toEqual([[1, 30, null], [1, 31, null], [0, 32, null], [0, 33, null]]);
  });

  it("takes MAX_LEAVES leaves and refuses one more, writing nothing", async () => {
    const full = hash(103);
    const over = hash(104);
    const leaves = (first: number, n: number) => Array.from({ length: n }, (_, i) => out(i % 2, first + i));
    const r = recorder(true, [[ROME, receiptOf(full, leaves(100, MAX_LEAVES), { from: SENDER })], [ROME, receiptOf(over, leaves(200, MAX_LEAVES + 1), { from: SENDER })]]);
    expect(MAX_LEAVES).toBe(16);
    expect(await recordDeposit(r.deps, { networkId: ROME, txHash: full })).toHaveLength(16);
    const e = await recordDeposit(r.deps, { networkId: ROME, txHash: over }).then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 400, code: "bad_tx" });
    expect(r.store.rows).toHaveLength(16);
  });

  it("still refuses an unknown leaf type, a leaf to a network we do not carry, and an inbound leaf that is not to Rome", async () => {
    const unknown = hash(105);
    const nowhere = hash(106);
    const notRome = hash(107);
    const r = recorder(true, [
      [ROME, receiptOf(unknown, [out(0, 40), out(2, 41)], { from: SENDER })],
      [ROME, receiptOf(nowhere, [out(0, 42), out(1, 43, 99)], { from: SENDER })],
      [SEPOLIA, receiptOf(notRome, [msgIn(44), msgIn(45, { destination: OTHER })])],
    ]);
    for (const [n, tx] of [[ROME, unknown], [ROME, nowhere], [SEPOLIA, notRome]] as const) expect(await recordDeposit(r.deps, { networkId: n, txHash: tx, posted: true }).then(() => null, (x: unknown) => x), tx).toMatchObject({ status: 400, code: "bad_tx" });
    expect(r.store.rows).toEqual([]);
  });

  it("records an inbound transaction of several messages and tokens to Rome", async () => {
    const tx = hash(108);
    const r = recorder(true, [[SEPOLIA, receiptOf(tx, [tokenIn(50), msgIn(51), msgIn(52), tokenIn(53), msgIn(54)])]]);
    await recordDeposit(r.deps, { networkId: SEPOLIA, txHash: tx });
    expect(shape(r.store)).toEqual([[0, 50, null], [1, 51, 50], [1, 52, 50], [0, 53, null], [1, 54, 53]]);
    expect(r.store.rows.map((x) => x.userAddress)).toEqual([SENDER, RECEIVER, RECEIVER, SENDER, RECEIVER]);
  });

  it("the worker's recorder records an inbound token to Rome and skips a message to another network; a posted deposit is refused whole; nothing to Rome is refused", async () => {
    const tx = hash(110);
    const lone = hash(111);
    const r = recorder(true, [[SEPOLIA, receiptOf(tx, [tokenIn(70), msgIn(71, { destination: OTHER })])], [SEPOLIA, receiptOf(lone, [msgIn(72, { destination: OTHER })])]]);
    const posted = await recordDeposit(r.deps, { networkId: SEPOLIA, txHash: tx, posted: true }).then(() => null, (x: unknown) => x);
    expect(posted).toMatchObject({ status: 400, code: "bad_tx", message: "That deposit is not to a network we carry transfers to." });
    expect(r.store.rows).toEqual([]);
    const rows = await recordDeposit(r.deps, { networkId: SEPOLIA, txHash: tx });
    expect(rows.map((x) => x.created)).toEqual([true]);
    expect(shape(r.store)).toEqual([[0, 70, null]]);
    expect(r.store.rows[0]?.destinationNetwork).toBe(ROME);
    expect(await recordDeposit(r.deps, { networkId: SEPOLIA, txHash: lone }).then(() => null, (x: unknown) => x)).toMatchObject({ status: 400, code: "bad_tx" });
    expect(r.store.rows).toHaveLength(1);
  });

  it("the worker's recorder records an inbound token to Rome when a leaf to a network that is not listed rides along; posted, the transaction is refused whole and nothing is written", async () => {
    const tx = hash(115);
    const r = recorder(true, [[SEPOLIA, receiptOf(tx, [tokenIn(90), msgIn(91, { destination: 99 })])]]);
    const posted = await recordDeposit(r.deps, { networkId: SEPOLIA, txHash: tx, posted: true }).then(() => null, (x: unknown) => x);
    expect(posted).toMatchObject({ status: 400, code: "bad_tx", message: "That deposit is not to a network we carry transfers to." });
    expect(r.store.rows).toEqual([]);
    const rows = await recordDeposit(r.deps, { networkId: SEPOLIA, txHash: tx });
    expect(rows.map((x) => x.created)).toEqual([true]);
    expect(shape(r.store)).toEqual([[0, 90, null]]);
    expect(r.store.rows[0]?.destinationNetwork).toBe(ROME);
  });

  it("an outbound transaction with a leaf to a network that is not listed is refused whole, and the switch-off token path is untouched", async () => {
    const tx = hash(112);
    const on = recorder(true, [[ROME, receiptOf(tx, [out(0, 80), out(1, 81, 99)], { from: SENDER })]]);
    expect(await recordDeposit(on.deps, { networkId: ROME, txHash: tx }).then(() => null, (x: unknown) => x)).toMatchObject({ status: 400, code: "bad_tx" });
    expect(on.store.rows).toEqual([]);
    const off = recorder(false, [[SEPOLIA, receiptOf(hash(114), [tokenIn(84), msgIn(85, { destination: OTHER })])]]);
    expect((await recordDeposit(off.deps, { networkId: SEPOLIA, txHash: hash(114) })).map((x) => x.created)).toEqual([true]);
    expect(shape(off.store)).toEqual([[0, 84, null]]);
  });

  // The outbound mirror rule for the outbound direction (AGGLAYER_MESSAGES and AGGLAYER_CLAIM_DETAILS on).
  it("8.6: the worker's recorder records a token to Ethereum and skips a message to a network that is not listed; the same transaction posted is refused whole and writes nothing", async () => {
    const tx = hash(120);
    const r = recorder(true, [[ROME, receiptOf(tx, [out(0, 90, SEPOLIA), out(1, 91, 99)], { from: SENDER })]], true);
    const posted = await recordDeposit(r.deps, { networkId: ROME, txHash: tx, posted: true }).then(() => null, (x: unknown) => x);
    expect(posted).toMatchObject({ status: 400, code: "bad_tx", message: "That deposit is not to a network we carry transfers to." });
    expect(r.store.rows).toEqual([]);
    const rows = await recordDeposit(r.deps, { networkId: ROME, txHash: tx });
    expect(rows.map((x) => x.created)).toEqual([true]);
    expect(shape(r.store)).toEqual([[0, 90, null]]);
    expect(r.store.rows[0]).toMatchObject({ destinationNetwork: SEPOLIA, userAddress: SENDER });
  });

  it("8.6: a message to a carried network with a token to an uncarried one records the message only (the chain holds the token; its row is the one thing missing)", async () => {
    const tx = hash(121);
    const r = recorder(true, [[ROME, receiptOf(tx, [out(0, 92, 99), out(1, 93, OTHER)], { from: SENDER })]], true);
    const rows = await recordDeposit(r.deps, { networkId: ROME, txHash: tx });
    expect(rows.map((x) => x.created)).toEqual([true]);
    expect(shape(r.store)).toEqual([[1, 93, null]]);
    expect(r.store.rows[0]?.destinationNetwork).toBe(OTHER);
  });

  it("8.6: every leaf to an uncarried network is refused, and a leaf to the origin network is refused whole", async () => {
    const none = hash(122);
    const origin = hash(123);
    const r = recorder(true, [
      [ROME, receiptOf(none, [out(0, 94, 99), out(1, 95, 98)], { from: SENDER })],
      [ROME, receiptOf(origin, [out(0, 96, SEPOLIA), out(1, 97, ROME)], { from: SENDER })],
    ], true);
    for (const tx of [none, origin]) expect(await recordDeposit(r.deps, { networkId: ROME, txHash: tx }).then(() => null, (x: unknown) => x), tx).toMatchObject({ status: 400, code: "bad_tx" });
    expect(r.store.rows).toEqual([]);
  });

  it("8.6: with claimDetails off (or messages off) the same worker-path transaction is refused whole, as today", async () => {
    const tx = hash(124);
    const logs = [out(0, 98, SEPOLIA), out(1, 99, 99)];
    const off = recorder(true, [[ROME, receiptOf(tx, logs, { from: SENDER })]], false);
    expect(await recordDeposit(off.deps, { networkId: ROME, txHash: tx }).then(() => null, (x: unknown) => x)).toMatchObject({ status: 400, code: "bad_tx", message: "That deposit is not to a network we carry transfers to." });
    expect(off.store.rows).toEqual([]);
  });

  it("with the switch off, or with `legacy`, the shapes are the ones of today", async () => {
    const tx = hash(109);
    const logs = [out(0, 60), out(1, 61), out(1, 62)];
    const off = recorder(false, [[ROME, receiptOf(tx, logs, { from: SENDER })]]);
    expect(await recordDeposit(off.deps, { networkId: ROME, txHash: tx }).then(() => null, (x: unknown) => x)).toMatchObject({ status: 400, message: "That transaction is not one deposit into Rome's bridge." });
    const on = recorder(true, [[ROME, receiptOf(tx, logs, { from: SENDER })]]);
    expect(await recordDeposit(on.deps, { networkId: ROME, txHash: tx, legacy: true }).then(() => null, (x: unknown) => x)).toMatchObject({ status: 400, message: "That transaction is not one deposit, or one token and one message, into Rome's bridge." });
    expect(off.store.rows.length + on.store.rows.length).toBe(0);
  });
});
