// AGGLAYER_AUTOCLAIM_DEPOSITS and its settings: the switch is off unless the setting says exactly true, nothing is made up in code, and the switch on needs every number.
import { describe, expect, it } from "vitest";
import { OFF_SWITCHES, makeApi } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

const ON = {
  AGGLAYER_AUTOCLAIM_DEPOSITS: "true", AGGLAYER_AUTOCLAIM_MIN_USD: "2.00", AGGLAYER_AUTOCLAIM_UNPRICED_MIN_UNITS: "1", AGGLAYER_AUTOCLAIM_MAX_PER_HOUR: "10", AGGLAYER_AUTOCLAIM_MAX_PER_DAY: "60",
  AGGLAYER_AUTOCLAIM_MAX_PER_RECIPIENT_PER_DAY: "5", AGGLAYER_AUTOCLAIM_MAX_GAS: "3000000", AGGLAYER_AUTOCLAIM_MAX_GAS_PRICE: "150000000000",
};

describe("AGGLAYER_AUTOCLAIM_DEPOSITS", () => {
  it("is off by default and for any value but the exact word true, and moves no other switch", () => {
    expect(testConfig({}).switches.autoClaimDeposits).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false", "on"]) expect(testConfig({ AGGLAYER_AUTOCLAIM_DEPOSITS: other }).switches.autoClaimDeposits, other).toBe(false);
    const on = testConfig(ON).switches;
    expect(on.autoClaimDeposits).toBe(true);
    expect({ ...on, autoClaimDeposits: false }).toEqual(testConfig({}).switches);
  });

  it("is published by GET /v1/switches: false by default, true when the settings say true", async () => {
    const off = await makeApi().app.inject({ method: "GET", url: "/v1/switches" });
    expect(off.json().autoClaimDeposits).toBe(false);
    expect(off.json()).toMatchObject({ ...OFF_SWITCHES, outbound: true, inbound: true });
    const on = await makeApi({ env: ON }).app.inject({ method: "GET", url: "/v1/switches" });
    expect(on.json().autoClaimDeposits).toBe(true);
  });

  it("has no number in code: with the switch off every setting is unset, and the unpriced setting defaults to claiming", () => {
    expect(testConfig({}).autoClaimDeposits).toEqual({ minUsd: undefined, prices: [], unpriced: true, unpricedMinUnits: undefined, maxPerHour: undefined, maxPerDay: undefined, maxPerRecipientPerDay: undefined, maxGas: undefined, maxGasPrice: undefined });
  });

  it("reads the recommended numbers", () => {
    expect(testConfig(ON).autoClaimDeposits).toEqual({ minUsd: "2.00", prices: [], unpriced: true, unpricedMinUnits: "1", maxPerHour: 10, maxPerDay: 60, maxPerRecipientPerDay: 5, maxGas: 3_000_000n, maxGasPrice: 150_000_000_000n });
  });

  it("refuses to start with the switch on and a setting missing", () => {
    for (const name of ["MIN_USD", "UNPRICED_MIN_UNITS", "MAX_PER_HOUR", "MAX_PER_DAY", "MAX_PER_RECIPIENT_PER_DAY", "MAX_GAS", "MAX_GAS_PRICE"]) {
      expect(() => testConfig({ ...ON, [`AGGLAYER_AUTOCLAIM_${name}`]: "" }), name).toThrow(new RegExp(`AGGLAYER_AUTOCLAIM_${name} is required`));
    }
    // With unpriced tokens not claimed, the whole-unit minimum is not needed.
    expect(testConfig({ ...ON, AGGLAYER_AUTOCLAIM_UNPRICED: "false", AGGLAYER_AUTOCLAIM_UNPRICED_MIN_UNITS: "" }).autoClaimDeposits.unpriced).toBe(false);
  });

  it("refuses a bad number whatever the switch says", () => {
    for (const [name, bad] of [["MIN_USD", "0"], ["MIN_USD", "-1"], ["MIN_USD", "1e3"], ["MIN_USD", "abc"], ["MAX_PER_HOUR", "0"], ["MAX_PER_HOUR", "1.5"], ["MAX_PER_DAY", "x"], ["MAX_GAS", "0"], ["MAX_GAS_PRICE", "1.5"], ["UNPRICED_MIN_UNITS", "0.0"]] as const) {
      expect(() => testConfig({ [`AGGLAYER_AUTOCLAIM_${name}`]: bad }), `${name} ${bad}`).toThrow(new RegExp(`AGGLAYER_AUTOCLAIM_${name} must be`));
    }
    expect(() => testConfig({ AGGLAYER_AUTOCLAIM_UNPRICED: "maybe" })).toThrow(/UNPRICED must be true or false/);
  });

  it("reads the price table: ETH is 0x0, addresses are lower case, and a bad row or a token twice stops the start", () => {
    const rows = JSON.stringify([{ network: 0, address: "0x0", usd: "3000" }, { network: 0, address: "0x00000000000000000000000000000000000000C0", usd: "1.0001" }]);
    expect(testConfig({ AGGLAYER_AUTOCLAIM_PRICES: rows }).autoClaimDeposits.prices).toEqual([
      { network: 0, address: "0x0000000000000000000000000000000000000000", usd: "3000" }, { network: 0, address: "0x00000000000000000000000000000000000000c0", usd: "1.0001" },
    ]);
    const bad = (v: unknown) => testConfig({ AGGLAYER_AUTOCLAIM_PRICES: typeof v === "string" ? v : JSON.stringify(v) });
    expect(() => bad("nope")).toThrow(/not valid JSON/);
    expect(() => bad({})).toThrow(/must be a list/);
    expect(() => bad([{ network: "0", address: "0x0", usd: "1" }])).toThrow(/network must be a network id/);
    expect(() => bad([{ network: 0, address: "0xabc", usd: "1" }])).toThrow(/address must be a 0x address/);
    expect(() => bad([{ network: 0, address: "0x0", usd: 1 }])).toThrow(/usd must be a decimal string/);
    expect(() => bad([{ network: 0, address: "0x0", usd: "0" }])).toThrow(/must be a plain decimal above 0/);
    expect(() => bad([{ network: 0, address: "0x0", usd: "1" }, { network: 0, address: "0x0000000000000000000000000000000000000000", usd: "2" }])).toThrow(/lists a token twice/);
  });
});
