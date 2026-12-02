import { describe, expect, it } from "vitest";
import { amountNote, figStyle, fmtAmount } from "./format";

// The number rules, on a decimal string so nothing is lost to a float:
// at most 2 decimals from 1,000, 4 from 1, 6 below 1, trailing zeros dropped, the whole part in full and grouped (no M). A balance is cut, never rounded up.
describe("a token amount", () => {
  it("keeps up to 6 decimals below 1, with trailing zeros dropped", () => {
    expect(fmtAmount("0.003192")).toBe("0.003192");
    expect(fmtAmount("0.5")).toBe("0.5");
    expect(fmtAmount("0.50")).toBe("0.5");
    expect(fmtAmount("0.123456789")).toBe("0.123456");
  });
  it("keeps up to 4 decimals from 1", () => {
    expect(fmtAmount("26.29")).toBe("26.29");
    expect(fmtAmount("25.00")).toBe("25");
    expect(fmtAmount("4.203100000")).toBe("4.2031");
    expect(fmtAmount("12.345678")).toBe("12.3456");
  });
  it("keeps up to 2 decimals from 1,000 and groups the whole part", () => {
    expect(fmtAmount("1234.5678")).toBe("1,234.56");
    expect(fmtAmount("1000")).toBe("1,000");
    expect(fmtAmount("999999.999999")).toBe("999,999.99");
  });
  it("writes the whole part in full and grouped, however large: a person's own amount is never compacted", () => {
    expect(fmtAmount("1250000")).toBe("1,250,000");
    expect(fmtAmount("1234567.123456")).toBe("1,234,567.12");
    expect(fmtAmount("98765432.1")).toBe("98,765,432.1");
    expect(fmtAmount("1000000")).toBe("1,000,000");
    expect(fmtAmount("12345678901.5")).toBe("12,345,678,901.5");
    expect(fmtAmount("1999999")).toBe("1,999,999");
  });
  it("cuts and never rounds up, so a balance is never overstated", () => {
    expect(fmtAmount("0.9999999")).toBe("0.999999");
    expect(fmtAmount("999999.999999")).toBe("999,999.99");
    expect(fmtAmount("9.99999")).toBe("9.9999");
  });
  it("shows 0 for nothing and '<0.000001' for a dust amount, never 0 for something", () => {
    expect(fmtAmount("0")).toBe("0");
    expect(fmtAmount("0.000000")).toBe("0");
    expect(fmtAmount("0.0000004")).toBe("<0.000001");
  });
  it("passes words and dashes as they are, never NaN", () => {
    expect(fmtAmount("—")).toBe("—");
    expect(fmtAmount("Your tokens")).toBe("Your tokens");
    expect(fmtAmount("")).toBe("");
  });
});

describe("the exact figure behind a short one", () => {
  it("is the whole amount, grouped, when the short figure hides digits", () => {
    expect(amountNote("1234567.123456")).toBe("1,234,567.123456");
    expect(amountNote("0.123456789")).toBe("0.123456789");
    expect(amountNote("1234.5678")).toBe("1,234.5678");
    expect(amountNote("0.0000004")).toBe("0.0000004");
  });
  it("is nothing when the short figure says it all", () => {
    expect(amountNote("26.29")).toBeNull();
    expect(amountNote("25.00")).toBeNull();
    expect(amountNote("0")).toBeNull();
    expect(amountNote("—")).toBeNull();
  });
});

describe("a headline figure's length", () => {
  it("sets --n to the length of the text, which the CSS sizes the font from", () => {
    expect(figStyle("1,234.5")).toEqual({ "--n": 7 });
  });
});
