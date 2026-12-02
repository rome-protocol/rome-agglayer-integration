// A deposit is `posted` when the page or the API posted it (POST /v1/transfers, the messages API), with or without the Solana hint; a row only the worker's recorder made is not. The auto-claim of deposits takes only a posted row.
import { describe, expect, it } from "vitest";
import { recordDeposit, type RecordDeps } from "../src/api/record.js";
import { CHAINS, ETH_BRIDGE, OTHER_BRIDGE, ROME, ROME_BRIDGE, SENDER, SEPOLIA, TOKEN, bridgeLog, hash, makeService, memoryStore, receiptOf } from "./messages-helpers.js";

const tokenIn = (count: number) => bridgeLog(ETH_BRIDGE, { origin: SEPOLIA, from: TOKEN, destination: ROME, to: SENDER, amount: 500n, count });
function deps() {
  const store = memoryStore();
  const tx = hash(1);
  const receipts = new Map([[`${SEPOLIA}:${tx}`, receiptOf(tx, [tokenIn(21)])]]);
  const d: RecordDeps = {
    store, receipts: { receipt: async (n: number, h: string) => receipts.get(`${n}:${h}`) ?? null },
    bridgeAddress: async (n: number) => ({ [ROME]: ROME_BRIDGE, [SEPOLIA]: ETH_BRIDGE, 9: OTHER_BRIDGE })[n] as `0x${string}` ?? null,
    chains: { get: async (n: number) => ({ chain: CHAINS.find((c) => c.networkId === n) ?? null, stale: false }) }, romeNetworkId: ROME, switches: { messages: false },
  };
  return { store, d, tx };
}

describe("the posted marker", () => {
  it("a row the recorder made is not posted", async () => {
    const { store, d, tx } = deps();
    await recordDeposit(d, { networkId: SEPOLIA, txHash: tx });
    expect(store.rows[0]!.posted).toBe(false);
    expect(store.inserts[0]).not.toHaveProperty("posted");
  });

  it("a row a post made is posted, with or without the Solana hint", async () => {
    for (const solana of [undefined, "11111111111111111111111111111112"]) {
      const { store, d, tx } = deps();
      await recordDeposit(d, { networkId: SEPOLIA, txHash: tx, posted: true, ...(solana && { solana }) });
      expect(store.rows[0]!.posted).toBe(true);
    }
  });

  it("a post that comes after the recorder's row marks it posted (any post, with or without the hint), once, and the recorder after a post never takes it back", async () => {
    const { store, d, tx } = deps();
    await recordDeposit(d, { networkId: SEPOLIA, txHash: tx }); // the recorder, 15 s later than the send
    expect(store.rows[0]!.posted).toBe(false);
    const [again] = await recordDeposit(d, { networkId: SEPOLIA, txHash: tx, posted: true });
    expect(again!.created).toBe(false);
    expect(again!.transfer.posted).toBe(true);
    expect(store.rows[0]!.posted).toBe(true);
    await recordDeposit(d, { networkId: SEPOLIA, txHash: tx }); // the recorder again
    expect(store.rows[0]!.posted).toBe(true);
  });

  it("a recorder pass over a row a post already made changes nothing", async () => {
    const { store, d, tx } = deps();
    await recordDeposit(d, { networkId: SEPOLIA, txHash: tx, posted: true });
    const calls: string[] = [];
    const wrapped = { ...store, markPosted: async (id: string) => { calls.push(id); return store.markPosted(id); } };
    await recordDeposit({ ...d, store: wrapped as never }, { networkId: SEPOLIA, txHash: tx, posted: true });
    expect(calls).toEqual([]); // already posted: no write
  });

  it("POST /v1/transfers posts the row: the service marks it, whatever the body's hint says", async () => {
    const tx = hash(7);
    const t = makeService({ messages: false, receipts: new Map([[`${SEPOLIA}:${tx}`, receiptOf(tx, [tokenIn(31)])]]) });
    await t.service.create({ networkId: SEPOLIA, txHash: tx });
    expect(t.store.rows[0]!.posted).toBe(true);
  });
});
