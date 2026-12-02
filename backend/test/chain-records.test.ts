import { describe, expect, it } from "vitest";
import { autoClaimOf, loadChainRecords, mergeChains, readChainRecords } from "../src/api/chainrecords.js";
import { bridgeServiceUrlFor } from "../src/config.js";
import { fakeRegistry, makeApi, multiChainEnv, XLAYER_ENV } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

// The registry holds each chain's public facts, the deployment config holds the keyed RPC, our bridge-service URL and the switch.
// The two are merged by network id; a chain with no deployment config part, or whose switch is not ON, is not listed.
const BRIDGE = "0x00000000000000000000000000000000000000d1";
const record = (over: Record<string, unknown> = {}) => ({
  networkId: 37, name: "Bokuto", vm: "evm", evmChainId: 737373, nativeSymbol: "ETH", nativeDecimals: 18, bridge: BRIDGE,
  explorerUrl: "https://explorer.example/", publicRpcUrl: "https://rpc.example", logo: "bokuto", etaInSeconds: null, etaOutSeconds: null, claimOnChain: "user", ...over,
});
const env = (...chains: unknown[]) => testConfig({ AGGLAYER_CHAINS_JSON: JSON.stringify(chains) }).chains;

describe("the chain records of the registry", () => {
  it("reads every field of a chain record, and takes none from a record that is not a chain", () => {
    const [r] = readChainRecords([record()]);
    expect(r).toMatchObject({
      networkId: 37, name: "Bokuto", vm: "evm", evmChainId: 737373, nativeSymbol: "ETH", nativeDecimals: 18, bridge: BRIDGE, explorerUrl: "https://explorer.example",
      publicRpcUrl: "https://rpc.example", logo: "bokuto", etaInSeconds: null, etaOutSeconds: null, claimOnChain: "user",
    });
    expect(readChainRecords([])).toEqual([]);
  });

  it("lower-cases the bridge and keeps measured times", () => {
    const [r] = readChainRecords([record({ bridge: BRIDGE.toUpperCase().replace("0X", "0x"), etaInSeconds: 600, etaOutSeconds: 1800 })]);
    expect(r).toMatchObject({ bridge: BRIDGE, etaInSeconds: 600, etaOutSeconds: 1800 });
  });

  it("drops a record that is wrong, says so, and keeps the others (one chain's mistake never takes Ethereum down)", () => {
    const logged: string[] = [];
    const list = readChainRecords(
      [
        record({ networkId: 1, evmChainId: -3 }), record({ networkId: 2, bridge: "nope" }), record({ networkId: 3, publicRpcUrl: "http://plain.example" }),
        record({ networkId: 4, claimOnChain: "maybe" }), record({ networkId: 5, vm: "miden" }), record({ networkId: 6, name: "" }), record({ networkId: 7, etaInSeconds: 0 }),
        record({ networkId: 8, evmChainId: undefined }), record({ networkId: 9 }), record({ networkId: 9 }), null,
      ],
      (event, fields) => logged.push(`${event} ${JSON.stringify(fields)}`),
    );
    expect(list.map((r) => r.networkId)).toEqual([9]);
    expect(logged.length).toBe(10);
    expect(logged[0]).toContain("evmChainId");
    expect(logged.at(-2)).toContain("twice");
  });
});

describe("the deployment settings' part of a chain", () => {
  it("is read per network id: the switch, the keyed node, our bridge service; any public fact in it wins over the registry's", () => {
    const [c] = env({ networkId: 37, enabled: true, rpcUrl: "https://keyed.example/k", bridgeServiceUrl: "https://svc.example/", evmChainId: 5, nativeDecimals: 6, claimOnChain: "operator", etaInSeconds: 10, etaOutSeconds: 20 });
    expect(c).toMatchObject({ networkId: 37, enabled: true, rpcUrl: "https://keyed.example/k", bridgeServiceUrl: "https://svc.example", name: null, evmChainId: 5, nativeDecimals: 6, claimOnChain: "operator", etaInSeconds: 10, etaOutSeconds: 20 });
  });

  it("refuses a switch that is not true or false and facts that are wrong", () => {
    expect(() => env({ networkId: 37, enabled: "yes" })).toThrow(/enabled/);
    expect(() => env({ networkId: 37, evmChainId: 0 })).toThrow(/evmChainId/);
    expect(() => env({ networkId: 37, publicRpcUrl: "http://plain.example" })).toThrow(/publicRpcUrl/);
    expect(() => env({ networkId: 37, claimOnChain: "x" })).toThrow(/claimOnChain/);
    expect(() => env({ networkId: 37, nativeDecimals: 99 })).toThrow(/nativeDecimals/);
    expect(() => env({ networkId: 37, vm: "miden" })).toThrow(/vm/);
    // A logo is a registry asset's name, which the logo route serves only in lower case.
    expect(() => env({ networkId: 37, logo: "XLayer" })).toThrow(/logo/);
  });

  it("no longer needs a name: the registry gives it", () => {
    expect(env({ networkId: 37, enabled: true })[0]?.name).toBeNull();
  });
});

describe("the merge", () => {
  const merged = (envs: unknown[], recs: unknown[], romeNetworkId = 7) => mergeChains(env(...envs), readChainRecords(recs), romeNetworkId);

  it("lists a registry chain only when the deployment settings have a part for it and its switch is ON", () => {
    expect(merged([], [record()])).toEqual([]);
    expect(merged([{ networkId: 37 }], [record()]).map((c) => c.listed)).toEqual([false]);
    expect(merged([{ networkId: 37, enabled: false }], [record()]).map((c) => c.listed)).toEqual([false]);
    expect(merged([{ networkId: 37, enabled: true }], [record()]).map((c) => c.listed)).toEqual([true]);
  });

  it("keeps a chain that the deployment settings describe in full, with no registry record, as it always was (Ethereum Sepolia)", () => {
    const [c] = merged([{ networkId: 0, name: "Ethereum Sepolia", nativeSymbol: "ETH", etaSeconds: 1200 }], []);
    expect(c).toMatchObject({ networkId: 0, listed: true, name: "Ethereum Sepolia", etaSeconds: 1200 });
    expect(merged([{ networkId: 0, name: "Ethereum Sepolia", enabled: false }], [])[0]?.listed).toBe(false);
  });

  it("fills what the deployment settings left out from the record, and lets them win where they name a fact", () => {
    const [c] = merged([{ networkId: 37, enabled: true, rpcUrl: "https://keyed.example", name: "Katana Bokuto" }], [record()]);
    expect(c).toMatchObject({ networkId: 37, name: "Katana Bokuto", evmChainId: 737373, bridge: BRIDGE, publicRpcUrl: "https://rpc.example", rpcUrl: "https://keyed.example", logo: "bokuto", claimOnChain: "user" });
  });

  it("never lists Rome itself, and never lists a chain that has no name from either side", () => {
    expect(merged([{ networkId: 7, enabled: true, name: "Rome" }], []).length).toBe(0);
    expect(merged([{ networkId: 12, enabled: true }], []).map((c) => c.listed)).toEqual([false]);
  });

  it("derives who claims from claimOnChain, and lets the old autoClaim flag win", () => {
    const by = (rec: Record<string, unknown>, e: Record<string, unknown> = {}) => autoClaimOf(merged([{ networkId: 37, enabled: true, ...e }], [record(rec)])[0] as never);
    expect(by({ claimOnChain: "user" })).toBe(false);
    expect(by({ claimOnChain: "operator" })).toBe(true);
    expect(by({ claimOnChain: "operator" }, { autoClaim: false })).toBe(false);
    expect(by({ claimOnChain: null })).toBeNull();
  });
});

describe("a bridge service for each network, from the settings", () => {
  const config = testConfig({
    AGGKIT_BRIDGE_SERVICE_URL: "http://aggkit.example:5577", AGGLAYER_ROME_NETWORK_ID: "7",
    AGGLAYER_CHAINS_JSON: JSON.stringify([{ networkId: 37, enabled: true, bridgeServiceUrl: "https://svc.example/" }, { networkId: 39, enabled: true }]),
  });
  it("is ours for Ethereum and Rome, the chain's own for another, and none when the deployment settings name none", () => {
    expect(bridgeServiceUrlFor(config, 0)).toBe("http://aggkit.example:5577");
    expect(bridgeServiceUrlFor(config, 7)).toBe("http://aggkit.example:5577");
    expect(bridgeServiceUrlFor(config, 37)).toBe("https://svc.example");
    expect(bridgeServiceUrlFor(config, 39)).toBeNull();
    expect(bridgeServiceUrlFor(config, 123)).toBeNull();
  });
});

describe("the chain records in the registry: one file each, under the settlement chain", () => {
  const L1 = 11155111;
  const file = (over: Record<string, unknown> = {}) => ({ schemaVersion: "1", l1ChainId: L1, ...record(), ...over });
  const load = (r: ReturnType<typeof fakeRegistry>, ids: number[], log: string[] = [], l1 = L1) => loadChainRecords(r.source, l1, ids, 7, (e, f) => log.push(`${e} ${JSON.stringify(f)}`));

  it("reads apps/agglayer/chains/<l1ChainId>/<networkId>.json for each chain the deployment settings name", async () => {
    const r = fakeRegistry({ chainRecords: { [`${L1}/37`]: file() } });
    expect((await load(r, [37, 37])).map((c) => c.networkId)).toEqual([37]);
    expect(r.state.chainRecordCalls).toEqual([`${L1}/37`]);
  });

  it("does not read Ethereum's or Rome's: Sepolia is described in full by the deployment settings, and Rome by its chain record; nothing is asked when no other chain is named", async () => {
    const r = fakeRegistry();
    expect(await load(r, [0, 7])).toEqual([]);
    expect(await load(r, [])).toEqual([]);
    expect(r.state.chainRecordCalls).toEqual([]);
  });

  it("does not read a record filed under another settlement chain (a network id is only unique inside one AggLayer)", async () => {
    const r = fakeRegistry({ chainRecords: { "1/37": file({ l1ChainId: 1 }) } });
    expect(await load(r, [37])).toEqual([]);
    expect(r.state.chainRecordCalls).toEqual([`${L1}/37`]);
  });

  it("hides a chain the registry has no file for, and lists Ethereum and Rome as before", async () => {
    const api = makeApi({ registry: fakeRegistry({ chainRecords: {} }), env: multiChainEnv(XLAYER_ENV) });
    expect((await api.get("/v1/chains")).body.chains.map((c: { networkId: number }) => c.networkId)).toEqual([7, 0]);
  });

  it("drops a file that says another network or settlement chain than its path, and logs it", async () => {
    const log: string[] = [];
    const r = fakeRegistry({ chainRecords: { [`${L1}/37`]: file({ networkId: 38 }), [`${L1}/38`]: file({ networkId: 38, l1ChainId: 1 }) } });
    expect(await load(r, [37, 38], log)).toEqual([]);
    expect(log.length).toBe(2);
    expect(log[0]).toContain("another network or settlement chain");
  });

  it("fails the load when the registry cannot be read (not a 404), so the last good list stands", async () => {
    const r = fakeRegistry();
    r.state.fail = true;
    await expect(load(r, [37])).rejects.toThrow();
  });

  it("asks the registry for no chain record while the deployment settings name only Sepolia", async () => {
    const registry = fakeRegistry();
    const api = makeApi({ registry, env: multiChainEnv(), warmRoutes: true });
    await api.get("/v1/chains");
    await api.api.refresh();
    expect(registry.state.chainRecordCalls).toEqual([]);
  });
});
