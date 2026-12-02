import { syntheticAddress } from "@rome-protocol/sdk";
import { decodeFunctionData, encodeFunctionResult, keccak256, parseAbi, toFunctionSelector, zeroAddress, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import type { BridgeLeaf } from "../src/aggkit/client.js";
import { MAX_CLAIM_IDS, MAX_MESSAGE_BYTES, MULTICALL3 } from "../src/api/messagesteps.js";
import { HELPER_ADDRESS, MAX_U64, helperAbi } from "../src/routes/abis.js";
import { createCache } from "../src/db/cache.js";
import { migrateUp } from "../src/db/migrate.js";
import { CallReverted, NoNode, NodeRefused, type RouteReads, type TxReceipt } from "../src/routes/reader.js";
import { FEED_SETTLE_MS, createTransferStore } from "../src/transfers/store.js";
import type { TransferStatus } from "../src/transfers/types.js";
import { CLAIM_MESSAGE, workerBridgeAbi } from "../src/worker/abis.js";
import { ETH_BRIDGE, REGISTRY_CHAIN, ROME_BRIDGE, fakeRedis, fakeRegistry, makeApi } from "./api-helpers.js";
import { haveServices, newTransfer, useTestDb } from "./helpers.js";
import { bridgeLog, hash, receiptOf } from "./messages-helpers.js";
import { SOLANA_ROME_ADDRESS, SOLANA_WALLET, emptyWorld, fakeReads as fakeChains, type World } from "./routes-helpers.js";
import { fakeReads as fakeAggkit, leaf as aggkitLeaf } from "./worker-helpers.js";

// The messages API (/v1/messages, AGGLAYER_MESSAGES) over HTTP with the real store: every endpoint, each refusal code, the switch off, and /v1/transfers as it always answered.
const ROME = 7;
const SEPOLIA = 0;
const OTHER = 9;
const DATA = "0xdeadbeef02" as const;
const ADAPTER = "0x00000000000000000000000000000000000000a8";
const WRAPPER = "0x00000000000000000000000000000000000000a9";
const EVM_WALLET = "0x00000000000000000000000000000000000000c1";
const CONTRACT = "0x00000000000000000000000000000000000000d1";
const NO_CODE = "0x00000000000000000000000000000000000000d9";
const ROME_NAME = REGISTRY_CHAIN.name;

const bridgeMessageAbi = parseAbi([
  "function bridgeMessage(uint32 destinationNetwork, address destinationAddress, bool forceUpdateGlobalExitRoot, bytes metadata) payable",
  "function bridgeMessageWETH(uint32 destinationNetwork, address destinationAddress, uint256 amountWETH, bool forceUpdateGlobalExitRoot, bytes metadata)",
]);
const multicallAbi = parseAbi(["function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)"]);
const SEND_SELECTORS: string[] = [toFunctionSelector("bridgeMessage(uint32,address,bool,bytes)"), toFunctionSelector("bridgeMessageWETH(uint32,address,uint256,bool,bytes)")];
const CLAIM_SELECTOR: string = toFunctionSelector(CLAIM_MESSAGE);
const AGGREGATE3: string = toFunctionSelector("aggregate3((address,bool,bytes)[])");

type Body = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe.skipIf(!haveServices)("the messages API", () => {
  const db = useTestDb();
  let n = 700_000 + Math.floor(Math.random() * 100_000);
  /** Each row is made a second after the one before, so "newest first" has an order the test can name (rows made in one millisecond would tie). */
  let clock = Date.now() - 3_600_000;
  let addrN = 0x1000 + Math.floor(Math.random() * 0x8000);
  /** A fresh address per test, so one test's rows never show in another's list (the database is shared by the file). */
  const addr = (): Hex => `0x${(++addrN).toString(16).padStart(40, "0")}`;

  interface Options {
    messages?: boolean;
    world?: Partial<World>;
    env?: Record<string, string>;
    /** Deposits (by `origin/count`) the destination's bridge records as claimed. */
    claimed?: string[];
    /** Receivers that hold no code. */
    noCode?: string[];
    /** Chains that have Multicall3. Default: only Sepolia. */
    multicall?: number[];
    /** Makes a call fail on the node: the selector of what is called and what it throws. */
    fail?: (call: { to: string; data: Hex; selector: string }) => Error | undefined;
    gas?: (call: { to: string; data: Hex }) => bigint;
    noEstimate?: boolean;
    /** The backend has no node for the chains: a call or estimate of a send says so. */
    noNode?: boolean;
    limit?: { max: number; windowMs: number };
    receipts?: [number, TxReceipt][];
    /** The AggKit leaf of each deposit (`origin/count`), when it is not the default; undefined: not indexed. */
    leaves?: Record<string, BridgeLeaf | undefined>;
  }

  async function setup(o: Options = {}) {
    await migrateUp(db.pool());
    const store = createTransferStore(db.pool(), createCache(fakeRedis().redis));
    const world = { ...emptyWorld(), ...o.world };
    const chains = fakeChains(world, ROME);
    const calls: { networkId: number; to: string; data: Hex; selector: string; from: string | undefined; value: string | undefined }[] = [];
    const claimed = new Set(o.claimed ?? []);
    const reads: RouteReads = {
      ...chains.reads,
      async evmCall(networkId, call) {
        const selector = call.data.slice(0, 10);
        if (selector === toFunctionSelector("isClaimed(uint32,uint32)")) {
          const [count, origin] = decodeFunctionData({ abi: workerBridgeAbi, data: call.data }).args as [number, number];
          return encodeFunctionResult({ abi: workerBridgeAbi, functionName: "isClaimed", result: claimed.has(`${origin}/${count}`) });
        }
        if ([CLAIM_SELECTOR, AGGREGATE3, ...SEND_SELECTORS].includes(selector)) {
          if (o.noNode && SEND_SELECTORS.includes(selector)) throw new NoNode("no node");
          calls.push({ networkId, to: call.to, data: call.data, selector, from: call.from, value: (call as { value?: string }).value });
          const failure = o.fail?.({ to: call.to, data: call.data, selector });
          if (failure) throw failure;
          return "0x";
        }
        return chains.reads.evmCall(networkId, call);
      },
      ...(o.noEstimate ? {} : { estimateGas: async (_n, call) => (o.gas ? o.gas(call) : 300_000n) }),
      gasPrice: async () => 2_000_000_000n,
      hasCode: async (networkId, address) => !(o.noCode ?? []).includes(address.toLowerCase()) && (address.toLowerCase() !== MULTICALL3.toLowerCase() || (o.multicall ?? [SEPOLIA]).includes(networkId)),
    };
    const byTx = new Map((o.receipts ?? []).map(([net, r]) => [`${net}:${r.transactionHash}`, r]));
    const receipts = { receipt: async (net: number, tx: string) => byTx.get(`${net}:${tx}`) ?? null };
    // The bridge service: a message leaf for every deposit unless the test says otherwise, and a proof that is ready.
    const svc = fakeAggkit({
      bridge: vi.fn(async (q: { networkId: number; depositCount: number }): Promise<BridgeLeaf | undefined> => {
        const key = `${q.networkId}/${q.depositCount}`;
        if (o.leaves && key in o.leaves) return o.leaves[key];
        return aggkitLeaf({ depositCount: q.depositCount, leafType: 1, originNetwork: q.networkId, destinationNetwork: SEPOLIA, destinationAddress: CONTRACT, amount: 0n, metadata: DATA, globalIndex: BigInt(q.depositCount) });
      }),
    });
    const api = makeApi({
      store, reads, receipts, readsFor: () => svc, warmRoutes: true, transferLimit: o.limit ?? { max: 100_000, windowMs: 60_000 },
      registry: fakeRegistry({ chain: { ...REGISTRY_CHAIN, explorerUrl: "https://explorer.rome.example" } }),
      env: { ...(o.messages !== false && { AGGLAYER_MESSAGES: "true" }), ...o.env },
    });
    /** A message row, moved to `status`. */
    const add = async (over: { origin?: number; destination?: number; count?: number; sender?: string; receiver?: string; status?: TransferStatus; amount?: string; claimAfter?: number | null; asToken?: boolean; fromSolana?: boolean; user?: string; txHash?: string } = {}) => {
      const origin = over.origin ?? SEPOLIA;
      const destination = over.destination ?? ROME;
      const sender = over.sender ?? addr();
      const receiver = over.receiver ?? CONTRACT;
      const { transfer } = await store.insert(newTransfer({
        direction: origin === ROME ? "out" : "in", originNetwork: origin, destinationNetwork: destination, depositCount: over.count ?? ++n, userAddress: over.user ?? (origin === ROME ? sender : receiver), recipientAddress: receiver,
        /* a message row keeps the leaf's origin (the network and the caller of bridgeMessage) where a token row keeps its own */ tokenOriginNetwork: Number(origin), tokenAddress: String(sender), amount: over.amount ?? "0", ...(over.txHash && { sourceTxHash: over.txHash }),
        ...(over.asToken ? {} : { leafType: 1 as const, dataHash: keccak256(DATA), claimAfter: over.claimAfter ?? null }), ...(over.fromSolana && { fromSolanaWallet: true }),
      }));
      clock += 1000;
      await db.pool().query("UPDATE transfers SET created_at = $2 WHERE id = $1", [transfer.id, new Date(clock).toISOString()]);
      if (over.status && over.status !== "sent") await store.advance(transfer.id, over.status);
      return (await store.get(transfer.id)) ?? transfer;
    };
    return { ...api, store, add, calls, svc, claimed, chains, pool: db.pool() };
  }

  /** The step a claim hands out: the claimMessage calldata is the proof's. */
  const claimData = (body: Body): Hex => body.steps[0].data;

  describe("the switch", () => {
    it("is off by default: every route answers 404 because it is not registered, and /v1/transfers is as it was", async () => {
      const t = await setup({ messages: false });
      const id = (await t.add({ receiver: CONTRACT })).id;
      const get = ["/v1/messages?sender=0x0000000000000000000000000000000000000001", `/v1/messages/${id}`, `/v1/messages/${id}/proof`, `/v1/messages/${id}/claim`];
      for (const url of get) expect((await t.get(url)).status, url).toBe(404);
      for (const url of ["/v1/messages", "/v1/messages/claims", "/v1/messages/send"]) expect((await t.post(url, {})).status, url).toBe(404);
      expect((await t.get(`/v1/transfers/${id}`)).status).toBe(200);
      expect((await t.get(`/v1/transfers?wallet=${CONTRACT}`)).status).toBe(200);
    });

    it("is on: the same routes answer", async () => {
      const t = await setup();
      expect((await t.get("/v1/messages")).status).toBe(400);
      expect((await t.post("/v1/messages/claims", {})).status).toBe(400);
    });
  });

  describe("POST /v1/messages", () => {
    const logs = (bridge: string, origin: number, destination: number, from: string, to: string, leaves: [number, number][]) =>
      leaves.map(([leafType, count]) => bridgeLog(bridge, { leafType, origin, from, destination, to, amount: leafType === 1 ? 4n : 9n, metadata: leafType === 1 ? DATA : "0x", count }));

    it("records a transaction of three leaves (a token and two messages) and answers the message rows only; the same again is 200 with the same rows", async () => {
      const tx = hash(++n);
      const [tokenCount, m1, m2] = [++n, ++n, ++n];
      const receiver = addr();
      const t = await setup({ receipts: [[SEPOLIA, receiptOf(tx, logs(ETH_BRIDGE, SEPOLIA, ROME, EVM_WALLET, receiver, [[0, tokenCount], [1, m1], [1, m2]]), { from: EVM_WALLET })]] });
      const res = await t.post("/v1/messages", { networkId: SEPOLIA, txHash: tx });
      expect(res.status).toBe(201);
      expect(res.body.created).toBe(true);
      expect(res.body.messages).toHaveLength(2);
      expect(res.body.messages[0]).toMatchObject({
        status: "sent", needsAttention: false, source: { networkId: SEPOLIA, name: "Ethereum Sepolia" }, destination: { networkId: ROME, name: ROME_NAME }, sender: { networkId: SEPOLIA, address: EVM_WALLET, solanaWallet: false },
        receiver, value: "4", dataHash: keccak256(DATA), claimAfter: tokenCount, sourceTxHash: tx, claimTxHash: null,
      });
      expect(res.body.messages[0].stages).toEqual([expect.objectContaining({ status: "sent", txHash: tx })]);
      expect(res.body.messages[1].claimAfter).toBe(tokenCount);
      expect(res.body.messages.every((m: Body) => !("token" in m))).toBe(true);
      const again = await t.post("/v1/messages", { networkId: SEPOLIA, txHash: tx });
      expect([again.status, again.body.created, again.body.messages.map((m: Body) => m.id)]).toEqual([200, false, res.body.messages.map((m: Body) => m.id)]);
      // the token was recorded too: the transfers API lists the three rows of the transaction
      expect((await t.get(`/v1/transfers?tx=${tx}`)).body.items).toHaveLength(3);
    });

    it("pairs each message with the nearest token before it that goes to the same network, and none when there is none", async () => {
      const tx = hash(++n);
      const [a, b, c, d] = [++n, ++n, ++n, ++n];
      const t = await setup({ receipts: [[ROME, receiptOf(tx, [
        bridgeLog(ROME_BRIDGE, { leafType: 1, origin: ROME, from: EVM_WALLET, destination: OTHER, to: CONTRACT, metadata: DATA, count: a }),
        bridgeLog(ROME_BRIDGE, { origin: ROME, from: EVM_WALLET, destination: OTHER, to: CONTRACT, amount: 5n, count: b }),
        bridgeLog(ROME_BRIDGE, { leafType: 1, origin: ROME, from: EVM_WALLET, destination: SEPOLIA, to: CONTRACT, metadata: DATA, count: c }),
        bridgeLog(ROME_BRIDGE, { leafType: 1, origin: ROME, from: EVM_WALLET, destination: OTHER, to: CONTRACT, metadata: DATA, count: d }),
      ], { from: EVM_WALLET })]] });
      const res = await t.post("/v1/messages", { networkId: ROME, txHash: tx });
      expect(res.status).toBe(201);
      expect(res.body.messages.map((m: Body) => [m.destination.networkId, m.claimAfter])).toEqual([[OTHER, null], [SEPOLIA, null], [OTHER, b]]);
    });

    it("marks the sender a Solana wallet when its Rome address is the receipt's sender", async () => {
      const tx = hash(++n);
      const t = await setup({ receipts: [[ROME, receiptOf(tx, [bridgeLog(ROME_BRIDGE, { leafType: 1, origin: ROME, from: SOLANA_ROME_ADDRESS, destination: SEPOLIA, to: CONTRACT, metadata: DATA, count: ++n })], { from: SOLANA_ROME_ADDRESS })]] });
      const res = await t.post("/v1/messages", { networkId: ROME, txHash: tx, solanaWallet: SOLANA_WALLET });
      expect(res.body.messages[0].sender).toMatchObject({ address: SOLANA_ROME_ADDRESS, solanaWallet: true });
      // a wallet that is not the sender sets nothing
      const tx2 = hash(++n);
      const u = await setup({ receipts: [[ROME, receiptOf(tx2, [bridgeLog(ROME_BRIDGE, { leafType: 1, origin: ROME, from: EVM_WALLET, destination: SEPOLIA, to: CONTRACT, metadata: DATA, count: ++n })], { from: EVM_WALLET })]] });
      expect((await u.post("/v1/messages", { networkId: ROME, txHash: tx2, solanaWallet: SOLANA_WALLET })).body.messages[0].sender.solanaWallet).toBe(false);
    });

    it("refuses what is not a message transaction, with the words of recording", async () => {
      const tokenOnly = hash(++n);
      const noEvent = hash(++n);
      const many = hash(++n);
      const t = await setup({ receipts: [
        [SEPOLIA, receiptOf(tokenOnly, logs(ETH_BRIDGE, SEPOLIA, ROME, EVM_WALLET, CONTRACT, [[0, ++n]]))],
        [SEPOLIA, receiptOf(noEvent, [])],
        [SEPOLIA, receiptOf(many, logs(ETH_BRIDGE, SEPOLIA, ROME, EVM_WALLET, CONTRACT, Array.from({ length: 17 }, (): [number, number] => [1, ++n])))],
      ] });
      expect(await t.post("/v1/messages", { networkId: SEPOLIA, txHash: tokenOnly })).toMatchObject({ status: 400, body: { error: "bad_tx", message: "That transaction carries no message." } });
      expect(await t.post("/v1/messages", { networkId: SEPOLIA, txHash: noEvent })).toMatchObject({ status: 400, body: { error: "bad_tx" } });
      expect(await t.post("/v1/messages", { networkId: SEPOLIA, txHash: many })).toMatchObject({ status: 400, body: { error: "bad_tx" } });
      expect(await t.post("/v1/messages", { networkId: SEPOLIA, txHash: hash(++n) })).toMatchObject({ status: 404, body: { error: "tx_not_found" } });
      expect(await t.post("/v1/messages", { networkId: 123, txHash: tokenOnly })).toMatchObject({ status: 400, body: { error: "bad_tx" } });
    });

    it("validates the body, and takes a transaction only while its direction's switch is on", async () => {
      const tx = hash(++n);
      const t = await setup({ receipts: [[SEPOLIA, receiptOf(tx, logs(ETH_BRIDGE, SEPOLIA, ROME, EVM_WALLET, CONTRACT, [[1, ++n]]))]] });
      for (const body of [{}, { networkId: "9", txHash: tx }, { networkId: -1, txHash: tx }, { networkId: SEPOLIA, txHash: "0x12" }]) expect(await t.post("/v1/messages", body), JSON.stringify(body)).toMatchObject({ status: 400, body: { error: "bad_request" } });
      expect(await t.post("/v1/messages", { networkId: SEPOLIA, txHash: tx, solanaWallet: "nope" })).toMatchObject({ status: 400, body: { error: "bad_wallet" } });
      const noIn = await setup({ env: { AGGLAYER_INBOUND_ENABLED: "false" }, receipts: [[SEPOLIA, receiptOf(tx, logs(ETH_BRIDGE, SEPOLIA, ROME, EVM_WALLET, CONTRACT, [[1, ++n]]))]] });
      expect(await noIn.post("/v1/messages", { networkId: SEPOLIA, txHash: tx })).toMatchObject({ status: 403, body: { error: "inbound_disabled" } });
    });

    it("remembers a miss of the data (not indexed yet) for a short while: listing again does not ask the bridge service again, and a row it finds is kept for good", async () => {
      const sender = addr();
      const t = await setup({ leaves: { [`${SEPOLIA}/970001`]: undefined } });
      const row = await t.add({ sender, origin: SEPOLIA, destination: ROME, count: 970001 });
      const asked = () => (t.svc.bridge as ReturnType<typeof vi.fn>).mock.calls.filter((c) => (c[0] as { depositCount: number }).depositCount === 970001).length;
      for (let i = 0; i < 3; i++) expect((await t.get(`/v1/messages?sender=${sender}`)).body.items[0]).toMatchObject({ id: row.id, data: null });
      expect((await t.get(`/v1/messages/${row.id}`)).body.data).toBeNull();
      expect(asked()).toBe(1);
    });

    it("keeps all the leaves of one transaction for the lookup by transaction: more than ten", async () => {
      const t = await setup();
      const txHash = hash(++n);
      for (let i = 0; i < 12; i++) await t.add({ txHash });
      expect(await t.store.bySourceTx(txHash)).toHaveLength(12);
    });

    it("leaves POST /v1/transfers as it was: a transaction of three leaves is still refused there", async () => {
      const tx = hash(++n);
      const t = await setup({ receipts: [[SEPOLIA, receiptOf(tx, logs(ETH_BRIDGE, SEPOLIA, ROME, EVM_WALLET, CONTRACT, [[0, ++n], [1, ++n], [1, ++n]]))]] });
      expect(await t.post("/v1/transfers", { networkId: SEPOLIA, txHash: tx })).toMatchObject({ status: 400, body: { error: "bad_tx", message: "That transaction is not one deposit, or one token and one message, into Ethereum Sepolia's bridge." } });
    });
  });

  describe("GET /v1/messages", () => {
    it("lists message rows only, by sender, by receiver and by wallet (an address, or a Solana public key mapped to its Rome address), newest first", async () => {
      const t = await setup();
      const sender = addr();
      const receiver = addr();
      const a = await t.add({ sender, receiver });
      const b = await t.add({ sender, receiver, origin: ROME, destination: SEPOLIA });
      // a token row of the same addresses is never listed
      await t.add({ sender, receiver, asToken: true });
      const bySender = await t.get(`/v1/messages?sender=${sender}`);
      expect(bySender.status).toBe(200);
      expect(bySender.body.items.map((m: Body) => m.id)).toEqual([b.id, a.id]);
      expect(bySender.body.next).toBeNull();
      expect((await t.get(`/v1/messages?receiver=${receiver.toUpperCase().replace("0X", "0x")}`)).body.items.map((m: Body) => m.id)).toEqual([b.id, a.id]);
      // wallet: the rows it acts on (user_address) and the rows addressed to it
      expect((await t.get(`/v1/messages?wallet=${receiver}`)).body.items.map((m: Body) => m.id)).toEqual([b.id, a.id]);
      expect((await t.get(`/v1/messages?wallet=${sender}`)).body.items.map((m: Body) => m.id)).toEqual([b.id]);
      expect((await t.get(`/v1/messages?sender=${sender}&receiver=${receiver}`)).body.items).toHaveLength(2);
      expect((await t.get(`/v1/messages?sender=${sender}&receiver=${addr()}`)).body.items).toEqual([]);
    });

    it("takes a Solana public key for sender, receiver and wallet: it maps to the wallet's Rome address", async () => {
      const t = await setup();
      const rome = SOLANA_ROME_ADDRESS;
      expect(rome).toBe(syntheticAddress(SOLANA_WALLET).toLowerCase());
      const out = await t.add({ origin: ROME, destination: SEPOLIA, sender: rome, user: rome, fromSolana: true });
      const into = await t.add({ receiver: rome, user: rome, sender: addr() });
      const ids = (q: string) => t.get(`/v1/messages?${q}`).then((r) => r.body.items.map((m: Body) => m.id));
      expect(await ids(`sender=${SOLANA_WALLET}`)).toContain(out.id);
      expect(await ids(`receiver=${SOLANA_WALLET}`)).toContain(into.id);
      expect(await ids(`wallet=${SOLANA_WALLET}`)).toEqual(expect.arrayContaining([out.id, into.id]));
      expect((await t.get(`/v1/messages/${out.id}`)).body.sender).toEqual({ networkId: ROME, address: rome, solanaWallet: true });
    });

    it("filters by source and destination network and by status, and `claimable` is ready_to_claim", async () => {
      const t = await setup();
      const sender = addr();
      const toSepolia = await t.add({ sender, origin: ROME, destination: SEPOLIA, status: "ready_to_claim" });
      const toOther = await t.add({ sender, origin: ROME, destination: OTHER, status: "settled" });
      const fromSepolia = await t.add({ sender, origin: SEPOLIA, destination: ROME, status: "claimed" });
      const ids = (q: string) => t.get(`/v1/messages?sender=${sender}&${q}`).then((r) => r.body.items.map((m: Body) => m.id).sort());
      expect(await ids(`from=${ROME}`)).toEqual([toSepolia.id, toOther.id].sort());
      expect(await ids(`to=${SEPOLIA}`)).toEqual([toSepolia.id]);
      expect(await ids(`from=${SEPOLIA}&to=${ROME}`)).toEqual([fromSepolia.id]);
      expect(await ids("status=settled")).toEqual([toOther.id]);
      expect(await ids("status=claimable")).toEqual([toSepolia.id]);
      expect(await ids(`status=ready_to_claim&to=${OTHER}`)).toEqual([]);
    });

    it("`claimable` leaves out a row whose claim the chain already records (it is shown as claimed), as the transfers list does", async () => {
      const sender = addr();
      const open = 960_001;
      const done = 960_002;
      const t = await setup({ claimed: [`${ROME}/${done}`] });
      const keep = await t.add({ sender, origin: ROME, destination: SEPOLIA, count: open, status: "ready_to_claim" });
      const gone = await t.add({ sender, origin: ROME, destination: SEPOLIA, count: done, status: "ready_to_claim" });
      const all = await t.get(`/v1/messages?sender=${sender}&status=ready_to_claim`);
      expect(all.body.items.map((m: Body) => [m.id, m.status]).sort()).toEqual([[keep.id, "ready_to_claim"], [gone.id, "claimed"]].sort());
      expect((await t.get(`/v1/messages?sender=${sender}&status=claimable`)).body.items.map((m: Body) => m.id)).toEqual([keep.id]);
    });

    it("pages with limit and cursor, newest first, with no row missed or repeated", async () => {
      const t = await setup();
      const sender = addr();
      const made = [];
      for (let i = 0; i < 7; i++) made.push((await t.add({ sender })).id);
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 5; page++) {
        const res = await t.get(`/v1/messages?sender=${sender}&limit=3${cursor ? `&cursor=${cursor}` : ""}`);
        expect(res.status).toBe(200);
        seen.push(...res.body.items.map((m: Body) => m.id));
        cursor = res.body.next;
        if (!cursor) break;
      }
      expect(cursor).toBeNull();
      expect(seen).toHaveLength(7);
      expect(new Set(seen).size).toBe(7);
      expect(seen).toEqual([...made].reverse());
      // a wallet's list pages the same way
      const w = await t.get(`/v1/messages?wallet=${CONTRACT}&limit=2`);
      expect(w.body.items).toHaveLength(2);
    });

    it("refuses what it cannot answer: no anchor, a bad limit, status, address, network or cursor, two anchors, and a feed mixed with paging", async () => {
      const t = await setup();
      const a = addr();
      const cases: [string, number, string][] = [
        ["", 400, "bad_request"], [`limit=5`, 400, "bad_request"], [`sender=${a}&limit=0`, 400, "bad_request"], [`sender=${a}&limit=51`, 400, "bad_request"], [`sender=${a}&limit=x`, 400, "bad_request"],
        [`sender=${a}&status=lost`, 400, "bad_request"], [`sender=nope`, 400, "bad_wallet"], [`receiver=0x12`, 400, "bad_wallet"], [`wallet=nope`, 400, "bad_wallet"],
        [`sender=${a}&from=x`, 400, "bad_request"], [`sender=${a}&to=-1`, 400, "bad_request"], [`sender=${a}&cursor=nope`, 400, "bad_request"],
        [`wallet=${a}&sender=${a}`, 400, "bad_request"], [`since=2026-01-01T00:00:00Z&cursor=x`, 400, "bad_request"], [`since=nope`, 400, "bad_request"], [`since=2026-01-01T00:00:00Z&wallet=${a}`, 400, "bad_request"], [`wallet=${a}&wallet=${a}`, 400, "bad_request"], [`receiver=${a}&receiver=${a}`, 400, "bad_request"], [`since=2026-01-01T00:00:00Z&since=2026-01-01T00:00:00Z`, 400, "bad_request"],
      ];
      for (const [q, status, code] of cases) expect(await t.get(`/v1/messages?${q}`), q).toMatchObject({ status, body: { error: code } });
    });

    it("answers each item as GET /v1/messages/:id does, with the data from the bridge service", async () => {
      const t = await setup();
      const sender = addr();
      const m = await t.add({ sender, receiver: CONTRACT, amount: "42", status: "certified" });
      const { body } = await t.get(`/v1/messages?sender=${sender}`);
      expect(body.items[0]).toEqual((await t.get(`/v1/messages/${m.id}`)).body);
      expect(body.items[0]).toMatchObject({ id: m.id, value: "42", data: DATA, dataHash: keccak256(DATA), status: "certified" });
    });
  });

  describe("the feed (since)", () => {
    const iso = (ms: number) => new Date(ms).toISOString();
    /** Sets a row's update time, as a write some time ago would have. */
    const stamp = (t: Awaited<ReturnType<typeof setup>>, id: string, at: number) => t.pool.query("UPDATE transfers SET updated_at = $2 WHERE id = $1", [id, iso(at)]);

    it("answers the rows updated after a time, oldest first, with `next` to poll with, and needs no address", async () => {
      const t = await setup();
      const sender = addr();
      const T0 = Date.now() - 60_000;
      const rows = [];
      for (let i = 0; i < 5; i++) {
        const r = await t.add({ sender, receiver: CONTRACT });
        await stamp(t, r.id, T0 + i * 1000);
        rows.push(r.id);
      }
      const res = await t.get(`/v1/messages?since=${iso(T0 - 1)}&sender=${sender}&limit=3`);
      expect(res.status).toBe(200);
      expect(res.body.items.map((m: Body) => m.id)).toEqual(rows.slice(0, 3));
      expect(typeof res.body.next).toBe("string");
      const more = await t.get(`/v1/messages?since=${res.body.next}&sender=${sender}&limit=3`);
      expect(more.body.items.map((m: Body) => m.id)).toEqual(rows.slice(3));
      // nothing new: the same cursor comes back, and it still works
      const idle = await t.get(`/v1/messages?since=${more.body.next}&sender=${sender}`);
      expect(idle.body.items).toEqual([]);
      expect(idle.body.next).toBe(more.body.next);
      // no address at all (a relayer): the rows of everyone, here narrowed by network and status
      const relayer = await t.get(`/v1/messages?since=${iso(T0 - 1)}&to=${ROME}&status=sent&limit=50`);
      expect(relayer.status).toBe(200);
      expect(relayer.body.items.map((m: Body) => m.id)).toEqual(expect.arrayContaining(rows));
      expect((await t.get(`/v1/messages?since=${iso(T0 - 1)}&to=${SEPOLIA}&sender=${sender}`)).body.items).toEqual([]);
    });

    it("pages with no gap and no repeat while rows are updated: a change shows once it has settled, and each change is shown once", async () => {
      const t = await setup();
      const sender = addr();
      const T0 = Date.now() - 600_000;
      const ids: string[] = [];
      for (let i = 0; i < 6; i++) {
        const r = await t.add({ sender });
        await stamp(t, r.id, T0 + i * 1000);
        ids.push(r.id);
      }
      const seen: { id: string; updatedAt: string; status: string }[] = [];
      const take = (items: Body[]) => seen.push(...items.map((m) => ({ id: m.id, updatedAt: m.updatedAt, status: m.status })));
      let res = await t.get(`/v1/messages?since=${iso(T0 - 1)}&sender=${sender}&limit=2`);
      take(res.body.items);
      expect(res.body.items.map((m: Body) => m.id)).toEqual(ids.slice(0, 2));
      // between the pages, a row already read and a row not yet read are updated (by the worker, now)
      await t.store.advance(ids[0] as string, "certified");
      await t.store.advance(ids[4] as string, "certified");
      res = await t.get(`/v1/messages?since=${res.body.next}&sender=${sender}&limit=2`);
      take(res.body.items);
      res = await t.get(`/v1/messages?since=${res.body.next}&sender=${sender}&limit=2`);
      take(res.body.items);
      // the two changes are younger than the settle window: not shown yet, so a change that is still being written is never passed by
      expect(seen.map((s) => s.id)).toEqual([ids[0], ids[1], ids[2], ids[3], ids[5]]);
      // once they have settled (the window is the database's statement timeout: 5 s), the poller finds both, oldest change first, and nothing else
      expect(FEED_SETTLE_MS).toBeGreaterThanOrEqual(5000);
      await t.pool.query("UPDATE transfers SET updated_at = updated_at - interval '6 seconds' WHERE id = ANY($1::uuid[])", [[ids[0], ids[4]]]);
      await vi.waitFor(async () => {
        const later = await t.get(`/v1/messages?since=${res.body.next}&sender=${sender}&limit=10`);
        // oldest change first (two changes made in one millisecond tie on time and go by id)
        expect(later.body.items.map((m: Body) => m.id).sort()).toEqual([ids[0], ids[4]].sort());
        const order = later.body.items.map((m: Body) => `${m.updatedAt}/${m.id}`);
        expect(order).toEqual([...order].sort());
        take(later.body.items);
        res = later;
      }, { timeout: 5000, interval: 200 });
      // every row was seen (no gap); a row changed once is seen once per state (no repeat of a state)
      expect([...new Set(seen.map((s) => s.id))].sort()).toEqual([...ids].sort());
      const states = seen.map((s) => `${s.id}/${s.updatedAt}`);
      expect(new Set(states).size).toBe(states.length);
      expect(seen.filter((s) => s.id === ids[0]).map((s) => s.status)).toEqual(["sent", "certified"]);
      expect(seen.filter((s) => s.id === ids[4]).map((s) => s.status)).toEqual(["certified"]);
      // and a poll after that finds nothing
      expect((await t.get(`/v1/messages?since=${res.body.next}&sender=${sender}`)).body.items).toEqual([]);
    });
  });

  describe("GET /v1/messages/:id", () => {
    it("answers the message with its data from the source network's bridge service, kept once read", async () => {
      const t = await setup();
      const sender = addr();
      const m = await t.add({ sender, receiver: CONTRACT, amount: "5", claimAfter: 3, origin: SEPOLIA, destination: ROME, status: "settled" });
      const first = await t.get(`/v1/messages/${m.id}`);
      expect(first.status).toBe(200);
      expect(first.body).toEqual({
        id: m.id, status: "settled", needsAttention: false, source: { networkId: SEPOLIA, name: "Ethereum Sepolia" }, destination: { networkId: ROME, name: ROME_NAME },
        sender: { networkId: SEPOLIA, address: sender, solanaWallet: false }, receiver: CONTRACT, value: "5", dataHash: keccak256(DATA), data: DATA, dataTooLarge: false, claimAfter: 3,
        sourceTxHash: m.sourceTxHash, claimTxHash: null, stages: [expect.objectContaining({ status: "sent" }), expect.objectContaining({ status: "settled", explorerUrl: null })], createdAt: m.createdAt.toISOString(), updatedAt: expect.any(String),
      });
      expect(t.svc.bridge).toHaveBeenCalledTimes(1);
      await t.get(`/v1/messages/${m.id}`);
      expect(t.svc.bridge).toHaveBeenCalledTimes(1);
      expect(t.svc.bridge).toHaveBeenCalledWith({ networkId: SEPOLIA, depositCount: m.depositCount });
      const res = await t.app.inject({ method: "GET", url: `/v1/messages/${m.id}` });
      expect(res.headers["cache-control"]).toBe("no-store");
    });

    it("says the data is null until the service has indexed the leaf (and keeps that only for a short while), and never shows data that is not the leaf's hash", async () => {
      const t = await setup();
      const m = await t.add({});
      const key = `${SEPOLIA}/${m.depositCount}`;
      const count = ++n;
      expect(key).not.toBe(`${SEPOLIA}/${count}`);
      const pending = await setup({ leaves: { [`${SEPOLIA}/${count}`]: undefined } });
      const p = await pending.add({ count });
      expect((await pending.get(`/v1/messages/${p.id}`)).body.data).toBeNull();
      pending.svc.bridge.mockImplementation((async (q: { depositCount: number }) => aggkitLeaf({ depositCount: q.depositCount, leafType: 1, metadata: DATA })) as never);
      // within the window the miss stands (the service is not asked again); after it the leaf is read and kept
      expect((await pending.get(`/v1/messages/${p.id}`)).body.data).toBeNull();
      pending.redis.advance(31);
      expect((await pending.get(`/v1/messages/${p.id}`)).body.data).toBe(DATA);
      const forged = await setup({ leaves: { [`${SEPOLIA}/${m.depositCount}`]: aggkitLeaf({ depositCount: m.depositCount, leafType: 1, metadata: "0x0102" }) } });
      const f = await forged.add({ count: m.depositCount });
      expect((await forged.get(`/v1/messages/${f.id}`)).body.data).toBeNull();
      // a bridge service that is down leaves the data out, not the message
      const down = await setup();
      down.svc.bridge.mockRejectedValue(new Error("down"));
      const d = await down.add({});
      expect((await down.get(`/v1/messages/${d.id}`))).toMatchObject({ status: 200, body: { data: null, id: d.id } });
    });

    it("answers 404 not_found for a token row, an unknown id and an id that is not one", async () => {
      const t = await setup();
      const plain = await t.add({ asToken: true });
      for (const id of [plain.id, "00000000-0000-4000-8000-00000000dead", "nope"]) expect(await t.get(`/v1/messages/${id}`), id).toMatchObject({ status: 404, body: { error: "not_found" } });
      for (const route of ["proof", "claim"]) expect(await t.get(`/v1/messages/${plain.id}/${route}`), route).toMatchObject({ status: 404, body: { error: "not_found" } });
    });

    it("shows a claim the chain already holds as claimed, whatever the stored status", async () => {
      const t = await setup({ claimed: [`${ROME}/777777`] });
      const m = await t.add({ origin: ROME, destination: SEPOLIA, count: 777777, status: "ready_to_claim" });
      expect((await t.get(`/v1/messages/${m.id}`)).body.status).toBe("claimed");
    });
  });

  describe("GET /v1/messages/:id/proof", () => {
    it("answers the raw proof under the names of claimMessage's arguments, and its calldata is the claim step's", async () => {
      const t = await setup();
      const m = await t.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim", receiver: CONTRACT });
      const res = await t.get(`/v1/messages/${m.id}/proof`);
      expect(res.status).toBe(200);
      expect(Object.keys(res.body)).toEqual(["bridge", "l1InfoTreeIndex", "proof", "calldata"]);
      expect(res.body.bridge).toBe(ETH_BRIDGE);
      expect(res.body.l1InfoTreeIndex).toBe(9);
      expect(Object.keys(res.body.proof)).toEqual(["smtProofLocalExitRoot", "smtProofRollupExitRoot", "globalIndex", "mainnetExitRoot", "rollupExitRoot", "originNetwork", "originAddress", "destinationNetwork", "destinationAddress", "amount", "metadata"]);
      expect(res.body.proof).toMatchObject({ globalIndex: String(m.depositCount), amount: "0", metadata: DATA, originNetwork: ROME, destinationNetwork: SEPOLIA, destinationAddress: CONTRACT });
      expect(res.body.proof.smtProofLocalExitRoot).toHaveLength(32);
      expect(res.body.proof.smtProofRollupExitRoot).toHaveLength(32);
      expect(res.body.calldata.slice(0, 10)).toBe(CLAIM_SELECTOR);
      const claim = await t.get(`/v1/messages/${m.id}/claim`);
      expect(claimData(claim.body)).toBe(res.body.calldata);
      // the same through /v1/transfers' own claim route
      expect((await t.get(`/v1/transfers/${m.id}/claim`)).body.steps[0].data).toBe(res.body.calldata);
    });

    it("is 409 proof_not_ready until the service can prove it, and is kept once it can", async () => {
      const t = await setup();
      const m = await t.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim" });
      t.svc.l1InfoTreeIndex.mockResolvedValueOnce(undefined);
      expect(await t.get(`/v1/messages/${m.id}/proof`)).toMatchObject({ status: 409, body: { error: "proof_not_ready" } });
      expect((await t.get(`/v1/messages/${m.id}/proof`)).status).toBe(200);
      const asked = t.svc.claimProof.mock.calls.length;
      expect((await t.get(`/v1/messages/${m.id}/proof`)).status).toBe(200);
      expect(t.svc.claimProof.mock.calls.length).toBe(asked);
    });
  });

  describe("GET /v1/messages/:id/claim", () => {
    it("answers the claim step with the cost: gas, gas price and their product, and no dollars off Rome", async () => {
      const t = await setup({ gas: () => 446_636n });
      const m = await t.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim" });
      const res = await t.get(`/v1/messages/${m.id}/claim`);
      expect(res.status).toBe(200);
      expect(res.body.steps).toHaveLength(1);
      expect(res.body.steps[0]).toMatchObject({ id: "claim", kind: "evm-tx", networkId: SEPOLIA, to: ETH_BRIDGE, value: "0", label: "Claim on Ethereum Sepolia" });
      expect(res.body.cost).toEqual({ networkId: SEPOLIA, gas: "446636", gasPrice: "2000000000", fee: String(446_636n * 2_000_000_000n) });
      expect(res.body.cost).not.toHaveProperty("usdc");
      // the claim was simulated first with the same calldata, from no one, and estimated by the node
      expect(t.calls.filter((c) => c.selector === CLAIM_SELECTOR).map((c) => [c.networkId, c.to, c.data])).toEqual([[SEPOLIA, ETH_BRIDGE, res.body.steps[0].data]]);
    });

    it("on the Rome chain the cost also says dollars (the coin is USDC, one dollar), and a Solana wallet gets the same call as the step it signs", async () => {
      const t = await setup({ gas: () => 728_000n });
      const m = await t.add({ origin: SEPOLIA, destination: ROME, status: "ready_to_claim" });
      const evm = await t.get(`/v1/messages/${m.id}/claim`);
      expect(evm.body.cost).toEqual({ networkId: ROME, gas: "728000", gasPrice: "2000000000", fee: "1456000000000000", usdc: "0.001456" });
      expect(evm.body.steps[0]).toMatchObject({ kind: "evm-tx", networkId: ROME, to: ROME_BRIDGE });
      // anyone may claim: the wallet need not be the receiver
      const sol = await t.get(`/v1/messages/${m.id}/claim?solanaWallet=${SOLANA_WALLET}`);
      expect(sol.status).toBe(200);
      expect(sol.body.steps).toHaveLength(1);
      expect(sol.body.steps[0]).toMatchObject({ id: "claim", kind: "rome-call-from-solana", networkId: ROME, to: ROME_BRIDGE, relayOnRefusal: false });
      expect(sol.body.steps[0].data).toBe(evm.body.steps[0].data);
      expect(sol.body.cost).toEqual(evm.body.cost);
    });

    it("refuses a Solana wallet's claim whose data cannot ride in one v1 transaction (400), and still hands the same claim to an EVM wallet", async () => {
      const big = `0x${"ab".repeat(2000)}` as const;
      const t = await setup({ leaves: { [`${SEPOLIA}/980001`]: aggkitLeaf({ depositCount: 980001, leafType: 1, originNetwork: SEPOLIA, destinationNetwork: ROME, destinationAddress: CONTRACT, amount: 0n, metadata: big, globalIndex: 980001n }) } });
      const m = await t.add({ origin: SEPOLIA, destination: ROME, count: 980001, status: "ready_to_claim" });
      expect(await t.get(`/v1/messages/${m.id}/claim?solanaWallet=${SOLANA_WALLET}`)).toMatchObject({ status: 400, body: { error: "message_too_large_for_solana_wallet" } });
      expect(await t.post("/v1/messages/claims", { ids: [m.id], solanaWallet: SOLANA_WALLET })).toMatchObject({ status: 400, body: { error: "message_too_large_for_solana_wallet" } });
      expect((await t.get(`/v1/messages/${m.id}/claim`)).status).toBe(200);
    });

    it("is 400 evm_wallet_needed for a Solana wallet off Rome, and 400 bad_wallet for a wallet that is not one", async () => {
      const t = await setup();
      const toSepolia = await t.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim" });
      const toRome = await t.add({ origin: SEPOLIA, destination: ROME, status: "ready_to_claim" });
      expect(await t.get(`/v1/messages/${toSepolia.id}/claim?solanaWallet=${SOLANA_WALLET}`)).toMatchObject({ status: 400, body: { error: "evm_wallet_needed" } });
      expect(await t.get(`/v1/messages/${toRome.id}/claim?solanaWallet=nope`)).toMatchObject({ status: 400, body: { error: "bad_wallet" } });
    });

    it("makes every check of a message's claim, in the order: not ready, claimed, paused, the token first, the receiver's code, the simulation", async () => {
      const early = await setup();
      const sent = await early.add({ origin: ROME, destination: SEPOLIA, status: "sent" });
      expect(await early.get(`/v1/messages/${sent.id}/claim`)).toMatchObject({ status: 409, body: { error: "not_claimable", message: "This message is not ready to claim yet." } });
      const done = await setup({ claimed: [`${ROME}/880001`] });
      const claimed = await done.add({ origin: ROME, destination: SEPOLIA, count: 880001, status: "ready_to_claim" });
      expect(await done.get(`/v1/messages/${claimed.id}/claim`)).toMatchObject({ status: 200, body: { steps: [], message: "This message was already claimed on Ethereum Sepolia." } });
      const paused = await setup({ world: { paused: [SEPOLIA] } });
      expect(await paused.get(`/v1/messages/${(await paused.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim" })).id}/claim`)).toMatchObject({ status: 409, body: { error: "bridge_paused" } });
      const first = await setup();
      const waits = await first.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim", claimAfter: 880002 });
      expect(await first.get(`/v1/messages/${waits.id}/claim`)).toMatchObject({ status: 409, body: { error: "claim_token_first", claimAfter: 880002 } });
      const code = await setup({ noCode: [NO_CODE] });
      expect(await code.get(`/v1/messages/${(await code.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim", receiver: NO_CODE })).id}/claim`)).toMatchObject({ status: 409, body: { error: "receiver_has_no_code" } });
      const fails = await setup({ fail: ({ selector }) => (selector === CLAIM_SELECTOR ? new CallReverted("execution reverted: not the trusted sender") : undefined) });
      const bad = await fails.get(`/v1/messages/${(await fails.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim" })).id}/claim`);
      expect(bad).toMatchObject({ status: 409, body: { error: "message_would_fail" } });
      expect(bad.body.message).toContain("not the trusted sender");
    });

    it("a MessageFailed refusal of a value message into Rome is the claim's failure, with every switch on and no receiver named: the claim does not look at what the bridge holds (a message is not refused for an escrow)", async () => {
      const failed = toFunctionSelector("MessageFailed()");
      const world = { coins: { [ROME]: { gasNetwork: 0, gasAddress: zeroAddress, weth: ADAPTER } }, adapterWrapper: WRAPPER };
      const fail = ({ selector }: { selector: string }) => (selector === CLAIM_SELECTOR ? new CallReverted("execution reverted:", failed) : undefined);
      const value = "1000000000000000";
      for (const env of [undefined, { AGGLAYER_CLAIM_DETAILS: "true" }]) {
        const t = await setup({ world, fail, ...(env && { env }) });
        const refused = await t.get(`/v1/messages/${(await t.add({ origin: SEPOLIA, destination: ROME, status: "ready_to_claim", amount: value })).id}/claim`);
        expect(refused).toMatchObject({ status: 409, body: { error: "message_would_fail", reason: "receiver_call_failed" } });
        expect(refused.body.message).toMatch(/^The claim on .+ would fail, so nothing was sent\./);
        expect(refused.body.message).not.toMatch(/receiver/i);
        expect(refused.body).not.toHaveProperty("held");
        expect(t.chains.calls.some((c) => c.to.toLowerCase() === ADAPTER)).toBe(false);
      }
    });

    it("leaves out the cost when the node gives no estimate", async () => {
      const t = await setup({ noEstimate: true });
      const m = await t.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim" });
      const res = await t.get(`/v1/messages/${m.id}/claim`);
      expect(res.status).toBe(200);
      expect(res.body).not.toHaveProperty("cost");
    });

    it("keeps /v1/transfers/:id/claim exactly as it was: the same step, no cost, and a Solana wallet changes nothing", async () => {
      const t = await setup();
      const m = await t.add({ origin: SEPOLIA, destination: ROME, status: "ready_to_claim" });
      const old = await t.get(`/v1/transfers/${m.id}/claim`);
      expect(old.status).toBe(200);
      expect(Object.keys(old.body).sort()).toEqual(["steps", "transfer"]);
      expect(old.body.steps[0].kind).toBe("evm-tx");
      const withWallet = await t.get(`/v1/transfers/${m.id}/claim?solanaWallet=${SOLANA_WALLET}`);
      expect(withWallet.body.steps).toEqual(old.body.steps);
      const mine = await t.get(`/v1/messages/${m.id}/claim`);
      expect(mine.body.steps).toEqual(old.body.steps);
    });
  });

  describe("POST /v1/messages/claims", () => {
    const rows = async (t: Awaited<ReturnType<typeof setup>>, k: number, over: Parameters<Awaited<ReturnType<typeof setup>>["add"]>[0] = {}) => {
      const made = [];
      for (let i = 0; i < k; i++) made.push(await t.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim", ...over }));
      return made;
    };

    it("on a chain with Multicall3 answers ONE transaction: aggregate3, no call allowed to fail, the claims in order, simulated and estimated as a whole, with its cost", async () => {
      const t = await setup({ gas: () => 900_000n });
      const made = await rows(t, 2);
      const res = await t.post("/v1/messages/claims", { ids: made.map((m) => m.id) });
      expect(res.status).toBe(200);
      expect(res.body.batched).toBe(true);
      expect(res.body).not.toHaveProperty("reason");
      expect(res.body.steps).toHaveLength(1);
      expect(res.body.steps[0]).toMatchObject({ kind: "evm-tx", networkId: SEPOLIA, to: MULTICALL3, value: "0", label: "Claim 2 messages on Ethereum Sepolia" });
      const decoded = decodeFunctionData({ abi: multicallAbi, data: res.body.steps[0].data });
      const calls = decoded.args?.[0] as readonly { target: string; allowFailure: boolean; callData: Hex }[];
      expect(calls.map((c) => [c.target.toLowerCase(), c.allowFailure])).toEqual([[ETH_BRIDGE, false], [ETH_BRIDGE, false]]);
      for (const c of calls) expect(c.callData.slice(0, 10)).toBe(CLAIM_SELECTOR);
      // simulated as a whole (the aggregate), after each claim was checked
      expect(t.calls.filter((c) => c.selector === AGGREGATE3).map((c) => [c.networkId, c.to, c.data])).toEqual([[SEPOLIA, MULTICALL3, res.body.steps[0].data]]);
      expect(res.body.cost).toEqual({ networkId: SEPOLIA, gas: "900000", gasPrice: "2000000000", fee: String(900_000n * 2_000_000_000n) });
    });

    it("on Rome (one claim is more than half of one atomic transaction) answers one step per message, in order, with batched false and the reason; a Solana wallet signs them", async () => {
      const t = await setup({ gas: () => 728_000n, multicall: [ROME] });
      const made = [await t.add({ origin: SEPOLIA, destination: ROME, status: "ready_to_claim", count: 910_001 }), await t.add({ origin: SEPOLIA, destination: ROME, status: "ready_to_claim", count: 910_002 })];
      const res = await t.post("/v1/messages/claims", { ids: [made[1]!.id, made[0]!.id] });
      expect(res.status).toBe(200);
      expect(res.body.batched).toBe(false);
      expect(res.body.reason).toMatch(/own transaction/);
      expect(res.body.steps).toHaveLength(2);
      expect(res.body.steps.map((s: Body) => [s.kind, s.networkId, s.to])).toEqual([["evm-tx", ROME, ROME_BRIDGE], ["evm-tx", ROME, ROME_BRIDGE]]);
      // in deposit order, whatever the order asked
      const counts = res.body.steps.map((s: Body) => decodeFunctionData({ abi: workerBridgeAbi, data: s.data }).args?.[2]);
      expect(counts).toEqual([910_001n, 910_002n]);
      expect(new Set(res.body.steps.map((s: Body) => s.id)).size).toBe(2);
      expect(res.body.cost).toMatchObject({ networkId: ROME, gas: "1456000", fee: String(1_456_000n * 2_000_000_000n), usdc: "0.002912" });
      expect(t.calls.filter((c) => c.selector === AGGREGATE3)).toEqual([]);
      const sol = await t.post("/v1/messages/claims", { ids: made.map((m) => m.id), solanaWallet: SOLANA_WALLET });
      expect(sol.body.steps.map((s: Body) => s.kind)).toEqual(["rome-call-from-solana", "rome-call-from-solana"]);
    });

    it("falls back to one step per message where the chain has no Multicall3", async () => {
      const t = await setup({ multicall: [] });
      const made = await rows(t, 2);
      const res = await t.post("/v1/messages/claims", { ids: made.map((m) => m.id) });
      expect(res.body).toMatchObject({ batched: false, reason: "Ethereum Sepolia has no Multicall3, so each message is its own transaction." });
      expect(res.body.steps).toHaveLength(2);
      // one id is its own claim
      expect((await t.post("/v1/messages/claims", { ids: [made[0]!.id] })).body).toMatchObject({ batched: false, steps: [expect.objectContaining({ kind: "evm-tx", to: ETH_BRIDGE })] });
    });

    it("refuses the whole batch with 409 naming the message when any one is refused, and hands nothing to sign", async () => {
      const t = await setup({ claimed: [] });
      const [a, b, c] = await rows(t, 3);
      const waits = await t.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim", claimAfter: 990_001 });
      const early = await t.add({ origin: ROME, destination: SEPOLIA, status: "sent" });
      const first = await t.post("/v1/messages/claims", { ids: [a!.id, waits.id, c!.id] });
      expect(first).toMatchObject({ status: 409, body: { error: "claim_token_first", id: waits.id, claimAfter: 990_001 } });
      expect(first.body.steps).toBeUndefined();
      expect(await t.post("/v1/messages/claims", { ids: [a!.id, b!.id, early.id] })).toMatchObject({ status: 409, body: { error: "not_claimable", id: early.id } });
      t.claimed.add(`${ROME}/${b!.depositCount}`);
      expect(await t.post("/v1/messages/claims", { ids: [a!.id, b!.id] })).toMatchObject({ status: 409, body: { error: "already_claimed", id: b!.id } });
      // a message the worker has already stored as claimed is the same 409 already_claimed in the multi-claim, and the same 200 with no steps alone
      const stored = await t.add({ origin: ROME, destination: SEPOLIA, status: "claimed" });
      expect(await t.post("/v1/messages/claims", { ids: [a!.id, stored.id] })).toMatchObject({ status: 409, body: { error: "already_claimed", id: stored.id } });
      expect(await t.get(`/v1/messages/${stored.id}/claim`)).toMatchObject({ status: 200, body: { steps: [], message: expect.stringMatching(/^This message was already claimed on /) } });
      // the batch the chain would revert is refused as one claim is
      const bad = await setup({ fail: ({ selector }) => (selector === AGGREGATE3 ? new CallReverted("execution reverted: a receiver said no") : undefined) });
      const made = await rows(bad, 2);
      expect(await bad.post("/v1/messages/claims", { ids: made.map((m) => m.id) })).toMatchObject({ status: 409, body: { error: "message_would_fail" } });
      // a batch that reverts names the message that fails when it is tried alone
      const failing = 960_100;
      const named = await setup({ fail: ({ selector, data }) => (selector === AGGREGATE3 ? new CallReverted("execution reverted: batch") : selector === CLAIM_SELECTOR && decodeFunctionData({ abi: workerBridgeAbi, data }).args?.[2] === BigInt(failing) ? new CallReverted("execution reverted: this one") : undefined) });
      const pair = [await named.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim" }), await named.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim", count: failing })];
      expect(await named.post("/v1/messages/claims", { ids: pair.map((m) => m.id) })).toMatchObject({ status: 409, body: { error: "message_would_fail", id: pair[1]!.id } });
      const noCode = await setup({ noCode: [NO_CODE] });
      const [x, y] = [(await rows(noCode, 1))[0]!, (await rows(noCode, 1, { receiver: NO_CODE }))[0]!];
      expect(await noCode.post("/v1/messages/claims", { ids: [x.id, y.id] })).toMatchObject({ status: 409, body: { error: "receiver_has_no_code", id: y.id } });
    });

    it("refuses a request that is not a list of 1 to 10 messages of one destination, and a Solana wallet off Rome", async () => {
      const t = await setup();
      const [a] = await rows(t, 1);
      const other = await t.add({ origin: ROME, destination: OTHER, status: "ready_to_claim" });
      const plain = await t.add({ asToken: true });
      const many = Array.from({ length: MAX_CLAIM_IDS + 1 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
      expect(MAX_CLAIM_IDS).toBe(10);
      const cases: [Body, number, string][] = [
        [{}, 400, "bad_request"], [{ ids: [] }, 400, "bad_request"], [{ ids: many }, 400, "bad_request"], [{ ids: [1] }, 400, "bad_request"], [{ ids: [a!.id, a!.id] }, 400, "bad_request"],
        [{ ids: [a!.id, other.id] }, 400, "bad_request"], [{ ids: [plain.id] }, 404, "not_found"], [{ ids: ["00000000-0000-4000-8000-00000000dead"] }, 404, "not_found"],
        [{ ids: [a!.id], solanaWallet: SOLANA_WALLET }, 400, "evm_wallet_needed"], [{ ids: [a!.id], solanaWallet: "nope" }, 400, "bad_wallet"],
      ];
      for (const [body, status, code] of cases) expect(await t.post("/v1/messages/claims", body), JSON.stringify(body).slice(0, 80)).toMatchObject({ status, body: { error: code } });
    });
  });

  describe("POST /v1/messages/send", () => {
    const send = (over: Body = {}) => ({ from: ROME, to: SEPOLIA, receiver: CONTRACT, data: DATA, wallet: EVM_WALLET, ...over });
    const decodeSend = (data: Hex) => decodeFunctionData({ abi: bridgeMessageAbi, data });

    it("builds an EVM wallet's send out of Rome: one evm-tx to the source bridge, simulated from the wallet, with the origin the receiver will see and the cost", async () => {
      const t = await setup({ gas: () => 529_000n });
      const res = await t.post("/v1/messages/send", send());
      expect(res.status).toBe(200);
      expect(res.body.steps).toHaveLength(1);
      expect(res.body.steps[0]).toMatchObject({ id: "send", kind: "evm-tx", networkId: ROME, to: ROME_BRIDGE, value: "0" });
      expect(decodeSend(res.body.steps[0].data)).toMatchObject({ functionName: "bridgeMessage", args: [SEPOLIA, expect.stringMatching(new RegExp(CONTRACT, "i")), true, DATA] });
      expect(res.body.origin).toBe(EVM_WALLET);
      expect(res.body.cost).toMatchObject({ networkId: ROME, gas: "529000", usdc: "0.001058" });
      expect(res.body).not.toHaveProperty("warnings");
      const sim = t.calls.find((c) => SEND_SELECTORS.includes(c.selector));
      expect(sim).toMatchObject({ networkId: ROME, to: ROME_BRIDGE, from: EVM_WALLET, data: res.body.steps[0].data });
      expect((await t.post("/v1/messages/send", send({ forceUpdateGlobalExitRoot: false }))).body.steps[0].data).not.toBe(res.body.steps[0].data);
    });

    it("builds a Solana wallet's send out of Rome through the Solana path (rome-call-from-solana), from its Rome address", async () => {
      const t = await setup();
      const res = await t.post("/v1/messages/send", send({ wallet: SOLANA_WALLET }));
      expect(res.status).toBe(200);
      expect(res.body.steps).toHaveLength(1);
      expect(res.body.steps[0]).toMatchObject({ id: "send", kind: "rome-call-from-solana", networkId: ROME, to: ROME_BRIDGE, value: "0", relayOnRefusal: false });
      expect(res.body.origin).toBe(SOLANA_ROME_ADDRESS);
      expect(t.calls.find((c) => SEND_SELECTORS.includes(c.selector))?.from).toBe(SOLANA_ROME_ADDRESS);
    });

    it("builds a send into Rome from an ETH chain with its value as the call's own value (payable bridgeMessage), simulated with that value", async () => {
      const t = await setup();
      const res = await t.post("/v1/messages/send", send({ from: SEPOLIA, to: ROME, value: "12345" }));
      expect(res.status).toBe(200);
      expect(res.body.steps[0]).toMatchObject({ kind: "evm-tx", networkId: SEPOLIA, to: ETH_BRIDGE, value: "12345" });
      expect(decodeSend(res.body.steps[0].data).functionName).toBe("bridgeMessage");
      expect(res.body.cost).not.toHaveProperty("usdc");
      expect(t.calls.find((c) => SEND_SELECTORS.includes(c.selector))?.value).toBe("0x3039");
    });

    it("carries value out of Rome only as WETH, in whole multiples of 1e9 wei, with the grant first when the adapter is not allowed yet, and never native value", async () => {
      const world = { coins: { [ROME]: { gasNetwork: 0, gasAddress: zeroAddress, weth: ADAPTER } }, adapterWrapper: WRAPPER };
      // a wallet that never sent ETH out has neither grant: the wallet's SPL grant on the Helper first, then the wrapper's approval of the adapter, then the send
      const short = await setup({ world: { ...world, bridgeAllowance: 0n, splAllowance: 0n } });
      const res = await short.post("/v1/messages/send", send({ value: "3000000000" }));
      expect(res.status).toBe(200);
      expect(res.body.steps.map((s: Body) => s.id)).toEqual(["grant-token", "grant-bridge", "send"]);
      expect(res.body.steps.every((s: Body) => s.value === "0")).toBe(true);
      expect(res.body.steps[0]).toMatchObject({ kind: "evm-tx", networkId: ROME, to: HELPER_ADDRESS, oneTime: true });
      expect(decodeFunctionData({ abi: helperAbi, data: res.body.steps[0].data })).toMatchObject({ functionName: "approve_spl", args: [expect.stringMatching(new RegExp(WRAPPER, "i")), MAX_U64, expect.any(String)] });
      expect(res.body.steps[0].skipIf).toMatchObject({ read: "evm-call", networkId: ROME, to: HELPER_ADDRESS, atLeast: "3" });
      expect(res.body.steps[1]).toMatchObject({ kind: "evm-tx", to: WRAPPER, oneTime: true });
      expect(decodeFunctionData({ abi: parseAbi(["function approve(address spender, uint256 value) returns (bool)"]), data: res.body.steps[1].data }).args?.[0]).toMatch(new RegExp(ADAPTER, "i"));
      expect(res.body.steps[1].skipIf).toMatchObject({ read: "evm-call", networkId: ROME, to: WRAPPER, atLeast: "3" });
      expect(decodeSend(res.body.steps[2].data)).toMatchObject({ functionName: "bridgeMessageWETH", args: [SEPOLIA, expect.any(String), 3_000_000_000n, true, DATA] });
      // the send cannot be simulated before the grants: nothing was
      expect(short.calls.filter((c) => SEND_SELECTORS.includes(c.selector))).toEqual([]);
      // the wrapper's approval without the SPL grant is not enough: the send would revert in the adapter's burn, so the grant is handed out, never a 409
      const noGrant = await setup({ world: { ...world, bridgeAllowance: 10n, splAllowance: 0n } });
      const needsGrant = await noGrant.post("/v1/messages/send", send({ value: "3000000000" }));
      expect(needsGrant.status).toBe(200);
      expect(needsGrant.body.steps.map((s: Body) => s.id)).toEqual(["grant-token", "send"]);
      // the SPL grant without the wrapper's approval: the approval only
      const noApproval = await setup({ world: { ...world, bridgeAllowance: 0n, splAllowance: 10n } });
      expect((await noApproval.post("/v1/messages/send", send({ value: "3000000000" }))).body.steps.map((s: Body) => s.id)).toEqual(["grant-bridge", "send"]);
      const allowed = await setup({ world: { ...world, bridgeAllowance: 10n, splAllowance: 10n } });
      const ready = await allowed.post("/v1/messages/send", send({ value: "3000000000" }));
      expect(ready.body.steps.map((s: Body) => s.id)).toEqual(["send"]);
      expect(allowed.calls.find((c) => SEND_SELECTORS.includes(c.selector))?.value).toBeUndefined();
    });

    it("refuses a value out of Rome that is not whole units (400 value_not_whole_units), and a Solana wallet that carries value", async () => {
      const t = await setup({ world: { coins: { [ROME]: { gasNetwork: 0, gasAddress: zeroAddress, weth: ADAPTER } }, adapterWrapper: WRAPPER } });
      expect(await t.post("/v1/messages/send", send({ value: "1000000001" }))).toMatchObject({ status: 400, body: { error: "value_not_whole_units" } });
      expect(await t.post("/v1/messages/send", send({ value: "999999999" }))).toMatchObject({ status: 400, body: { error: "value_not_whole_units" } });
      expect(await t.post("/v1/messages/send", send({ value: "0" }))).toMatchObject({ status: 200 });
      expect(await t.post("/v1/messages/send", send({ wallet: SOLANA_WALLET, value: "1000000000" }))).toMatchObject({ status: 400, body: { error: "value_needs_evm_wallet" } });
      // the WETH route needs the bridge's ETH
      const noEth = await setup();
      expect(await noEth.post("/v1/messages/send", send({ value: "1000000000" }))).toMatchObject({ status: 409, body: { error: "not_available" } });
    });

    it("refuses a Solana wallet's send whose data cannot ride in one v1 transaction (400), and still builds the same send for an EVM wallet", async () => {
      const t = await setup();
      const big = `0x${"ab".repeat(2600)}`;
      expect(await t.post("/v1/messages/send", send({ wallet: SOLANA_WALLET, data: big }))).toMatchObject({ status: 400, body: { error: "message_too_large_for_solana_wallet" } });
      expect((await t.post("/v1/messages/send", send({ wallet: SOLANA_WALLET }))).status).toBe(200);
      expect((await t.post("/v1/messages/send", send({ data: big }))).status).toBe(200);
    });

    it("refuses what cannot be sent: not Rome at one end, the same network, a network we do not carry, a Solana wallet into Rome, a chain whose coin is not ETH with value", async () => {
      const t = await setup({ world: { coins: { [OTHER]: { gasNetwork: OTHER, gasAddress: "0x0000000000000000000000000000000000009999", weth: zeroAddress } } } });
      const cases: [Body, number, string][] = [
        [send({ from: SEPOLIA, to: OTHER }), 400, "bad_network"], [send({ to: ROME }), 400, "bad_network"], [send({ to: 77 }), 400, "bad_network"], [send({ from: 77, to: ROME }), 400, "bad_network"],
        [send({ from: SEPOLIA, to: ROME, wallet: SOLANA_WALLET }), 400, "evm_wallet_needed"], [send({ from: OTHER, to: ROME, value: "5" }), 400, "value_not_supported"],
      ];
      for (const [body, status, code] of cases) expect(await t.post("/v1/messages/send", body), JSON.stringify(body)).toMatchObject({ status, body: { error: code } });
      expect(await t.post("/v1/messages/send", send({ from: OTHER, to: ROME }))).toMatchObject({ status: 200 });
    });

    it("refuses a body that is not well formed", async () => {
      const t = await setup();
      const cases: Body[] = [
        {}, send({ from: "7" }), send({ to: -1 }), send({ receiver: "0x12" }), send({ data: "deadbeef" }), send({ data: "0xabc" }), send({ data: `0x${"ab".repeat(MAX_MESSAGE_BYTES + 1)}` }), send({ value: 5 }), send({ value: "-1" }), send({ value: "1.5" }),
        send({ forceUpdateGlobalExitRoot: "yes" }),
      ];
      for (const body of cases) expect(await t.post("/v1/messages/send", body), JSON.stringify(body).slice(0, 80)).toMatchObject({ status: 400, body: { error: "bad_request" } });
      // The zero receiver: nothing sent there reaches anyone, so no steps are built (either direction).
      for (const body of [send({ receiver: zeroAddress }), send({ from: SEPOLIA, to: ROME, receiver: zeroAddress })]) expect(await t.post("/v1/messages/send", body), JSON.stringify(body).slice(0, 80)).toMatchObject({ status: 400, body: { error: "bad_receiver" } });
      for (const wallet of ["nope", undefined, "0x12"]) expect(await t.post("/v1/messages/send", send({ wallet })), String(wallet)).toMatchObject({ status: 400, body: { error: "bad_wallet" } });
      expect((await t.post("/v1/messages/send", send({ data: "0x" }))).status).toBe(200);
      // the cap is what one 12,000-byte log line holds after base64 (the size proved kept)
      expect(MAX_MESSAGE_BYTES).toBe(8192);
      expect((await t.post("/v1/messages/send", send({ data: `0x${"ab".repeat(MAX_MESSAGE_BYTES)}` }))).status).toBe(200);
    });

    it("answers 403 for a direction whose switch is off, as recording does, and builds nothing", async () => {
      const noOut = await setup({ env: { AGGLAYER_OUTBOUND_ENABLED: "false" } });
      expect(await noOut.post("/v1/messages/send", send())).toMatchObject({ status: 403, body: { error: "outbound_disabled" } });
      expect(await noOut.post("/v1/messages/send", send({ from: SEPOLIA, to: ROME }))).toMatchObject({ status: 200 });
      const noIn = await setup({ env: { AGGLAYER_INBOUND_ENABLED: "false" } });
      expect(await noIn.post("/v1/messages/send", send({ from: SEPOLIA, to: ROME }))).toMatchObject({ status: 403, body: { error: "inbound_disabled" } });
      expect(await noIn.post("/v1/messages/send", send())).toMatchObject({ status: 200 });
      expect(noOut.calls.filter((c) => c.networkId === ROME)).toEqual([]);
    });

    it("is 409 bridge_paused for a paused source bridge, and 409 send_would_fail with the node's words when the send would revert", async () => {
      const paused = await setup({ world: { paused: [ROME] } });
      expect(await paused.post("/v1/messages/send", send())).toMatchObject({ status: 409, body: { error: "bridge_paused" } });
      const reverts = await setup({ fail: ({ selector }) => (SEND_SELECTORS.includes(selector) ? new CallReverted("execution reverted: NoValueInMessagesOnGasTokenNetworks") : undefined) });
      const res = await reverts.post("/v1/messages/send", send());
      expect(res).toMatchObject({ status: 409, body: { error: "send_would_fail" } });
      expect(res.body.message).toContain("NoValueInMessagesOnGasTokenNetworks");
      expect(res.body.steps).toBeUndefined();
      const refused = await setup({ fail: ({ selector }) => (SEND_SELECTORS.includes(selector) ? new NodeRefused("refused", "Too many CU for atomic transaction are needed") : undefined) });
      expect(await refused.post("/v1/messages/send", send())).toMatchObject({ status: 409, body: { error: "send_would_fail" } });
    });

    it("warns, and does not refuse, when the receiver has no code on the destination", async () => {
      const t = await setup({ noCode: [NO_CODE] });
      const res = await t.post("/v1/messages/send", send({ receiver: NO_CODE }));
      expect(res.status).toBe(200);
      expect(res.body.warnings).toEqual(["receiver_has_no_code"]);
      expect(res.body.steps).toHaveLength(1);
    });

    it("builds the send without simulating when the backend has no node for the source, and leaves the cost out when the node gives no estimate", async () => {
      const t = await setup({ noNode: true });
      const res = await t.post("/v1/messages/send", send());
      expect(res.status).toBe(200);
      expect(res.body.steps).toHaveLength(1);
      expect(res.body).not.toHaveProperty("cost");
      const quiet = await setup({ noEstimate: true });
      const bare = await quiet.post("/v1/messages/send", send());
      expect(bare.status).toBe(200);
      expect(bare.body).not.toHaveProperty("cost");
      expect(quiet.calls.some((c) => SEND_SELECTORS.includes(c.selector))).toBe(true);
    });
  });

  describe("every route", () => {
    it("answers no-store, and is rate limited", async () => {
      const t = await setup({ limit: { max: 3, windowMs: 60_000 } });
      const m = await t.add({ origin: ROME, destination: SEPOLIA, status: "ready_to_claim" });
      for (const [method, url] of [["GET", "/v1/messages?wallet=" + CONTRACT], ["GET", `/v1/messages/${m.id}`]] as const) {
        const res = await t.app.inject({ method, url });
        expect(res.headers["cache-control"], url).toBe("no-store");
      }
      const t2 = await setup({ limit: { max: 2, windowMs: 60_000 } });
      expect((await t2.get(`/v1/messages?wallet=${CONTRACT}`)).status).toBe(200);
      expect((await t2.get(`/v1/messages?wallet=${CONTRACT}`)).status).toBe(200);
      expect(await t2.get(`/v1/messages?wallet=${CONTRACT}`)).toMatchObject({ status: 429, body: { error: "rate_limited" } });
      // sends, claims and reads each have their own count
      expect((await t2.post("/v1/messages/send", {})).status).toBe(400);
      expect((await t2.post("/v1/messages", {})).status).toBe(400);
      expect(await t2.post("/v1/messages", {})).toMatchObject({ status: 429, body: { error: "rate_limited" } });
      expect(await t2.post("/v1/messages/send", {})).toMatchObject({ status: 429 });
      expect((await t2.get(`/v1/messages/${m.id}/claim`)).status).not.toBe(429);
      expect((await t2.post("/v1/messages/claims", {})).status).toBe(400);
      expect((await t2.get(`/v1/messages/${m.id}/proof`)).status).toBe(429);
    });

    it("leaves /v1/transfers answering what it answers today for a message row", async () => {
      const t = await setup();
      const sender = addr();
      const m = await t.add({ sender, receiver: CONTRACT, status: "ready_to_claim" });
      const one = (await t.get(`/v1/transfers/${m.id}`)).body.transfer;
      expect(one).toMatchObject({ id: m.id, recipient: CONTRACT, status: "ready_to_claim", message: { origin: { networkId: SEPOLIA, address: sender }, dataHash: keccak256(DATA) } });
      expect(one).not.toHaveProperty("token");
      expect((await t.get(`/v1/transfers?wallet=${CONTRACT}`)).body.items.some((x: Body) => x.id === m.id)).toBe(true);
    });
  });
});
