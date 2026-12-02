import { zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import { ETH_BRIDGE, ROME_BRIDGE, WSOL_WRAPPER, apiConfig, makeApi } from "./api-helpers.js";
import { EVM_WALLET, RECIPIENT, decode, emptyWorld, fakeReads } from "./routes-helpers.js";
import { bridgeAbi, erc20Abi } from "../src/routes/abis.js";

// The page sends the token as Rome lists it. The backend finds the token on the source chain from the two bridges.
const SEPOLIA_WSOL = "0x00000000000000000000000000000000000000e2";
const SOURCE_BORN = "0x00000000000000000000000000000000000000e1";
const ROME_SIDE = "0x00000000000000000000000000000000000000a5";
const THIRD = "0x00000000000000000000000000000000000000e9";

function setup(patch: Partial<ReturnType<typeof emptyWorld>> = {}) {
  const chain = fakeReads({ ...emptyWorld(), ...patch });
  return { ...makeApi({ reads: chain.reads, warmRoutes: true }), chain };
}
const QUOTE = (over: Record<string, string> = {}) =>
  "/v1/quote?" + new URLSearchParams({ direction: "in", source: "0", token: WSOL_WRAPPER, amount: "1500000000", recipient: RECIPIENT, account: EVM_WALLET, ...over });
const ids = (steps: { id: string }[]) => steps.map((s) => s.id);
const argsOf = (c: { args: readonly unknown[] } | undefined) => c?.args.map((a) => String(a).toLowerCase());

describe("inbound token as Rome lists it", () => {
  it("maps a Rome-born token to the source chain's wrapped copy, which the bridge burns", async () => {
    const api = setup({ wrappedOnSource: SEPOLIA_WSOL });
    const { status, body } = await api.get(QUOTE());
    expect(status).toBe(200);
    expect(ids(body.steps)).toEqual(["send"]);
    expect(body.token).toMatchObject({ address: SEPOLIA_WSOL, originNetwork: 7, originToken: WSOL_WRAPPER });
    expect(decode(bridgeAbi, body.steps[0].data)).toMatchObject({ functionName: "bridgeAsset", args: [7, RECIPIENT, 1_500_000_000n, SEPOLIA_WSOL, true, "0x"] });
    // The prices are for the token on the source chain and for the claim of its origin.
    expect(api.aggkit.state.bridge).toEqual([{ networkId: 0, tokenAddress: SEPOLIA_WSOL }]);
    expect(api.aggkit.state.claim).toEqual([{ networkId: 7, originNetwork: 7, originTokenAddress: WSOL_WRAPPER }]);
    expect(api.chain.calls.find((c) => c.fn === "wrappedTokenToTokenInfo")).toMatchObject({ networkId: 7, to: ROME_BRIDGE });
    expect(api.chain.calls.find((c) => c.fn === "getTokenWrappedAddress")).toMatchObject({ networkId: 0, to: ETH_BRIDGE });
    expect(argsOf(api.chain.calls.find((c) => c.fn === "getTokenWrappedAddress"))).toEqual(["7", WSOL_WRAPPER]);
    expect(api.chain.calls.some((c) => c.fn === "allowance")).toBe(false);
    // The resolution is cached with the other reads: the same quote again asks nothing.
    const asked = api.chain.calls.length;
    await api.get(QUOTE());
    expect(api.chain.calls.length).toBe(asked);
  });

  it("maps a token born on the source chain through Rome's bridge, and approves it if short", async () => {
    const api = setup({ romeWrapped: { network: 0, token: SOURCE_BORN } });
    const { body } = await api.get(QUOTE({ token: ROME_SIDE }));
    expect(ids(body.steps)).toEqual(["grant-bridge", "send"]);
    expect(body.token).toMatchObject({ address: SOURCE_BORN, originNetwork: 0, originToken: SOURCE_BORN });
    expect(body.steps[0]).toMatchObject({ networkId: 0, to: SOURCE_BORN });
    expect(decode(erc20Abi, body.steps[0].data).functionName).toBe("approve");
    expect(api.aggkit.state.bridge).toEqual([{ networkId: 0, tokenAddress: SOURCE_BORN }]);
    // Nothing is asked of the source bridge for a token that is the origin itself.
    expect(api.chain.calls.some((c) => c.fn === "getTokenWrappedAddress")).toBe(false);
  });

  it("prices a quote with no wallet yet from the resolved token, with no steps", async () => {
    const api = setup({ romeWrapped: { network: 0, token: SOURCE_BORN } });
    const { body } = await api.get(QUOTE({ token: ROME_SIDE }).replace(/&account=[^&]*/, ""));
    expect(body.steps).toBeNull();
    expect(api.aggkit.state.bridge).toEqual([{ networkId: 0, tokenAddress: SOURCE_BORN }]);
  });

  it("maps a token born on a third chain to the source chain's wrapped copy of it", async () => {
    const api = setup({ romeWrapped: { network: 9, token: THIRD }, wrappedOnSource: SEPOLIA_WSOL });
    const { body } = await api.get(QUOTE({ token: ROME_SIDE }));
    expect(body.token).toMatchObject({ address: SEPOLIA_WSOL, originNetwork: 9, originToken: THIRD });
    expect(argsOf(api.chain.calls.find((c) => c.fn === "getTokenWrappedAddress"))).toEqual(["9", THIRD]);
  });

  it("leaves ETH alone: no read, the coin goes as value", async () => {
    const api = setup();
    const { body } = await api.get(QUOTE({ token: zeroAddress }));
    expect(body.steps[0]).toMatchObject({ value: "1500000000" });
    expect(api.chain.calls).toEqual([]);
  });

  it("refuses a token neither bridge knows, and writes no quote key for it", async () => {
    const api = setup();
    const { status, body } = await api.get(QUOTE());
    expect(status).toBe(400);
    expect(body.error).toBe("token_not_supported");
    expect([...api.redis.data.keys()].filter((k) => k.includes(":quote:in:"))).toEqual([]);
    expect(api.aggkit.state.calls).toBe(0);
  });

  it("keys the quote by the resolved source token", async () => {
    const api = setup({ wrappedOnSource: SEPOLIA_WSOL });
    await api.get(QUOTE());
    const keys = [...api.redis.data.keys()].filter((k) => k.includes(":quote:in:"));
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(k).toContain(`quote:in:0:${SEPOLIA_WSOL}:7:${WSOL_WRAPPER}:`);
  });

  it("takes a token pasted from the source chain by its address there, and asks that chain's own bridge where it was born", async () => {
    const api = setup();
    const { status, body } = await api.get(QUOTE({ token: SOURCE_BORN, originNetwork: "0", originToken: SOURCE_BORN }));
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ address: SOURCE_BORN, originNetwork: 0 });
    // The bridge asked is the source chain's, not Rome's.
    expect(api.chain.calls.filter((c) => c.fn === "wrappedTokenToTokenInfo").map((c) => c.networkId)).toEqual([0]);
  });

  it("resolves the exact query the page sends: Rome as the origin network and the token itself as the origin token", async () => {
    const api = setup({ wrappedOnSource: SEPOLIA_WSOL });
    // web buildQuoteQuery's toRome output: direction=in, source, token = the Rome token, originNetwork = Rome's id, originToken = the same token.
    const query = new URLSearchParams({ direction: "in", source: "0", token: WSOL_WRAPPER, amount: "1500000000", originNetwork: "7", originToken: WSOL_WRAPPER, account: EVM_WALLET, recipient: RECIPIENT });
    const { status, body } = await api.get(`/v1/quote?${query}`);
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ address: SEPOLIA_WSOL, originNetwork: 7, originToken: WSOL_WRAPPER });
    expect(ids(body.steps)).toEqual(["send"]);
    expect(decode(bridgeAbi, body.steps[0].data)).toMatchObject({ functionName: "bridgeAsset", args: [7, RECIPIENT, 1_500_000_000n, SEPOLIA_WSOL, true, "0x"] });
    expect(api.aggkit.state.bridge).toEqual([{ networkId: 0, tokenAddress: SEPOLIA_WSOL }]);
    expect(api.chain.calls.some((c) => c.fn === "allowance")).toBe(false);
  });

  it("matches the Rome-side origin token without regard to letter case", async () => {
    const api = setup({ wrappedOnSource: SEPOLIA_WSOL });
    const { body } = await api.get(QUOTE({ originNetwork: "7", originToken: WSOL_WRAPPER.toUpperCase().replace("0X", "0x") }));
    expect(body.token.address).toBe(SEPOLIA_WSOL);
  });

  it("says the chain is not set up, not 'try again', when it has no bridge or no node we know", async () => {
    // Network 11 has neither a bridge nor a node.
    const none = setup({ wrappedOnSource: SEPOLIA_WSOL });
    const a = await none.get(QUOTE({ source: "11" }));
    expect(a.status).toBe(400);
    expect(a.body.error).toBe("chain_not_set_up");
    expect(a.body.message).not.toMatch(/try again|not been bridged/i);
    // Ethereum with a bridge but no node.
    const chains = JSON.stringify([{ networkId: 0, name: "Ethereum Sepolia", nativeSymbol: "ETH", etaSeconds: 1200 }]);
    const world = fakeReads({ ...emptyWorld(), wrappedOnSource: SEPOLIA_WSOL });
    const noNode = makeApi({ reads: world.reads, warmRoutes: true, env: { AGGLAYER_CHAINS_JSON: chains } });
    expect(apiConfig({ AGGLAYER_CHAINS_JSON: chains }).chains[0]?.rpcUrl).toBeFalsy();
    const b = await noNode.get(QUOTE());
    expect(b.status).toBe(400);
    expect(b.body.error).toBe("chain_not_set_up");
  });

  it("keys the day-long copy by the Rome chain id as well as the source network and token", async () => {
    const world = fakeReads({ ...emptyWorld(), wrappedOnSource: SEPOLIA_WSOL });
    const api = makeApi({ reads: world.reads, warmRoutes: true });
    await api.get(QUOTE());
    const chainId = apiConfig({}).romeChainId;
    expect([...api.redis.data.keys()].some((k) => k.endsWith(`:resolve-in:${chainId}:0:${WSOL_WRAPPER}`))).toBe(true);
  });

  it("refuses above 2^64-1 for a Rome-born token the bridges map, and not for one born on a third chain", async () => {
    const big = String(2n ** 64n);
    const rome = await setup({ wrappedOnSource: SEPOLIA_WSOL }).get(QUOTE({ amount: big }));
    expect([rome.status, rome.body.error]).toEqual([400, "bad_amount"]);
    const third = setup({ romeWrapped: { network: 9, token: THIRD }, wrappedOnSource: SEPOLIA_WSOL });
    expect((await third.get(QUOTE({ token: ROME_SIDE, amount: big }))).status).toBe(200);
  });

  it("keeps a resolved token for a day: a Rome outage after the short copy expires still quotes", async () => {
    const world = fakeReads({ ...emptyWorld(), wrappedOnSource: SEPOLIA_WSOL });
    const api = makeApi({ reads: world.reads, warmRoutes: true });
    expect((await api.get(QUOTE())).status).toBe(200);
    const last = [...api.redis.ttls].filter(([k]) => k.includes("resolve-in:") && k.endsWith(":last"));
    expect(last.length).toBe(1);
    expect(last[0]![1]).toBeGreaterThanOrEqual(86_400);
    // The short copy and the quote's own copies run out, and the chains go down.
    api.redis.advance(400);
    world.world.down = true;
    // Asked with no wallet, so no step is built from the chains that are down: the price and the token come from the kept copies.
    const { status, body } = await api.get(QUOTE().replace(/&account=[^&]*/, ""));
    expect(status).toBe(200);
    expect(body.token.address).toBe(SEPOLIA_WSOL);
  });
});
