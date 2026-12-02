import { describe, expect, it } from "vitest";
import type { StepView } from "../app/api";
import { FEE_CHANGED, requireShownFee, sameFee } from "./shownFee";

it("says the same line whoever asks, and which fee it is when it is known", () => {
  expect(FEE_CHANGED).toBe("The bridge fee changed. Nothing was sent. Review the new fee.");
});

const shown = { lamports: "200000", recipient: "FeeRecipient1111" };
const withFee = (fee?: { lamports: string; recipient: string }): StepView => ({ id: "send", kind: "rome-call-from-solana", chain: "Rome", networkId: 1, to: "0xaa", data: "0x01", value: "0", label: "Send", oneTime: false, skipIf: null, ...(fee ? { fee } : {}) });

describe("a step's fee is the fee the page displayed", () => {
  it("passes when the amount and the recipient are the displayed ones, however big the amount (no cap: 10 SOL, the u64 maximum)", () => {
    expect(() => requireShownFee([withFee(shown)], shown)).not.toThrow();
    const ten = { lamports: "10000000000", recipient: "R" };
    expect(() => requireShownFee([withFee(ten)], ten)).not.toThrow();
    const max = { lamports: "18446744073709551615", recipient: "R" };
    expect(() => requireShownFee([withFee(max)], max)).not.toThrow();
  });
  it("refuses another amount or another recipient, with nothing signed", () => {
    expect(() => requireShownFee([withFee({ ...shown, lamports: "200001" })], shown)).toThrow(/The bridge fee changed to/);
    expect(() => requireShownFee([withFee({ ...shown, recipient: "Attacker" })], shown)).toThrow(/The bridge fee changed/);
    expect(() => requireShownFee([withFee(shown), withFee({ ...shown, lamports: "1" })], shown)).toThrow(/The bridge fee changed/);
  });
  it("refuses an answer with a fee on more than one step, even when each is the displayed fee", () => {
    expect(() => requireShownFee([withFee(shown), withFee(shown)], shown)).toThrow(/The bridge fee changed/);
    expect(() => requireShownFee([withFee(shown), withFee(), withFee(shown)], shown)).toThrow(/The bridge fee changed/);
    expect(() => requireShownFee([withFee(), withFee(shown)], shown)).not.toThrow();
  });
  it("refuses a fee when none was displayed, or the display is not known yet", () => {
    expect(() => requireShownFee([withFee(shown)], null)).toThrow(/The bridge fee changed/);
    expect(() => requireShownFee([withFee(shown)], undefined)).toThrow(/The bridge fee changed/);
  });
  it("does not look at a step with no fee (a fee the page showed that a step leaves out only spares the wallet)", () => {
    expect(() => requireShownFee([withFee()], shown)).not.toThrow();
    expect(() => requireShownFee([withFee()], null)).not.toThrow();
  });
  it("reads the amount as a whole number: a value that is not one never matches", () => {
    expect(sameFee({ lamports: "0200000", recipient: "R" }, { lamports: "200000", recipient: "R" })).toBe(true);
    expect(sameFee({ lamports: "2e5", recipient: "R" }, { lamports: "2e5", recipient: "R" })).toBe(false);
    expect(sameFee({ lamports: "-1", recipient: "R" }, { lamports: "-1", recipient: "R" })).toBe(false);
  });
});
