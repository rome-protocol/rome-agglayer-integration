import { describe, expect, it } from "vitest";
import type { TokenEntry } from "../app/api";
import { tokenMatches } from "./tokenSearch";

const MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const ORIGIN = "0x7a1c7a1c7a1c7a1c7a1c7a1c7a1c7a1c7a1c7a1c";
const t: TokenEntry = { address: "0x00000000000000000000000000000000000000a3", mint: MINT, symbol: "JUP", name: "Jupiter", decimals: 6, originNetwork: 0, originToken: ORIGIN };

describe("a typed word", () => {
  it("matches the symbol or the name anywhere in it, any case", () => {
    expect(tokenMatches(t, "jup")).toBe(true);
    expect(tokenMatches(t, "UPIT")).toBe(true);
    expect(tokenMatches(t, "  piter ")).toBe(true);
    expect(tokenMatches(t, "usdc")).toBe(false);
  });
  it("matches everything for an empty box", () => {
    expect(tokenMatches(t, "")).toBe(true);
    expect(tokenMatches(t, "   ")).toBe(true);
  });
});

describe("an address", () => {
  it("matches in full, any case", () => {
    expect(tokenMatches(t, MINT)).toBe(true);
    expect(tokenMatches(t, MINT.toLowerCase())).toBe(true);
    expect(tokenMatches(t, ORIGIN.toUpperCase().replace("0X", "0x"))).toBe(true);
  });
  it("matches by its first 4 or more characters, any case", () => {
    expect(tokenMatches(t, "JUPy")).toBe(true);
    expect(tokenMatches(t, "jupyiwr")).toBe(true);
    expect(tokenMatches(t, "0x7a1c")).toBe(true);
  });
  it("never by a piece from its middle or its end, and never by fewer than 4 characters of its start that the name does not hold", () => {
    expect(tokenMatches(t, "FskUPiHa")).toBe(false);
    expect(tokenMatches(t, "DsDvCN")).toBe(false);
    expect(tokenMatches(t, "JUPy".slice(0, 3) + "z")).toBe(false);
  });
});
