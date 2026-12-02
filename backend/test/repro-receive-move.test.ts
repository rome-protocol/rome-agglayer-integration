import { PublicKey } from "@solana/web3.js";
import { describe, expect, it, vi } from "vitest";
import { syntheticAddress } from "@rome-protocol/sdk";
import { createTransferService, type TransferDeps } from "../src/api/transfers.js";
import { createCache } from "../src/db/cache.js";
import type { Transfer } from "../src/transfers/types.js";
import { fakeRedis } from "./api-helpers.js";

// Transfer aa7b9c74 on Hadrian (2026-11-19): the person's Receive (claim + move in one Solana transaction) landed at ~15:46:45Z; the worker recorded
// claimed and received only at 15:47:41Z. In that gap the read path must not present the row as `claimed` (the page reads that as "Ready to move").
const ROME = 74;
const BRIDGE = `0x${"b1".repeat(20)}` as const;
// A Solana wallet derived here, so no address literal sits in a test.
const WALLET = new PublicKey(new Uint8Array(32).fill(5)).toBase58();
const ROME_ADDR = syntheticAddress(WALLET).toLowerCase();
const chain = (networkId: number, name: string) => ({ networkId, name, kind: networkId === ROME ? "rome" : "ethereum", explorerUrl: null });

const base = {
  direction: "in", originNetwork: 0, destinationNetwork: ROME, depositCount: 42, userAddress: ROME_ADDR, recipientAddress: ROME_ADDR, tokenOriginNetwork: Number(ROME),
  tokenAddress: `0x${"80".repeat(20)}`, amount: "10000000", sourceTxHash: `0x${"22".repeat(32)}`, fromSolanaWallet: false, bridgeKind: "agglayer",
  status: "ready_to_claim", stages: { ready_to_claim: { txHash: null, at: new Date("2026-11-19T15:46:05.186Z") } }, needsAttention: false, createdAt: new Date(0), updatedAt: new Date(0),
};
const solRow = { ...base, id: "aa7b9c74-4ac3-4f24-9298-49dd13c402ea", toSolanaWallet: true } as unknown as Transfer;
const evmRow = { ...base, id: "evm-row", toSolanaWallet: false, userAddress: `0x${"11".repeat(20)}`, recipientAddress: `0x${"11".repeat(20)}` } as unknown as Transfer;

function service(rows: Transfer[]) {
  // The claim is on the chain: isClaimed answers true.
  const read = vi.fn(async () => true);
  const store = {
    insert: vi.fn(), markSolanaWallet: vi.fn(), markFromSolanaWallet: vi.fn(), markPosted: vi.fn(), bySourceTx: vi.fn(),
    get: vi.fn(async (id: string) => rows.find((r) => r.id === id) ?? null), history: vi.fn(async () => ({ items: rows })), claimablePage: vi.fn(async () => ({ items: rows, nextCursor: null })),
  };
  const deps = {
    store, receipts: {}, bridgeAddress: async () => BRIDGE, romeNetworkId: ROME, switches: {},
    chains: { list: async () => ({ chains: [chain(0, "Ethereum Sepolia"), chain(ROME, "Rome Hadrian")], stale: false }), get: async (id: number) => ({ chain: chain(id, id === ROME ? "Rome Hadrian" : "Ethereum Sepolia"), stale: false }) },
    coins: { coinOf: async () => null }, tokens: { list: async () => ({ tokens: [] }) },
    claim: { cache: createCache(fakeRedis().redis), read, readsFor: () => undefined, route: vi.fn(), paused: async () => false, receive: vi.fn() },
  } as unknown as TransferDeps;
  return createTransferService(deps);
}

describe("a Solana wallet's Receive on the chain, the record still at ready_to_claim", () => {
  it("is presented as recording at ready_to_claim, never as claimed, on the read and in both lists", async () => {
    const api = service([solRow]);
    const one = await api.get(solRow.id);
    expect([one.status, one.recording, one.toSolanaWallet]).toEqual(["ready_to_claim", true, true]);
    for (const status of ["claimable", undefined] as const) {
      const items = (await api.list(WALLET, undefined, status)).items;
      expect(items.map((t) => [t.id, t.status, t.recording])).toEqual([[solRow.id, "ready_to_claim", true]]);
    }
  });
  it("the claim route says the same: nothing to sign, state recording", async () => {
    const answer = await service([solRow]).claim(solRow.id, WALLET);
    expect([answer.steps, answer.state, answer.transfer.status, answer.transfer.recording]).toEqual([[], "recording", "ready_to_claim", true]);
  });
  it("an EVM address's row is unchanged: claimed once the chain says so, and no recording mark", async () => {
    const one = await service([evmRow]).get(evmRow.id);
    expect([one.status, one.recording]).toEqual(["claimed", undefined]);
  });
});
