// AGGLAYER_AGENT_ACCESS (agentAccess): the one switch of the agent-access first cut.
// Off unless the setting says exactly true; turning it on moves no other switch (messages included); GET /v1/switches publishes it.
import { describe, expect, it } from "vitest";
import { makeApi } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

describe("AGGLAYER_AGENT_ACCESS", () => {
  it("is off by default and for any value but the exact word true", () => {
    expect(testConfig({}).switches.agentAccess).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false", "on"]) expect(testConfig({ AGGLAYER_AGENT_ACCESS: other }).switches.agentAccess, other).toBe(false);
    expect(testConfig({ AGGLAYER_AGENT_ACCESS: "true" }).switches.agentAccess).toBe(true);
  });

  it("moves no other switch, and does not turn the messages switch on", () => {
    const on = { ...testConfig({ AGGLAYER_AGENT_ACCESS: "true" }).switches };
    expect(on.agentAccess).toBe(true);
    expect(on.messages).toBe(false);
    expect({ ...on, agentAccess: false }).toEqual(testConfig({}).switches);
  });

  it("GET /v1/switches publishes it: false by default, true when the setting says true", async () => {
    const off = await makeApi().app.inject({ method: "GET", url: "/v1/switches" });
    expect(off.statusCode).toBe(200);
    expect(off.json().agentAccess).toBe(false);
    const on = await makeApi({ env: { AGGLAYER_AGENT_ACCESS: "true" } }).app.inject({ method: "GET", url: "/v1/switches" });
    expect(on.json().agentAccess).toBe(true);
  });
});
