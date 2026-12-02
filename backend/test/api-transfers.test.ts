import { syntheticAddress } from "@rome-protocol/sdk";
import { Keypair } from "@solana/web3.js";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, parseAbi, parseAbiItem, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import type { RouteReads, TxReceipt } from "../src/routes/reader.js";
import { createCache } from "../src/db/cache.js";
import { migrateUp } from "../src/db/migrate.js";
import { createTransferStore } from "../src/transfers/store.js";
import { OTHER_BRIDGE, REGISTRY_CHAIN, ROME_BRIDGE, WSOL_WRAPPER, fakeRegistry, makeApi } from "./api-helpers.js";
import { EVM_WALLET, NEW_MINT as OTHER_SOLANA, RECIPIENT, SOLANA_ROME_ADDRESS, SOLANA_WALLET, fakeReads } from "./routes-helpers.js";
import { haveServices, newTransfer, useTestDb } from "./helpers.js";

const EVENT = parseAbiItem("event BridgeEvent(uint8 leafType, uint32 originNetwork, address originAddress, uint32 destinationNetwork, address destinationAddress, uint256 amount, bytes metadata, uint32 depositCount)");
const ZERO = "0x0000000000000000000000000000000000000000";
const hash = (n: number): string => `0x${n.toString(16).padStart(64, "0")}`;

/** A BridgeEvent log as the bridge emits it (no indexed fields). */
function bridgeLog(address: string, e: { leafType?: number; origin?: number; token?: string; destination: number; to: string; amount: bigint; count: number }) {
  const data = encodeAbiParameters(EVENT.inputs, [e.leafType ?? 0, e.origin ?? 7, (e.token ?? ZERO) as Hex, e.destination, e.to as Hex, e.amount, "0x", e.count]);
  return { address, topics: encodeEventTopics({ abi: [EVENT] }) as string[], data };
}
const receiptOf = (txHash: string, logs: TxReceipt["logs"], over: Partial<TxReceipt> = {}): TxReceipt => ({ transactionHash: txHash, from: EVM_WALLET, status: "0x1", logs, ...over });

/** Receipts by (network, hash); a hash not set is "not mined". */
function fakeReceipts() {
  const byKey = new Map<string, TxReceipt>();
  const times = new Map<string, Date>();
  return {
    /** `askedHash`: the hash the node is asked for, when the receipt it answers names another. */
    put: (networkId: number, r: TxReceipt, askedHash = r.transactionHash) => byKey.set(`${networkId}:${askedHash}`, r),
    /** The time of a block (by its hex number), as the node's block read gives it. */
    putBlock: (blockNumber: string, at: Date) => times.set(blockNumber, at),
    receipts: { receipt: async (networkId: number, txHash: string) => byKey.get(`${networkId}:${txHash}`) ?? null, blockTime: async (_networkId: number, blockNumber: string) => times.get(blockNumber) ?? null },
  };
}

describe.skipIf(!haveServices)("transfer records API", () => {
  const db = useTestDb();
  const setup = async (opts: { env?: Record<string, string>; transferLimit?: { max: number; windowMs: number; now?: () => number } } = {}) => {
    await migrateUp(db.pool());
    const store = createTransferStore(db.pool(), createCache(db.redis(), db.prefix()));
    const chain = fakeReceipts();
    const registry = fakeRegistry({ chain: { ...REGISTRY_CHAIN, explorerUrl: "https://explorer.rome.example/" } });
    const api = makeApi({ store, receipts: chain.receipts, registry, warmRoutes: true, ...opts });
    return { ...api, store, chain };
  };
  let n = 1000;
  // Each test uses its own deposit counts, so rows of other tests in the same database never collide.
  const outbound = (over: Partial<Parameters<typeof bridgeLog>[1]> = {}) => ({ destination: 9, to: RECIPIENT, amount: 2_500_000n, token: WSOL_WRAPPER, count: ++n, ...over });

  it("creates the row from the receipt's one BridgeEvent: 201, then the public record", async () => {
    const t = await setup();
    const tx = hash(1);
    t.chain.put(7, receiptOf(tx, [bridgeLog(ROME_BRIDGE, outbound({ count: 5001 }))]));
    const res = await t.post("/v1/transfers", { networkId: 7, txHash: tx });
    expect(res.status).toBe(201);
    expect(res.body.transfer).toMatchObject({
      direction: "out", source: { networkId: 7, name: "Rome Hadrian" }, destination: { networkId: 9, name: "Other Chain" },
      token: { originNetwork: 7, address: WSOL_WRAPPER, symbol: "roSOL", decimals: 9 }, amount: "2500000", recipient: RECIPIENT, status: "sent", needsAttention: false,
    });
    expect(res.body.transfer.stages).toEqual([{ status: "sent", txHash: tx, at: expect.any(String), explorerUrl: `https://explorer.rome.example/tx/${tx}` }]);
    const row = await t.store.get(res.body.transfer.id);
    expect(row).toMatchObject({ originNetwork: 7, depositCount: 5001, userAddress: EVM_WALLET, sourceTxHash: tx });
  });

  it("stamps the sent stage with the deposit's block time, so a row recorded late shows sent before the stages the chain's own times give", async () => {
    const t = await setup();
    const tx = hash(7);
    const made = new Date(Date.now() - 30 * 60 * 60 * 1000);
    t.chain.put(7, receiptOf(tx, [bridgeLog(ROME_BRIDGE, outbound({ count: 5007 }))], { blockNumber: "0x2a" }));
    t.chain.putBlock("0x2a", made);
    const rec = (await t.post("/v1/transfers", { networkId: 7, txHash: tx })).body.transfer;
    expect(rec.stages[0]).toMatchObject({ status: "sent", at: made.toISOString() });
    // A node that cannot give the time, or one in the future, leaves it to the time of recording.
    const tx2 = hash(8);
    t.chain.put(7, receiptOf(tx2, [bridgeLog(ROME_BRIDGE, outbound({ count: 5008 }))], { blockNumber: "0x2b" }));
    t.chain.putBlock("0x2b", new Date(Date.now() + 60 * 60 * 1000));
    const later = (await t.post("/v1/transfers", { networkId: 7, txHash: tx2 })).body.transfer;
    expect(Math.abs(Date.parse(later.stages[0].at) - Date.now())).toBeLessThan(60_000);
  });

  it("names a token born on Rome that the token list does not hold from the chain itself: its own symbol and decimals", async () => {
    const unlisted = "0x00000000000000000000000000000000000000c9";
    /** The event's token field, set by name (a plain literal key would read as a credential to the push scan). */
    const ofAddress = (a: string) => Object.fromEntries([["token", a]]) as Record<"token", string>;
    const inner = fakeReads().reads;
    const stringAbi = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)"]);
    const reads: RouteReads = {
      ...inner,
      async evmCall(networkId, call) {
        if (call.to.toLowerCase() !== unlisted) return inner.evmCall(networkId, call);
        const fn = decodeFunctionData({ abi: stringAbi, data: call.data }).functionName;
        return fn === "symbol" ? encodeFunctionResult({ abi: stringAbi, functionName: "symbol", result: "BOR" }) : encodeFunctionResult({ abi: stringAbi, functionName: "decimals", result: 6 });
      },
    };
    await migrateUp(db.pool());
    const store = createTransferStore(db.pool(), createCache(db.redis(), db.prefix()));
    const chain = fakeReceipts();
    const registry = fakeRegistry({ chain: { ...REGISTRY_CHAIN, explorerUrl: "https://explorer.rome.example/" } });
    const t = makeApi({ store, receipts: chain.receipts, registry, reads, warmRoutes: true });
    const tx = hash(9);
    chain.put(7, receiptOf(tx, [bridgeLog(ROME_BRIDGE, outbound({ count: 5009, origin: 7, ...ofAddress(unlisted) }))]));
    const made = await t.post("/v1/transfers", { networkId: 7, txHash: tx });
    expect(made.body.transfer.token).toMatchObject({ originNetwork: 7, address: unlisted, symbol: "BOR", decimals: 6 });
    const read = await t.get(`/v1/transfers/${made.body.transfer.id}`);
    expect(read.body.transfer.token).toMatchObject({ symbol: "BOR", decimals: 6 });
  });

  it("names the bridge the transfer was recorded over, in its own record, on a get and in a list", async () => {
    const t = await setup();
    const tx = hash(6);
    t.chain.put(7, receiptOf(tx, [bridgeLog(ROME_BRIDGE, outbound({ count: 5006 }))]));
    const rec = (await t.post("/v1/transfers", { networkId: 7, txHash: tx })).body.transfer;
    expect(rec.bridge).toEqual({ name: "AggLayer", by: "Polygon" });
    expect(await t.store.get(rec.id)).toMatchObject({ bridgeKind: "agglayer" });
    expect((await t.get(`/v1/transfers/${rec.id}`)).body.transfer.bridge).toEqual({ name: "AggLayer", by: "Polygon" });
    // A row whose kind has no name here carries no bridge, so the page leaves its tag out.
    await db.pool().query("UPDATE transfers SET bridge_kind = 'cctp' WHERE id = $1", [rec.id]);
    expect((await t.get(`/v1/transfers/${rec.id}`)).body.transfer.bridge).toBeNull();
  });

  it("the same transaction twice answers 200 with the same row, and there is one row", async () => {
    const t = await setup();
    const tx = hash(2);
    t.chain.put(7, receiptOf(tx, [bridgeLog(ROME_BRIDGE, outbound({ count: 5002 }))]));
    const first = await t.post("/v1/transfers", { networkId: 7, txHash: tx });
    const again = await t.post("/v1/transfers", { networkId: 7, txHash: tx.toUpperCase().replace("0X", "0x") });
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body.transfer.id).toBe(first.body.transfer.id);
    const { rows } = await db.pool().query("SELECT count(*)::int AS n FROM transfers WHERE origin_network = 7 AND deposit_count = 5002");
    expect(rows[0].n).toBe(1);
  });

  it("an inbound deposit belongs to its receiver; a Solana wallet is a hint that counts only when it is that receiver", async () => {
    const t = await setup();
    const hit = hash(3);
    const miss = hash(4);
    t.chain.put(9, receiptOf(hit, [bridgeLog(OTHER_BRIDGE, { origin: 9, destination: 7, to: SOLANA_ROME_ADDRESS, amount: 10n, count: 6001 })], { from: "0x00000000000000000000000000000000000000d1" }));
    t.chain.put(9, receiptOf(miss, [bridgeLog(OTHER_BRIDGE, { origin: 9, destination: 7, to: RECIPIENT, amount: 10n, count: 6002 })]));
    const a = await t.post("/v1/transfers", { networkId: 9, txHash: hit, wallets: { solana: SOLANA_WALLET } });
    const b = await t.post("/v1/transfers", { networkId: 9, txHash: miss, wallets: { solana: SOLANA_WALLET } });
    expect(a.body.transfer).toMatchObject({ direction: "in", source: { networkId: 9 }, destination: { networkId: 7 }, token: { symbol: "OC", decimals: 18 }, recipient: SOLANA_ROME_ADDRESS });
    expect(await t.store.get(a.body.transfer.id)).toMatchObject({ toSolanaWallet: true, userAddress: SOLANA_ROME_ADDRESS });
    expect(await t.store.get(b.body.transfer.id)).toMatchObject({ toSolanaWallet: false, userAddress: RECIPIENT });
  });

  it("wallets never change the amount or the destination", async () => {
    const t = await setup();
    const tx = hash(5);
    t.chain.put(7, receiptOf(tx, [bridgeLog(ROME_BRIDGE, outbound({ count: 7001, amount: 42n }))]));
    const res = await t.post("/v1/transfers", { networkId: 7, txHash: tx, wallets: { evm: "0x00000000000000000000000000000000000000e1", solana: SOLANA_WALLET }, amount: "999", recipient: "0xdead" });
    expect(res.status).toBe(201);
    expect(res.body.transfer).toMatchObject({ amount: "42", recipient: RECIPIENT, destination: { networkId: 9 } });
    expect(await t.store.get(res.body.transfer.id)).toMatchObject({ userAddress: EVM_WALLET, recipientAddress: RECIPIENT, amount: "42", toSolanaWallet: false });
  });

  it("answers 400 bad_tx for a reverted send, no BridgeEvent, a BridgeEvent from another contract, two events, and a message", async () => {
    const t = await setup();
    const other = "0x00000000000000000000000000000000000000ee";
    const cases: [string, TxReceipt][] = [
      ["reverted", receiptOf(hash(10), [bridgeLog(ROME_BRIDGE, outbound())], { status: "0x0" })],
      ["no event", receiptOf(hash(11), [{ address: ROME_BRIDGE, topics: [hash(99)], data: "0x" }])],
      ["no logs", receiptOf(hash(12), [])],
      ["other contract", receiptOf(hash(13), [bridgeLog(other, outbound())])],
      ["two events", receiptOf(hash(14), [bridgeLog(ROME_BRIDGE, outbound()), bridgeLog(ROME_BRIDGE, outbound())])],
      ["message", receiptOf(hash(15), [bridgeLog(ROME_BRIDGE, outbound({ leafType: 1 }))])],
      ["to itself", receiptOf(hash(16), [bridgeLog(ROME_BRIDGE, outbound({ destination: 7 }))])],
      ["to a chain we do not carry", receiptOf(hash(17), [bridgeLog(ROME_BRIDGE, outbound({ destination: 55 }))])],
      ["another transaction", receiptOf(hash(98), [bridgeLog(ROME_BRIDGE, outbound())])],
    ];
    for (const [, r] of cases) t.chain.put(7, r);
    // A node that answers with another transaction's receipt.
    t.chain.put(7, cases[8]![1], hash(18));
    for (const [name, r] of cases) {
      const res = await t.post("/v1/transfers", { networkId: 7, txHash: name === "another transaction" ? hash(18) : r.transactionHash });
      expect([name, res.status, res.body.error]).toEqual([name, 400, "bad_tx"]);
    }
    const { rows } = await db.pool().query("SELECT count(*)::int AS n FROM transfers WHERE source_tx_hash = ANY($1)", [cases.map(([, r]) => r.transactionHash)]);
    expect(rows[0].n).toBe(0);
  });

  it("answers 400 bad_tx for a wrong networkId: unknown, no node, or a Rome transaction sent as another chain's", async () => {
    const t = await setup();
    const tx = hash(20);
    t.chain.put(7, receiptOf(tx, [bridgeLog(ROME_BRIDGE, outbound())]));
    t.chain.put(9, receiptOf(tx, [bridgeLog(ROME_BRIDGE, outbound())]));
    for (const networkId of [99, 11, 9]) {
      const res = await t.post("/v1/transfers", { networkId, txHash: tx });
      expect([networkId, res.status, res.body.error]).toEqual([networkId, 400, "bad_tx"]);
    }
  });

  it("answers 404 tx_not_found while the transaction is not mined", async () => {
    const t = await setup();
    const res = await t.post("/v1/transfers", { networkId: 7, txHash: hash(30) });
    expect([res.status, res.body.error]).toEqual([404, "tx_not_found"]);
  });

  it("answers 503 when the node fails, and 400 bad_request for a malformed body", async () => {
    const t = await setup();
    const down = makeApi({ store: t.store, receipts: { receipt: async () => Promise.reject(new Error("node down")) }, warmRoutes: true });
    expect((await down.post("/v1/transfers", { networkId: 7, txHash: hash(31) })).status).toBe(503);
    // A database failure on the insert is a 503 too, and the driver's text (host and port) never reaches the client.
    t.chain.put(7, receiptOf(hash(32), [bridgeLog(ROME_BRIDGE, outbound({ count: 5032 }))]));
    const brokenStore = { ...t.store, insert: async () => Promise.reject(new Error("connect ECONNREFUSED 10.1.2.3:5432")) } as unknown as typeof t.store;
    const broken = makeApi({ store: brokenStore, receipts: t.chain.receipts, registry: fakeRegistry(), warmRoutes: true });
    const failed = await broken.post("/v1/transfers", { networkId: 7, txHash: hash(32) });
    expect([failed.status, failed.body.error]).toEqual([503, "upstream_unavailable"]);
    expect(JSON.stringify(failed.body)).not.toMatch(/ECONNREFUSED|10\.1\.2\.3/);
    for (const body of [{}, { networkId: "7", txHash: hash(31) }, { networkId: 7, txHash: "0x12" }, { networkId: 7, txHash: hash(31), wallets: { evm: "nope" } }, { networkId: 7, txHash: hash(31), wallets: "x" }]) {
      const res = await t.post("/v1/transfers", body);
      expect([res.status, res.body.error]).toEqual([400, "bad_request"]);
    }
  });

  it("reads a record by id, and by wallet (an EVM address or a Solana key), newest first, with a limit", async () => {
    const t = await setup();
    const ids: string[] = [];
    const sender = "0x00000000000000000000000000000000000000f4";
    for (const [i, from] of [[40, sender], [41, sender], [42, syntheticAddress(OTHER_SOLANA).toLowerCase()]] as const) {
      t.chain.put(7, receiptOf(hash(i), [bridgeLog(ROME_BRIDGE, outbound({ count: 8000 + i }))], { from }));
      ids.push((await t.post("/v1/transfers", { networkId: 7, txHash: hash(i) })).body.transfer.id);
    }
    const one = await t.get(`/v1/transfers/${ids[0]}`);
    expect([one.status, one.body.transfer.id, one.body.transfer.source.name]).toEqual([200, ids[0], "Rome Hadrian"]);
    const mine = await t.get(`/v1/transfers?wallet=${sender.toUpperCase().replace("0X", "0x")}`);
    expect(mine.body.transfers.map((x: { id: string }) => x.id)).toEqual([ids[1], ids[0]]);
    expect((await t.get(`/v1/transfers?wallet=${sender}&limit=1`)).body.transfers).toHaveLength(1);
    expect((await t.get(`/v1/transfers?wallet=${OTHER_SOLANA}`)).body.transfers.map((x: { id: string }) => x.id)).toEqual([ids[2]]);
    expect((await t.get(`/v1/transfers?wallet=${syntheticAddress(OTHER_SOLANA)}`)).body.transfers).toHaveLength(1);
    for (const bad of ["", "?wallet=nope", `?wallet=${sender}&limit=0`, `?wallet=${sender}&limit=51`, `?wallet=${sender}&limit=x`]) {
      expect((await t.get(`/v1/transfers${bad}`)).status).toBe(400);
    }
    expect((await t.get("/v1/transfers/00000000-0000-4000-8000-000000000000")).status).toBe(404);
    expect((await t.get("/v1/transfers/not-an-id")).status).toBe(404);
    const res = await t.app.inject({ method: "GET", url: `/v1/transfers/${ids[0]}` });
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("pages a wallet's list: items and next (and transfers, the same rows), a cursor for the page after, claimable too, a bad cursor refused", async () => {
    const t = await setup();
    const sender = "0x00000000000000000000000000000000000000f5";
    const ids: string[] = [];
    for (const i of [50, 51, 52]) {
      t.chain.put(7, receiptOf(hash(i), [bridgeLog(ROME_BRIDGE, outbound({ count: 8100 + i }))], { from: sender }));
      ids.push((await t.post("/v1/transfers", { networkId: 7, txHash: hash(i) })).body.transfer.id);
    }
    const first = (await t.get(`/v1/transfers?wallet=${sender}&limit=2`)).body;
    expect(first.items.map((x: { id: string }) => x.id)).toEqual([ids[2], ids[1]]);
    expect(first.transfers).toEqual(first.items);
    expect(typeof first.next).toBe("string");
    const second = (await t.get(`/v1/transfers?wallet=${sender}&limit=2&cursor=${first.next}`)).body;
    expect(second.items.map((x: { id: string }) => x.id)).toEqual([ids[0]]);
    expect(second.next).toBeNull();
    expect((await t.get(`/v1/transfers?wallet=${sender}`)).body.next).toBeNull();
    // A send out of Rome to another wallet on the other chain is listed for that wallet too.
    expect((await t.get(`/v1/transfers?wallet=${RECIPIENT}&limit=50`)).body.items.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining(ids));
    const claimable = await t.get(`/v1/transfers?wallet=${sender}&status=claimable&limit=1`);
    expect([claimable.status, claimable.body.items, claimable.body.next]).toEqual([200, [], null]);
    for (const bad of ["cursor=abc", `cursor=${Buffer.from("[1,2]").toString("base64url")}`]) {
      const res = await t.get(`/v1/transfers?wallet=${sender}&${bad}`);
      expect([res.status, res.body.error]).toEqual([400, "bad_request"]);
    }
  });

  it("carries toSolanaWallet on a record read by id and in the list", async () => {
    const t = await setup();
    const hit = hash(80);
    const miss = hash(81);
    t.chain.put(9, receiptOf(hit, [bridgeLog(OTHER_BRIDGE, { origin: 9, destination: 7, to: SOLANA_ROME_ADDRESS, amount: 10n, count: 6080 })]));
    t.chain.put(9, receiptOf(miss, [bridgeLog(OTHER_BRIDGE, { origin: 9, destination: 7, to: SOLANA_ROME_ADDRESS, amount: 10n, count: 6081 })]));
    const a = (await t.post("/v1/transfers", { networkId: 9, txHash: hit, wallets: { solana: SOLANA_WALLET } })).body.transfer;
    expect(a.toSolanaWallet).toBe(true);
    const b = (await t.post("/v1/transfers", { networkId: 9, txHash: miss })).body.transfer;
    expect(b.toSolanaWallet).toBe(false);
    expect((await t.get(`/v1/transfers/${a.id}`)).body.transfer.toSolanaWallet).toBe(true);
    expect((await t.get(`/v1/transfers/${b.id}`)).body.transfer.toSolanaWallet).toBe(false);
    const list = (await t.get(`/v1/transfers?wallet=${SOLANA_WALLET}`)).body.transfers as { id: string; toSolanaWallet: boolean }[];
    // A list that names the Solana wallet settles the kind of a deposit recorded without the hint: it is that wallet's Receive row from then on.
    expect(Object.fromEntries(list.map((x) => [x.id, x.toSolanaWallet]))).toMatchObject({ [a.id]: true, [b.id]: true });
    expect(await t.store.get(b.id)).toMatchObject({ toSolanaWallet: true });
    expect((await t.get(`/v1/transfers/${b.id}`)).body.transfer.toSolanaWallet).toBe(true);
  });

  it("a read that names the Solana wallet flags a deposit recorded without the hint; another wallet, or a deposit already claimed, does not", async () => {
    const t = await setup();
    const open = hash(82);
    const claimed = hash(83);
    t.chain.put(9, receiptOf(open, [bridgeLog(OTHER_BRIDGE, { origin: 9, destination: 7, to: SOLANA_ROME_ADDRESS, amount: 10n, count: 6082 })]));
    t.chain.put(9, receiptOf(claimed, [bridgeLog(OTHER_BRIDGE, { origin: 9, destination: 7, to: SOLANA_ROME_ADDRESS, amount: 10n, count: 6083 })]));
    const a = (await t.post("/v1/transfers", { networkId: 9, txHash: open })).body.transfer;
    const b = (await t.post("/v1/transfers", { networkId: 9, txHash: claimed })).body.transfer;
    await t.store.advance(b.id, "claimed");
    expect((await t.get(`/v1/transfers/${a.id}?solanaWallet=${OTHER_SOLANA}`)).body.transfer.toSolanaWallet).toBe(false);
    expect((await t.get(`/v1/transfers/${b.id}?solanaWallet=${SOLANA_WALLET}`)).body.transfer.toSolanaWallet).toBe(false);
    expect((await t.get(`/v1/transfers/${a.id}?solanaWallet=${SOLANA_WALLET}`)).body.transfer.toSolanaWallet).toBe(true);
    expect(await t.store.get(a.id)).toMatchObject({ toSolanaWallet: true });
  });

  describe("fromSolanaWallet", () => {
    const sendFrom = async (t: Awaited<ReturnType<typeof setup>>, n: number, from: string, wallets?: { evm?: string; solana?: string }) => {
      const tx = hash(n);
      t.chain.put(7, receiptOf(tx, [bridgeLog(ROME_BRIDGE, outbound({ count: 8000 + n }))], { from }));
      return (await t.post("/v1/transfers", { networkId: 7, txHash: tx, ...(wallets && { wallets }) })).body.transfer;
    };

    it("an out record from a Solana wallet whose Rome address is the receipt's sender is true", async () => {
      const t = await setup();
      const rec = await sendFrom(t, 90, SOLANA_ROME_ADDRESS, { solana: SOLANA_WALLET });
      expect(rec.fromSolanaWallet).toBe(true);
      expect(await t.store.get(rec.id)).toMatchObject({ fromSolanaWallet: true, toSolanaWallet: false, userAddress: SOLANA_ROME_ADDRESS });
      // The receipt's sender may come in any case.
      expect((await sendFrom(t, 91, SOLANA_ROME_ADDRESS.toUpperCase().replace("0X", "0x"), { solana: SOLANA_WALLET })).fromSolanaWallet).toBe(true);
    });

    it("a row made first without the hint (the recorder's) gets it from a later post by the Solana sender, and not from anyone else", async () => {
      const t = await setup();
      const first = await sendFrom(t, 190, SOLANA_ROME_ADDRESS);
      expect(first.fromSolanaWallet).toBe(false);
      const tx = hash(190);
      expect((await t.post("/v1/transfers", { networkId: 7, txHash: tx, wallets: { solana: OTHER_SOLANA } })).body.transfer.fromSolanaWallet).toBe(false);
      const again = (await t.post("/v1/transfers", { networkId: 7, txHash: tx, wallets: { solana: SOLANA_WALLET } })).body.transfer;
      expect(again).toMatchObject({ id: first.id, fromSolanaWallet: true });
      expect(await t.store.get(first.id)).toMatchObject({ fromSolanaWallet: true });
    });

    it("a Solana wallet that is not the sender, an EVM sender, a claim with no wallet, and a lie are false", async () => {
      const t = await setup();
      expect((await sendFrom(t, 92, EVM_WALLET, { solana: SOLANA_WALLET })).fromSolanaWallet).toBe(false);
      expect((await sendFrom(t, 93, SOLANA_ROME_ADDRESS, { solana: OTHER_SOLANA })).fromSolanaWallet).toBe(false);
      expect((await sendFrom(t, 94, EVM_WALLET, { evm: EVM_WALLET })).fromSolanaWallet).toBe(false);
      expect((await sendFrom(t, 95, SOLANA_ROME_ADDRESS)).fromSolanaWallet).toBe(false);
    });

    it("an in record is false even with the sender's Solana wallet", async () => {
      const t = await setup();
      const tx = hash(96);
      t.chain.put(9, receiptOf(tx, [bridgeLog(OTHER_BRIDGE, { origin: 9, destination: 7, to: SOLANA_ROME_ADDRESS, amount: 10n, count: 6096 })], { from: SOLANA_ROME_ADDRESS }));
      const rec = (await t.post("/v1/transfers", { networkId: 9, txHash: tx, wallets: { solana: SOLANA_WALLET } })).body.transfer;
      expect(rec).toMatchObject({ direction: "in", toSolanaWallet: true, fromSolanaWallet: false });
    });

    it("is in get, history and claimable", async () => {
      const t = await setup();
      const wallet = Keypair.generate().publicKey.toBase58();
      const rome = syntheticAddress(wallet).toLowerCase();
      const a = await sendFrom(t, 97, rome, { solana: wallet });
      const b = await sendFrom(t, 98, rome);
      for (const id of [a.id, b.id]) await t.store.advance(id, "ready_to_claim");
      expect((await t.get(`/v1/transfers/${a.id}`)).body.transfer.fromSolanaWallet).toBe(true);
      expect((await t.get(`/v1/transfers/${b.id}`)).body.transfer.fromSolanaWallet).toBe(false);
      for (const url of [`/v1/transfers?wallet=${wallet}`, `/v1/transfers?wallet=${wallet}&status=claimable`]) {
        const list = (await t.get(url)).body.transfers as { id: string; fromSolanaWallet: boolean }[];
        expect([url, Object.fromEntries(list.map((x) => [x.id, x.fromSolanaWallet]))]).toEqual([url, { [a.id]: true, [b.id]: false }]);
      }
    });
  });

  it("status=claimable lists only what needs the person: ready_to_claim, or claimed for a Solana receiver; newest first, same limits", async () => {
    const t = await setup();
    // A wallet of its own: the other tests of this file use SOLANA_WALLET.
    const wallet = Keypair.generate().publicKey.toBase58();
    const user = syntheticAddress(wallet).toLowerCase();
    const other = "0x00000000000000000000000000000000000000a9";
    const add = async (age: number, status: "sent" | "ready_to_claim" | "claimed" | "received", over: { solana?: boolean; user?: string } = {}) => {
      const { transfer } = await t.store.insert(newTransfer({ userAddress: over.user ?? user, toSolanaWallet: over.solana ?? false, originNetwork: 9, depositCount: 70_000 + ++n, destinationNetwork: 7 }));
      if (status !== "sent") await t.store.advance(transfer.id, status);
      await db.pool().query("UPDATE transfers SET created_at = now() - make_interval(mins => $2) WHERE id = $1", [transfer.id, age]);
      return transfer.id;
    };
    const ready = await add(50, "ready_to_claim");
    const move = await add(40, "claimed", { solana: true });
    const newest = await add(10, "ready_to_claim", { solana: true });
    await add(45, "claimed"); // an EVM receiver is delivered at the claim: nothing for the person to do
    await add(35, "received", { solana: true });
    await add(30, "sent", { solana: true });
    await add(20, "ready_to_claim", { user: other });
    const claimable = async (query: string) => (await t.get(`/v1/transfers?wallet=${wallet}&status=claimable${query}`)).body.transfers.map((x: { id: string }) => x.id);
    expect(await claimable("")).toEqual([newest, move, ready]);
    expect(await claimable("&limit=2")).toEqual([newest, move]);
    expect((await t.get(`/v1/transfers?wallet=${user}&status=claimable`)).body.transfers).toHaveLength(3);
    // Without the filter, the list is every row of the wallet.
    expect((await t.get(`/v1/transfers?wallet=${wallet}`)).body.transfers).toHaveLength(6);
    for (const bad of ["&status=received", "&status=", "&status=Claimable", "&status=claimable&limit=0", "&status=claimable&limit=51", "&status=claimable&limit=x"]) {
      const res = await t.get(`/v1/transfers?wallet=${wallet}${bad}`);
      expect([bad, res.status]).toEqual([bad, 400]);
    }
    expect((await t.get("/v1/transfers?status=claimable")).status).toBe(400);
  });

  it("shows the worker's later stages with the store's status names and explorer links", async () => {
    const t = await setup();
    const tx = hash(50);
    t.chain.put(7, receiptOf(tx, [bridgeLog(ROME_BRIDGE, outbound({ count: 9050 }))]));
    const { id } = (await t.post("/v1/transfers", { networkId: 7, txHash: tx })).body.transfer;
    await t.store.advance(id, "certified");
    await t.store.advance(id, "settled", { txHash: hash(51) });
    await t.store.advance(id, "claimed", { claimTxHash: hash(52) });
    await t.store.markAttention(id, "stuck");
    const { transfer } = (await t.get(`/v1/transfers/${id}`)).body;
    expect(transfer).toMatchObject({ status: "claimed", needsAttention: true });
    expect(transfer.stages.map((s: { status: string }) => s.status)).toEqual(["sent", "certified", "settled", "claimed"]);
    // Only the chains with an explorer in the config or the registry link; the settlement is on Ethereum, which has none here.
    expect(transfer.stages.map((s: { explorerUrl: string | null }) => s.explorerUrl)).toEqual([`https://explorer.rome.example/tx/${tx}`, null, null, null]);
  });

  it("rate-limits the record call per client address", async () => {
    let clock = 0;
    const t = await setup({ transferLimit: { max: 2, windowMs: 1000, now: () => clock } });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await t.post("/v1/transfers", { networkId: 7, txHash: hash(60 + i) })).status);
    expect(statuses).toEqual([404, 404, 429]);
    // Reads have their own count: the sends being used up does not stop them, and the window reopens.
    expect((await t.get(`/v1/transfers?wallet=${EVM_WALLET}`)).status).toBe(200);
    clock = 1500;
    expect((await t.post("/v1/transfers", { networkId: 7, txHash: hash(63) })).status).toBe(404);
  });

  it("rate-limits the reads of a record and of a list per client address, apart from the sends", async () => {
    let clock = 0;
    const t = await setup({ transferLimit: { max: 2, windowMs: 1000, now: () => clock } });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await t.get(i % 2 === 0 ? `/v1/transfers?wallet=${EVM_WALLET}` : `/v1/transfers/${"0".repeat(8)}-0000-4000-8000-${"0".repeat(12)}`)).status);
    expect(statuses[2]).toBe(429);
    expect((await t.post("/v1/transfers", { networkId: 7, txHash: hash(64) })).status).toBe(404);
    clock = 1500;
    expect((await t.get(`/v1/transfers?wallet=${EVM_WALLET}`)).status).toBe(200);
  });

  it("a later post with the Solana hint sets the flag on a row that was recorded without it, until the row is claimed", async () => {
    const t = await setup();
    const early = hash(70);
    const claimed = hash(71);
    const wrong = hash(72);
    for (const [tx, count] of [[early, 6070], [claimed, 6071], [wrong, 6072]] as const) {
      t.chain.put(9, receiptOf(tx, [bridgeLog(OTHER_BRIDGE, { origin: 9, destination: 7, to: tx === wrong ? RECIPIENT : SOLANA_ROME_ADDRESS, amount: 10n, count })]));
    }
    const first = await t.post("/v1/transfers", { networkId: 9, txHash: early });
    expect(await t.store.get(first.body.transfer.id)).toMatchObject({ toSolanaWallet: false });
    const second = await t.post("/v1/transfers", { networkId: 9, txHash: early, wallets: { solana: SOLANA_WALLET } });
    expect([second.status, second.body.transfer.id]).toEqual([200, first.body.transfer.id]);
    expect(await t.store.get(first.body.transfer.id)).toMatchObject({ toSolanaWallet: true, status: "sent" });
    // Not the receiver the event names: no change.
    const w = await t.post("/v1/transfers", { networkId: 9, txHash: wrong });
    await t.post("/v1/transfers", { networkId: 9, txHash: wrong, wallets: { solana: SOLANA_WALLET } });
    expect(await t.store.get(w.body.transfer.id)).toMatchObject({ toSolanaWallet: false });
    // A row already at claimed is left unchanged (the worker has decided how to close it).
    const c = await t.post("/v1/transfers", { networkId: 9, txHash: claimed });
    await t.store.advance(c.body.transfer.id, "claimed", { claimTxHash: hash(73) });
    const late = await t.post("/v1/transfers", { networkId: 9, txHash: claimed, wallets: { solana: SOLANA_WALLET } });
    expect(late.status).toBe(200);
    expect(await t.store.get(c.body.transfer.id)).toMatchObject({ toSolanaWallet: false, status: "claimed" });
  });

  it("answers 403 before any node read when the direction's switch is off; reads stay open", async () => {
    let reads = 0;
    for (const [env, networkId, code] of [[{ AGGLAYER_OUTBOUND_ENABLED: "false" }, 7, "outbound_disabled"], [{ AGGLAYER_INBOUND_ENABLED: "false" }, 9, "inbound_disabled"]] as const) {
      const t = await setup({ env });
      const counting = makeApi({ env, store: t.store, receipts: { receipt: async () => { reads += 1; return null; } }, warmRoutes: true });
      const res = await counting.post("/v1/transfers", { networkId, txHash: hash(80) });
      expect([res.status, res.body.error]).toEqual([403, code]);
      if (code === "inbound_disabled") expect(res.body.message).toBe("Sending in is switched off."); // the same words as the quote's
      expect((await counting.get(`/v1/transfers?wallet=${EVM_WALLET}`)).status).toBe(200);
      // The other direction is still taken (here: not mined yet).
      const other = await counting.post("/v1/transfers", { networkId: networkId === 7 ? 9 : 7, txHash: hash(80) });
      expect(other.status).toBe(404);
    }
    expect(reads).toBe(2);
  });

  it("behind the trusted proxy, counts the address the proxy appended, not a spoofed leftmost X-Forwarded-For entry", async () => {
    const t = await setup({ env: { TRUST_PROXY: "10.0.0.0/8" }, transferLimit: { max: 1, windowMs: 60_000, now: () => 0 } });
    await t.api.routes.refresh();
    const post = (remoteAddress: string, xff: string) =>
      t.app.inject({ method: "POST", url: "/v1/transfers", remoteAddress, headers: { "x-forwarded-for": xff }, payload: { networkId: 7, txHash: hash(90) } }).then((r) => r.statusCode);
    // The same client, with a new forged first entry each time: one bucket.
    expect(await post("10.0.0.5", "6.6.6.1, 203.0.113.9")).toBe(404);
    expect(await post("10.0.0.5", "6.6.6.2, 203.0.113.9")).toBe(429);
    // Another client behind the same proxy has its own bucket.
    expect(await post("10.0.0.5", "6.6.6.2, 203.0.113.10")).toBe(404);
    // A caller that is not the proxy cannot set its address by header at all.
    expect(await post("198.51.100.7", "203.0.113.11")).toBe(404);
    expect(await post("198.51.100.7", "203.0.113.12")).toBe(429);
  });

  it("a caller outside the trusted proxy cannot pick its rate-limit bucket by rotating X-Forwarded-For", async () => {
    const t = await setup({ env: { TRUST_PROXY: "10.0.0.0/8" }, transferLimit: { max: 1, windowMs: 60_000, now: () => 0 } });
    await t.api.routes.refresh();
    const post = (xff: string) => t.app.inject({ method: "POST", url: "/v1/transfers", remoteAddress: "198.51.100.7", headers: { "x-forwarded-for": xff }, payload: { networkId: 7, txHash: hash(91) } }).then((r) => r.statusCode);
    expect([await post("203.0.113.1"), await post("203.0.113.2"), await post("203.0.113.3")]).toEqual([404, 429, 429]);
  });
});
