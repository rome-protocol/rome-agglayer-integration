import { keccak256 } from "viem";
import { describe, expect, it } from "vitest";
import type { TxReceipt } from "../src/routes/reader.js";
import { createCache } from "../src/db/cache.js";
import { migrateUp } from "../src/db/migrate.js";
import { createTransferStore } from "../src/transfers/store.js";
import { OTHER_BRIDGE, REGISTRY_CHAIN, ROME_BRIDGE, fakeRegistry, makeApi } from "./api-helpers.js";
import { haveServices, newTransfer, useTestDb } from "./helpers.js";
import { bridgeLog, hash, receiptOf } from "./messages-helpers.js";
import { EVM_WALLET, RECIPIENT } from "./routes-helpers.js";

// AggLayer messages over HTTP with the real store (AGGLAYER_MESSAGES): a message and a token of one transaction, both directions, the lookups, and the switch off.
const DATA = "0xdeadbeef02" as const;
const SENDER = "0x00000000000000000000000000000000000000c9";
const ROME = 7;
const OTHER = 9;
const TOKEN = "0x00000000000000000000000000000000000000e9";

describe.skipIf(!haveServices)("message deposits over the API", () => {
  const db = useTestDb();
  let n = 20_000 + Math.floor(Math.random() * 100_000);
  const setup = async (messages: boolean) => {
    await migrateUp(db.pool());
    const store = createTransferStore(db.pool(), createCache(db.redis(), db.prefix()));
    const byKey = new Map<string, TxReceipt>();
    const receipts = { receipt: async (networkId: number, txHash: string) => byKey.get(`${networkId}:${txHash}`) ?? null };
    const api = makeApi({ store, receipts, registry: fakeRegistry({ chain: { ...REGISTRY_CHAIN, explorerUrl: "https://explorer.rome.example/" } }), warmRoutes: true, ...(messages && { env: { AGGLAYER_MESSAGES: "true" } }) });
    return { ...api, store, put: (networkId: number, r: TxReceipt) => byKey.set(`${networkId}:${r.transactionHash}`, r) };
  };
  const msgIn = (count: number) => bridgeLog(OTHER_BRIDGE, { leafType: 1, origin: OTHER, from: SENDER, destination: ROME, to: RECIPIENT, amount: 0n, metadata: DATA, count });
  const tokenIn = (count: number) => bridgeLog(OTHER_BRIDGE, { origin: OTHER, from: TOKEN, destination: ROME, to: RECIPIENT, amount: 5n, count });
  const msgOut = (count: number) => bridgeLog(ROME_BRIDGE, { leafType: 1, origin: ROME, from: SENDER, destination: OTHER, to: RECIPIENT, amount: 3n, metadata: DATA, count });

  it("records a token and a message of one deposit transaction (201), then looks the rows up by transaction, token first", async () => {
    const t = await setup(true);
    const tx = hash(++n);
    const [tokenCount, messageCount] = [++n, ++n];
    t.put(OTHER, receiptOf(tx, [msgIn(messageCount), tokenIn(tokenCount)], { from: EVM_WALLET }));
    const res = await t.post("/v1/transfers", { networkId: OTHER, txHash: tx });
    expect(res.status).toBe(201);
    expect(res.body.transfers).toHaveLength(2);
    expect(res.body.transfer.id).toBe(res.body.transfers[0].id);
    expect(res.body.transfers[1]).not.toHaveProperty("token");
    expect(res.body.transfers[0].token).toBeDefined();
    expect(res.body.transfers[1]).toMatchObject({ amount: "0", recipient: RECIPIENT, status: "sent", message: { dataHash: keccak256(DATA), claimAfter: tokenCount, origin: { networkId: OTHER, address: SENDER } } });
    const again = await t.post("/v1/transfers", { networkId: OTHER, txHash: tx });
    expect([again.status, again.body.transfers.map((x: { id: string }) => x.id)]).toEqual([200, res.body.transfers.map((x: { id: string }) => x.id)]);
    const byTx = await t.get(`/v1/transfers?tx=${tx}`);
    expect(byTx.status).toBe(200);
    expect(byTx.body.transfers.map((x: { id: string }) => x.id)).toEqual(res.body.transfers.map((x: { id: string }) => x.id));
    expect((await t.get(`/v1/transfers/${res.body.transfers[1].id}`)).body.transfer.message.claimAfter).toBe(tokenCount);
    // by address: the receiver's history lists both rows
    expect((await t.get(`/v1/transfers?wallet=${RECIPIENT}`)).body.transfers.length).toBeGreaterThanOrEqual(2);
  });

  it("records a message sent out of Rome under the account that sent it", async () => {
    const t = await setup(true);
    const tx = hash(++n);
    t.put(ROME, receiptOf(tx, [msgOut(++n)], { from: EVM_WALLET }));
    const res = await t.post("/v1/transfers", { networkId: ROME, txHash: tx });
    expect(res.status).toBe(201);
    expect(res.body.transfer).not.toHaveProperty("token");
    expect(res.body.transfer).toMatchObject({ direction: "out", amount: "3", message: { origin: { networkId: ROME, address: SENDER } } });
    expect((await t.store.get(res.body.transfer.id))).toMatchObject({ leafType: 1, userAddress: EVM_WALLET.toLowerCase() });
  });

  it("with the switch off: a message is refused as before, ?tx= is not read, and a message row's claim is 403", async () => {
    const t = await setup(false);
    const tx = hash(++n);
    t.put(OTHER, receiptOf(tx, [msgIn(++n)]));
    const res = await t.post("/v1/transfers", { networkId: OTHER, txHash: tx });
    expect([res.status, res.body.error, res.body.message]).toEqual([400, "bad_tx", "Only token transfers are recorded."]);
    expect((await t.get(`/v1/transfers?tx=${tx}`)).body.error).toBe("bad_wallet");
    // a row written while the switch was on stays readable, and its claim is refused
    const { transfer } = await t.store.insert(newTransfer({ direction: "in", originNetwork: OTHER, destinationNetwork: ROME, depositCount: ++n, userAddress: RECIPIENT, recipientAddress: RECIPIENT, amount: "0", sourceTxHash: hash(++n), leafType: 1, dataHash: keccak256(DATA) }));
    expect((await t.get(`/v1/transfers/${transfer.id}`)).body.transfer.message).toBeDefined();
    const claim = await t.get(`/v1/transfers/${transfer.id}/claim`);
    expect([claim.status, claim.body.error]).toEqual([403, "messages_disabled"]);
  });
});
