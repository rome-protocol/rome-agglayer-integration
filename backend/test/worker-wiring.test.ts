import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeFunctionData, encodeAbiParameters, toFunctionSelector, zeroAddress, type Hex } from "viem";
import { generatePrivateKey } from "viem/accounts";
import { afterAll, describe, expect, it } from "vitest";
import { erc20Abi } from "../src/routes/abis.js";
import { CallReverted, type RouteReads } from "../src/routes/reader.js";
import { workerBridgeAbi } from "../src/worker/abis.js";
import { createDestination } from "../src/worker/chain.js";
import { loadWorkerEnv, readHotKey, romeRpc } from "../src/worker/env.js";
import { ROME, transfer } from "./worker-helpers.js";

const BRIDGE = "0x00000000000000000000000000000000000000b1" as Hex;
const WRAPPED = "0x00000000000000000000000000000000000000d4" as Hex;
const ADAPTER = "0x00000000000000000000000000000000000000ad" as Hex;
const SPL_WRAPPER = "0x00000000000000000000000000000000000000a9" as Hex;
const LEGACY = "0x00000000000000000000000000000000000000d0" as Hex; // the bridge's default ERC-20 for the token
const word = (v: bigint | boolean | string) => encodeAbiParameters([{ type: typeof v === "boolean" ? "bool" : typeof v === "string" ? "address" : "uint256" }], [v as never]);

function chainReads(wrapped: Hex = WRAPPED, adapter: { wrapper: Hex; scale: bigint } = { wrapper: SPL_WRAPPER, scale: 1_000_000_000n }) {
  const calls: { networkId: number; to: string; data: Hex }[] = [];
  const reads: RouteReads = {
    async evmCall(networkId, c) {
      calls.push({ networkId, to: c.to, data: c.data });
      const sel = c.data.slice(0, 10);
      if (c.to === BRIDGE && sel === decodeSel("isClaimed")) return word(true);
      if (c.to === BRIDGE && sel === toFunctionSelector("computeTokenProxyAddress(uint32,address)")) return word(LEGACY);
      if (c.to === BRIDGE) return word(wrapped);
      if (c.to.toLowerCase() === ADAPTER) {
        if (sel === toFunctionSelector("wrapper()")) return word(adapter.wrapper);
        if (sel === toFunctionSelector("scale()")) return word(adapter.scale);
      }
      if (sel === toFunctionSelector("wrapper()")) throw new CallReverted("execution reverted"); // a plain ERC-20 has no wrapper
      if (c.to.toLowerCase() === SPL_WRAPPER) return word(7n); // the wrapper's balanceOf, in SPL units
      if (c.to.toLowerCase() === LEGACY && wrapped !== WRAPPED) return word(5n); // the default ERC-20's balanceOf, in the token's own units
      return word(42n);
    },
    solanaAccountExists: async () => false,
  };
  return { reads, calls };
}
const decodeSel = (name: string) => toFunctionSelector(`${name}(uint32,uint32)`);

describe("the worker's chain reads", () => {
  it("asks the bridge on the destination whether the deposit is claimed, by count and source network", async () => {
    const { reads, calls } = chainReads();
    const d = createDestination({ reads, romeNetworkId: ROME, bridgeFor: async () => BRIDGE });
    const q = { networkId: 9, sourceNetwork: ROME, depositCount: 4 };
    expect(typeof (await d.isClaimed(q))).toBe("boolean");
    expect(calls[0]).toMatchObject({ networkId: 9, to: BRIDGE });
    expect(decodeFunctionData({ abi: workerBridgeAbi, data: calls[0]!.data })).toMatchObject({ functionName: "isClaimed", args: [4, ROME] });
  });

  it("reads the receiver's balance of the wrapper the bridge made, or of the token itself when it was born on Rome", async () => {
    const { reads, calls } = chainReads();
    const d = createDestination({ reads, romeNetworkId: ROME, bridgeFor: async () => BRIDGE });
    const t = transfer({ tokenOriginNetwork: 0, tokenAddress: "0x00000000000000000000000000000000000000bb" });
    expect(await d.romeBalance(t)).toBe(42n);
    expect(decodeFunctionData({ abi: workerBridgeAbi, data: calls[0]!.data })).toMatchObject({ functionName: "getTokenWrappedAddress", args: [0, t.tokenAddress] });
    expect(calls[1]!.to.toLowerCase()).toBe(WRAPPED);
    expect(calls[1]!.data).toBe(toFunctionSelector("wrapper()")); // is it an adapter? no: a plain ERC-20
    expect(calls[2]!.to.toLowerCase()).toBe(WRAPPED);
    const balanceOf = decodeFunctionData({ abi: erc20Abi, data: calls[2]!.data });
    expect(balanceOf.functionName).toBe("balanceOf");
    expect(String(balanceOf.args![0]).toLowerCase()).toBe(t.userAddress);
    const own = chainReads();
    const born = createDestination({ reads: own.reads, romeNetworkId: ROME, bridgeFor: async () => BRIDGE });
    await born.romeBalance(transfer({ tokenOriginNetwork: ROME, tokenAddress: "0x00000000000000000000000000000000000000ee" }));
    expect(own.calls).toHaveLength(1);
    expect(own.calls[0]!.to).toBe("0x00000000000000000000000000000000000000ee");
  });

  it("reads ETH's balance from the bridge's WETH token, since ETH has no token address", async () => {
    const { reads, calls } = chainReads();
    const d = createDestination({ reads, romeNetworkId: ROME, bridgeFor: async () => BRIDGE });
    expect(await d.romeBalance(transfer({ tokenOriginNetwork: 0, tokenAddress: zeroAddress }))).toBe(42n);
    expect(decodeFunctionData({ abi: workerBridgeAbi, data: calls[0]!.data })).toMatchObject({ functionName: "WETHToken" });
    expect(calls[2]!.to.toLowerCase()).toBe(WRAPPED);
    expect(decodeFunctionData({ abi: erc20Abi, data: calls[2]!.data }).functionName).toBe("balanceOf");
  });

  it("a token set up as SPL: the balance is the wrapper's in SPL units; the holding counts the wrapper (x scale) and the default ERC-20 in the token's units", async () => {
    const { reads, calls } = chainReads(ADAPTER);
    const d = createDestination({ reads, romeNetworkId: ROME, bridgeFor: async () => BRIDGE });
    const t = transfer({ tokenOriginNetwork: 0, tokenAddress: "0x00000000000000000000000000000000000000bb", amount: "2500000000" });
    expect(await d.romeBalance(t)).toBe(7n);
    const balanceCall = calls.at(-1)!;
    expect(balanceCall.to.toLowerCase()).toBe(SPL_WRAPPER); // never a balanceOf on the adapter itself
    expect(decodeFunctionData({ abi: erc20Abi, data: balanceCall.data }).functionName).toBe("balanceOf");
    expect(calls.some((c) => c.to.toLowerCase() === ADAPTER && c.data.slice(0, 10) === toFunctionSelector("balanceOf(address)"))).toBe(false);
    // 7 SPL units x 1e9 + 5 on the default ERC-20; the amount is 2,500,000,000 / 1e9 whole units, truncated like the adapter's mint, in the token's units.
    expect(await d.romeHolding!(t)).toEqual({ balance: 7_000_000_005n, amount: 2_000_000_000n, holder: ADAPTER.toLowerCase(), scale: 1_000_000_000n });
    expect((await d.romeHolding!(transfer({ tokenOriginNetwork: 0, tokenAddress: "0x00000000000000000000000000000000000000bb", amount: "1000" })))?.amount).toBe(0n);
  });

  it("looks the token up once per visit, and keeps what is settled: a later visit is the token lookup and the balance", async () => {
    const t = transfer({ tokenOriginNetwork: 0, tokenAddress: "0x00000000000000000000000000000000000000bb", amount: "2500000000" });
    for (const wrapped of [ADAPTER, WRAPPED]) {
      const { reads, calls } = chainReads(wrapped);
      const d = createDestination({ reads, romeNetworkId: ROME, bridgeFor: async () => BRIDGE });
      await d.romeHolding!(t);
      const first = calls.length;
      expect(first).toBe(wrapped === ADAPTER ? 6 : 3); // token, wrapper, [scale, default ERC-20's address], balanceOf, [default ERC-20's balanceOf]
      await d.romeHolding!(t);
      expect(calls.length - first).toBe(wrapped === ADAPTER ? 3 : 2); // token, balanceOf, [default ERC-20's balanceOf]
    }
  });

  it("an adapter not bound to a wrapper yet holds nothing; a plain wrapper has scale 1", async () => {
    const t = transfer({ tokenOriginNetwork: 0, tokenAddress: "0x00000000000000000000000000000000000000bb", amount: "1000" });
    const unbound = chainReads(ADAPTER, { wrapper: zeroAddress, scale: 1n });
    expect(await createDestination({ reads: unbound.reads, romeNetworkId: ROME, bridgeFor: async () => BRIDGE }).romeBalance(t)).toBeUndefined();
    const plain = createDestination({ reads: chainReads().reads, romeNetworkId: ROME, bridgeFor: async () => BRIDGE });
    expect(await plain.romeHolding!(t)).toEqual({ balance: 42n, amount: 1000n, holder: "", scale: 1n });
  });

  it("has no balance for a token the bridge has no wrapper for", async () => {
    const { reads } = chainReads(zeroAddress);
    const d = createDestination({ reads, romeNetworkId: ROME, bridgeFor: async () => BRIDGE });
    expect(await d.romeBalance(transfer())).toBeUndefined();
  });
});

describe("the worker's settings and key", () => {
  const dir = mkdtempSync(join(tmpdir(), "worker-key-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("defaults, and refuses a setting that is not a whole number", () => {
    expect(loadWorkerEnv({})).toEqual({ keyPath: undefined, metricsPort: 9102, metricsHost: "0.0.0.0", tickEveryMs: 5000, recordEveryMs: 15_000, recordLookbackBlocks: 50_000, recordMarginBlocks: 10, recordWindowBlocks: 5000, metadataCreateFee: 10_000_000n });
    expect(loadWorkerEnv({ WORKER_METRICS_HOST: "127.0.0.1" }).metricsHost).toBe("127.0.0.1");
    expect(loadWorkerEnv({ CLAIM_WORKER_KEY_PATH: "/x", WORKER_METRICS_PORT: "0" })).toMatchObject({ keyPath: "/x", metricsPort: 0 });
    expect(() => loadWorkerEnv({ WORKER_TICK_MS: "fast" })).toThrow(/WORKER_TICK_MS/);
    expect(loadWorkerEnv({ WORKER_RECORD_DEPOSITS_MS: "0", WORKER_RECORD_LOOKBACK_BLOCKS: "100", WORKER_RECORD_MARGIN_BLOCKS: "3", WORKER_RECORD_WINDOW_BLOCKS: "500" })).toMatchObject({ recordEveryMs: 0, recordLookbackBlocks: 100, recordMarginBlocks: 3, recordWindowBlocks: 500 });
    expect(() => loadWorkerEnv({ WORKER_RECORD_DEPOSITS_MS: "-1" })).toThrow(/WORKER_RECORD_DEPOSITS_MS/);
    expect(loadWorkerEnv({ METADATA_CREATE_FEE_LAMPORTS: "12000000" }).metadataCreateFee).toBe(12_000_000n);
    expect(() => loadWorkerEnv({ METADATA_CREATE_FEE_LAMPORTS: "1.5" })).toThrow(/METADATA_CREATE_FEE_LAMPORTS/);
  });

  it("ignores WORKER_FINISH_SOLANA_SETUPS if a deployment still sets it: SETUP_BY_SOLGATE decides alone (config.switches.setupBySolgate)", () => {
    for (const v of ["", "false", "true"]) expect(loadWorkerEnv({ WORKER_FINISH_SOLANA_SETUPS: v }), v).toEqual(loadWorkerEnv({}));
    expect(loadWorkerEnv({ WORKER_FINISH_SOLANA_SETUPS: "true" })).not.toHaveProperty("finishSolanaSetups");
  });

  it("reads a key file with or without 0x, and a bad file's error never shows its content", () => {
    const key = generatePrivateKey();
    writeFileSync(join(dir, "k1"), `${key}\n`);
    writeFileSync(join(dir, "k2"), key.slice(2));
    writeFileSync(join(dir, "bad"), "SECRET-not-a-key");
    expect(readHotKey(join(dir, "k1"))).toBe(key);
    expect(readHotKey(join(dir, "k2"))).toBe(key);
    expect(() => readHotKey(join(dir, "bad"))).toThrow(/32-byte hex key/);
    expect(() => readHotKey(join(dir, "bad"))).not.toThrow(/SECRET/);
  });

  it("an RPC failure never names the URL, and the call carries the project's user agent", async () => {
    const seen: RequestInit[] = [];
    const rpc = romeRpc("https://rome.example/rpc?key=SECRET", (async (_u: unknown, init: RequestInit) => {
      seen.push(init);
      throw new Error("connect ECONNREFUSED https://rome.example/rpc?key=SECRET");
    }) as unknown as typeof fetch);
    const err = await rpc("eth_chainId").catch((e: Error) => e);
    expect(String(err)).not.toMatch(/SECRET|rome\.example/);
    expect(new Headers(seen[0]!.headers).get("user-agent")).toContain("rome@romeprotocol.com");
    const ok = romeRpc("https://x.example", (async () => new Response(JSON.stringify({ result: "0x1" }))) as unknown as typeof fetch);
    expect(await ok("eth_chainId")).toBe("0x1");
    const bad = romeRpc("https://x.example", (async () => new Response(JSON.stringify({ error: { message: "nonce too low" } }))) as unknown as typeof fetch);
    await expect(bad("eth_sendRawTransaction")).rejects.toThrow(/nonce too low/);
  });
});
