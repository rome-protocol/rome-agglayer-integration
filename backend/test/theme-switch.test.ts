import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OFF_SWITCHES, makeApi } from "./api-helpers.js";

const EVM = "0x" + "ab".repeat(20);
const EVM_MIXED = "0x" + "aB".repeat(20);
const SOL = new PublicKey(new Uint8Array(32).fill(9)).toBase58();
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

afterEach(() => vi.unstubAllEnvs());

/** The switches answer with AGGLAYER_THEME set to `value` (undefined: unset). */
async function switches(value: string | undefined, api = makeApi()) {
  if (value === undefined) vi.stubEnv("AGGLAYER_THEME", undefined as unknown as string);
  else vi.stubEnv("AGGLAYER_THEME", value);
  return api.app.inject({ method: "GET", url: "/v1/switches" });
}

describe("GET /v1/switches: theme", () => {
  it("is off when AGGLAYER_THEME is unset, and the other switches are as they were", async () => {
    const res = await switches(undefined);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ...OFF_SWITCHES, outbound: true, inbound: true, screens: "new", theme: "off" });
  });

  it("answers on and off as the words", async () => {
    expect((await switches("on")).json().theme).toBe("on");
    expect((await switches("off")).json().theme).toBe("off");
  });

  it("answers a wallet list as the hashes of its wallets, an EVM address lower-cased and a Solana key exactly, and never lists a wallet", async () => {
    const res = await switches(JSON.stringify([EVM_MIXED, SOL]));
    expect(res.json().theme).toEqual({ wallets: [sha256(EVM), sha256(SOL)] });
    expect(res.body).not.toContain(EVM);
    expect(res.body).not.toContain(EVM_MIXED);
    expect(res.body).not.toContain(SOL);
  });

  it("a missing, unset or invalid setting is off, with a warning in the log, and turns only theme off", async () => {
    const api = makeApi({ env: { AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_ASSET_BOOK: "true", AGGLAYER_FEE_LAMPORTS: "0" } });
    const warn = vi.spyOn(api.app.log, "warn");
    for (const bad of ["maybe", "[", `["0x12"]`, ""]) {
      const body = (await switches(bad, api)).json();
      expect(body.theme, bad).toBe("off");
      expect(body.foreignSpl, bad).toBe(true);
      expect(body.outbound, bad).toBe(true);
    }
    expect(warn).toHaveBeenCalled();
    expect(String(warn.mock.calls[0]?.[0])).toContain("AGGLAYER_THEME");
  });

  it("warns once for a value, not once per page view", async () => {
    const api = makeApi();
    const warn = vi.spyOn(api.app.log, "warn");
    for (let i = 0; i < 4; i++) await switches("maybe", api);
    expect(warn).toHaveBeenCalledTimes(1);
    await switches("perhaps", api);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("is read on every request, so a changed setting is served at once, and sent no-store", async () => {
    const api = makeApi();
    const first = await switches("off", api);
    expect(first.json().theme).toBe("off");
    expect(first.headers["cache-control"]).toBe("no-store");
    const second = await switches("on", api);
    expect(second.json().theme).toBe("on");
    expect(second.headers["cache-control"]).toBe("no-store");
    expect((await switches(`${EVM}, ${SOL}`, api)).json().theme).toEqual({ wallets: [sha256(EVM), sha256(SOL)] });
    expect((await switches("off", api)).json().theme).toBe("off");
  });
});
