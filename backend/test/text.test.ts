import { describe, expect, it } from "vitest";
import { cleanText, MAX_TEXT, scrub } from "../src/text.js";

describe("scrub: an error's text for a log, one copy for the API and the worker", () => {
  it("takes a URL out (it can carry a provider key) and keeps the text short", () => {
    expect(scrub(new Error("eth_call failed at https://node.example/key123 and https://other.example/x"))).toBe("eth_call failed at [url] and [url]");
    expect(scrub("plain text")).toBe("plain text");
    expect(scrub(new Error("x".repeat(400))).length).toBe(200);
  });
});

describe("cleanText: what a token says of itself", () => {
  it("drops control characters, trims, and cuts to MAX_TEXT", () => {
    expect(cleanText("  Wrapped\u0000 Ether\u0007 ")).toBe("Wrapped Ether");
    expect(MAX_TEXT).toBe(128);
    expect(cleanText("a".repeat(300)).length).toBe(128);
  });
});

describe("one copy", () => {
  it("no other file defines its own scrub or cleaner", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : n.endsWith(".ts") ? [join(dir, n)] : []));
    const files = walk(join(__dirname, "..", "src")).filter((f) => !f.endsWith("/src/text.ts"));
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      expect(text, f).not.toMatch(/const scrub = /);
      expect(text, f).not.toMatch(/replace\(\/https\?:\\\/\\\/\\S\+\/g/);
      expect(text, f).not.toMatch(/const MAX_TEXT = /);
    }
  });
});
