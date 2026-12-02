import { describe, expect, it, vi } from "vitest";
import { createTransferService, type TransferDeps } from "../src/api/transfers.js";
import { createCache } from "../src/db/cache.js";
import type { Transfer, TransferStatus } from "../src/transfers/types.js";
import { fakeRedis } from "./api-helpers.js";

// A transfer the store still shows ready to claim, whose claim the destination's bridge already records (the person's own claim, a chain's bot, another page), is shown as claimed and is not offered for a claim ("ready to claim", then "already claimed").
const ROME = 7;
const BRIDGE = `0x${"b1".repeat(20)}` as const;
const chain = (networkId: number, name: string) => ({ networkId, name, kind: "agglayer", explorerUrl: null });

function row(over: Partial<Transfer> & { id: string; status: TransferStatus }): Transfer {
  return {
    direction: "in", originNetwork: 0, destinationNetwork: ROME, depositCount: 1, userAddress: `0x${"11".repeat(20)}`, recipientAddress: `0x${"11".repeat(20)}`, tokenOriginNetwork: 0, tokenAddress: `0x${"00".repeat(20)}`,
    amount: "1000", sourceTxHash: `0x${"22".repeat(32)}`, toSolanaWallet: false, fromSolanaWallet: false, bridgeKind: "agglayer", stages: {}, needsAttention: false, createdAt: new Date(0), updatedAt: new Date(0), ...over,
  } as Transfer;
}

function service(rows: Transfer[], claimed: (depositCount: number) => boolean | Error | undefined) {
  const read = vi.fn(async (_n: number, _to: string, _abi: unknown, _fn: string, args: readonly unknown[]) => {
    const r = claimed(args[0] as number);
    if (r instanceof Error) throw r;
    return r;
  });
  const store = {
    insert: vi.fn(), markSolanaWallet: vi.fn(), markFromSolanaWallet: vi.fn(), markPosted: vi.fn(), bySourceTx: vi.fn(),
    get: vi.fn(async (id: string) => rows.find((t) => t.id === id) ?? null),
    history: vi.fn(async () => ({ items: rows })),
    claimablePage: vi.fn(async () => ({ items: rows.filter((t) => t.status === "ready_to_claim" || (t.status === "claimed" && t.toSolanaWallet)), nextCursor: null })),
  };
  const deps = {
    store, receipts: {}, bridgeAddress: async () => BRIDGE, romeNetworkId: ROME, switches: {},
    chains: { list: async () => ({ chains: [chain(0, "Ethereum Sepolia"), chain(ROME, "Rome")], stale: false }), get: async (id: number) => ({ chain: chain(id, `Network ${id}`), stale: false }) },
    coins: { coinOf: async () => null }, tokens: { list: async () => ({ tokens: [] }) },
    claim: { cache: createCache(fakeRedis().redis), read, readsFor: () => undefined, route: vi.fn(), paused: async () => false },
  } as unknown as TransferDeps;
  return { api: createTransferService(deps), read, store };
}

describe("a transfer's status follows the chain's record of the claim", () => {
  it("shows a row the store still has as ready to claim as claimed once the destination's bridge says it is claimed, and drops it from the claimable list", async () => {
    const rows = [row({ id: "done", status: "ready_to_claim", depositCount: 5 }), row({ id: "open", status: "ready_to_claim", depositCount: 6 })];
    const { api, read } = service(rows, (n) => n === 5);
    const all = (await api.list(`0x${"11".repeat(20)}`, undefined)).items;
    expect(all.map((t) => [t.id, t.status])).toEqual([["done", "claimed"], ["open", "ready_to_claim"]]);
    const claimable = (await api.list(`0x${"11".repeat(20)}`, undefined, "claimable")).items;
    expect(claimable.map((t) => t.id)).toEqual(["open"]);
    expect(read).toHaveBeenCalledWith(ROME, BRIDGE, expect.anything(), "isClaimed", [5, 0]);
    expect((await api.get("done")).status).toBe("claimed");
  });

  it("never shows a Solana receiver's claim on the chain as claimed (to move): its Receive is recording at ready_to_claim until the worker reads where the tokens are", async () => {
    const { api } = service([row({ id: "sol", status: "ready_to_claim", depositCount: 8, toSolanaWallet: true })], () => true);
    const claimable = (await api.list(`0x${"11".repeat(20)}`, undefined, "claimable")).items;
    expect(claimable.map((t) => [t.id, t.status, t.recording])).toEqual([["sol", "ready_to_claim", true]]);
    expect((await api.get("sol")).status).toBe("ready_to_claim");
  });

  it("leaves the stored status when the chain cannot be read or says not claimed, and reads only rows that wait for their claim", async () => {
    const rows = [row({ id: "down", status: "ready_to_claim", depositCount: 1 }), row({ id: "no", status: "ready_to_claim", depositCount: 2 }), row({ id: "sent", status: "sent", depositCount: 3 }), row({ id: "recv", status: "received", depositCount: 4 })];
    const { api, read } = service(rows, (n) => (n === 1 ? new Error("node down") : false));
    const all = (await api.list(`0x${"11".repeat(20)}`, undefined)).items;
    expect(all.map((t) => [t.id, t.status])).toEqual([["down", "ready_to_claim"], ["no", "ready_to_claim"], ["sent", "sent"], ["recv", "received"]]);
    expect(read.mock.calls.map((c) => c[4])).toEqual(expect.arrayContaining([[1, 0], [2, 0]]));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("reads the chain once for a row within the cache window", async () => {
    const { api, read } = service([row({ id: "a", status: "ready_to_claim", depositCount: 9 })], () => false);
    await api.get("a");
    await api.get("a");
    expect(read).toHaveBeenCalledTimes(1);
  });
});
