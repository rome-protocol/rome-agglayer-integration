import { zeroAddress } from "viem";
import { describe, expect, it, vi } from "vitest";
import { RegistryRecordError, checkRegistryEntry, readAgglayerRecord } from "../src/api/registry.js";
import { FEE_RECIPIENT, RECEIVE_ENV, REGISTRY_AGGLAYER, WSOL_WRAPPER, fakeRegistry, makeApi } from "./api-helpers.js";
import { EVM_WALLET, RECIPIENT, SOLANA_WALLET, emptyWorld, fakeReads } from "./routes-helpers.js";

// The flat bridge fee of a setting per environment (AGGLAYER_FEE_LAMPORTS, 0 is OFF, no cap in code), the recipient from the
// internal registry's AggLayer record, one System Program transfer inside the user's own transaction, Solana wallets only.
const WITH_FEE = { ...REGISTRY_AGGLAYER, feeRecipient: FEE_RECIPIENT };
const OUT = (over: Record<string, string> = {}) =>
  "/v1/quote?" + new URLSearchParams({ direction: "out", token: WSOL_WRAPPER, destination: "0", amount: "1500000000", recipient: RECIPIENT, ...over });
const IN = (over: Record<string, string> = {}) =>
  "/v1/quote?" + new URLSearchParams({ direction: "in", token: zeroAddress, source: "0", amount: "1500000000", recipient: RECIPIENT, account: EVM_WALLET, ...over });

function setup(env: Record<string, string> = { AGGLAYER_FEE_LAMPORTS: "200000" }, record: unknown = WITH_FEE) {
  const chain = fakeReads(emptyWorld());
  return { ...makeApi({ reads: chain.reads, solanaReads: chain.solana.reads, env, registry: fakeRegistry({ agglayer: record }), warmRoutes: true }), chain };
}
const sendOf = (steps: { id: string }[]) => steps.find((s) => s.id === "send") as { fee?: unknown };

describe("the fee in a quote", () => {
  it("is the setting and the registry's recipient, in lamports, for a Solana wallet's send out", async () => {
    const { body } = await setup().get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect(body.fee).toEqual({ lamports: "200000", recipient: FEE_RECIPIENT, symbol: "SOL" });
  });

  it("follows the setting, never a value in code", async () => {
    expect((await setup({ AGGLAYER_FEE_LAMPORTS: "1000" }).get(OUT({ solanaWallet: SOLANA_WALLET }))).body.fee.lamports).toBe("1000");
    expect((await setup({ AGGLAYER_FEE_LAMPORTS: "5000000" }).get(OUT({ solanaWallet: SOLANA_WALLET }))).body.fee.lamports).toBe("5000000");
  });

  it("carries the setting as a decimal string and answers it whole: the u64 maximum comes back whole (past 2^53), and a quote's JSON holds a string", async () => {
    const big = "18446744073709551615";
    const { body } = await setup({ AGGLAYER_FEE_LAMPORTS: big }).get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect(body.fee.lamports).toBe(big);
    expect(typeof body.fee.lamports).toBe("string");
    expect((await setup({ AGGLAYER_FEE_LAMPORTS: "9007199254740993" }).get(OUT({ solanaWallet: SOLANA_WALLET }))).body.fee.lamports).toBe("9007199254740993");
    // One above the u64 stops the service at start, so it is never carried.
    expect(() => setup({ AGGLAYER_FEE_LAMPORTS: "18446744073709551616" })).toThrow(/AGGLAYER_FEE_LAMPORTS/);
  });

  it("is shown before a wallet is named (the card shows it from the start), but never to an EVM wallet or for a send in from another chain", async () => {
    const api = setup();
    expect((await api.get(OUT())).body.fee).toMatchObject({ lamports: "200000" });
    expect((await api.get(OUT({ account: EVM_WALLET }))).body.fee).toBeNull();
    expect((await api.get(IN())).body.fee).toBeNull();
  });

  it("with Receive on, an inbound quote carries the fee a Solana receiver pays in the Receive step, and not before Receive is on or to an EVM receiver", async () => {
    const env = { ...RECEIVE_ENV, AGGLAYER_FEE_LAMPORTS: "200000" };
    const on = setup(env);
    const fee = { lamports: "200000", recipient: FEE_RECIPIENT, symbol: "SOL" };
    // to a Solana recipient, and before a recipient is named
    expect((await on.get(IN({ recipient: SOLANA_WALLET }))).body.fee).toEqual(fee);
    const unnamed = new URLSearchParams({ direction: "in", token: zeroAddress, source: "0", amount: "1500000000", account: EVM_WALLET });
    expect((await on.get("/v1/quote?" + unnamed)).body.fee).toEqual(fee);
    // an EVM receiver claims on Rome with its own wallet: no fee
    expect((await on.get(IN())).body.fee).toBeNull();
    // Receive off: the receiver is not asked for the fee, whatever the setting
    expect((await setup({ AGGLAYER_FEE_LAMPORTS: "200000" }).get(IN({ recipient: SOLANA_WALLET }))).body.fee).toBeNull();
    // the fee off: none
    expect((await setup(RECEIVE_ENV, REGISTRY_AGGLAYER).get(IN({ recipient: SOLANA_WALLET }))).body.fee).toBeNull();
  });

  it("is null while the fee is off (0 or unset), so the card says none", async () => {
    for (const env of [{}, { AGGLAYER_FEE_LAMPORTS: "0" }]) {
      const api = setup(env, REGISTRY_AGGLAYER);
      const { body } = await api.get(OUT({ solanaWallet: SOLANA_WALLET }));
      expect(body.fee).toBeNull();
    }
  });

  it("is not read from the registry by a request: the background refresh keeps it with the route facts", async () => {
    const api = setup();
    await api.get(OUT({ solanaWallet: SOLANA_WALLET }));
    const calls = api.registry.state.agglayerCalls;
    await api.get(OUT({ solanaWallet: SOLANA_WALLET }));
    await api.get(OUT({ solanaWallet: SOLANA_WALLET, amount: "1600000000" }));
    expect(api.registry.state.agglayerCalls).toBe(calls);
  });
});

describe("the fee in the steps", () => {
  it("rides on the send of a Solana wallet, with the recipient and the lamports, and on no other step", async () => {
    const { body } = await setup().get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect(body.steps.map((s: { id: string }) => s.id)).toEqual(["fund-move", "grant-token", "grant-bridge", "send"]);
    expect(body.steps.filter((s: { fee?: unknown }) => s.fee).map((s: { id: string }) => s.id)).toEqual(["send"]);
    expect(sendOf(body.steps).fee).toEqual({ lamports: "200000", recipient: FEE_RECIPIENT });
  });

  it("is not on an EVM wallet's send", async () => {
    const { body } = await setup().get(OUT({ account: EVM_WALLET }));
    expect(body.steps.some((s: { fee?: unknown }) => s.fee)).toBe(false);
  });

  it("with the fee off the steps are what they were: no fee field at all", async () => {
    const { body } = await setup({}, REGISTRY_AGGLAYER).get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect(body.steps.some((s: object) => "fee" in s)).toBe(false);
    expect("fee" in body).toBe(true);
    expect(body.fee).toBeNull();
  });

  it("a fee that cannot be paid to anyone is never silently dropped: with no recipient in the registry the route facts do not load, so there are no steps", async () => {
    const { status, body } = await setup({ AGGLAYER_FEE_LAMPORTS: "200000" }, REGISTRY_AGGLAYER).get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect([status, body.error]).toEqual([503, "upstream_unavailable"]);
    expect(body.steps).toBeUndefined();
  });
});

describe("the fee recipient in the registry's AggLayer record", () => {
  it("is read as a Solana address, and only when the fee is on", () => {
    expect(readAgglayerRecord(WITH_FEE, { feeRequired: true }).feeRecipient).toBe(FEE_RECIPIENT);
    expect(readAgglayerRecord(REGISTRY_AGGLAYER).feeRecipient).toBeNull();
    // off: the field is not read, so a bad value there cannot stop a deploy that charges nothing
    expect(readAgglayerRecord({ ...REGISTRY_AGGLAYER, feeRecipient: "nope" }).feeRecipient).toBeNull();
  });

  it("is refused when the fee is on and the record has none, or has something that is not a Solana address", () => {
    expect(() => readAgglayerRecord(REGISTRY_AGGLAYER, { feeRequired: true })).toThrow(RegistryRecordError);
    expect(() => readAgglayerRecord(REGISTRY_AGGLAYER, { feeRequired: true })).toThrow(/no feeRecipient/);
    for (const bad of ["", "nope", "0x00000000000000000000000000000000000000c1", 7]) {
      expect(() => readAgglayerRecord({ ...REGISTRY_AGGLAYER, feeRecipient: bad }, { feeRequired: true }), String(bad)).toThrow(/feeRecipient/);
    }
  });

  it("stops the service at start when the fee is on and the record has no recipient; with the fee off it starts", async () => {
    const skipped = vi.fn();
    await expect(checkRegistryEntry(fakeRegistry().source, 200010, skipped, { feeRequired: true })).rejects.toThrow(/no feeRecipient/);
    await expect(checkRegistryEntry(fakeRegistry({ agglayer: WITH_FEE }).source, 200010, skipped, { feeRequired: true })).resolves.toBeUndefined();
    await expect(checkRegistryEntry(fakeRegistry().source, 200010, skipped)).resolves.toBeUndefined();
    expect(skipped).not.toHaveBeenCalled();
  });
});
