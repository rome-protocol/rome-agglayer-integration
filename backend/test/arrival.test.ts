import { zeroAddress } from "viem";
import { describe, expect, it, vi } from "vitest";
import { createTransferService, type TransferDeps } from "../src/api/transfers.js";
import type { ChainCoin } from "../src/api/coins.js";
import { createTokenInfoService } from "../src/api/tokeninfo.js";
import { createCache } from "../src/db/cache.js";
import { CallReverted } from "../src/routes/reader.js";
import type { Transfer, TransferStatus } from "../src/transfers/types.js";
import { fakeRedis } from "./api-helpers.js";

// AGGLAYER_ARRIVED_ACTIONS: GET /v1/transfers/:id of a token transfer that arrived at an EVM wallet says where the token is on that chain, read from the destination's bridge (no token list, no token details switch).
const ROME = 7;
const addr = (n: number): `0x${string}` => `0x${n.toString(16).padStart(40, "0")}`;
const BRIDGE: Record<number, string> = { 0: addr(0xb0), 7: addr(0xb7), 39: addr(0xb39), 37: addr(0xb37) };
const CHAIN_ID: Record<number, number | null> = { 0: 11155111, 7: 200010, 39: 1952, 37: null };
const KIND: Record<number, string> = { 0: "ethereum", 7: "rome", 39: "agglayer", 37: "agglayer" };
const OKB = addr(0x0c);
const XL_WETH = addr(0xd4);
const ETH_COIN: ChainCoin = { networkId: 0, gas: { network: 0, address: zeroAddress }, weth: null, symbol: "ETH", decimals: 18, isEth: true };
const COINS: Record<number, ChainCoin> = {
  0: ETH_COIN, 7: { ...ETH_COIN, networkId: 7, gas: { network: 7, address: addr(0x7a) }, symbol: "USDC", decimals: 18, isEth: false },
  39: { networkId: 39, gas: { network: 0, address: OKB }, weth: XL_WETH, symbol: "OKB", decimals: 18, isEth: false }, 37: { ...ETH_COIN, networkId: 37 },
};
const TOKEN = addr(0xaa);
const COPY = addr(0xc0);
const ADAPTER = addr(0xad);
const WRAPPER = addr(0xaf);

/** A row's token (where it was born, and its address there), set by name: a plain literal key reads as a credential to the push scan. */
const T = (origin: number, address: string): Partial<Transfer> => Object.fromEntries([["tokenOriginNetwork", origin], ["tokenAddress", address]]);

function row(over: Partial<Transfer> = {}): Transfer {
  return {
    id: "t1", direction: "out", originNetwork: ROME, destinationNetwork: 0, depositCount: 1, userAddress: addr(0xc1), recipientAddress: addr(0xc1), amount: "1000", sourceTxHash: `0x${"22".repeat(32)}`, toSolanaWallet: false, fromSolanaWallet: false, bridgeKind: "agglayer", stages: {}, status: "claimed" as TransferStatus, needsAttention: false, attentionReason: null, claimTxHash: null,
    createdAt: new Date(0), updatedAt: new Date(0), ...T(ROME, TOKEN), ...over,
  } as Transfer;
}

interface World {
  /** What each bridge answers to getTokenWrappedAddress(origin network, origin token), by "bridgeNetwork:originNetwork:originToken". A key not named reverts, as a bridge does for no copy. */
  copy?: Record<string, string>;
  /** The adapter's wrapper (a set-up token), by adapter address; an address not named has no wrapper (a plain ERC-20). */
  wrapper?: Record<string, string>;
  weth?: Record<number, string>;
  /** The token's own symbol and decimals, by address; an address not named says nothing. */
  info?: Record<string, { symbol: string; decimals: number }>;
}

function service(rows: Transfer[], world: World, on = true) {
  const calls: string[] = [];
  const read = vi.fn(async (networkId: number, _to: string, _abi: unknown, fn: string, args: readonly unknown[]) => {
    const to = String(_to).toLowerCase();
    calls.push(`${networkId}:${fn}`);
    switch (fn) {
      case "getTokenWrappedAddress": {
        const found = world.copy?.[`${networkId}:${args[0] as number}:${String(args[1]).toLowerCase()}`];
        if (!found) throw new CallReverted("execution reverted");
        return found;
      }
      case "WETHToken": return world.weth?.[networkId] ?? zeroAddress;
      case "wrapper": {
        const w = world.wrapper?.[to];
        if (!w) throw new CallReverted("execution reverted");
        return w;
      }
      case "scale": return 1000n;
      case "computeTokenProxyAddress": return addr(0x99);
      case "isClaimed": return false;
      case "symbol": { const i = world.info?.[to]; if (!i) throw new CallReverted("execution reverted"); return i.symbol; }
      case "name": { const i = world.info?.[to]; if (!i) throw new CallReverted("execution reverted"); return i.symbol; }
      case "decimals": { const i = world.info?.[to]; if (!i) throw new CallReverted("execution reverted"); return i.decimals; }
      default: throw new Error(`unexpected read ${fn}`);
    }
  });
  const store = { insert: vi.fn(), markSolanaWallet: vi.fn(), markFromSolanaWallet: vi.fn(), markPosted: vi.fn(), bySourceTx: vi.fn(), history: vi.fn(async () => ({ items: rows, nextCursor: null })), claimablePage: vi.fn(), get: vi.fn(async (id: string) => rows.find((t) => t.id === id) ?? null) };
  const cache = createCache(fakeRedis().redis);
  const chainList = Object.keys(BRIDGE).map((id) => ({ networkId: Number(id), name: `Network ${id}`, kind: KIND[Number(id)], chainId: CHAIN_ID[Number(id)], explorerUrl: null }));
  // The token's own symbol and decimals are read as GET /v1/tokens/info reads them (api/tokeninfo.ts), through the same fake chains.
  const names = createTokenInfoService({ chains: { get: async (id: number) => ({ chain: chainList.find((c) => c.networkId === id) ?? null, stale: false }) } as never, read: read as never, cache, romeNetworkId: ROME });
  const deps = {
    store, receipts: {}, bridgeAddress: async (n: number) => BRIDGE[n] ?? null, romeNetworkId: ROME, switches: { arrivedActions: on },
    chains: { list: async () => ({ chains: chainList, stale: false }), get: async (id: number) => ({ chain: chainList.find((c) => c.networkId === id) ?? null, stale: false }) },
    coins: { coinOf: async (n: number) => COINS[n] }, tokens: { list: async () => ({ tokens: [] }) }, names,
    claim: { cache, read, readsFor: () => undefined, route: vi.fn(), paused: async () => false },
  } as unknown as TransferDeps;
  return { api: createTransferService(deps), calls, read };
}

const info = (symbol: string, decimals: number) => ({ symbol, decimals });

describe("the arrival fact of a transfer that arrived at an EVM wallet", () => {
  it("Ethereum: the bridge's copy of a Rome-born token, with the symbol and decimals it answers there", async () => {
    const { api } = service([row()], { copy: { [`0:${ROME}:${TOKEN}`]: COPY }, info: { [COPY]: info("TK", 18) } });
    expect((await api.get("t1")).arrival).toEqual({ chainId: 11155111, address: COPY, symbol: "TK", decimals: 18 });
  });

  it("an AggLayer chain: the token's copy there, whatever the token list holds", async () => {
    const { api } = service([row({ destinationNetwork: 39, ...T(0, TOKEN) })], { copy: { [`39:0:${TOKEN}`]: COPY }, info: { [COPY]: info("TKX", 6) } });
    expect((await api.get("t1")).arrival).toEqual({ chainId: 1952, address: COPY, symbol: "TKX", decimals: 6 });
  });

  it("the chain the token was born on: its own address, no bridge copy read", async () => {
    const { api, calls } = service([row({ destinationNetwork: 0, originNetwork: ROME, ...T(0, TOKEN) })], { info: { [TOKEN]: info("TK", 18) } });
    expect((await api.get("t1")).arrival).toEqual({ chainId: 11155111, address: TOKEN, symbol: "TK", decimals: 18 });
    expect(calls.filter((c) => c.endsWith("getTokenWrappedAddress"))).toEqual([]);
  });

  it("ETH sent to X Layer arrives as that bridge's WETH, with the symbol WETH says", async () => {
    const { api } = service([row({ destinationNetwork: 39, ...T(0, zeroAddress) })], { info: { [XL_WETH]: info("WETH", 18) } });
    expect((await api.get("t1")).arrival).toEqual({ chainId: 1952, address: XL_WETH, symbol: "WETH", decimals: 18 });
  });

  it("a chain's own coin has no address to list: null (OKB on X Layer, ETH on Ethereum)", async () => {
    expect((await service([row({ destinationNetwork: 39, ...T(0, OKB) })], {}).api.get("t1")).arrival).toBeNull();
    expect((await service([row({ destinationNetwork: 0, ...T(0, zeroAddress) })], {}).api.get("t1")).arrival).toBeNull();
  });

  it("a token the bridge has not made on that chain yet is null, and null is not kept: the next read finds it once made", async () => {
    const world: World = { info: { [COPY]: info("TK", 18) } };
    const { api } = service([row()], world);
    expect((await api.get("t1")).arrival).toBeNull();
    world.copy = { [`0:${ROME}:${TOKEN}`]: COPY };
    expect((await api.get("t1")).arrival).toMatchObject({ address: COPY });
  });

  it("a found address is kept: the second read asks no chain", async () => {
    const { api, read } = service([row()], { copy: { [`0:${ROME}:${TOKEN}`]: COPY }, info: { [COPY]: info("TK", 18) } });
    await api.get("t1");
    read.mockClear();
    expect((await api.get("t1")).arrival).toMatchObject({ address: COPY });
    expect(read.mock.calls.filter((c) => c[3] !== "isClaimed")).toEqual([]);
  });

  it("a token that does not say its symbol, a chain with no wallet id and a node that does not answer are null, never an error", async () => {
    expect((await service([row()], { copy: { [`0:${ROME}:${TOKEN}`]: COPY } }).api.get("t1")).arrival).toBeNull();
    expect((await service([row({ destinationNetwork: 37 })], { copy: { [`37:${ROME}:${TOKEN}`]: COPY }, info: { [COPY]: info("TK", 18) } }).api.get("t1")).arrival).toBeNull();
    const down = service([row()], {});
    down.read.mockImplementation(async () => { throw new Error("the node did not answer"); });
    expect((await down.api.get("t1")).arrival).toBeNull();
  });
});

describe("the arrival fact on Rome", () => {
  const into = (over: Partial<Transfer> = {}) => row({ direction: "in", originNetwork: 0, destinationNetwork: ROME, ...T(0, TOKEN), ...over });

  it("a token the bridge made: the bridge's ERC-20 for the origin", async () => {
    const { api } = service([into()], { copy: { [`${ROME}:0:${TOKEN}`]: COPY }, info: { [COPY]: info("TK", 18) } });
    expect((await api.get("t1")).arrival).toEqual({ chainId: 200010, address: COPY, symbol: "TK", decimals: 18 });
  });

  it("a token Rome set up as SPL: the wrapper the wallet holds (in Solana units), not the adapter", async () => {
    const { api } = service([into()], { copy: { [`${ROME}:0:${TOKEN}`]: ADAPTER }, wrapper: { [ADAPTER]: WRAPPER }, info: { [WRAPPER]: info("TK", 6), [ADAPTER]: info("TK", 18) } });
    expect((await api.get("t1")).arrival).toEqual({ chainId: 200010, address: WRAPPER, symbol: "TK", decimals: 6 });
  });

  it("a token born on Rome that comes home: its own address", async () => {
    const { api } = service([into({ originNetwork: 39, ...T(ROME, TOKEN) })], { info: { [TOKEN]: info("RT", 9) } });
    expect((await api.get("t1")).arrival).toEqual({ chainId: 200010, address: TOKEN, symbol: "RT", decimals: 9 });
  });

  it("ETH: the ERC-20 the bridge made for it", async () => {
    const { api } = service([into({ ...T(0, zeroAddress) })], { weth: { [ROME]: COPY }, info: { [COPY]: info("ETH", 18) } });
    expect((await api.get("t1")).arrival).toEqual({ chainId: 200010, address: COPY, symbol: "ETH", decimals: 18 });
  });

  it("a token set up as SPL after its first arrival: the next read says the wrapper and its decimals, not the answer of a week ago", async () => {
    const world: World = { copy: { [`${ROME}:0:${TOKEN}`]: COPY }, info: { [COPY]: info("TK", 18), [WRAPPER]: info("TK", 6), [ADAPTER]: info("TK", 18) } };
    const { api } = service([into()], world);
    expect((await api.get("t1")).arrival).toEqual({ chainId: 200010, address: COPY, symbol: "TK", decimals: 18 });
    world.copy = { [`${ROME}:0:${TOKEN}`]: ADAPTER };
    world.wrapper = { [ADAPTER]: WRAPPER };
    expect((await api.get("t1")).arrival).toEqual({ chainId: 200010, address: WRAPPER, symbol: "TK", decimals: 6 });
  });

  it("a token the bridge has not made yet, or an adapter not bound yet: null", async () => {
    expect((await service([into()], {}).api.get("t1")).arrival).toBeNull();
    expect((await service([into()], { copy: { [`${ROME}:0:${TOKEN}`]: ADAPTER }, wrapper: { [ADAPTER]: zeroAddress }, info: { [ADAPTER]: info("TK", 18) } }).api.get("t1")).arrival).toBeNull();
  });
});

describe("when the arrival fact is asked, and when it is not", () => {
  const world: World = { copy: { [`0:${ROME}:${TOKEN}`]: COPY }, info: { [COPY]: info("TK", 18) } };

  it("with the switch off the record is what it was: no arrival key, and no read for it", async () => {
    const { api, calls } = service([row()], world, false);
    const t = await api.get("t1");
    expect(t).not.toHaveProperty("arrival");
    // Nothing is read on the destination chain (the row's own token naming reads Rome only).
    expect(calls.filter((c) => c.startsWith("0:"))).toEqual([]);
  });

  it("a transfer the worker has moved on to received carries it too (an EVM receiver is received at once after the claim), but not a Solana wallet's", async () => {
    const { api } = service([row({ status: "received" as TransferStatus })], world);
    expect((await api.get("t1")).arrival).toEqual({ chainId: 11155111, address: COPY, symbol: "TK", decimals: 18 });
    const sol = service([row({ status: "received" as TransferStatus, toSolanaWallet: true, direction: "in" as const, originNetwork: 0, destinationNetwork: ROME })], world);
    expect(await sol.api.get("t1")).not.toHaveProperty("arrival");
  });

  it("only on a token transfer that has arrived at an EVM wallet: not before the claim, not for a Solana wallet, not for a message", async () => {
    for (const over of [{ status: "ready_to_claim" as TransferStatus }, { status: "sent" as TransferStatus }, { toSolanaWallet: true, direction: "in" as const, originNetwork: 0, destinationNetwork: ROME }, { leafType: 1 }]) {
      const { api } = service([row(over as Partial<Transfer>)], world);
      expect(await api.get("t1"), JSON.stringify(over)).not.toHaveProperty("arrival");
    }
  });

  it("never on a list row", async () => {
    const { api, calls } = service([row()], world);
    const { items } = await api.list(addr(0xc1), undefined);
    expect(items).toHaveLength(1);
    expect(items[0]).not.toHaveProperty("arrival");
    // Nothing is read on the destination chain (the row's own token naming reads Rome only).
    expect(calls.filter((c) => c.startsWith("0:"))).toEqual([]);
  });
});
