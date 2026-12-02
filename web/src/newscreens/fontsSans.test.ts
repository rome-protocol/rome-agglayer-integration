// The type of the new screens: labels, helper lines, tabs, amounts and figures in Untitled Sans (--sans), Plex Mono (--mono) only for addresses and hashes, the small labels in
// sentence case (.sg-mono-label,.sg-eyebrow); no text below 11 px. The tests read screens.css.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

type Rule = { selector: string; body: string; media: string };
/** Every rule of the file, one per selector, with the @media it sits in ("" at the top). */
function rules(src: string): Rule[] {
  const out: Rule[] = [];
  const walk = (text: string, media: string) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open < 0) break;
      const head = text.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < text.length && depth > 0) {
        if (text[j] === "{") depth++;
        else if (text[j] === "}") depth--;
        j++;
      }
      const body = text.slice(open + 1, j - 1);
      if (head.startsWith("@media")) walk(body, head);
      else if (!head.startsWith("@")) for (const s of head.split(",")) out.push({ selector: s.trim().replace(/\s+/g, " "), body, media });
      i = j;
    }
  };
  walk(src, "");
  return out;
}
const all = rules(css);
const decl = (body: string, prop: string): string[] => [...body.matchAll(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`, "g"))].map((m) => (m[1] ?? "").trim());
const base = (selector: string) => all.filter((r) => r.selector === selector && r.media === "");
const last = (selector: string, prop: string, media = ""): string | undefined => all.filter((r) => r.selector === selector && r.media === media).flatMap((r) => decl(r.body, prop)).at(-1);
const px = (v: string | undefined) => (v && /^[\d.]+px$/.test(v) ? parseFloat(v) : NaN);

describe("small text is Untitled Sans, as the guide and the DEX set it", () => {
  const helper = [".sg-bal", ".sg-names small", ".sg-route small", ".sg-under .more", ".sg-trow .text small", ".sg-found-top .text small", ".sg-fnames small"];
  for (const s of helper) {
    it(`${s}: var(--sans), 12 to 13 px, weight 400 to 500, no letter-spacing`, () => {
      expect(base(s).length, `${s} has a rule`).toBeGreaterThan(0);
      expect(last(s, "font-family")).toBe("var(--sans)");
      const size = px(last(s, "font-size"));
      expect(size).toBeGreaterThanOrEqual(12);
      expect(size).toBeLessThanOrEqual(13);
      const weight = Number(last(s, "font-weight") ?? 400);
      expect(weight).toBeGreaterThanOrEqual(400);
      expect(weight).toBeLessThanOrEqual(500);
      expect(["0", "normal", undefined]).toContain(last(s, "letter-spacing"));
      // the phone query keeps the same size
      for (const r of all.filter((x) => x.selector === s && x.media !== "")) for (const v of decl(r.body, "font-size").map(px)) {
        expect(v, r.media).toBeGreaterThanOrEqual(12);
        expect(v, r.media).toBeLessThanOrEqual(13);
      }
    });
  }
  it("the other small labels and helper lines are sans too: percent buttons, the network name, times, the pills, the step notes", () => {
    for (const s of [".sg-net", ".sg-pct", ".sg-when", ".sg-steps .when", ".sg-tag", ".sg-new", ".sg-ver", ".sg-status", ".sg-su-token .text small", ".sg-su-run .sg-steps .what small", ".sg-menu-head .who", ".sg-facts dd.txt", ".sg-frows dd.txt", ".sg-chip .w"]) {
      expect(last(s, "font-family"), `${s} is sans`).toBe("var(--sans)");
    }
  });
  it("an address that sits inside a line of text stays mono, and the links and figures around it are sans", () => {
    expect(last(".sg-found-top .text small .addr", "font-family")).toBe("var(--mono)");
    expect(last(".sg-fnames small .addr", "font-family")).toBe("var(--mono)");
    expect(last(".sg-done-links", "font-family")).toBe("var(--sans)");
    expect(last(".sg-rcv", "font")).toContain("var(--mono)");
    expect(last(".sg-chip", "font-family")).toBe("var(--mono)");
  });
});

describe("the tabs, as the DEX tabs", () => {
  it(".sg-tab is Untitled Sans 500 at 15 px, not uppercase, no letter-spacing; 600 when it is the page", () => {
    expect(last(".sg-tab", "font-family")).toBe("var(--sans)");
    expect(last(".sg-tab", "font-size")).toBe("15px");
    expect(last(".sg-tab", "font-weight")).toBe("500");
    expect(last(".sg-tab", "text-transform")).toBeUndefined();
    expect(["0", "normal", undefined]).toContain(last(".sg-tab", "letter-spacing"));
    expect(last('.sg-tab[aria-current="page"]', "font-weight")).toBe("600");
  });
  it("the tab's phone rules set no letter-spacing either", () => {
    for (const r of all.filter((x) => x.selector === ".sg-tab" && x.media !== "")) expect(decl(r.body, "letter-spacing"), r.media).toEqual([]);
  });
});

describe("the buttons and names are 600, as the DEX button", () => {
  for (const s of [".sg-cta", ".sg-names b"]) it(`${s} is weight 600`, () => expect(last(s, "font-weight")).toBe("600"));
});

describe("the small labels are sans in sentence case", () => {
  for (const s of [".sg-mono-label", ".sg-eyebrow"]) {
    it(`${s}: sans, not uppercase, 12 px`, () => {
      expect(last(s, "font-family")).toBe("var(--sans)");
      expect(last(s, "text-transform")).toBe("none");
      expect(last(s, "font-size")).toBe("12px");
    });
  }
});

describe("the amounts of the bridge boxes are bold sans numerals, as the Arriving figure is", () => {
  it(".sg-amount", () => {
    expect(last(".sg-amount", "font-family")).toBe("var(--sans)");
    expect(last(".sg-amount", "font-weight")).toBe("700");
    expect(last(".sg-amount", "letter-spacing")).toBe("-0.03em");
  });
  it("the placeholder zero is the ink at 35%", () => {
    expect(last(".sg-amount::placeholder", "color")).toContain("35%");
  });
});

describe("the figure of the flight card is sans with tabular figures, tightened by -.02em", () => {
  it(".sg-flight-sum .amt", () => {
    expect(last(".sg-flight-sum .amt", "font-family")).toBe("var(--sans)");
    expect(last(".sg-flight-sum .amt", "letter-spacing")).toBe("-0.02em");
  });
  it(".sg-whole and .sg-dec take the figure's spacing, they set none of their own", () => {
    expect(last(".sg-whole", "letter-spacing")).toBeUndefined();
    expect(last(".sg-dec", "letter-spacing")).toBeUndefined();
  });
});

describe("nothing is set below 11 px", () => {
  // the letter in a round mark (a logo's stand-in) is a drawing, not text
  const mark = /\.sg-av|\.sg-badge|\.sg-cm|\.mark\b|\.dot\b|\.sg-glyph/;
  const small = (r: Rule) =>
    decl(r.body, "font-size")
      .concat(decl(r.body, "font").map((f) => f.match(/(?:^|\s)([\d.]+px)/)?.[1] ?? ""))
      .map(px)
      .filter((n) => !Number.isNaN(n) && n < 11);
  it("no rule of the file sets text below 11 px, the marks' letters apart", () => {
    const bad = all.filter((r) => !mark.test(r.selector) && small(r).length > 0).map((r) => `${r.selector} ${r.media}: ${small(r).join(",")}`);
    expect(bad).toEqual([]);
  });
  it("on the phone nothing goes below 11 px", () => {
    const bad = all.filter((r) => r.media.includes("640px") && !mark.test(r.selector) && small(r).length > 0).map((r) => `${r.selector}: ${small(r).join(",")}`);
    expect(bad).toEqual([]);
  });
});
