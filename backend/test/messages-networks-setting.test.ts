// AGGLAYER_MESSAGES_NETWORKS: the network ids the Messages page's send form may offer besides Rome (only chains with a passed message test). Empty by default, so the form offers no other chain until a network's deploy names one;
// a whole-number comma list is read, anything else refuses the start; GET /v1/switches publishes the list only when it is not empty, so the answer is unchanged for a network that sets nothing.
import { describe, expect, it } from "vitest";
import { makeApi } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

describe("AGGLAYER_MESSAGES_NETWORKS", () => {
  it("is empty by default and when blank", () => {
    expect(testConfig({}).messagesNetworks).toEqual([]);
    expect(testConfig({ AGGLAYER_MESSAGES_NETWORKS: "" }).messagesNetworks).toEqual([]);
    expect(testConfig({ AGGLAYER_MESSAGES_NETWORKS: "  " }).messagesNetworks).toEqual([]);
  });

  it("reads a comma list of whole network ids, spaces and repeats ignored, zero (Ethereum) included", () => {
    expect(testConfig({ AGGLAYER_MESSAGES_NETWORKS: "0" }).messagesNetworks).toEqual([0]);
    expect(testConfig({ AGGLAYER_MESSAGES_NETWORKS: "0, 37 ,0" }).messagesNetworks).toEqual([0, 37]);
  });

  it("refuses the start for anything that is not a list of whole numbers", () => {
    for (const bad of ["x", "-1", "1.5", "0,,37", "0;37", "0x10", "all"]) expect(() => testConfig({ AGGLAYER_MESSAGES_NETWORKS: bad }), bad).toThrow(/AGGLAYER_MESSAGES_NETWORKS/);
  });

  it("moves no switch, and does not turn the messages switch on", () => {
    expect(testConfig({ AGGLAYER_MESSAGES_NETWORKS: "0" }).switches).toEqual(testConfig({}).switches);
  });

  it("GET /v1/switches carries no messagesNetworks key by default, and the list when the setting names one", async () => {
    const off = await makeApi().app.inject({ method: "GET", url: "/v1/switches" });
    expect(off.statusCode).toBe(200);
    expect("messagesNetworks" in off.json()).toBe(false);
    const on = await makeApi({ env: { AGGLAYER_MESSAGES_NETWORKS: "0,37" } }).app.inject({ method: "GET", url: "/v1/switches" });
    expect(on.json().messagesNetworks).toEqual([0, 37]);
  });
});
