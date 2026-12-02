// AGGLAYER_ACTIVITY_FILTERS and AGGLAYER_LIST_PAGING: two switches, both off unless the setting says exactly true, each moving no other switch. The API publishes both; the filter switch also gates the filter parameters of GET /v1/transfers.
import { describe, expect, it } from "vitest";
import { OFF_SWITCHES, makeApi } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

describe.each([["AGGLAYER_ACTIVITY_FILTERS", "activityFilters"], ["AGGLAYER_LIST_PAGING", "listPaging"]] as const)("%s", (setting, name) => {
  it("is off by default and for any value but the exact word true", () => {
    expect(testConfig({}).switches[name]).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false", "on"]) expect(testConfig({ [setting]: other }).switches[name], other).toBe(false);
    expect(testConfig({ [setting]: "true" }).switches[name]).toBe(true);
  });

  it("moves no other switch", () => {
    const on = { ...testConfig({ [setting]: "true" }).switches };
    expect(on[name]).toBe(true);
    expect({ ...on, [name]: false }).toEqual(testConfig({}).switches);
  });

  it("GET /v1/switches publishes it: false by default, true when the setting says true", async () => {
    const off = await makeApi().app.inject({ method: "GET", url: "/v1/switches" });
    expect(off.statusCode).toBe(200);
    expect(off.json()[name]).toBe(false);
    expect(off.json()).toMatchObject({ ...OFF_SWITCHES, outbound: true, inbound: true });
    const on = await makeApi({ env: { [setting]: "true" } }).app.inject({ method: "GET", url: "/v1/switches" });
    expect(on.json()[name]).toBe(true);
  });
});

describe("the two switches are independent", () => {
  it("each on alone leaves the other off", () => {
    expect(testConfig({ AGGLAYER_ACTIVITY_FILTERS: "true" }).switches.listPaging).toBe(false);
    expect(testConfig({ AGGLAYER_LIST_PAGING: "true" }).switches.activityFilters).toBe(false);
  });
});
