// Amounts between Solana and an EVM chain move in whole Solana units. The pure rules: the step a token has, the box that stops at it, Max and the shares rounded down, the limit in Solana units, and what arrives of a deposit.
import { describe, expect, it } from "vitest";
import type { TokenEntry } from "../app/api";
import { maxText } from "../app/balances";
import { portionText } from "../newscreens/model";
import { arrivesLine, depositArrival, dustLine, landsOn, placesOf, roundToStep, stepLine, stepOf, stepText, TOO_SMALL_LINE, tooSmallLine, unitLimit } from "./precision";
import { checkAmount, cleanAmount } from "./quote";

const MINT = "MINT111111111111111111111111111111111111111";
const ORIGIN = `0x${"7a1c".repeat(10)}`;
/** A token born on another chain with `d` decimals, set up with a Solana mint of `m`. */
const foreign = (d: number, m: number, over: Partial<TokenEntry> = {}): TokenEntry => ({ address: "0xaa", mint: MINT, symbol: "USDT", name: "Tether", decimals: d, addedBy: "rome", originNetwork: 0, originToken: ORIGIN, splDecimals: m, adapter: "0xad", ...over });
const t18_9 = foreign(18, 9);
const t6_6 = foreign(6, 6);
const born = { address: "0xbb", mint: MINT, symbol: "JUP", name: "Jupiter", decimals: 6, addedBy: "rome" } as TokenEntry;
const owner18_6 = foreign(18, 6);
const E = (n: number) => 10n ** BigInt(n);

describe("the step a token moves in", () => {
  it("is one Solana unit: 10^(d-m) of the origin's units, with m places", () => {
    expect(stepOf(t18_9)).toEqual({ places: 9, scale: E(9) });
    expect(stepOf(owner18_6)).toEqual({ places: 6, scale: E(12) });
    expect(stepOf(foreign(8, 6))).toEqual({ places: 6, scale: E(2) });
  });
  it("is none when the Solana mint has the origin's places (6 of 6), for a token born on Solana, for a pasted token and for none at all", () => {
    expect(stepOf(t6_6)).toBeNull();
    expect(stepOf(born)).toBeNull();
    expect(stepOf({ ...born, mint: "", decimals: 18 })).toBeNull();
    expect(stepOf(null)).toBeNull();
    expect(placesOf(t6_6)).toBe(6);
    expect(placesOf(born)).toBe(6);
    expect(placesOf({ ...born, mint: "", decimals: 18 })).toBe(18);
  });
  it("gives the places the box stops at", () => {
    expect(placesOf(t18_9)).toBe(9);
    expect(placesOf(owner18_6)).toBe(6);
  });
  it("writes the step as a number and as the plain line the box shows after a paste", () => {
    expect(stepText(t18_9)).toBe("0.000000001");
    expect(stepText(owner18_6)).toBe("0.000001");
    expect(stepLine(t18_9)).toBe("Up to 9 decimals on Solana.");
    expect(stepLine(foreign(18, 1))).toBe("Up to 1 decimal on Solana.");
    expect(stepLine(foreign(18, 0))).toBe("Whole numbers only on Solana.");
    expect(stepLine(t6_6)).toBeNull();
  });
  it("names no technical word on screen", () => {
    for (const line of [stepLine(t18_9) as string, TOO_SMALL_LINE, dustLine("USDT", "1.5", "0.0000000005")]) for (const bad of ["SPL", "u64", "scale", "base unit", "wei", "Hadrian", "Rubicon"]) expect(line).not.toContain(bad);
  });
});

describe("the amount box of an 18/9 token", () => {
  it("stops typing at 9 decimals: the tenth digit is not accepted", () => {
    expect(cleanAmount("1.234567891", placesOf(t18_9))).toBe("1.234567891");
    expect(cleanAmount("1.2345678912", placesOf(t18_9))).toBe("1.234567891");
  });
  it("keeps the first 9 decimals of a pasted longer amount", () => {
    expect(cleanAmount("0.123456789123456789", placesOf(t18_9))).toBe("0.123456789");
  });
  it("accepts a whole-step amount and refuses nothing it can hold: 18,000,000,000 is fine", () => {
    expect(checkAmount("18000000000", t18_9, null)).toEqual({ kind: "ok" });
    expect(checkAmount("18000000000.000000001", t18_9, null)).toEqual({ kind: "ok" });
  });
  it("refuses at the real edge of a Solana token account: 18,446,744,073.709551615 fits, one step more is too large", () => {
    expect(checkAmount("18446744073.709551615", t18_9, null)).toEqual({ kind: "ok" });
    expect(checkAmount("18446744073.709551616", t18_9, null)).toEqual({ kind: "large" });
    expect(checkAmount("18446744074", t18_9, null)).toEqual({ kind: "large" });
  });
  it("is no longer capped near 18.45 tokens", () => {
    expect(checkAmount("18.5", t18_9, null)).toEqual({ kind: "ok" });
    expect(checkAmount("1000", t18_9, null)).toEqual({ kind: "ok" });
  });
  it("prices nothing for an amount with more places than the step, as it prices nothing for one with more places than the token", () => {
    expect(checkAmount("1.0000000001", t18_9, null)).toEqual({ kind: "empty" });
  });
  it("keeps the origin-side check for a token with no Solana mint: uint256", () => {
    const erc20: TokenEntry = { ...t18_9, mint: "" };
    expect(unitLimit(erc20)).toBe(2n ** 256n - 1n);
    expect(unitLimit(t18_9)).toBe((2n ** 64n - 1n) * E(9));
  });
  it("never lets the Solana limit run past the origin's uint256 (a token with 77 origin places)", () => {
    expect(unitLimit(foreign(77, 9))).toBe(2n ** 256n - 1n);
  });
});

describe("Max and the shares", () => {
  it("round Max down to the step; the rest stays in the wallet", () => {
    expect(maxText(2_500_000_000_123_456_789n, 18, false, null, E(9))).toBe("2.5");
    expect(maxText(2_500_000_001_999_999_999n, 18, false, null, E(9))).toBe("2.500000001");
    expect(maxText(999_999_999n, 18, false, null, E(9))).toBe("0");
  });
  it("round the chain's own coin down after the gas is left aside", () => {
    expect(maxText(1_000_000_000_000_000_000n, 18, true, "249999999500000000", E(9))).toBe("0.75");
    expect(maxText(1_000_000_000_000_000_000n, 18, true, "250000000500000001", E(9))).toBe("0.749999999");
  });
  it("round 25% and 50% down to the step", () => {
    const balance = 1_000_000_000_999_999_999n;
    expect(portionText(balance, 18, 1n, 4n, E(9))).toBe("0.25");
    expect(portionText(balance, 18, 1n, 2n, E(9))).toBe("0.5");
  });
  it("are as they were with no step: a 6/6 token and a token born on Solana", () => {
    expect(roundToStep(2_500_001n, t6_6)).toBe(2_500_001n);
    expect(roundToStep(2_500_001n, born)).toBe(2_500_001n);
    expect(maxText(2_500_001n, 6, false, null)).toBe("2.500001");
    expect(maxText(2_500_001n, 6, false, null, 1n)).toBe("2.500001");
    expect(portionText(2_500_001n, 6, 1n, 2n)).toBe("1.25");
  });
  it("round down to the step of an owner setup with fewer places than min(d, 9)", () => {
    expect(roundToStep(1_234_567_890_123_456_789n, owner18_6)).toBe(1_234_567_000_000_000_000n);
  });
});

describe("what arrives of a deposit, in words", () => {
  it("says what arrives and what stays, in plain words", () => {
    expect(dustLine("USDT", "1.5", "0.0000000005")).toBe("You get 1.5 USDT on Solana. 0.0000000005 USDT is below one Solana unit and stays with the bridge.");
    expect(TOO_SMALL_LINE).toBe("Too small to arrive on Solana.");
  });
  it("writes the lines from a record's own figures: nothing for a whole amount, the dust line for dust, the refusal below a unit", () => {
    const d = { symbol: "USDT", decimals: 18 };
    expect(arrivesLine(d, { amount: "1500000000000000000", remainder: "0" })).toEqual({ kind: "none" });
    expect(arrivesLine(d, { amount: "1500000000000000000", remainder: "500000000" })).toEqual({ kind: "dust", line: "You get 1.5 USDT on Solana. 0.0000000005 USDT is below one Solana unit and stays with the bridge." });
    expect(arrivesLine(d, { amount: "0", remainder: "999999999" })).toEqual({ kind: "tooSmall", line: TOO_SMALL_LINE });
    expect(arrivesLine(d, undefined)).toEqual({ kind: "none" });
    expect(arrivesLine({ symbol: null, decimals: null }, { amount: "1", remainder: "1" })).toEqual({ kind: "none" });
    expect(arrivesLine(d, { amount: "x", remainder: "1" })).toEqual({ kind: "none" });
  });
});

describe("a deposit sent to an EVM address on a Rome chain says the same lines, naming that chain", () => {
  const d = { symbol: "USDT", decimals: 18 };
  const some = { amount: "1500000000000000000", remainder: "500000000" };
  it("names where the tokens land: Solana for a Solana wallet, else the Rome chain by its own name (never a fixed one)", () => {
    expect(landsOn({ toSolanaWallet: true, destination: { name: "Rome Alpha" } })).toBe("Solana");
    expect(landsOn({ toSolanaWallet: false, destination: { name: "Rome Alpha" } })).toBe("Rome Alpha");
    expect(landsOn({ destination: { name: "Rome Beta" } })).toBe("Rome Beta");
    expect(landsOn({ destination: { name: " " } })).toBe("Rome");
    expect(landsOn({})).toBe("Rome");
  });
  it("writes the dust line and the refusal for a Rome chain as it writes them for Solana", () => {
    expect(dustLine("USDT", "1.5", "0.0000000005", "Rome Alpha")).toBe("You get 1.5 USDT on Rome Alpha. 0.0000000005 USDT is below one Solana unit and stays with the bridge.");
    expect(dustLine("USDT", "1.5", "0.0000000005")).toBe("You get 1.5 USDT on Solana. 0.0000000005 USDT is below one Solana unit and stays with the bridge.");
    expect(tooSmallLine("Rome Alpha")).toBe("Too small to arrive on Rome Alpha.");
    expect(tooSmallLine("Solana")).toBe(TOO_SMALL_LINE);
    expect(arrivesLine(d, some, "Rome Alpha")).toEqual({ kind: "dust", line: "You get 1.5 USDT on Rome Alpha. 0.0000000005 USDT is below one Solana unit and stays with the bridge." });
    expect(arrivesLine(d, { amount: "0", remainder: "999999999" }, "Rome Alpha")).toEqual({ kind: "tooSmall", line: "Too small to arrive on Rome Alpha." });
    expect(arrivesLine(d, { amount: "1500000000000000000", remainder: "0" }, "Rome Alpha")).toEqual({ kind: "none" });
  });
  it("reads a record into the line for either receiver: an inbound deposit to a Solana wallet or to an EVM address, and nothing for an outbound one", () => {
    const rec = { direction: "in", token: d, arrives: some, destination: { name: "Rome Alpha" } };
    expect(depositArrival({ ...rec, toSolanaWallet: true })).toMatchObject({ kind: "dust", line: expect.stringContaining("on Solana.") });
    expect(depositArrival({ ...rec, toSolanaWallet: false })).toEqual({ kind: "dust", line: "You get 1.5 USDT on Rome Alpha. 0.0000000005 USDT is below one Solana unit and stays with the bridge." });
    expect(depositArrival({ ...rec, toSolanaWallet: false, arrives: { amount: "0", remainder: "999999999" } })).toEqual({ kind: "tooSmall", line: "Too small to arrive on Rome Alpha." });
    expect(depositArrival({ ...rec, direction: "out", toSolanaWallet: false })).toEqual({ kind: "none" });
    expect(depositArrival({ ...rec, toSolanaWallet: false, arrives: undefined })).toEqual({ kind: "none" });
  });
});
