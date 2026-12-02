import { describe, expect, it } from "vitest";
import { byteCount, fromHex, previewOf, textToData, toBytes } from "./messageText";

describe("toBytes and byteCount", () => {
  it("encodes text as UTF-8: ASCII is one byte a letter, an accent two, an emoji four", () => {
    expect(toBytes("Hello")).toEqual(new Uint8Array([0x48, 0x65, 0x6c, 0x6c, 0x6f]));
    expect(byteCount("é")).toBe(2);
    expect(byteCount("😀")).toBe(4);
    expect(byteCount("")).toBe(0);
  });
});

describe("textToData", () => {
  it("is 0x and the hex of the bytes", () => {
    expect(textToData("Hello")).toBe("0x48656c6c6f");
    expect(textToData("é")).toBe("0xc3a9");
    expect(textToData("")).toBe("0x");
  });
});

describe("fromHex", () => {
  it("reads whole-byte hex that is valid UTF-8 back as text", () => {
    expect(fromHex("0x48656c6c6f")).toBe("Hello");
    expect(fromHex("0xc3a9")).toBe("é");
    expect(fromHex("0x")).toBe("");
  });
  it("is null for what is not hex, not whole bytes, or not valid UTF-8", () => {
    expect(fromHex("Hello")).toBeNull();
    expect(fromHex("0x123")).toBeNull();
    expect(fromHex("0xzz")).toBeNull();
    expect(fromHex("0xff")).toBeNull();
    expect(fromHex("0xc328")).toBeNull();
  });
  it("round-trips text", () => {
    for (const s of ["Hello", "héllo wörld", "😀 ok", "a\nb"]) expect(fromHex(textToData(s))).toBe(s);
  });
});

describe("previewOf", () => {
  it("shows printable UTF-8 in quotes", () => {
    expect(previewOf(textToData("Hello"))).toBe('"Hello"');
    expect(previewOf(textToData("héllo 😀"))).toBe('"héllo 😀"');
  });
  it("cuts a long text at 80 letters, counting letters and not bytes", () => {
    expect(previewOf(textToData("a".repeat(80)))).toBe(`"${"a".repeat(80)}"`);
    expect(previewOf(textToData("a".repeat(81)))).toBe(`"${"a".repeat(80)}…"`);
    expect(previewOf(textToData("é".repeat(81)))).toBe(`"${"é".repeat(80)}…"`);
  });
  it("says N bytes when the bytes are not text: invalid UTF-8, a control character (ABI-encoded data), or empty", () => {
    expect(previewOf("0xff00")).toBe("2 bytes");
    expect(previewOf(`0x${"00".repeat(31)}01`)).toBe("32 bytes");
    expect(previewOf("0x")).toBe("0 bytes");
    expect(previewOf("0x41")).toBe('"A"');
  });
  it("says N bytes for text that can reorder or hide letters on the line: a direction override, a zero-width character, a C1 control, a byte order mark", () => {
    expect(previewOf(textToData("pay \u202Ecod.exe"))).toBe("14 bytes");
    for (const c of ["\u0080", "\u009f", "\u200b", "\u200f", "\u202a", "\u202e", "\u2066", "\u2069", "\ufeff"]) expect(previewOf(textToData(`a${c}b`)), c.codePointAt(0)!.toString(16)).toMatch(/^\d+ bytes$/);
    // the neighbours of those ranges are text
    for (const c of ["\u00a0", "\u2010", "\u2029", "\u202f", "\u2065", "\u206a"]) expect(previewOf(textToData(`a${c}b`)), c.codePointAt(0)!.toString(16)).toMatch(/^"/);
  });
  it("says nothing while the data is not indexed (null), left out (too large) or not hex", () => {
    expect(previewOf(null)).toBeNull();
    expect(previewOf(undefined)).toBeNull();
    expect(previewOf("nonsense")).toBeNull();
  });
});
