// AGGLAYER_PICKER_LAYOUT: the token picker's bounded layout switch. The API only publishes it (the page decides); it is off unless the setting says exactly true, and turning it on moves no other switch.
import { describe, expect, it } from "vitest";
import { OFF_SWITCHES, makeApi } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

describe("AGGLAYER_PICKER_LAYOUT", () => {
  it("is off by default and for any value but the exact word true", () => {
    expect(testConfig({}).switches.pickerLayout).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false", "on"]) expect(testConfig({ AGGLAYER_PICKER_LAYOUT: other }).switches.pickerLayout, other).toBe(false);
    expect(testConfig({ AGGLAYER_PICKER_LAYOUT: "true" }).switches.pickerLayout).toBe(true);
  });

  it("moves no other switch", () => {
    const on = { ...testConfig({ AGGLAYER_PICKER_LAYOUT: "true" }).switches };
    expect(on.pickerLayout).toBe(true);
    expect({ ...on, ["pickerLayout"]: false }).toEqual(testConfig({}).switches);
  });

  it("GET /v1/switches publishes it: false by default, true when the setting says true", async () => {
    const off = await makeApi().app.inject({ method: "GET", url: "/v1/switches" });
    expect(off.statusCode).toBe(200);
    expect(off.json().pickerLayout).toBe(false);
    expect(off.json()).toMatchObject({ ...OFF_SWITCHES, outbound: true, inbound: true });
    const on = await makeApi({ env: { AGGLAYER_PICKER_LAYOUT: "true" } }).app.inject({ method: "GET", url: "/v1/switches" });
    expect(on.json().pickerLayout).toBe(true);
  });
});
