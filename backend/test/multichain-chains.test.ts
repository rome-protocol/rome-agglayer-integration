import { describe, expect, it, vi } from "vitest";
import { BOKUTO_ENV, XLAYER_ENV, XLAYER_RECORD, XL_NODE, XL_SERVICE, fakeRegistry, makeApi, multiChainEnv } from "./api-helpers.js";

// /v1/chains is each chain's registry record merged with the deployment config's part, only for a chain whose switch is ON.
const list = async (api: ReturnType<typeof makeApi>) => (await api.get("/v1/chains")).body.chains as Record<string, unknown>[];
const ids = (chains: Record<string, unknown>[]) => chains.map((c) => c["networkId"]);
const multi = (...parts: unknown[]) => makeApi({ registry: fakeRegistry(), env: multiChainEnv(...parts) });

describe("another chain's entry in /v1/chains", () => {
  it("gives the chain's own EVM chain id, from its record, with the coin, the public node and who claims", async () => {
    const chains = await list(multi(XLAYER_ENV));
    expect(ids(chains)).toEqual([7, 0, 39]);
    expect(chains[2]).toMatchObject({
      networkId: 39, name: "X Layer testnet", kind: "agglayer", vm: "evm", chainId: 1952, nativeSymbol: "OKB", nativeDecimals: 18, publicRpcUrl: "https://public-rpc.xlayer.example",
      explorerUrl: "https://xlayer-explorer.example", claimOnChain: "user", autoClaim: false, etaInSeconds: null, etaOutSeconds: null, etaSeconds: null, bridge: { name: "AggLayer", by: "Polygon" },
    });
  });

  it("keeps Ethereum Sepolia and Rome as they are: Sepolia's id from the registry's l1ChainId, its old single time for both directions", async () => {
    const chains = await list(multi(XLAYER_ENV));
    expect(chains[0]).toMatchObject({ networkId: 7, kind: "rome", chainId: 200010 });
    expect(chains[1]).toMatchObject({ networkId: 0, kind: "ethereum", chainId: 11155111, nativeSymbol: "ETH", nativeDecimals: 18, etaSeconds: 1200, etaInSeconds: 1200, etaOutSeconds: 1200 });
  });

  it("is hidden until its switch is ON: no deployment part, an OFF switch or none named", async () => {
    expect(ids(await list(multi()))).toEqual([7, 0]);
    expect(ids(await list(multi({ ...XLAYER_ENV, enabled: false })))).toEqual([7, 0]);
    expect(ids(await list(multi({ networkId: 39, rpcUrl: XL_NODE })))).toEqual([7, 0]);
    expect(ids(await list(multi(XLAYER_ENV, { ...BOKUTO_ENV, enabled: false })))).toEqual([7, 0, 39]);
    expect(ids(await list(multi(BOKUTO_ENV, XLAYER_ENV)))).toEqual([7, 0, 37, 39]);
  });

  it("never publishes the bridge-service URL or the keyed node", async () => {
    const text = JSON.stringify((await multi(XLAYER_ENV).get("/v1/chains")).body);
    expect(text).not.toContain(XL_SERVICE);
    expect(text).not.toContain(XL_NODE);
    expect(text).not.toContain("bridgeServiceUrl");
    expect(text).not.toContain("rpcUrl\"");
  });

  it("never serves a bridge-service URL from a copy kept before it was removed from the answer", async () => {
    const api = multi(XLAYER_ENV);
    await list(api);
    const key = "agglayer:chains:200010";
    const kept = JSON.parse(api.redis.data.get(key) as string) as { value: Record<string, unknown>[] };
    for (const c of kept.value) c["bridgeServiceUrl"] = XL_SERVICE;
    api.redis.data.set(key, JSON.stringify(kept));
    const text = JSON.stringify((await api.get("/v1/chains")).body);
    expect(text).not.toContain(XL_SERVICE);
    expect(text).not.toContain("bridgeServiceUrl");
  });

  it("gives the time per direction, null until measured; one old time still stands for both", async () => {
    const api = multi({ ...XLAYER_ENV, etaInSeconds: 7200 }, { ...BOKUTO_ENV, etaSeconds: 300, etaOutSeconds: 600 });
    const byId = Object.fromEntries((await list(api)).map((c) => [String(c["networkId"]), c]));
    expect(byId["39"]).toMatchObject({ etaInSeconds: 7200, etaOutSeconds: null, etaSeconds: null });
    expect(byId["37"]).toMatchObject({ etaInSeconds: 300, etaOutSeconds: 600, etaSeconds: 300 });
  });

  it("lets the deployment settings' own fact win over the registry's, and serves the chain's logo when its asset has one", async () => {
    const api = makeApi({
      registry: fakeRegistry({ assets: { xlayer: { logoURI: "https://cdn.example/xlayer.png" } } }),
      env: multiChainEnv({ ...XLAYER_ENV, name: "X Layer (OKX)", evmChainId: 196 }),
    });
    expect((await list(api))[2]).toMatchObject({ name: "X Layer (OKX)", chainId: 196, logo: "/v1/logos/xlayer" });
    // A chain whose asset has no logo carries none, and the logo is listed, so the route serves it.
    const bare = multi(XLAYER_ENV);
    expect((await list(bare))[2]).not.toHaveProperty("logo");
  });

  it("serves the logo it names from the API like the AggLayer mark, and not a logo no chain lists", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const fetcher = vi.fn(async () => new Response(png, { status: 200 })) as unknown as typeof fetch;
    const api = makeApi({
      registry: fakeRegistry({ assets: { xlayer: { logoURI: "https://cdn.example/xlayer.png" }, other: { logoURI: "https://cdn.example/o.png" } } }),
      env: multiChainEnv(XLAYER_ENV), logoFetch: fetcher,
    });
    expect((await api.raw("/v1/logos/xlayer")).statusCode).toBe(200);
    expect((await api.raw("/v1/logos/other")).statusCode).toBe(404);
  });

  it("does not take Ethereum and Rome down for a record that is wrong; it logs and leaves that chain out", async () => {
    const logged: string[] = [];
    const bad = { "11155111/39": { ...XLAYER_RECORD, evmChainId: "x" } };
    const api = makeApi({ registry: fakeRegistry({ chainRecords: bad }), env: multiChainEnv(XLAYER_ENV), log: (e, f) => logged.push(`${e} ${JSON.stringify(f)}`) });
    expect(ids(await list(api))).toEqual([7, 0]);
    expect(logged.some((l) => l.startsWith("chain record dropped") && l.includes("evmChainId"))).toBe(true);
  });
});
