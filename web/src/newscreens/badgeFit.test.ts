// The chain badge sits on a token's round mark: on a 30 to 34 px mark it must not cover a letter of a four-letter placeholder (LINK, USDT). Measured from the stylesheet's own numbers: the mark's size and
// font, the badge's size, border and offset, against the box the four letters take (IBM Plex Mono is 0.6 em wide a letter; the letters are centred in the mark).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");

/** Every top-level block of the stylesheet, and every block inside a phone query, as [selector, declarations]. */
function blocks(sheet: string, phone: boolean): [string, Record<string, string>][] {
  const out: [string, Record<string, string>][] = [];
  const scan = (text: string, into: boolean) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open < 0) break;
      const head = text.slice(i, open).replace(/\/\*[\s\S]*?\*\//g, "").trim();
      let depth = 1;
      let j = open + 1;
      while (j < text.length && depth > 0) { if (text[j] === "{") depth++; else if (text[j] === "}") depth--; j++; }
      const body = text.slice(open + 1, j - 1);
      if (head.startsWith("@media")) { if (head.includes("max-width: 640px") && phone && !into) scan(body, true); }
      else if (!head.startsWith("@") && (into === phone)) out.push([head, Object.fromEntries(body.split(";").map((d) => d.split(/:(.*)/s).map((x) => x.trim())).filter((d) => d[0] && d[1]).map((d) => [d[0]!, d[1]!]))]);
      i = j;
    }
  };
  scan(sheet, false);
  return out;
}
const px = (v: string | undefined): number => Number.parseFloat(v ?? "NaN");
const decl = (list: [string, Record<string, string>][], selector: string, prop: string): string | undefined => list.filter(([s]) => s.split(",").map((x) => x.trim()).includes(selector)).map(([, d]) => d[prop]).filter(Boolean).pop();

const wide = blocks(css, false);
const phone = blocks(css, true);
/** The badge's top-left corner, from the mark's top-left, and its outer size. */
function badgeBox(size: number, sel: [string, Record<string, string>][]) {
  const w = px(decl(sel, ".sg-badge", "width"));
  const right = px(decl(sel, ".sg-badge", "right"));
  const bottom = px(decl(sel, ".sg-badge", "bottom"));
  const outer = w + 2 * 2;
  const x1 = size - right;
  const y1 = size - bottom;
  return { x0: x1 - outer, y0: y1 - outer, x1, y1, outer };
}
const letters = (size: number, font: number, count: number) => { const w = count * 0.62 * font; const h = 0.75 * font; return { x0: (size - w) / 2, x1: (size + w) / 2, y0: (size - h) / 2, y1: (size + h) / 2 }; };
const overlap = (a: { x0: number; x1: number; y0: number; y1: number }, b: { x0: number; x1: number; y0: number; y1: number }) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

describe("the chain badge on a small token mark", () => {
  it("keeps clear of four letters on the 34 px mark (the From and To pills, the setup card) and on the 30 px mark of a phone", () => {
    const cases: [string, number, number, [string, Record<string, string>][]][] = [
      ["34 px, 11 px letters", 34, 11, wide], ["34 px, 10 px letters (a person's token, the arriving view)", 34, 10, wide],
      ["30 px, 10 px letters on a phone", px(decl([...wide, ...phone], ".sg-av", "width")), px(decl([...wide, ...phone], ".sg-av", "font-size")), [...wide, ...phone]],
    ];
    for (const [name, size, font, sheet] of cases) {
      const badge = badgeBox(size, sheet);
      expect(Number.isFinite(badge.x0) && Number.isFinite(badge.y0), name).toBe(true);
      expect(overlap(badge, letters(size, font, 4)), name).toBe(false);
    }
  });
  it("still shows a badge big enough to read, and inside the mark's own corner", () => {
    for (const sheet of [wide, [...wide, ...phone]]) {
      const w = px(decl(sheet, ".sg-badge", "width"));
      expect(w).toBeGreaterThanOrEqual(11);
      expect(px(decl(sheet, ".sg-badge", "right"))).toBeGreaterThanOrEqual(-8);
    }
  });
  it("is measured on the rules the page uses: the mark is 34 px and 30 px on a phone", () => {
    expect(px(decl(wide, ".sg-av", "width"))).toBe(34);
    expect(px(decl([...wide, ...phone], ".sg-av", "width"))).toBe(30);
  });
});
