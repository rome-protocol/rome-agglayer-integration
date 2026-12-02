// AGGLAYER_MESSAGES_SCREENS (messagesScreens) and AGGLAYER_CLAIM_DETAILS (claimDetails): the two switches of the Messages page redesign.
// Each is off unless the setting says exactly true, turning one on moves no other switch, and GET /v1/switches publishes both.
import { describe, expect, it } from "vitest";
import { makeApi } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

describe.each([["AGGLAYER_MESSAGES_SCREENS", "messagesScreens"], ["AGGLAYER_CLAIM_DETAILS", "claimDetails"]] as const)("%s", (setting, name) => {
  it("is off by default and for any value but the exact word true", () => {
    expect(testConfig({}).switches[name]).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false", "on"]) expect(testConfig({ [setting]: other }).switches[name], other).toBe(false);
    expect(testConfig({ [setting]: "true" }).switches[name]).toBe(true);
  });

  it("moves no other switch, and does not turn the messages switch on", () => {
    const on = { ...testConfig({ [setting]: "true" }).switches };
    expect(on[name]).toBe(true);
    expect(on.messages).toBe(false);
    expect({ ...on, [name]: false }).toEqual(testConfig({}).switches);
  });

  it("GET /v1/switches publishes it: false by default, true when the setting says true", async () => {
    const off = await makeApi().app.inject({ method: "GET", url: "/v1/switches" });
    expect(off.statusCode).toBe(200);
    expect(off.json()[name]).toBe(false);
    const on = await makeApi({ env: { [setting]: "true" } }).app.inject({ method: "GET", url: "/v1/switches" });
    expect(on.json()[name]).toBe(true);
  });
});

it("the two switches are independent of each other", () => {
  const screens = testConfig({ AGGLAYER_MESSAGES_SCREENS: "true" }).switches;
  const details = testConfig({ AGGLAYER_CLAIM_DETAILS: "true" }).switches;
  expect([screens.messagesScreens, screens.claimDetails]).toEqual([true, false]);
  expect([details.messagesScreens, details.claimDetails]).toEqual([false, true]);
});
