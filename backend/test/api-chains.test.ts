import { describe, expect, it } from "vitest";
import { testConfig } from "./net-env.js";
import { AGGLAYER_BRIDGE, bridgeOfRecordKind } from "../src/api/chains.js";
import { AGGLAYER_RECORD_KIND } from "../src/api/registry.js";
import { AGGKIT_URL, OTHER_CHAIN_URL, REGISTRY_CHAIN, fakeRegistry, makeApi } from "./api-helpers.js";

describe("chain config", () => {
  it("lists Rome from the registry, then the configured chains, with ETA and the claim mode", async () => {
    const api = makeApi();
    const { status, body } = await api.get("/v1/chains");
    expect(status).toBe(200);
    expect(body.stale).toBe(false);
    // The shape of every chain: the facts and the times per direction; no bridge-service URL (it stays server-side).
    const common = { vm: "evm", nativeDecimals: null, publicRpcUrl: null, claimOnChain: null };
    const rome = { publicRpcUrl: REGISTRY_CHAIN.rpcUrl, romeEvmProgramId: REGISTRY_CHAIN.romeEvmProgramId };
    expect(body.chains).toEqual([
      { ...common, ...rome, networkId: 7, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", nativeDecimals: 18, etaSeconds: null, etaInSeconds: null, etaOutSeconds: null, autoClaim: null, explorerUrl: null, chainId: 200010, solana: { cluster: "devnet", explorerUrl: "https://explorer.solana.com" }, bridge: null },
      { ...common, networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", nativeDecimals: 18, etaSeconds: 1200, etaInSeconds: 1200, etaOutSeconds: 1200, autoClaim: null, explorerUrl: null, chainId: 11155111, solana: null, bridge: { name: "AggLayer", by: "Polygon" } },
      { ...common, networkId: 9, name: "Other Chain", kind: "agglayer", nativeSymbol: "OC", nativeDecimals: 18, etaSeconds: 900, etaInSeconds: 900, etaOutSeconds: 900, autoClaim: true, explorerUrl: null, chainId: null, solana: null, bridge: { name: "AggLayer", by: "Polygon" } },
      { ...common, networkId: 11, name: "No Service Chain", kind: "agglayer", nativeSymbol: "NS", etaSeconds: null, etaInSeconds: null, etaOutSeconds: null, autoClaim: null, explorerUrl: null, chainId: null, solana: null, bridge: { name: "AggLayer", by: "Polygon" } },
    ]);
  });

  it("gives a Rome chain's proxy and program to the page: the registry's own rpcUrl and romeEvmProgramId, so the web is built with neither", async () => {
    const rome = (await makeApi().get("/v1/chains")).body.chains.find((c: { kind: string }) => c.kind === "rome");
    expect(rome).toMatchObject({ publicRpcUrl: REGISTRY_CHAIN.rpcUrl, romeEvmProgramId: REGISTRY_CHAIN.romeEvmProgramId });
    const other = (await makeApi().get("/v1/chains")).body.chains.filter((c: { kind: string }) => c.kind !== "rome");
    for (const c of other) expect(c, String(c.networkId)).not.toHaveProperty("romeEvmProgramId");
  });

  it("never publishes the keyed node (ROME_RPC_URL), and a registry rpcUrl that is not https is not given out", async () => {
    const keyed = "https://keyed-node.example/SECRET-PATH";
    const withKey = await makeApi({ env: { ROME_RPC_URL: keyed } }).get("/v1/chains");
    expect(JSON.stringify(withKey.body)).not.toContain(keyed);
    expect(withKey.body.chains[0].publicRpcUrl).toBe(REGISTRY_CHAIN.rpcUrl);
    const plain = await makeApi({ registry: fakeRegistry({ chain: { ...REGISTRY_CHAIN, rpcUrl: "http://plain-node.example" } }) }).get("/v1/chains");
    expect(plain.body.chains[0].publicRpcUrl).toBeNull();
    const none = await makeApi({ registry: fakeRegistry({ chain: { ...REGISTRY_CHAIN, romeEvmProgramId: "" } }) }).get("/v1/chains");
    expect(none.body.chains[0].romeEvmProgramId).toBeNull();
  });

  it("does not publish a bridge-service URL: not ours, not a chain's own", async () => {
    const api = makeApi();
    const text = JSON.stringify((await api.get("/v1/chains")).body);
    expect(text).not.toContain(AGGKIT_URL);
    expect(text).not.toContain(OTHER_CHAIN_URL);
    expect(text).not.toContain("bridgeServiceUrl");
  });

  it("is read from the registry once and then only from Redis, whatever time passes", async () => {
    const api = makeApi();
    await api.get("/v1/chains");
    api.redis.advance(3600);
    await api.get("/v1/chains");
    expect(api.registry.state.chainCalls).toBe(1);
    expect(api.redis.ttls.get("agglayer:chains:200010")).toBe(24 * 60 * 60);
  });

  it("keeps the last good config, marked stale, when a background refresh fails", async () => {
    const api = makeApi();
    await api.get("/v1/chains");
    api.registry.state.fail = true;
    await expect(api.api.refresh()).rejects.toThrow();
    const { status, body } = await api.get("/v1/chains");
    expect(status).toBe(200);
    expect(body.stale).toBe(true);
    expect(body.chains[0].name).toBe("Rome Hadrian");
  });

  it("keeps Ethereum's chain id when only the AggLayer record cannot be read during a refresh", async () => {
    const api = makeApi();
    const before = (await api.get("/v1/chains")).body.chains;
    expect(before.find((c: { networkId: number }) => c.networkId === 0).chainId).toBe(11155111);
    api.registry.state.failAgglayer = true;
    await expect(api.api.refresh()).rejects.toThrow();
    const { status, body } = await api.get("/v1/chains");
    expect(status).toBe(200);
    expect(body.chains.find((c: { networkId: number }) => c.networkId === 0).chainId).toBe(11155111);
  });

  it("adds Ethereum as network 0 when the configuration does not name it", async () => {
    const api = makeApi({ env: { AGGLAYER_CHAINS_JSON: "[]" } });
    const ids = (await api.get("/v1/chains")).body.chains.map((c: { networkId: number }) => c.networkId);
    expect(ids).toEqual([7, 0]);
  });
});

describe("configuration", () => {
  it("reads the registry, AggKit and chain settings; the network settings come from the deploy, the rest has safe defaults", () => {
    const c = testConfig({});
    expect(c.aggkit).toMatchObject({ baseUrl: undefined, timeoutMs: 1500, retries: 1 });
    expect(c.registry).toMatchObject({ ref: "main", chainDir: "200010-hadrian", timeoutMs: 2000 });
    expect(Object.keys(c.registry).sort()).toEqual(["auth", "chainDir", "ref", "timeoutMs"]);
    expect(c.romeChainId).toBe(200010);
    expect(c.chains).toEqual([]);
  });

  it("refuses chain JSON that is not a list of chains", () => {
    expect(() => testConfig({ AGGLAYER_CHAINS_JSON: "{" })).toThrow(/AGGLAYER_CHAINS_JSON/);
    expect(() => testConfig({ AGGLAYER_CHAINS_JSON: '[{"name":"x"}]' })).toThrow(/networkId/);
    expect(() => testConfig({ AGGLAYER_CHAINS_JSON: '[{"networkId":1,"name":"x","bridgeServiceUrl":"ftp://x"}]' })).toThrow(/bridgeServiceUrl/);
  });
});

describe("the bridge a path names", () => {
  it("is keyed by the kind of the registry record the paths are read from: the agglayer record means AggLayer, by Polygon", () => {
    expect(AGGLAYER_RECORD_KIND).toBe("agglayer");
    expect(bridgeOfRecordKind("agglayer")).toEqual({ name: "AggLayer", by: "Polygon" });
    expect(AGGLAYER_BRIDGE).toBe(bridgeOfRecordKind(AGGLAYER_RECORD_KIND));
  });

  it("is refused for a record kind that has no name yet, so a new bridge is named where it is added", () => {
    expect(() => bridgeOfRecordKind("cctp")).toThrow(/no bridge is named/);
  });
});
