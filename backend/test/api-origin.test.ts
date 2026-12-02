import { describe, expect, it } from "vitest";
import { BOKUTO_ENV, ETH_BRIDGE, WSOL_WRAPPER, XLAYER_ENV, XL_BRIDGE, fakeRegistry, makeApi, multiChainEnv } from "./api-helpers.js";
import { emptyWorld, fakeReads } from "./routes-helpers.js";

// GET /v1/tokens/origin: where the token at an address on an AggLayer chain was born, from that chain's own bridge.
const PASTED = "0x00000000000000000000000000000000000000E1";
const THIRD = "0x00000000000000000000000000000000000000e9";
const ZERO = "0x0000000000000000000000000000000000000000";
const URL = (network: string, address: string) => `/v1/tokens/origin?network=${network}&address=${address}`;

function setup(patch: Partial<ReturnType<typeof emptyWorld>> = {}) {
  const chain = fakeReads({ ...emptyWorld(), ...patch });
  return { ...makeApi({ reads: chain.reads, warmRoutes: true }), chain };
}

describe("where a pasted token was born", () => {
  it("says a token the chain's bridge has not wrapped was born on that chain, at that address", async () => {
    const api = setup({ romeWrapped: { network: 0, token: ZERO } });
    const { status, body } = await api.get(URL("0", PASTED));
    expect(status).toBe(200);
    expect(body).toEqual({ network: 0, address: PASTED.toLowerCase(), born: { network: 0, token: PASTED.toLowerCase() } });
    expect(api.chain.calls.find((c) => c.fn === "wrappedTokenToTokenInfo")).toMatchObject({ networkId: 0, to: ETH_BRIDGE });
  });
  it("says a bridge copy of a Rome token is that Rome token", async () => {
    const api = setup({ romeWrapped: { network: 7, token: WSOL_WRAPPER } });
    const { body } = await api.get(URL("0", PASTED));
    expect(body.born).toEqual({ network: 7, token: WSOL_WRAPPER });
  });
  it("says a bridge copy of a token born on a third chain is that token", async () => {
    const api = setup({ romeWrapped: { network: 9, token: THIRD } });
    const { body } = await api.get(URL("0", PASTED));
    expect(body.born).toEqual({ network: 9, token: THIRD });
  });
  it("keeps the answer with the other reads: the same address again asks no chain, and the answer is never kept by a browser", async () => {
    const api = setup({ romeWrapped: { network: 9, token: THIRD } });
    await api.get(URL("0", PASTED));
    expect((await api.app.inject({ method: "GET", url: URL("0", PASTED) })).headers["cache-control"]).toBe("no-store");
    const asked = api.chain.calls.length;
    await api.get(URL("0", PASTED.toLowerCase()));
    expect(api.chain.calls.length).toBe(asked);
  });
  it("refuses what is not a network, an address or an AggLayer chain we serve", async () => {
    const api = setup();
    expect((await api.get(URL("x", PASTED))).body.error).toBe("bad_network");
    expect((await api.get(URL("0", "0x12"))).body.error).toBe("bad_address");
    expect((await api.get("/v1/tokens/origin")).status).toBe(400);
    expect((await api.get(URL("7", PASTED))).body.error).toBe("unknown_chain"); // Rome itself
    expect((await api.get(URL("4242", PASTED))).body.error).toBe("unknown_chain");
    expect(api.chain.calls).toEqual([]);
  });
  it("answers 503 when the chain cannot be asked", async () => {
    const api = setup({ down: true });
    const { status, body } = await api.get(URL("0", PASTED));
    expect(status).toBe(503);
    expect(body.error).toBe("upstream_unavailable");
  });
});

// A pasted copy, on any chain, is traced to the token it is a copy of; the chain's own coin and its WETH token are named by what they are.
describe("on another chain than Ethereum", () => {
  const XL_USDC_E = "0x00000000000000000000000000000000000000f7";
  const OKB_L1 = "0x00000000000000000000000000000000000000c9";
  const WETH_XL = "0x00000000000000000000000000000000000000d4";
  const multi = (patch: Partial<ReturnType<typeof emptyWorld>> = {}) => {
    const chain = fakeReads({ ...emptyWorld(), coins: { 39: { gasNetwork: 0, gasAddress: OKB_L1, weth: WETH_XL } }, ...patch });
    return { ...makeApi({ reads: chain.reads, registry: fakeRegistry(), env: multiChainEnv(XLAYER_ENV, BOKUTO_ENV), warmRoutes: true }), chain };
  };

  it("traces a bridge copy there to its origin: USDC.e on X Layer is the Ethereum token", async () => {
    const api = multi({ romeWrapped: { network: 0, token: THIRD } });
    const { status, body } = await api.get(URL("39", XL_USDC_E));
    expect(status).toBe(200);
    expect(body).toEqual({ network: 39, address: XL_USDC_E, born: { network: 0, token: THIRD } });
    expect(api.chain.calls.find((c) => c.fn === "wrappedTokenToTokenInfo")).toMatchObject({ networkId: 39, to: XL_BRIDGE });
  });

  it("says a token the bridge has not wrapped was born on that chain, at that address", async () => {
    const { body } = await multi().get(URL("39", XL_USDC_E));
    expect(body.born).toEqual({ network: 39, token: XL_USDC_E });
  });

  it("says the WETH token of a chain whose coin is not ETH is ETH: (0, the zero address), not a token born there", async () => {
    const { body } = await multi().get(URL("39", WETH_XL));
    expect(body.born).toEqual({ network: 0, token: ZERO });
  });

  it("says the zero address is the chain's coin, named by its gas token: OKB on X Layer, ETH on Bokuto and on Ethereum", async () => {
    const api = multi();
    expect((await api.get(URL("39", ZERO))).body.born).toEqual({ network: 0, token: OKB_L1 });
    expect((await api.get(URL("37", ZERO))).body.born).toEqual({ network: 0, token: ZERO });
    expect((await api.get(URL("0", ZERO))).body.born).toEqual({ network: 0, token: ZERO });
  });

  it("does not trace on a chain that is not switched on", async () => {
    const chain = fakeReads(emptyWorld());
    const off = makeApi({ reads: chain.reads, registry: fakeRegistry(), env: multiChainEnv({ ...XLAYER_ENV, enabled: false }), warmRoutes: true });
    expect((await off.get(URL("39", XL_USDC_E))).body.error).toBe("unknown_chain");
    expect(chain.calls).toEqual([]);
  });
});
