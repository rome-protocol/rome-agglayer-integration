// AGGLAYER_AUTOCLAIM_DEPOSITS on the quote: `autoClaim: true` for exactly the deposit the worker will claim (from Ethereum, into Rome, a mapped token, over the floor, an EVM recipient), computed outside the cached price.
import { zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import { emptyWorld, fakeReads } from "./routes-helpers.js";
import { makeApi } from "./api-helpers.js";

const WETH_ON_ROME = "0x00000000000000000000000000000000000000e7";
const ON = {
  AGGLAYER_AUTOCLAIM_DEPOSITS: "true", AGGLAYER_AUTOCLAIM_MIN_USD: "2.00", AGGLAYER_AUTOCLAIM_UNPRICED_MIN_UNITS: "1", AGGLAYER_AUTOCLAIM_MAX_PER_HOUR: "10", AGGLAYER_AUTOCLAIM_MAX_PER_DAY: "60",
  AGGLAYER_AUTOCLAIM_MAX_PER_RECIPIENT_PER_DAY: "5", AGGLAYER_AUTOCLAIM_MAX_GAS: "3000000", AGGLAYER_AUTOCLAIM_MAX_GAS_PRICE: "150000000000",
  AGGLAYER_AUTOCLAIM_PRICES: JSON.stringify([{ network: 0, address: "0x0", usd: "3000" }]),
};
const SOL_RECIPIENT = "11111111111111111111111111111112";
const eth = (over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "in", source: "0", token: "0x0000000000000000000000000000000000000000", originNetwork: "0", originToken: "0x0000000000000000000000000000000000000000", amount: (10n ** 16n).toString(), ...over });

const api = (env: Record<string, string> = ON, coins: Record<number, never> | Record<number, { gasNetwork: number; gasAddress: string; weth: string }> = { 7: { gasNetwork: 7, gasAddress: zeroAddress, weth: WETH_ON_ROME } }) => {
  const chain = fakeReads({ ...emptyWorld(), coins });
  return makeApi({ env, reads: chain.reads, warmRoutes: true });
};

describe("the quote's autoClaim", () => {
  it("is true for 0.01 ETH ($30) from Ethereum into Rome, and absent below the floor", async () => {
    const a = api();
    expect((await a.get(eth())).body.autoClaim).toBe(true);
    // $2.00 is 0.000666... ETH.
    expect((await a.get(eth({ amount: "666666666666666" }))).body).not.toHaveProperty("autoClaim");
    expect((await a.get(eth({ amount: "666666666666667" }))).body.autoClaim).toBe(true);
  });

  it("is computed outside the cached price: two amounts of the same size, either side of the floor, answer differently", async () => {
    const a = api();
    const calls = a.aggkit.state.calls;
    expect((await a.get(eth({ amount: "666666666666667" }))).body.autoClaim).toBe(true);
    const after = a.aggkit.state.calls;
    expect((await a.get(eth({ amount: "666666666666666" }))).body).not.toHaveProperty("autoClaim");
    expect(after).toBeGreaterThan(calls);
    expect(a.aggkit.state.calls).toBe(after); // the second was served from the cache
  });

  it("is absent with the switch off, whatever the amount", async () => {
    const a = api({});
    expect((await a.get(eth({ amount: (10n ** 21n).toString() }))).body).not.toHaveProperty("autoClaim");
  });

  it("is absent for a Solana recipient, which keeps its own claim", async () => {
    const a = api();
    expect((await a.get(eth({ recipient: SOL_RECIPIENT }))).body).not.toHaveProperty("autoClaim");
    expect((await a.get(eth({ recipient: "0x00000000000000000000000000000000000000a1" }))).body.autoClaim).toBe(true);
  });

  it("is absent from another chain, for a token the bridge has not mapped, and for a token whose decimals are not known", async () => {
    const a = api();
    expect((await a.get(eth({ source: "9", originNetwork: "9" }))).body).not.toHaveProperty("autoClaim");
    expect((await a.get("/v1/quote?" + new URLSearchParams({ direction: "in", source: "0", token: "0x00000000000000000000000000000000000000aa", originNetwork: "0", originToken: "0x00000000000000000000000000000000000000aa", amount: (10n ** 30n).toString() }))).body).not.toHaveProperty("autoClaim");
  });

  it("is absent when the worker would leave it: an outbound quote never carries it", async () => {
    const a = api();
    const out = await a.get("/v1/quote?" + new URLSearchParams({ direction: "out", token: "0x00000000000000000000000000000000000000e7", destination: "0", amount: "1500000000" }));
    expect(out.body).not.toHaveProperty("autoClaim");
  });

  it("asks Rome's bridge for the token's mapping once a minute, not once a quote (the transfer rows share this read)", async () => {
    const chain = fakeReads({ ...emptyWorld(), coins: { 7: { gasNetwork: 7, gasAddress: zeroAddress, weth: WETH_ON_ROME } } });
    const a = makeApi({ env: ON, reads: chain.reads, warmRoutes: true });
    const mappedReads = () => chain.calls.filter((c) => c.fn === "WETHToken").length;
    expect((await a.get(eth({ amount: "666666666666667" }))).body.autoClaim).toBe(true);
    const first = mappedReads();
    expect((await a.get(eth({ amount: "666666666666668" }))).body.autoClaim).toBe(true);
    expect((await a.get(eth({ amount: "666666666666666" }))).body).not.toHaveProperty("autoClaim");
    expect(mappedReads()).toBe(first);
    a.redis.advance(61);
    expect((await a.get(eth({ amount: "666666666666669" }))).body.autoClaim).toBe(true);
    expect(mappedReads()).toBeGreaterThan(first);
  });
});
