// The numbers the page only shows are written with the browser's grouping for the en locale (a comma), decimals untouched.
import { describe, expect, it } from "vitest";
import { groupDigits } from "./units";

describe("groupDigits", () => {
  it("groups the whole part in threes and leaves the decimals exactly as they are", () => {
    expect(groupDigits("12345678.123456789")).toBe("12,345,678.123456789");
    expect(groupDigits("1000")).toBe("1,000");
    expect(groupDigits("999")).toBe("999");
    expect(groupDigits("1234.50")).toBe("1,234.50");
    expect(groupDigits("0.000000000999999999")).toBe("0.000000000999999999");
  });
  it("never rounds: a whole part past 2^53 and 25 digits keep every digit", () => {
    expect(groupDigits("9007199254740993")).toBe("9,007,199,254,740,993");
    expect(groupDigits("1234567890123456789012345")).toBe("1,234,567,890,123,456,789,012,345");
  });
  it("leaves what is not a plain amount as it is: words, dashes, a typed trailing point, a figure already grouped", () => {
    for (const s of ["—", "Your tokens", "12.", "", "1,234.5", "007.5", "-3"]) expect(groupDigits(s)).toBe(s);
  });
});
