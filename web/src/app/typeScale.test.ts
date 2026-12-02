// Six type sizes (12 / 13 / 15 / 18 / 26 / 38), mono only for addresses and hashes (amounts and symbols are sans), and no capitals on the small labels.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = join(import.meta.dirname, "..");
const FILES = ["app/globals.css", "app/theme.css", "guide/guide.css", "newscreens/screens.css", "newscreens/messageSend.css", "wallet/chooser.css"];
const SCALE = new Set([12, 13, 15, 18, 26, 38]);
// Marks, letter marks, the logo lockup and the spinner keep their own sizing.
const EXEMPT = /\.sg-av|\.sg-cm|\.sg-badge|\.sg-spinner|\.sg-brand/;
// The rules that hold an address, a hash or an id.
const MONO_OK = /\.sg-chip|\.addr|\.mono|\.sg-onrome-addr|\.sg-copy|\.sg-mint input|\.sg-tile \.dot|\.sg-rcv|^:root\{|^html|^body/;

type Rule = { file: string; sel: string; body: string };
const rules: Rule[] = FILES.flatMap((file) => {
  const text = readFileSync(join(src, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ file, sel: m[1]!.trim(), body: m[2]! })).filter((r) => !r.sel.startsWith("@"));
});

describe("the type scale", () => {
  it("every plain font size of 11 px and up is one of the six", () => {
    const bad: string[] = [];
    for (const r of rules) {
      if (EXEMPT.test(r.sel)) continue;
      for (const m of r.body.matchAll(/(?:^|[;\s])font(?:-size)?:\s*(?:[\d\s]*\s)?([\d.]+)px/g)) {
        const n = parseFloat(m[1]!);
        if (n >= 11 && !SCALE.has(n) && !(n === 16 && /input/.test(r.sel))) bad.push(`${r.file}: ${r.sel.slice(0, 60)} ${n}px`);
      }
    }
    // The phone inputs stay at 16 px (a smaller field makes iOS zoom the page on focus); the amount fits its box between its own bounds.
    expect(bad).toEqual([]);
  });

  it("the amount, the list amounts and the figures are in the sans, never the mono", () => {
    for (const sel of [".sg-amount", ".sg-amt", ".sg-fig", ".sg-flight-sum .amt", ".sg-facts dd", ".sg-frows dd", ".sg-trow .held", ".sg-found-top .held"]) {
      const found = rules.filter((r) => r.sel.split(",").some((s) => s.trim().endsWith(sel)));
      expect(found.length, sel).toBeGreaterThan(0);
      for (const r of found) expect(r.body, `${sel} in ${r.file}`).not.toMatch(/var\(--mono\)/);
    }
  });

  it("mono is left to addresses, hashes and ids", () => {
    const bad = rules.filter((r) => /var\(--mono\)/.test(r.body) && !MONO_OK.test(r.sel) && !EXEMPT.test(r.sel)).map((r) => `${r.file}: ${r.sel.slice(0, 70)}`);
    expect(bad).toEqual([]);
  });

  it("the small labels are in sentence case, not capitals", () => {
    expect(rules.filter((r) => /text-transform:\s*uppercase/.test(r.body)).map((r) => `${r.file}: ${r.sel.slice(0, 70)}`)).toEqual([]);
  });

  it("an address in a facts row stays mono, and the current tab keeps its ink on hover", () => {
    const screens = rules.filter((r) => r.file === "newscreens/screens.css");
    const mono = screens.find((r) => r.sel === ".sg-frows dd.mono");
    expect(mono?.body).toMatch(/var\(--mono\)/);
    const hover = rules.find((r) => r.file === "app/theme.css" && r.sel === ':root[data-rome-theme] .sg a.sg-tab[aria-current="page"]:hover');
    expect(hover?.body).toMatch(/var\(--sel-ink\)/);
  });
});
