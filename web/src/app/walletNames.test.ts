import { describe, expect, it } from "vitest";
import { cutUtf8, romeName, romeSymbol } from "./walletNames";

describe("the name and symbol a wallet shows for a token Solgate sets up", () => {
  it("adds (Rome) to the origin's name and keeps the origin's own symbol: no \"ro\"", () => {
    expect(romeName("Tether USD")).toBe("Tether USD (Rome)");
    expect(romeSymbol("USDT")).toBe("USDT");
    expect(romeSymbol("DAI")).toBe("DAI");
  });
  it("cuts the origin's name to 25 bytes before the suffix, so the name is at most 32", () => {
    expect(romeName("A".repeat(25))).toBe(`${"A".repeat(25)} (Rome)`);
    expect(romeName("A".repeat(26))).toBe(`${"A".repeat(25)} (Rome)`);
    expect(new TextEncoder().encode(romeName("B".repeat(80))).length).toBe(32);
  });
  it("cuts the origin's symbol to 10 bytes (Metaplex's limit), nothing added", () => {
    expect(romeSymbol("S".repeat(10))).toBe("S".repeat(10));
    expect(romeSymbol("S".repeat(11))).toBe("S".repeat(10));
    expect(new TextEncoder().encode(romeSymbol("S".repeat(40))).length).toBe(10);
  });
  it("cuts on a character boundary, never inside a character", () => {
    // 24 one-byte letters then a two-byte letter ends at byte 26: the cut at 25 falls inside it, so it falls before.
    expect(cutUtf8(`${"a".repeat(24)}é`, 25)).toBe("a".repeat(24));
    // A three-byte character that ends exactly on the limit stays.
    expect(cutUtf8(`${"a".repeat(22)}€`, 25)).toBe(`${"a".repeat(22)}€`);
    expect(cutUtf8("€€€€", 10)).toBe("€€€");
    expect(romeSymbol("€€€€")).toBe("€€€");
  });
  it("gives only the suffix for an empty name, as the builder does", () => {
    expect(romeName("")).toBe(" (Rome)");
  });
});
