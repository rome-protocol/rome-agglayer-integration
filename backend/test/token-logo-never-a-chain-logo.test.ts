import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, type Abi, type Hex } from "viem";
import { pubkeyToBytes32 } from "@rome-protocol/sdk";
import { describe, expect, it } from "vitest";
import { bridgeAbi, factoryAbi, splAdapterAbi, splFactoryAbi } from "../src/routes/abis.js";
import type { RouteReads } from "../src/routes/reader.js";
import { REGISTRY_AGGLAYER, REGISTRY_CHAIN_RECORDS, ROME_BRIDGE, XLAYER_ENV, XLAYER_RECORD, fakeRegistry, makeApi, multiChainEnv } from "./api-helpers.js";
import { NEW_MINT, emptyWorld, fakeReads } from "./routes-helpers.js";
import { PNG, memoryAdded, memoryLogos } from "./token-details-helpers.js";

// A token must never take a chain's logo: the page draws a token's logo from the one path the API lists for that token, and the API gives a token a logo
// only from the token's own sources (the registry's asset for the token, the verified entry's asset, the mint's own stored logo, a requester's). A chain's logo (Ostia's registry asset "ostia",
// served at /v1/logos/ostia) is never a source for a token. These tests pin that: a token with no logo of its own has none (the page then draws the letter mark), and a token whose mint stored
// a logo is listed with its own mint path, never with a chain's.

const FOO_WRAPPER = "0x00000000000000000000000000000000000000a9";
const OTHER_MINT = "Vote111111111111111111111111111111111111111";
const BAR_WRAPPER = "0x00000000000000000000000000000000000000aa";
const liveFactory = () => fakeReads({ ...emptyWorld(), factoryWrapper: FOO_WRAPPER }).reads;
/** The live factory, answering token_by_mint per mint: BAR's wrapper for OTHER_MINT and FOO's for every other, so a row of each is current under it and /v1/tokens lists both. */
const liveFactoryNamingBar = (): RouteReads => {
  const base = liveFactory();
  return {
    ...base,
    async evmCall(networkId, call) {
      let d: { functionName: string; args?: readonly unknown[] } | undefined;
      try {
        d = decodeFunctionData({ abi: factoryAbi, data: call.data });
      } catch {
        d = undefined;
      }
      if (d?.functionName === "token_by_mint") {
        const wrapper = String(d.args?.[0]).toLowerCase() === pubkeyToBytes32(OTHER_MINT).toLowerCase() ? BAR_WRAPPER : FOO_WRAPPER;
        return encodeFunctionResult({ abi: factoryAbi, functionName: "token_by_mint", result: wrapper as Hex });
      }
      return base.evmCall(networkId, call);
    },
  };
};
/** A registry that holds Ostia's chain mark as an asset, and a chain that wears it (the default test chain, with its logo set to that asset), so /v1/logos/ostia is served as the chain's own logo, beside tokens that name no logo asset. */
const withOstia = () => fakeRegistry({ agglayer: { ...REGISTRY_AGGLAYER, verifiedTokens: [] }, assets: { ostia: { logoURI: "assets/ostia.png" } }, files: { "assets/ostia.png": PNG }, chainRecords: { ...REGISTRY_CHAIN_RECORDS, "11155111/39": { ...XLAYER_RECORD, logo: "ostia" } }, tokens: [] });
type Listed = { symbol: string; mint: string; logo?: string };
const list = async (api: ReturnType<typeof makeApi>): Promise<Listed[]> => (await api.get("/v1/tokens")).body.tokens;

describe("a token's logo is its own, never a chain's (Ostia's mark is for Ostia)", () => {
  it("lists a token that has no logo of its own with no logo at all, and serves none under its mint path, while the registry holds Ostia's mark", async () => {
    const added = memoryAdded();
    added.rows.set(NEW_MINT, { mint: NEW_MINT, wrapper: FOO_WRAPPER, name: "Foo", symbol: "FOO", decimals: 6 });
    const logos = memoryLogos();
    const api = makeApi({ registry: withOstia(), env: multiChainEnv(XLAYER_ENV), added: added.store, reads: liveFactory(), warmRoutes: true, mintLogoStore: logos.store });
    expect((await api.get("/v1/chains")).body.chains.some((c: { logo?: string }) => c.logo === "/v1/logos/ostia")).toBe(true);
    expect((await api.raw("/v1/logos/ostia")).statusCode).toBe(200);
    const foo = (await list(api)).find((t) => t.mint === NEW_MINT)!;
    expect(foo).toMatchObject({ symbol: "FOO" });
    expect(foo.logo).toBeUndefined();
    expect((await api.raw(`/v1/logos/mint/${NEW_MINT}`)).statusCode).toBe(404);
  });

  it("lists a token whose mint stored a logo with that mint's path, and a token beside it that has none stays without one", async () => {
    const added = memoryAdded();
    added.rows.set(NEW_MINT, { mint: NEW_MINT, wrapper: FOO_WRAPPER, name: "Foo", symbol: "FOO", decimals: 6 });
    added.rows.set(OTHER_MINT, { mint: OTHER_MINT, wrapper: BAR_WRAPPER, name: "Bar", symbol: "BAR", decimals: 6 });
    const logos = memoryLogos();
    logos.rows.set(NEW_MINT, { type: "image/png", body: Buffer.from(PNG) });
    const api = makeApi({ registry: withOstia(), env: multiChainEnv(XLAYER_ENV), added: added.store, reads: liveFactoryNamingBar(), warmRoutes: true, mintLogoStore: logos.store });
    expect((await api.get("/v1/chains")).body.chains.some((c: { logo?: string }) => c.logo === "/v1/logos/ostia")).toBe(true);
    expect((await api.raw("/v1/logos/ostia")).statusCode).toBe(200);
    const rows = await list(api);
    expect(rows.find((t) => t.mint === NEW_MINT)!.logo).toBe(`/v1/logos/mint/${NEW_MINT}`);
    for (const t of rows) expect(t.logo ?? "", t.symbol).not.toContain("ostia");
    const bar = rows.find((t) => t.mint === OTHER_MINT);
    expect(bar).toMatchObject({ symbol: "BAR" });
    expect(bar!.logo).toBeUndefined();
  });

  // The one realistic way a chain's logo could reach a token is a fallback to the chain the token was born on. The chain that wears the `ostia` mark here is network 39 (withOstia), so a token born on
  // 39 and bridged to Rome is the one a "home chain's logo" change would give that mark to. It has no logo of its own, so it is listed with none and never with the chain's path.
  it("lists a token bridged from the chain that wears Ostia's mark (born on network 39) with no logo, never with that chain's", async () => {
    const SPL_FACTORY = "0x00000000000000000000000000000000000000f5";
    const ADAPTER = "0x00000000000000000000000000000000000000d1";
    const BRIDGED = "0x00000000000000000000000000000000000000d2";
    const ORIGIN = "0x00000000000000000000000000000000000000e5";
    const base = fakeReads(emptyWorld());
    const setUp = {
      block: 100,
      topics: encodeEventTopics({ abi: splFactoryAbi, eventName: "SetUp", args: { originNetwork: 39, originToken: ORIGIN as Hex } }) as Hex[],
      data: encodeAbiParameters([{ type: "address" }, { type: "address" }], [ADAPTER, BRIDGED]),
    };
    const reads: RouteReads = {
      ...base.reads,
      async blockNumber() {
        return 25_000;
      },
      async logs(_networkId, q) {
        return q.fromBlock <= setUp.block && setUp.block <= q.toBlock ? [setUp] : [];
      },
      async evmCall(networkId, call) {
        const to = call.to.toLowerCase();
        const on = (abi: Abi, table: Record<string, () => unknown>): Hex | undefined => {
          let d: { functionName: string };
          try {
            d = decodeFunctionData({ abi, data: call.data });
          } catch {
            return undefined;
          }
          const answer = table[d.functionName];
          return answer ? encodeFunctionResult({ abi, functionName: d.functionName, result: answer() } as never) : undefined;
        };
        let out: Hex | undefined;
        if (to === SPL_FACTORY) out = on(splFactoryAbi, { adapterOf: () => ADAPTER, isAdapter: () => true, bridge: () => ROME_BRIDGE });
        else if (to === ADAPTER) out = on(splAdapterAbi, { mintId: () => pubkeyToBytes32(NEW_MINT), wrapper: () => BRIDGED, name: () => "Bridged", symbol: () => "BRG", decimals: () => 18, splDecimals: () => 9 });
        else if (to === ROME_BRIDGE.toLowerCase() && networkId === 7) out = on(bridgeAbi, { getTokenWrappedAddress: () => ADAPTER });
        return out ?? base.reads.evmCall(networkId, call);
      },
    };
    const env = { ...multiChainEnv(XLAYER_ENV), AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_SPL_ADAPTER_FACTORY: SPL_FACTORY, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "0" };
    const api = makeApi({ registry: withOstia(), env, reads, solanaReads: base.solana.reads, warmRoutes: true, mintLogoStore: memoryLogos().store, mintLogoFetch: async () => new Response("", { status: 404 }) });
    await api.api.routes.refresh().catch(() => undefined);
    await api.api.tokens.refresh();
    expect((await api.get("/v1/chains")).body.chains.some((c: { logo?: string }) => c.logo === "/v1/logos/ostia")).toBe(true);
    expect((await api.raw("/v1/logos/ostia")).statusCode).toBe(200);
    const rows = (await api.get("/v1/tokens")).body.tokens as (Listed & { originNetwork?: number })[];
    const bridged = rows.find((t) => t.mint === NEW_MINT)!;
    expect(bridged).toMatchObject({ originNetwork: 39, originToken: ORIGIN });
    expect(bridged.logo).toBeUndefined();
    for (const t of rows) expect(t.logo ?? "", t.symbol).not.toContain("ostia");
  });
});
