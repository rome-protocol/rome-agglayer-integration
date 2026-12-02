// AGGLAYER_MESSAGES_SOLANA_WALLET: the switch for the Solana-wallet message send and claim on the Messages page. The API only publishes it (the page decides); it is off unless the setting says exactly true, and turning it on moves no other switch.
import { describe, expect, it } from "vitest";
import { makeApi } from "./api-helpers.js";
import { testConfig } from "./net-env.js";

describe("AGGLAYER_MESSAGES_SOLANA_WALLET", () => {
  it("is off by default and for any value but the exact word true", () => {
    expect(testConfig({}).switches.messagesSolanaWallet).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "false", "on"]) expect(testConfig({ AGGLAYER_MESSAGES_SOLANA_WALLET: other }).switches.messagesSolanaWallet, other).toBe(false);
    expect(testConfig({ AGGLAYER_MESSAGES_SOLANA_WALLET: "true" }).switches.messagesSolanaWallet).toBe(true);
  });

  it("moves no other switch, and does not turn the messages switch on", () => {
    const on = { ...testConfig({ AGGLAYER_MESSAGES_SOLANA_WALLET: "true" }).switches };
    expect(on.messagesSolanaWallet).toBe(true);
    expect(on.messages).toBe(false);
    expect({ ...on, ["messagesSolanaWallet"]: false }).toEqual(testConfig({}).switches);
  });

  it("GET /v1/switches publishes it: false by default, true when the setting says true", async () => {
    const off = await makeApi().app.inject({ method: "GET", url: "/v1/switches" });
    expect(off.statusCode).toBe(200);
    expect(off.json().messagesSolanaWallet).toBe(false);
    const on = await makeApi({ env: { AGGLAYER_MESSAGES_SOLANA_WALLET: "true" } }).app.inject({ method: "GET", url: "/v1/switches" });
    expect(on.json().messagesSolanaWallet).toBe(true);
  });
});
