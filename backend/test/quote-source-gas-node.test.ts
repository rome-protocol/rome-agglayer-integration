import { describe, expect, it } from "vitest";
import { AggkitError } from "../src/aggkit/client.js";
import { testConfig } from "./net-env.js";
import { emptyWorld, fakeReads } from "./routes-helpers.js";
import { AGGKIT_URL, makeApi, OTHER_BRIDGE, OTHER_CHAIN_URL } from "./api-helpers.js";

const COIN_AT_ORIGIN = `0x${"a".repeat(2).padStart(40, "0")}`;
const IN = (over: Record<string, string> = {}) => {
  const q = new URLSearchParams({ direction: "in", source: "9", amount: "5000000", ...over });
  for (const [k, v] of [["token", COIN_AT_ORIGIN], ["originNetwork", "9"], ["originToken", COIN_AT_ORIGIN]] as const) if (!q.has(k)) q.set(k, v);
  return `/v1/quote?${q}`;
};

const GAS_PRICE = 20_000_000_000n;

/** Chain 9's own bridge service predates the fee-estimate endpoint (AggKit before 0.12): it answers 404. Its node answers the gas price. */
function world(opts: { gasUnits?: number; gasPriceFails?: boolean } = {}) {
  const chain = fakeReads(emptyWorld());
  const asked: number[] = [];
  const reads = {
    ...chain.reads,
    async gasPrice(networkId: number) {
      asked.push(networkId);
      if (opts.gasPriceFails) throw new Error("the node did not answer");
      return GAS_PRICE;
    },
  };
  const chains = [
    { networkId: 0, name: "Ethereum Sepolia", nativeSymbol: "ETH", etaSeconds: 1200, rpcUrl: "https://sepolia-node.example" },
    { networkId: 9, name: "Other Chain", nativeSymbol: "OC", nativeDecimals: 18, bridgeServiceUrl: OTHER_CHAIN_URL, autoClaim: true, etaSeconds: 900, rpcUrl: "https://other-node.example", bridge: OTHER_BRIDGE, ...(opts.gasUnits !== undefined && { bridgeGasUnits: opts.gasUnits }) },
  ];
  const api = makeApi({ reads, warmRoutes: true, env: { AGGLAYER_CHAINS_JSON: JSON.stringify(chains) } });
  api.aggkit.state.bridgeError = new AggkitError("bridge service answered 404", 404);
  return { api, asked };
}

describe("a send from a chain whose bridge service has no fee-estimate endpoint", () => {
  it("prices the send from the chain's own node: the set gas units times the node's gas price", async () => {
    const { api, asked } = world({ gasUnits: 200_000 });
    const { status, body } = await api.get(IN());
    expect(status).toBe(200);
    expect(body.sourceGas).toMatchObject({ gasUnits: 200_000, cost: String(200_000n * GAS_PRICE), symbol: "OC" });
    expect(body.unavailable.sourceGas).toBeUndefined();
    expect(asked).toEqual([9]);
    // the claim on Rome still comes from the service that answers
    expect(body.claimCost).not.toBeNull();
    expect(api.aggkit.state.urls).toContain(AGGKIT_URL);
  });

  it("says the fee is not known when the chain has no gas units set, and still quotes the rest", async () => {
    const { api, asked } = world();
    const { status, body } = await api.get(IN());
    expect(status).toBe(200);
    expect(body.sourceGas).toBeNull();
    expect(body.unavailable.sourceGas).toBeTruthy();
    expect(body.claimCost).not.toBeNull();
    expect(asked).toEqual([]);
  });

  it("says the fee is not known when the node does not answer the gas price", async () => {
    const { api } = world({ gasUnits: 200_000, gasPriceFails: true });
    const { status, body } = await api.get(IN());
    expect(status).toBe(200);
    expect(body.sourceGas).toBeNull();
    expect(body.unavailable.sourceGas).toBeTruthy();
  });

  it("keeps the service's own answer when it has one, and does not ask the node", async () => {
    const { api, asked } = world({ gasUnits: 200_000 });
    api.aggkit.state.bridgeError = null;
    const { body } = await api.get(IN());
    expect(body.sourceGas).toMatchObject({ gasUnits: 250_000, cost: "4250000000000000" });
    expect(asked).toEqual([]);
  });

  it("does not hide another failure of the service behind the node's figure", async () => {
    const { api, asked } = world({ gasUnits: 200_000 });
    api.aggkit.state.bridgeError = new AggkitError("bridge service answered 400: unknown token", 400);
    const { body } = await api.get(IN());
    expect(body.sourceGas).toBeNull();
    expect(body.unavailable.sourceGas).toBe("The network fee could not be priced.");
    expect(asked).toEqual([]);
  });
});

describe("bridgeGasUnits in AGGLAYER_CHAINS_JSON", () => {
  const chains = (units: unknown) => testConfig({ AGGLAYER_CHAINS_JSON: JSON.stringify([{ networkId: 3, name: "X Layer", rpcUrl: "https://node.example", ...(units !== undefined && { bridgeGasUnits: units }) }]) }).chains;
  it("is read per chain, and null when absent", () => {
    expect(chains(210_000)[0]!.bridgeGasUnits).toBe(210_000);
    expect(chains(undefined)[0]!.bridgeGasUnits).toBeNull();
  });
  it("must be a positive whole number", () => {
    for (const bad of [0, -1, 1.5, "200000"]) expect(() => chains(bad)).toThrow(/bridgeGasUnits/);
  });
});
