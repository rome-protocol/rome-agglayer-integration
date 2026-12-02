import { describe, expect, it } from "vitest";
import { readChainRecords } from "../src/api/chainrecords.js";
import { workerChains } from "../src/worker/chains.js";
import { BOKUTO_ENV, REGISTRY_CHAIN_RECORDS, XLAYER_ENV, XL_BRIDGE, XL_SERVICE, multiChainEnv } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

// The worker takes the bridge service of each network from the settings, the chain's bridge from the deployment config or the registry record, and who claims from the record.
const config = (...parts: unknown[]) => testConfig({ AGGKIT_BRIDGE_SERVICE_URL: "http://aggkit.example:5577", AGGLAYER_ROME_NETWORK_ID: "7", ...multiChainEnv(...parts) });
const records = readChainRecords(Object.values(REGISTRY_CHAIN_RECORDS) as unknown[]);

describe("the worker's view of the chains", () => {
  it("serves a chain's bridge service from the deployment settings' part, ours for Ethereum and Rome, none for a chain they name none for", () => {
    const w = workerChains(config(XLAYER_ENV, { ...BOKUTO_ENV, bridgeServiceUrl: undefined }), records);
    expect(w.bridgeServiceUrl(0)).toBe("http://aggkit.example:5577");
    expect(w.bridgeServiceUrl(7)).toBe("http://aggkit.example:5577");
    expect(w.bridgeServiceUrl(39)).toBe(XL_SERVICE);
    expect(w.bridgeServiceUrl(37)).toBeNull();
  });

  it("takes a chain's bridge from the registry record, and the deployment settings' own where it names one", () => {
    const w = workerChains(config(XLAYER_ENV, { ...BOKUTO_ENV, bridge: "0x00000000000000000000000000000000000000aa" }), records);
    expect(w.bridge(39)).toBe(XL_BRIDGE);
    expect(w.bridge(37)).toBe("0x00000000000000000000000000000000000000aa");
    expect(w.bridge(123)).toBeUndefined();
  });

  it("says who claims from the record: the person (false) on a chain that names `user`, never auto where nothing is known", () => {
    const w = workerChains(config(XLAYER_ENV, { ...BOKUTO_ENV, claimOnChain: "operator" }), records);
    expect(w.autoClaim(39)).toBe(false);
    expect(w.autoClaim(37)).toBe(true);
    expect(w.autoClaim(123)).toBeNull();
  });

  it("serves a chain whose switch is off for the transfers already under way: the switch hides it, it does not strand a deposit", () => {
    const w = workerChains(config({ ...XLAYER_ENV, enabled: false }), records);
    expect(w.bridgeServiceUrl(39)).toBe(XL_SERVICE);
    expect(w.bridge(39)).toBe(XL_BRIDGE);
  });
});
