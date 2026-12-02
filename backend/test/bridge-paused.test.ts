import { describe, expect, it, vi } from "vitest";
import type { AggkitReads, BridgeLeaf, ClaimProof } from "../src/aggkit/client.js";
import type { TransferStore } from "../src/transfers/store.js";
import type { Transfer } from "../src/transfers/types.js";
import { createBridgePause } from "../src/api/bridgepause.js";
import { bridgeServiceUrlFor } from "../src/config.js";
import { createCache } from "../src/db/cache.js";
import { CallReverted } from "../src/routes/reader.js";
import { ETH_BRIDGE, RECEIVE_ENV, WSOL_WRAPPER, XL_BRIDGE, XL_SERVICE, XLAYER_ENV, fakeRedis, makeApi, multiChainEnv } from "./api-helpers.js";
import { EVM_WALLET, RECIPIENT, SOLANA_ROME_ADDRESS, SOLANA_WALLET, emptyWorld, fakeReads, type World } from "./routes-helpers.js";
import { workerBridgeAbi } from "../src/worker/abis.js";

// Lesson 15 of the AggLayer bridge study: AgglayerBridge has isEmergencyState (public); while it is true, bridgeAsset, claimAsset and claimMessage revert.
// The quote and the claim route read it (one cached read per chain) and say so, instead of handing the wallet a transaction that cannot go through.
// Lesson 7: a chain whose switch is OFF still answers a claim for a transfer already under way.

describe("createBridgePause", () => {
  const setup = (answer: () => Promise<boolean>) => {
    const redis = fakeRedis();
    const reads: Array<{ networkId: number; to: string; fn: string }> = [];
    const pause = createBridgePause({
      cache: createCache(redis.redis),
      bridgeAddress: async (n) => (n === 5 ? null : ETH_BRIDGE),
      read: (async (networkId: number, to: string, abi: unknown, fn: string) => {
        expect(abi).toBe(workerBridgeAbi);
        reads.push({ networkId, to, fn });
        return answer();
      }) as never,
    });
    return { pause, reads, redis };
  };

  it("reads isEmergencyState on the chain's bridge, and keeps the answer 30 seconds", async () => {
    const t = setup(async () => true);
    expect(await t.pause.isPaused(0)).toBe(true);
    expect(await t.pause.isPaused(0)).toBe(true);
    expect(t.reads).toEqual([{ networkId: 0, to: ETH_BRIDGE, fn: "isEmergencyState" }]);
    expect(t.redis.ttls.get("agglayer:bridge-paused:0")).toBe(30);
    t.redis.advance(31);
    await t.pause.isPaused(0);
    expect(t.reads).toHaveLength(2);
  });

  it("an unpaused bridge is cached too (false is an answer)", async () => {
    const t = setup(async () => false);
    expect(await t.pause.isPaused(0)).toBe(false);
    expect(await t.pause.isPaused(0)).toBe(false);
    expect(t.reads).toHaveLength(1);
  });

  it("a chain whose bridge is not known, a bridge without the view, and a node that does not answer are not 'paused': nothing is known", async () => {
    expect(await setup(async () => true).pause.isPaused(5)).toBe(false);
    expect(await setup(async () => Promise.reject(new CallReverted("execution reverted"))).pause.isPaused(0)).toBe(false);
    const down = setup(async () => Promise.reject(new Error("the node did not answer")));
    expect(await down.pause.isPaused(0)).toBe(false);
    // An outage is not kept: the next ask reads again.
    await down.pause.isPaused(0);
    expect(down.reads).toHaveLength(2);
  });
});

describe("the quote while a bridge is paused", () => {
  const OUT = (over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "out", token: WSOL_WRAPPER, destination: "0", amount: "1500000000", ...over });
  const IN = "/v1/quote?" + new URLSearchParams({ direction: "in", source: "39", token: "0x00000000000000000000000000000000000000e1", originNetwork: "39", originToken: "0x00000000000000000000000000000000000000e1", amount: "1000" });
  const api = (world: Partial<World>) => {
    const chain = fakeReads({ ...emptyWorld(), ...world });
    return { chain, ...makeApi({ reads: chain.reads, warmRoutes: true, env: multiChainEnv(XLAYER_ENV) }) };
  };

  it("out to a chain whose bridge is paused: refused with the plain reason, and no bridge service is asked", async () => {
    const t = api({ paused: [0] });
    const { status, body } = await t.get(OUT());
    expect([status, body.error, body.message]).toEqual([409, "bridge_paused", "Ethereum Sepolia's bridge is paused."]);
    // The page words the code from its fields: the chain comes as a field, never read out of the API's text.
    expect(body.chain).toBe("Ethereum Sepolia");
    expect(t.aggkit.state.calls).toBe(0);
  });

  it("out from Rome while Rome's own bridge is paused: refused, and it names Rome", async () => {
    const t = api({ paused: [7] });
    const { status, body } = await t.get(OUT());
    expect([status, body.error, body.message]).toEqual([409, "bridge_paused", "Rome Hadrian's bridge is paused."]);
  });

  it("in from a chain whose bridge is paused: refused too (the deposit would revert there)", async () => {
    const t = api({ paused: [39] });
    const { status, body } = await t.get(IN);
    expect([status, body.error, body.message]).toEqual([409, "bridge_paused", "X Layer testnet's bridge is paused."]);
  });

  it("no bridge paused: the quote is what it was, and the pause read is made once for the next quote too", async () => {
    const t = api({});
    expect((await t.get(OUT())).status).toBe(200);
    expect(t.chain.pauseCalls.map((c) => c.networkId).sort()).toEqual([0, 7]);
    expect((await t.get(OUT({ amount: "1500000001" }))).status).toBe(200);
    expect(t.chain.pauseCalls).toHaveLength(2);
  });

  it("a node that cannot be asked does not stop the quote: the pause is said only when it is known", async () => {
    const t = api({ pausedReadDown: true });
    expect((await t.get(OUT())).status).toBe(200);
  });
});

describe("the claim route while the destination's bridge is paused", () => {
  const XL_ORIGIN = 7;
  const row = (over: Partial<Transfer> = {}): Transfer => ({
    id: "00000000-0000-4000-8000-0000000000bb", direction: "out", originNetwork: XL_ORIGIN, destinationNetwork: 39, depositCount: 3, userAddress: EVM_WALLET, recipientAddress: RECIPIENT,
    tokenOriginNetwork: XL_ORIGIN, tokenAddress: WSOL_WRAPPER, amount: "1000", sourceTxHash: `0x${"1".padStart(64, "0")}`, toSolanaWallet: false, fromSolanaWallet: false, bridgeKind: "agglayer",
    stages: {}, status: "ready_to_claim", needsAttention: false, attentionReason: null, claimTxHash: null, createdAt: new Date(0), updatedAt: new Date(0), ...over,
  });
  const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
  /** A bridge service that has everything the claim needs, and counts what it is asked. */
  const service = () => {
    const leaf: BridgeLeaf = {
      depositCount: 3, txHash: "0x01", blockTimestamp: 1, blockFinalized: true, leafType: 0, globalIndex: 3n, originNetwork: XL_ORIGIN, originAddress: WSOL_WRAPPER, destinationNetwork: 39, destinationAddress: RECIPIENT, amount: 1000n, metadata: "0x",
    };
    const proof: ClaimProof = { proofLocal: Array.from({ length: 32 }, () => hash(1)), proofRollup: Array.from({ length: 32 }, () => hash(2)), mainnetExitRoot: hash(3), rollupExitRoot: hash(4) };
    return {
      bridge: vi.fn(async () => leaf), l1InfoTreeIndex: vi.fn(async () => 9 as number | undefined),
      injectedLeaf: vi.fn(async () => ({ index: 12, blockNumber: 60, timestamp: 2100, injectedAt: 2200 })), claimProof: vi.fn(async () => proof), settlements: vi.fn(async () => []),
    } satisfies AggkitReads;
  };
  const setup = (world: Partial<World>, env = multiChainEnv(XLAYER_ENV), t: Transfer = row()) => {
    const store = { get: async () => t } as unknown as TransferStore;
    const chain = fakeReads({ ...emptyWorld(), ...world });
    const svc = service();
    return { chain, svc, ...makeApi({ store, reads: chain.reads, readsFor: () => svc, warmRoutes: true, env }) };
  };

  it("a claim on a chain whose bridge is paused: 409 bridge_paused, the plain reason, no proof asked and no step given", async () => {
    const t = setup({ paused: [39] });
    const { status, body } = await t.get(`/v1/transfers/${row().id}/claim`);
    expect([status, body.error, body.message]).toEqual([409, "bridge_paused", "X Layer testnet's bridge is paused."]);
    expect(body.steps).toBeUndefined();
    expect(t.svc.claimProof).not.toHaveBeenCalled();
    expect(t.svc.injectedLeaf).not.toHaveBeenCalled();
  });

  it("a claim that was already made is still said to be made, paused or not", async () => {
    const t = setup({ paused: [39], claimedOnChain: true });
    const { status, body } = await t.get(`/v1/transfers/${row().id}/claim`);
    expect([status, body.steps, body.message]).toEqual([200, [], "This transfer was already claimed on X Layer testnet."]);
  });

  it("not paused: the claim step, as before (the read is made once and kept)", async () => {
    const t = setup({});
    const first = await t.get(`/v1/transfers/${row().id}/claim`);
    expect([first.status, first.body.steps]).toMatchObject([200, [{ id: "claim", to: XL_BRIDGE, networkId: 39 }]]);
    await t.get(`/v1/transfers/${row().id}/claim`);
    expect(t.chain.pauseCalls).toHaveLength(1);
  });

  it("a transfer to Rome that is ready to claim is refused the same way while Rome's bridge is paused", async () => {
    const t = setup({ paused: [7] }, multiChainEnv(XLAYER_ENV), row({ originNetwork: 39, destinationNetwork: 7, direction: "in", status: "ready_to_claim" }));
    const { status, body } = await t.get(`/v1/transfers/${row().id}/claim`);
    expect([status, body.error, body.message]).toEqual([409, "bridge_paused", "Rome Hadrian's bridge is paused."]);
  });

  it("Receive on: a Solana receiver's claim on Rome is refused the same way while Rome's bridge is paused, and nothing is built", async () => {
    const toWallet = row({ originNetwork: 0, destinationNetwork: 7, direction: "in", status: "ready_to_claim", toSolanaWallet: true, userAddress: SOLANA_ROME_ADDRESS, recipientAddress: SOLANA_ROME_ADDRESS });
    const t = setup({ paused: [7] }, { ...multiChainEnv(XLAYER_ENV), ...RECEIVE_ENV }, toWallet);
    const { status, body } = await t.get(`/v1/transfers/${toWallet.id}/claim?solanaWallet=${SOLANA_WALLET}`);
    expect([status, body.error, body.message]).toEqual([409, "bridge_paused", "Rome Hadrian's bridge is paused."]);
    expect(body.steps).toBeUndefined();
    expect(t.svc.claimProof).not.toHaveBeenCalled();
  });
});

describe("lesson 7: a claim to a chain whose switch is OFF still answers for a transfer already under way", () => {
  const OFF = multiChainEnv({ ...XLAYER_ENV, enabled: false });
  const t = row39();

  function row39(): Transfer {
    return {
      id: "00000000-0000-4000-8000-0000000000cc", direction: "out", originNetwork: 7, destinationNetwork: 39, depositCount: 5, userAddress: EVM_WALLET, recipientAddress: RECIPIENT,
      tokenOriginNetwork: 7, tokenAddress: WSOL_WRAPPER, amount: "1000", sourceTxHash: `0x${"2".padStart(64, "0")}`, toSolanaWallet: false, fromSolanaWallet: false, bridgeKind: "agglayer",
      stages: {}, status: "ready_to_claim", needsAttention: false, attentionReason: null, claimTxHash: null, createdAt: new Date(0), updatedAt: new Date(0),
    };
  }

  it("the chain is hidden from the app's list, and its transfer's claim still gets its step", async () => {
    const store = { get: async () => t } as unknown as TransferStore;
    const chain = fakeReads(emptyWorld());
    const hashN = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
    const svc: AggkitReads = {
      bridge: async () => ({ depositCount: 5, txHash: "0x01", blockTimestamp: 1, blockFinalized: true, leafType: 0, globalIndex: 5n, originNetwork: 7, originAddress: WSOL_WRAPPER, destinationNetwork: 39, destinationAddress: RECIPIENT, amount: 1000n, metadata: "0x" }),
      l1InfoTreeIndex: async () => 9, injectedLeaf: async () => ({ index: 12, blockNumber: 60, timestamp: 2100, injectedAt: 2200 }),
      claimProof: async () => ({ proofLocal: Array.from({ length: 32 }, () => hashN(1)), proofRollup: Array.from({ length: 32 }, () => hashN(2)), mainnetExitRoot: hashN(3), rollupExitRoot: hashN(4) }), settlements: async () => [],
    };
    const api = makeApi({ store, reads: chain.reads, readsFor: () => svc, warmRoutes: true, env: OFF });
    expect((await api.get("/v1/chains")).body.chains.map((c: { networkId: number }) => c.networkId)).not.toContain(39);
    const { status, body } = await api.get(`/v1/transfers/${t.id}/claim`);
    expect(status).toBe(200);
    expect(body.steps).toMatchObject([{ id: "claim", kind: "evm-tx", networkId: 39, to: XL_BRIDGE }]);
    // The claim's proof comes from the chain's own bridge service: an OFF chain keeps it.
    expect(bridgeServiceUrlFor(api.config, 39)).toBe(XL_SERVICE);
  });
});
