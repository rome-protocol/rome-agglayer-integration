import { describe, expect, it } from "vitest";
import { markColor, markFit, markLetter, MARK_COLORS } from "./tokenMark";

// The letter mark and the logo's fit.
describe("the letter mark", () => {
  it("is the first letter or digit of the symbol, upper case, and ? when there is none", () => {
    expect(markLetter("wSOL")).toBe("W");
    expect(markLetter("usdc")).toBe("U");
    expect(markLetter("3CRV")).toBe("3");
    expect(markLetter("  jup")).toBe("J");
    expect(markLetter("$$$")).toBe("?");
    expect(markLetter("")).toBe("?");
    expect(markLetter(null as unknown as string)).toBe("?");
  });
  it("takes one of the six palette colours by a stable hash of the whole symbol, so two symbols with one first letter are not tied", () => {
    for (const s of ["SOL", "mSOL", "JUP", "USDC", "wETH", "BONK", "tRDA", "tRDB"]) {
      const c = markColor(s);
      expect(Number.isInteger(c) && c >= 0 && c < MARK_COLORS).toBe(true);
      expect(markColor(s)).toBe(c);
    }
    expect(markColor("sol")).toBe(markColor(" SOL "));
    expect(new Set(["SOL", "mSOL", "JUP", "USDC", "wETH", "BONK", "tRDA", "tRDB", "LINK", "DAI", "WBTC", "ORB"].map(markColor)).size).toBeGreaterThan(3);
  });
});

describe("how a loaded logo is drawn: round, never cropped", () => {
  it("fills the circle when the image is square (within 5%), as a token icon", () => {
    expect(markFit(256, 256)).toBe("fill");
    expect(markFit(200, 192)).toBe("fill");
    expect(markFit(100, 105)).toBe("fill");
  });
  it("draws any other shape whole: the 101x88 Solana mark, a wide or a tall image", () => {
    expect(markFit(101, 88)).toBe("whole");
    expect(markFit(300, 100)).toBe("whole");
    expect(markFit(100, 300)).toBe("whole");
  });
  it("treats an image that reports no size (some SVGs) as a square icon", () => {
    expect(markFit(0, 0)).toBe("fill");
    expect(markFit(undefined as unknown as number, undefined as unknown as number)).toBe("fill");
  });
});
