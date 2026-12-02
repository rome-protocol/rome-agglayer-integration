// The register of the page copy: short crypto-native lines, facts not advice, no teaching, caveats in a tooltip. A line that falls back to the long form fails here.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "..");
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.(ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name) ? [join(dir, e.name)] : []));
const code = files(src).map((f) => ({ f: f.slice(src.length + 1), text: readFileSync(f, "utf8").split("\n").filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join("\n") }));

describe("the page copy", () => {
  it("has no long-form apologies: 'We could not ...', 'just now', 'Try again shortly'", () => {
    for (const { f, text } of code) for (const bad of [/"We could not /, /`We could not /, /\bjust now\b/, /Try again shortly/, /"We have not /]) {
      // the transfer-follow line of a signed claim says 'shortly' in its own way and is tested elsewhere
      // The error table (errors/table.ts) is the approved wording and says "Try again shortly" where a chain or a read does not answer.
      if (f === "errors/table.ts" && bad.source === "Try again shortly") continue;
      expect(text.match(bad)?.[0], `${f} says ${bad}`).toBeUndefined();
    }
  });
  it("never says 'through Rome' or 'via Rome': the app is one market, and the sign-off is Enabled by Rome", () => {
    for (const { f, text } of code) expect(text, f).not.toMatch(/\b(through|via) Rome\b/);
  });
  it("does not recommend: no 'we suggest', 'best for' or 'you should'", () => {
    for (const { f, text } of code) expect(text, f).not.toMatch(/we suggest|best for|you should|we recommend/i);
  });
  it("does not teach what crypto users know: no 'what is', 'a mint address is', 'also known as'", () => {
    for (const { f, text } of code) expect(text, f).not.toMatch(/\bwhat is an? |address is a unique|also known as/i);
  });
});
