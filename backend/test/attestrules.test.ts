// The attester's rules are the factory's `verifyOrigin` checks (MplMetadata.checkName and checkSymbol with strict names ON, decimals at most 86), so the attester never sends a call the factory would revert.
import { describe, expect, it } from "vitest";
import { declineReason, MAX_ORIGIN_DECIMALS } from "../src/api/attestrules.js";

const WHOLE = 10n ** 18n;
const verdict = (name: string, symbol = "TKN", decimals = 18) => declineReason({ name, symbol, decimals }, WHOLE, 9, 10n);

describe("decimals", () => {
  it("are at most 86, the factory's limit", () => {
    expect(MAX_ORIGIN_DECIMALS).toBe(86);
    expect(verdict("Token", "TKN", 86)).toBeNull();
    expect(verdict("Token", "TKN", 87)).toBe("decimals");
    expect(verdict("Token", "TKN", 255)).toBe("decimals");
    expect(verdict("Token", "TKN", -1)).toBe("decimals");
  });
});

describe("a name or symbol the strict-names check refuses is declined", () => {
  it("accepts ordinary text: ASCII, a multi-byte letter, CJK and an emoji", () => {
    for (const t of ["Tether USD", "wstETH", "\u00c9vian", "\u6bd4\u7279\u5e01", "Rocket \u{1f680}"]) expect(verdict(t, "TKN"), t).toBeNull();
  });

  it("refuses an empty text and the fallback texts, for the name and the symbol", () => {
    expect(verdict("")).toBe("name");
    expect(verdict("NO_NAME")).toBe("name");
    expect(verdict("NOT_VALID_ENCODING")).toBe("name");
    expect(verdict("Token", "")).toBe("name");
    expect(verdict("Token", "NO_SYMBOL")).toBe("name");
    expect(verdict("Token", "NOT_VALID_ENCODING")).toBe("name");
    // A fallback text is refused only as the whole text, and each only in its own field.
    expect(verdict("NO_SYMBOL")).toBeNull();
    expect(verdict("Token", "NO_NAME")).toBeNull();
  });

  it("refuses a control or format character, and a zero byte that the display parse would strip as padding", () => {
    for (const s of ["Tok\u202een", "a\u200bb", "a\u0000b", "Token\u0000", "a\u007fb", "\ufeffabc", "a\u{e0041}b"]) expect(verdict(s), JSON.stringify(s)).toBe("name");
    expect(verdict("Token", "T\u202eK")).toBe("name");
  });

  it("refuses a default-ignorable character that is neither a control nor a format character, and the hidden blanks", () => {
    for (const s of ["Bo\u034fnk", "a\u3164b", "a\u115fb", "a\u17b4b", "a\ufe0fb", "a\uffa0b", "a\u{e0100}b", "a\u2028b", "a\u2029b", "a\u2800b", "a\ufffcb", "a\u{1d159}b"]) expect(verdict(s), JSON.stringify(s)).toBe("name");
    // The code points next to the ranges are accepted: U+034E, U+0350, U+FE10 and U+E1000.
    for (const s of ["a\u034eb", "a\u0350b", "a\ufe10b", "a\u{e1000}b"]) expect(verdict(s), JSON.stringify(s)).toBeNull();
  });

  it("refuses a space at the start or the end, any Unicode space separator included", () => {
    for (const sp of [" ", "\u00a0", "\u1680", "\u2000", "\u2005", "\u200a", "\u202f", "\u205f", "\u3000"]) {
      expect(verdict(`${sp}Token`), `start ${JSON.stringify(sp)}`).toBe("name");
      expect(verdict(`Token${sp}`), `end ${JSON.stringify(sp)}`).toBe("name");
      expect(verdict("Token", `${sp}TKN`), `symbol start ${JSON.stringify(sp)}`).toBe("name");
    }
    expect(verdict("Tok en")).toBeNull();
  });

  it("refuses a space at the end of the cut: the name is cut to 25 bytes and the symbol to 10, on a UTF-8 boundary", () => {
    // 24 letters and a space make the 25-byte cut end in a space; the 26th byte is a letter.
    expect(verdict(`${"a".repeat(24)} b`)).toBe("name");
    expect(verdict(`${"a".repeat(23)} bb`)).toBeNull();
    expect(verdict("Token", `${"A".repeat(9)} B`)).toBe("name");
    expect(verdict("Token", `${"A".repeat(8)} BB`)).toBeNull();
    // A multi-byte character across the cut: the cut moves back to the boundary, where a space ends the kept part.
    expect(verdict(`${"a".repeat(23)} \u00e9b`)).toBe("name");
    expect(verdict(`${"a".repeat(24)}\u00e9b`)).toBeNull();
    // A name that is not longer than the cut is checked at its end only.
    expect(verdict(`${"a".repeat(24)} `)).toBe("name");
    expect(verdict("a ".repeat(12))).toBe("name");
  });
});
