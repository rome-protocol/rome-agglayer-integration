// Solgate's display parse follows the wrapper factory's name rules. It keeps no copy of the wrapper factory's checks (the wrapper factory's `preview` decides what can be added), but a string it shows is decoded fatally
// and never holds a character of the table, so the add screen never renders a bidi override. The table is the wrapper factory's own, from the shared vector file.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTROL_FORMAT_RANGES, shownText } from "../src/api/namerules.js";

const fixtures = (p: string): Record<string, unknown> => JSON.parse(readFileSync(new URL(`../../contracts/test/fixtures/${p}`, import.meta.url), "utf8")) as Record<string, unknown>;
const vectors = fixtures("asset-naming/vectors.json") as { table: [number, number][] };
const text = fixtures("text-vectors.json") as {
  rangesFlat: number[]; refusedUtf8: string[]; acceptedUtf8: string[]; badUtf8: string[]; validText: string[]; validTextHex: string[];
};
const bytes = (hex: string): Uint8Array => Uint8Array.from(Buffer.from(hex.slice(2), "hex"));

describe("the display parse's table", () => {
  it("is E1's table: the 23 ranges of the shared vector file, in order, and the flat list of the text vectors", () => {
    expect(CONTROL_FORMAT_RANGES.map(([a, b]) => [a, b])).toEqual(vectors.table);
    expect(CONTROL_FORMAT_RANGES.flatMap(([a, b]) => [a, b])).toEqual(text.rangesFlat);
    expect(CONTROL_FORMAT_RANGES).toHaveLength(23);
  });

  it("shows no text for the first or last code point of a range, and shows the code point on each side of it", () => {
    for (const hex of text.refusedUtf8) expect(shownText(bytes(hex)), hex).toBeNull();
    for (const hex of text.acceptedUtf8) expect(shownText(bytes(hex)), hex).not.toBeNull();
    // U+009F refused, U+00A0 accepted; U+2065 (unassigned) accepted, U+2066 refused; U+E007F refused, U+E0080 accepted
    expect(shownText(Buffer.from("\u009f"))).toBeNull();
    expect(shownText(Buffer.from(" "))).toBe(" ");
    expect(shownText(Buffer.from("⁥"))).toBe("⁥");
    expect(shownText(Buffer.from("⁦"))).toBeNull();
    expect(shownText(Buffer.from("\u{e007f}"))).toBeNull();
    expect(shownText(Buffer.from("\u{e0080}"))).toBe("\u{e0080}");
  });

  it("a control inside the text, wherever it sits, shows no text: the bidi override, the zero-width space, the C1 line, a tag", () => {
    for (const s of ["A‮B", "ABCDEFGH‮X", "SO\u0085L", "a​b", "a\u{e0041}b", "a\u0000b", "a\u007fb", "﻿abc"]) expect(shownText(Buffer.from(s)), JSON.stringify(s)).toBeNull();
  });
});

describe("the display parse's strings", () => {
  it("are decoded fatally: each bad UTF-8 form shows no text, and none is replaced by U+FFFD", () => {
    for (const hex of text.badUtf8) expect(shownText(bytes(hex)), hex).toBeNull();
  });

  it("valid text shows as it is: ASCII, a multi-byte letter, an emoji, CJK, and the two names that are only refused when exact", () => {
    text.validText.forEach((t, i) => expect(shownText(bytes(text.validTextHex[i]!)), t).toBe(t));
  });

  it("Metaplex's trailing zero padding is stripped, and an empty or all-padding string shows no text", () => {
    expect(shownText(Buffer.concat([Buffer.from("Wrapped SOL"), Buffer.alloc(21)]))).toBe("Wrapped SOL");
    expect(shownText(Buffer.alloc(10))).toBeNull();
    expect(shownText(Buffer.alloc(0))).toBeNull();
  });
});
