// AGGLAYER_BRIDGE_LINKS (bridgeLinks): the Bridge tab fills its form from a link.
// Off unless the setting says exactly true; the API only publishes it (the page reads it); every other switch stays as it was.
import { describe, expect, it } from "vitest";
import { buildSpec } from "../src/api/openapi/spec.js";
import { makeApi } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

describe("AGGLAYER_BRIDGE_LINKS", () => {
  it("is off by default and for any value but the exact word true", () => {
    expect(testConfig({}).switches.bridgeLinks).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false", "on"]) expect(testConfig({ AGGLAYER_BRIDGE_LINKS: other }).switches.bridgeLinks, other).toBe(false);
    expect(testConfig({ AGGLAYER_BRIDGE_LINKS: "true" }).switches.bridgeLinks).toBe(true);
  });

  it("moves no other switch", () => {
    const on = { ...testConfig({ AGGLAYER_BRIDGE_LINKS: "true" }).switches };
    expect({ ...on, bridgeLinks: false }).toEqual(testConfig({}).switches);
  });

  it("GET /v1/switches publishes it: false by default, true when the setting says true", async () => {
    const off = await makeApi().app.inject({ method: "GET", url: "/v1/switches" });
    expect(off.json().bridgeLinks).toBe(false);
    const on = await makeApi({ env: { AGGLAYER_BRIDGE_LINKS: "true" } }).app.inject({ method: "GET", url: "/v1/switches" });
    expect(on.json().bridgeLinks).toBe(true);
  });

  it("is in the OpenAPI Switches schema", () => {
    const props = ((buildSpec()["components"] as Record<string, Record<string, Record<string, Record<string, Record<string, unknown>>>>>)["schemas"]!["Switches"]!["properties"]) as Record<string, Record<string, unknown>>;
    expect(props["bridgeLinks"]).toBeDefined();
    expect(String(props["bridgeLinks"]!["description"])).toMatch(/link/);
  });

  it("AGGLAYER_CLAIM_HASH_WINDOW_SECONDS is 0 by default and is not a switch", async () => {
    expect(testConfig({}).claimHashWindowSeconds).toBe(0);
    const body = (await makeApi({ env: { AGGLAYER_CLAIM_HASH_WINDOW_SECONDS: "120" } }).app.inject({ method: "GET", url: "/v1/switches" })).json();
    expect(JSON.stringify(body)).not.toMatch(/window/i);
  });
});
