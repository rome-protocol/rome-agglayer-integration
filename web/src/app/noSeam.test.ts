import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Rome is a protocol on Solana, so Solana and the AggLayer read as one market with no seam: no line of the app says a transfer goes "through Rome" or "via Rome". It says "Enabled by Rome".
const SRC = join(import.meta.dirname, "..");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const f = join(dir, n);
    return statSync(f).isDirectory() ? files(f) : /\.tsx?$/.test(n) && !/\.test\./.test(n) ? [f] : [];
  });
/** The code with its comments taken out: only what a person can be shown is left. */
const withoutComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
// "through Rome", "via Rome", "Through <b>Rome</b>", "through the Rome chain": a person is not told the transfer passes through Rome.
const SEAM = /\b(?:[Tt]hrough|[Vv]ia)\s+(?:<[^>]*>\s*)*(?:the\s+)?Rome\b/;

describe("no seam in the copy", () => {
  it("finds the phrases it must (a guard that sees nothing proves nothing)", () => {
    for (const s of ["Through Rome", "via Rome", "Through <b>Rome</b>", "move through Rome's chain", "Via Rome"]) expect(SEAM.test(s), s).toBe(true);
    for (const s of ["Enabled by Rome", "Transfers settle through the AggLayer.", "reads through rome-sdk-ts", "via AggLayer"]) expect(SEAM.test(s), s).toBe(false);
  });
  it("is not in any user-facing string of web/src: copy, aria labels or meta", () => {
    for (const f of files(SRC)) expect(SEAM.test(withoutComments(readFileSync(f, "utf8"))), f).toBe(false);
  });
  it("says 'Enabled by Rome' in the eyebrow of every screen, and in the page's description", () => {
    for (const f of ["newscreens/Parts.tsx", "newscreens/BridgeCard.tsx"]) expect(readFileSync(join(SRC, f), "utf8"), f).toMatch(/Solana ↔ AggLayer · Enabled by (<b>)?Rome/);
  });
});
