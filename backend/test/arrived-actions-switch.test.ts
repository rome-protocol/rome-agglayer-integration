// AGGLAYER_ARRIVED_ACTIONS: the Arrived card's actions switch. Off unless the setting says exactly true; turning it on moves no other switch; GET /v1/switches publishes it.
import { describe, expect, it } from "vitest";
import { OFF_SWITCHES, makeApi } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

describe("AGGLAYER_ARRIVED_ACTIONS", () => {
  it("is off by default and for any value but the exact word true", () => {
    expect(testConfig({}).switches.arrivedActions).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false", "on"]) expect(testConfig({ AGGLAYER_ARRIVED_ACTIONS: other }).switches.arrivedActions, other).toBe(false);
    expect(testConfig({ AGGLAYER_ARRIVED_ACTIONS: "true" }).switches.arrivedActions).toBe(true);
  });

  it("moves no other switch", () => {
    const on = { ...testConfig({ AGGLAYER_ARRIVED_ACTIONS: "true" }).switches };
    expect(on.arrivedActions).toBe(true);
    expect({ ...on, ["arrivedActions"]: false }).toEqual(testConfig({}).switches);
  });

  it("GET /v1/switches publishes it: false by default, true when the setting says true", async () => {
    const off = await makeApi().app.inject({ method: "GET", url: "/v1/switches" });
    expect(off.statusCode).toBe(200);
    expect(off.json().arrivedActions).toBe(false);
    expect(off.json()).toMatchObject({ ...OFF_SWITCHES, outbound: true, inbound: true });
    const on = await makeApi({ env: { AGGLAYER_ARRIVED_ACTIONS: "true" } }).app.inject({ method: "GET", url: "/v1/switches" });
    expect(on.json().arrivedActions).toBe(true);
  });
});
