// AGGLAYER_TOKENS_PAGE: the Tokens tab's switch. The API only publishes it (the page decides); it is off unless the setting says exactly true, and turning it on moves no other switch.
import { describe, expect, it } from "vitest";
import { OFF_SWITCHES, makeApi } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

describe("AGGLAYER_TOKENS_PAGE", () => {
  it("is off by default and for any value but the exact word true", () => {
    expect(testConfig({}).switches.tokensPage).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false", "on"]) expect(testConfig({ AGGLAYER_TOKENS_PAGE: other }).switches.tokensPage, other).toBe(false);
    expect(testConfig({ AGGLAYER_TOKENS_PAGE: "true" }).switches.tokensPage).toBe(true);
  });

  it("moves no other switch", () => {
    const on = { ...testConfig({ AGGLAYER_TOKENS_PAGE: "true" }).switches };
    expect(on.tokensPage).toBe(true);
    expect({ ...on, ["tokensPage"]: false }).toEqual(testConfig({}).switches);
  });

  it("GET /v1/switches publishes it: false by default, true when the setting says true", async () => {
    const off = await makeApi().app.inject({ method: "GET", url: "/v1/switches" });
    expect(off.statusCode).toBe(200);
    expect(off.json().tokensPage).toBe(false);
    expect(off.json()).toMatchObject({ ...OFF_SWITCHES, outbound: true, inbound: true });
    const on = await makeApi({ env: { AGGLAYER_TOKENS_PAGE: "true" } }).app.inject({ method: "GET", url: "/v1/switches" });
    expect(on.json().tokensPage).toBe(true);
  });
});
