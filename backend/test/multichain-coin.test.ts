import { zeroAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { createCoinService } from "../src/api/coins.js";
import { bridgeAbi } from "../src/routes/abis.js";
import { CallReverted } from "../src/routes/reader.js";
import { BOKUTO_ENV, BOKUTO_BRIDGE, XLAYER_ENV, XL_BRIDGE, XL_NODE, XL_WETH, fakeRegistry, makeApi, multiChainEnv } from "./api-helpers.js";
import { EVM_WALLET, RECIPIENT, decode, emptyWorld, fakeReads, type World } from "./routes-helpers.js";

// Each chain's own coin and WETH are read from its bridge once. ETH on a chain whose coin is OKB is the bridge's WETHToken (burned, no approval);
// ETH on a chain whose coin is ETH is the coin, sent as value. The coin's symbol and decimals are the gas token's, never "ETH, 18".
const OKB_L1 = "0x00000000000000000000000000000000000000c9";
const XLAYER_COIN = { 39: { gasNetwork: 0, gasAddress: OKB_L1, weth: XL_WETH } };
const AMOUNT = "1500000000000000000";

function setup(patch: Partial<World> = {}, env: Record<string, string> = {}, parts: unknown[] = [XLAYER_ENV, BOKUTO_ENV]) {
  const chain = fakeReads({ ...emptyWorld(), coins: XLAYER_COIN, ...patch });
  const api = makeApi({ reads: chain.reads, registry: fakeRegistry(), env: { ...multiChainEnv(...parts), ...env }, warmRoutes: true });
  return { ...api, chain };
}
const IN = (source: string, over: Record<string, string> = {}) =>
  "/v1/quote?" + new URLSearchParams({ direction: "in", token: zeroAddress, source, amount: AMOUNT, recipient: RECIPIENT, account: EVM_WALLET, ...over });
const coinReads = (calls: { networkId: number; fn: string; to: string }[], networkId: number) => calls.filter((c) => c.networkId === networkId && ["gasTokenNetwork", "gasTokenAddress", "WETHToken"].includes(c.fn));

describe("ETH from a chain whose coin is OKB (X Layer)", () => {
  it("is the bridge's WETHToken: nothing to approve, the bridge burns it, the token's origin is ETH", async () => {
    const api = setup();
    const { status, body } = await api.get(IN("39"));
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ address: XL_WETH, originNetwork: 0, originToken: zeroAddress });
    expect(body.steps.map((s: { id: string }) => s.id)).toEqual(["send"]);
    expect(body.steps[0]).toMatchObject({ networkId: 39, to: XL_BRIDGE, value: "0", label: "Send ETH" });
    expect(decode(bridgeAbi, body.steps[0].data)).toMatchObject({ functionName: "bridgeAsset", args: [7, RECIPIENT, BigInt(AMOUNT), XL_WETH, false, "0x"] });
    expect(api.chain.calls.some((c) => c.fn === "allowance")).toBe(false);
    // Priced for the WETH token on X Layer, claimed on Rome as ETH.
    expect(api.aggkit.state.bridge).toEqual([{ networkId: 39, tokenAddress: XL_WETH }]);
    expect(api.aggkit.state.claim).toEqual([{ networkId: 7, originNetwork: 0, originTokenAddress: zeroAddress }]);
  });

  it("is refused where the chain has neither ETH as its coin nor a WETH token", async () => {
    const api = setup({ coins: { 39: { gasNetwork: 0, gasAddress: OKB_L1, weth: zeroAddress } } });
    const { status, body } = await api.get(IN("39"));
    expect([status, body.error]).toEqual([400, "token_not_supported"]);
  });
});

describe("ETH from a chain whose coin is ETH (Bokuto)", () => {
  it("is the coin: the zero address, sent as value, the origin is ETH", async () => {
    const api = setup();
    const { body } = await api.get(IN("37"));
    expect(body.token).toMatchObject({ address: zeroAddress, originNetwork: 0, originToken: zeroAddress });
    expect(body.steps.map((s: { id: string }) => s.id)).toEqual(["send"]);
    expect(body.steps[0]).toMatchObject({ networkId: 37, to: BOKUTO_BRIDGE, value: AMOUNT, label: "Send ETH" });
  });
});

describe("the coin is read from each chain's bridge, once", () => {
  it("reads gasTokenNetwork, gasTokenAddress and WETHToken from the chain's bridge on the first quote, and never again", async () => {
    const api = setup();
    await api.get(IN("39"));
    await api.get(IN("39", { amount: "2000000000000000000" }));
    await api.get(IN("39", { amount: "3000000000000000000", account: "0x00000000000000000000000000000000000000c3" }));
    const reads = coinReads(api.chain.calls, 39);
    expect(reads.map((c) => c.fn).sort()).toEqual(["WETHToken", "gasTokenAddress", "gasTokenNetwork"]);
    expect(new Set(reads.map((c) => c.to))).toEqual(new Set([XL_BRIDGE]));
  });

  it("reads nothing for Ethereum: network 0 is Ethereum, whose coin is ETH by definition, so Sepolia is asked nothing new", async () => {
    const api = setup();
    const { body } = await api.get(IN("0"));
    expect(body.token).toMatchObject({ address: zeroAddress, originNetwork: 0, originToken: zeroAddress });
    expect(body.steps[0]).toMatchObject({ networkId: 0, value: AMOUNT, label: "Send ETH" });
    expect(api.chain.calls).toEqual([]);
  });

  it("asks the chain again after a failed read, not after a good one", async () => {
    const api = setup();
    api.chain.world.down = true;
    expect((await api.get(IN("39"))).status).toBe(503);
    api.chain.world.down = false;
    expect((await api.get(IN("39"))).status).toBe(200);
    expect(coinReads(api.chain.calls, 39).length).toBe(3);
  });

  it("says the chain is not set up when it has no bridge we know", async () => {
    // A the deployment config part with no registry record and no bridge: listed (it is named in full) but there is nothing to read.
    const api = setup({}, {}, [{ networkId: 21, name: "Bare Chain", rpcUrl: XL_NODE }]);
    const { status, body } = await api.get(IN("21"));
    expect([status, body.error]).toEqual([400, "chain_not_set_up"]);
  });
});

describe("a chain the registry names that the deployment settings have not switched on", () => {
  it("cannot be quoted: it is not a chain we serve", async () => {
    const api = setup({}, {}, [{ ...XLAYER_ENV, enabled: false }]);
    const { status, body } = await api.get(IN("39"));
    expect([status, body.error]).toEqual([400, "unknown_chain"]);
    expect(api.chain.calls).toEqual([]);
  });
});

describe("a bridge with no gas token metadata call", () => {
  const coinsOf = (metadata: () => Promise<Hex>) =>
    createCoinService({
      chains: { get: async () => ({ chain: { name: "Old Bridge Chain", nativeSymbol: "OKB", nativeDecimals: 18 }, stale: false }) } as never,
      bridgeAddress: async () => XL_BRIDGE as Hex,
      read: (async (_n: number, _to: string, _abi: unknown, fn: string) => {
        if (fn === "gasTokenNetwork") return 0;
        if (fn === "gasTokenAddress") return OKB_L1;
        if (fn === "WETHToken") return zeroAddress;
        return metadata();
      }) as never,
    });

  it("says nothing there, and the chain's facts name the coin", async () => {
    const coin = await coinsOf(async () => { throw new CallReverted("execution reverted"); }).coinOf(39);
    expect(coin).toMatchObject({ symbol: "OKB", decimals: 18, isEth: false });
  });

  it("is not an outage that is swallowed: a node that does not answer fails the read, and the next call asks again", async () => {
    let calls = 0;
    const service = coinsOf(async () => {
      calls += 1;
      throw new Error("the node did not answer");
    });
    await expect(service.coinOf(39)).rejects.toThrow(/did not answer/);
    await expect(service.coinOf(39)).rejects.toThrow(/did not answer/);
    expect(calls).toBe(2);
  });

  it("ignores metadata that does not decode, and falls back to the chain's facts", async () => {
    expect(await coinsOf(async () => "0x1234").coinOf(39)).toMatchObject({ symbol: "OKB", decimals: 18 });
  });
});
