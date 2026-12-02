import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { createSetupFeeWatchFor } from "../src/api/setupfee.js";
import type { SetupFeeFacts } from "../src/api/setupfee.js";
import { fakeRegistry } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

const report = { ok: true, postgres: { ok: true, ms: 1 }, redis: { ok: true, ms: 1 } };
const facts: SetupFeeFacts = { checkedAt: "2026-11-04T21:00:00.000Z", feeLamports: "150000", finishGas: "44845291", gasPriceWei: "108990000000", finishCostLamports: "53500000", solUsd: "91.29", priceSource: "oracle", below: true };

describe("the setup fee check in the API's health details", () => {
  it("adds the check's last answer, both numbers and the verdict, to /readyz, and a fee below the cost never makes the service unready", async () => {
    const app = buildApp(testConfig({}), { health: async () => report, setupFee: () => facts });
    const res = await app.inject({ method: "GET", url: "/readyz" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, postgres: { ok: true }, redis: { ok: true }, setupFee: { below: true, feeLamports: "150000", finishCostLamports: "53500000" } });
  });
  it("leaves /readyz as it was when there is no check, or no answer yet", async () => {
    expect((await buildApp(testConfig({}), { health: async () => report }).inject({ method: "GET", url: "/readyz" })).json()).toEqual(report);
    expect((await buildApp(testConfig({}), { health: async () => report, setupFee: () => null }).inject({ method: "GET", url: "/readyz" })).json()).toEqual(report);
  });
  it("still answers 503 when Postgres or Redis is down, whatever the fee says", async () => {
    const res = await buildApp(testConfig({}), { health: async () => ({ ...report, ok: false, redis: { ok: false, ms: 1 } }), setupFee: () => facts }).inject({ method: "GET", url: "/readyz" });
    expect(res.statusCode).toBe(503);
  });
});

describe("the check for the deployment's Rome chain", () => {
  it("is built only with the factory and the Rome network id set, and reads the Rome chain's node from the setting, else the registry", () => {
    const registry = fakeRegistry().source;
    expect(createSetupFeeWatchFor(testConfig({}), registry)).toBeUndefined();
    expect(createSetupFeeWatchFor(testConfig({ AGGLAYER_ROME_NETWORK_ID: "7" }), registry)).toBeUndefined();
    const on = testConfig({ AGGLAYER_ROME_NETWORK_ID: "7", AGGLAYER_SPL_ADAPTER_FACTORY: `0x${"f5".repeat(20)}`, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "1", ROME_RPC_URL: "https://rome.example/rpc" });
    expect(createSetupFeeWatchFor(on, registry)).toBeDefined();
  });
});
