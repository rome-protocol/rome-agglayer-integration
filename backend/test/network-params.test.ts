// The network is a deploy setting, never code: which registry entry and release to read, the chain id, the L1 and the Solana cluster all come
// from the deploy settings and the registry record. These tests run a mainnet-like deployment next to the testnet one.
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { patAuth } from "../src/api/registry-auth.js";
import { RegistryRecordError, checkRegistryEntry, createRegistrySource, readAgglayerRecord, readRomeChain, type RegistryAgglayer, type RegistryChain } from "../src/api/registry.js";
import { ROME_BRIDGE, ETH_BRIDGE, REGISTRY_AGGLAYER, REGISTRY_CHAIN, WSOL_WRAPPER, fakeRegistry, makeApi } from "./api-helpers.js";
import { MAINNET_ENV, TESTNET_ENV, testConfig } from "./net-env.js";
import { EVM_WALLET, RECIPIENT, emptyWorld, fakeReads } from "./routes-helpers.js";

const MAINNET_CHAIN = {
  chainId: 7531, name: "Rome Rubicon", network: "mainnet", status: "live", nativeCurrency: { name: "Rome Rubicon", symbol: "USDC", decimals: 18 },
  rpcUrl: "https://rome-node.example", romeEvmProgramId: "RPTWwELXAY4KC9ZPHhaxp7Sq1hHtU3HNEgLbSegCcWf", solana: { cluster: "mainnet-beta", rpc: "https://solana-node.example" },
};
const MAINNET_AGGLAYER = { chainSlug: "rubicon", l1Slug: "ethereum", l1ChainId: 1, networkId: 1, rubicon: { bridge: { proxy: ROME_BRIDGE } }, ethereum: { bridge: ETH_BRIDGE } };
const MAINNET_CHAINS_JSON = JSON.stringify([{ networkId: 0, name: "Ethereum", nativeSymbol: "ETH", etaSeconds: 1200, rpcUrl: "https://ethereum-node.example" }]);
const TESTNET_NAMES = /hadrian|sepolia|devnet|200010|11155111/i;

const mainnetApi = () =>
  makeApi({
    env: { ...MAINNET_ENV, AGGLAYER_ROME_NETWORK_ID: "1", AGGLAYER_CHAINS_JSON: MAINNET_CHAINS_JSON },
    registry: fakeRegistry({ chain: MAINNET_CHAIN, agglayer: MAINNET_AGGLAYER }),
    reads: fakeReads(emptyWorld()).reads,
    warmRoutes: true,
  });

describe("a mainnet-like deployment", () => {
  it("names no testnet and no testnet id in the chain facts", async () => {
    const { status, body } = await mainnetApi().get("/v1/chains");
    expect(status).toBe(200);
    expect(body.chains).toEqual([
      expect.objectContaining({ networkId: 1, name: "Rome Rubicon", kind: "rome", chainId: 7531, solana: { cluster: "mainnet-beta", explorerUrl: "https://explorer.solana.com" } }),
      expect.objectContaining({ networkId: 0, name: "Ethereum", kind: "ethereum", chainId: 1, solana: null }),
    ]);
    expect(JSON.stringify(body)).not.toMatch(TESTNET_NAMES);
  });

  it("builds the route facts from the sections the record names, with no testnet name in a quote", async () => {
    const api = mainnetApi();
    const { status, body } = await api.get("/v1/quote?" + new URLSearchParams({ direction: "out", token: WSOL_WRAPPER, destination: "0", amount: "1500000000", recipient: RECIPIENT, account: EVM_WALLET }));
    expect(status).toBe(200);
    expect(body.steps.map((s: { id: string }) => s.id)).toEqual(["grant-token", "grant-bridge", "send"]);
    expect(body.steps[2].to).toBe(ROME_BRIDGE);
    expect(JSON.stringify(body)).not.toMatch(TESTNET_NAMES);
  });

  it("takes the Solana explorer base from the chain record when it names one", async () => {
    const api = makeApi({
      env: { ...MAINNET_ENV, AGGLAYER_ROME_NETWORK_ID: "1" },
      registry: fakeRegistry({ chain: { ...MAINNET_CHAIN, solana: { ...MAINNET_CHAIN.solana, explorerUrl: "https://explorer.example/" } }, agglayer: MAINNET_AGGLAYER }),
    });
    expect((await api.get("/v1/chains")).body.chains[0].solana).toEqual({ cluster: "mainnet-beta", explorerUrl: "https://explorer.example" });
  });
});

describe("the testnet record gives today's values", () => {
  it("lists Rome's chain id and the Solana cluster, and Ethereum's chain id from l1ChainId", async () => {
    const { body } = await makeApi().get("/v1/chains");
    expect(body.chains[0]).toMatchObject({ kind: "rome", chainId: 200010, solana: { cluster: "devnet", explorerUrl: "https://explorer.solana.com" } });
    expect(body.chains[1]).toMatchObject({ kind: "ethereum", chainId: 11155111 });
  });

  it("reads the Rome bridge from the hadrian section and Ethereum's from the sepolia section", () => {
    expect(readAgglayerRecord(REGISTRY_AGGLAYER)).toMatchObject({ romeKey: "hadrian", l1Key: "sepolia", l1ChainId: 11155111, rome: { bridge: { proxy: ROME_BRIDGE } }, l1: { bridge: ETH_BRIDGE } });
  });

  it("reads the testnet registry entry from the deploy's settings", () => {
    expect(testConfig().registry).toMatchObject({ ref: "main", chainDir: "200010-hadrian" });
    expect(testConfig().romeChainId).toBe(200010);
  });
});

describe("a missing deploy setting stops the service with its name", () => {
  for (const name of ["ROME_CHAIN_ID", "REGISTRY_CHAIN_DIR", "REGISTRY_REF"]) {
    it(`refuses to start without ${name}`, () => {
      const env: Record<string, string | undefined> = { ...TESTNET_ENV };
      delete env[name];
      expect(() => loadConfig(env)).toThrow(new RegExp(`^${name} is required: `));
      expect(() => loadConfig({ ...env, [name]: "  " })).toThrow(new RegExp(`^${name} is required: `));
    });
  }

  it("refuses a chain id that is not a number above zero, and a registry ref that is not a plain name", () => {
    expect(() => testConfig({ ROME_CHAIN_ID: "abc" })).toThrow(/ROME_CHAIN_ID must be a whole number/);
    expect(() => testConfig({ ROME_CHAIN_ID: "0" })).toThrow(/ROME_CHAIN_ID must be a chain id above zero/);
    for (const ref of ["a b", "main/../x", "main?x=1", "https://x.example/main"]) expect(() => testConfig({ REGISTRY_REF: ref })).toThrow(/REGISTRY_REF must be a branch, tag or commit name/);
    for (const ref of ["main", "v0.34.0", "c2fc3d2bf5d383872eb0554efeb063482b3ada2f"]) expect(testConfig({ REGISTRY_REF: ref }).registry.ref).toBe(ref);
  });

  it("has no testnet default left for any of them", () => {
    expect(() => loadConfig({})).toThrow(/ROME_CHAIN_ID is required/);
    expect(() => loadConfig({ ROME_CHAIN_ID: "200010" })).toThrow(/REGISTRY_CHAIN_DIR is required/);
    expect(() => loadConfig({ ROME_CHAIN_ID: "200010", REGISTRY_CHAIN_DIR: "200010-hadrian" })).toThrow(/REGISTRY_REF is required/);
  });

  it("refuses the old public-CDN setting instead of ignoring it", () => {
    expect(() => testConfig({ REGISTRY_BASE_URL: "https://cdn.jsdelivr.net/gh/rome-protocol/rome-registry@v0.3.0" })).toThrow(/REGISTRY_BASE_URL is no longer read.*REGISTRY_REF/);
  });
});

describe("a registry record without a required field is a clear error", () => {
  const without = (field: string): RegistryAgglayer => {
    const r: Record<string, unknown> = { ...REGISTRY_AGGLAYER };
    delete r[field];
    return r as RegistryAgglayer;
  };

  it("names the missing field of the AggLayer record", () => {
    expect(() => readAgglayerRecord(without("chainSlug"))).toThrow(/no chainSlug/);
    expect(() => readAgglayerRecord(without("l1Slug"))).toThrow(/no l1Slug/);
    expect(() => readAgglayerRecord(without("l1ChainId"))).toThrow(/no l1ChainId/);
    expect(() => readAgglayerRecord({ ...REGISTRY_AGGLAYER, l1ChainId: "1" } as unknown as RegistryAgglayer)).toThrow(/no l1ChainId/);
    expect(() => readAgglayerRecord(without("chainSlug"))).toThrow(RegistryRecordError);
  });

  it("refuses a slug that names no section, or the same section twice", () => {
    expect(() => readAgglayerRecord({ ...REGISTRY_AGGLAYER, chainSlug: "rubicon" })).toThrow(/no "rubicon" section/);
    expect(() => readAgglayerRecord({ ...REGISTRY_AGGLAYER, l1Slug: "ethereum" })).toThrow(/no "ethereum" section/);
    expect(() => readAgglayerRecord({ ...REGISTRY_AGGLAYER, l1Slug: "hadrian" })).toThrow(/one section/);
  });

  it("names the missing field of the chain record, and a chain that is not the one the deploy serves", () => {
    const chain = REGISTRY_CHAIN as RegistryChain;
    expect(() => readRomeChain({ ...chain, solana: { rpc: "https://x.example" } }, 200010)).toThrow(/no solana\.cluster/);
    const without = (field: keyof RegistryChain): RegistryChain => Object.fromEntries(Object.entries(chain).filter(([k]) => k !== field));
    const noSolana = without("solana");
    const noChainId = without("chainId");
    expect(() => readRomeChain(noSolana, 200010)).toThrow(/no solana\.cluster/);
    expect(() => readRomeChain(noChainId, 200010)).toThrow(/no chainId/);
    expect(() => readRomeChain(chain, 7531)).toThrow(/chain 200010, but ROME_CHAIN_ID is 7531/);
  });

  it("stops the chain list, and the route facts, on a record that lacks a field", async () => {
    const noSlug = fakeRegistry({ agglayer: without("l1Slug") });
    const api = makeApi({ registry: noSlug });
    expect((await api.get("/v1/chains")).status).toBe(503);
    const noCluster = makeApi({ registry: fakeRegistry({ chain: { ...REGISTRY_CHAIN, solana: { rpc: "https://x.example" } } }) });
    expect((await noCluster.get("/v1/chains")).status).toBe(503);
  });
});

describe("the start-up check of the registry entry", () => {
  const skipped = vi.fn();
  it("passes the testnet entry and the mainnet-like one", async () => {
    await expect(checkRegistryEntry(fakeRegistry().source, 200010, skipped)).resolves.toBeUndefined();
    await expect(checkRegistryEntry(fakeRegistry({ chain: MAINNET_CHAIN, agglayer: MAINNET_AGGLAYER }).source, 7531, skipped)).resolves.toBeUndefined();
    expect(skipped).not.toHaveBeenCalled();
  });

  it("stops on a record that lacks a field, naming it", async () => {
    await expect(checkRegistryEntry(fakeRegistry({ agglayer: { ...REGISTRY_AGGLAYER, l1Slug: undefined } }).source, 200010)).rejects.toThrow(/no l1Slug/);
    await expect(checkRegistryEntry(fakeRegistry().source, 7531)).rejects.toThrow(/ROME_CHAIN_ID is 7531/);
  });

  it("stops when the registry has no such entry, and carries on when the registry does not answer", async () => {
    const answer = (status: number) => (async () => new Response("{}", { status })) as unknown as typeof fetch;
    const source = (status: number) => createRegistrySource({ ref: "main", chainDir: "1-nowhere", auth: patAuth("pat-for-tests"), fetch: answer(status) });
    await expect(checkRegistryEntry(source(404), 1)).rejects.toThrow(/answered 404.*REGISTRY_REF or REGISTRY_CHAIN_DIR/);
    await expect(checkRegistryEntry(source(403), 1)).rejects.toThrow(/answered 403.*refused the token/);
    await expect(checkRegistryEntry(source(503), 1, skipped)).resolves.toBeUndefined();
    expect(skipped).toHaveBeenCalledWith(expect.stringMatching(/503/));
  });
});
