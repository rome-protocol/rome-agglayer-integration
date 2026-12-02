// The look in theme.css is wired this way: every rule sits under:root[data-rome-theme] (so with the switch off nothing matches and today's look is
// untouched), every control takes its edge from --btn2-edge and its hover and focus edge from --ring, the one loud primary is the gradient, notes sit on a solid well, the titles are the serif at
// one weight and the gradient title is on the page title only, and the glass has its fallbacks.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ruleSelectors } from "./themePalette";

const read = (file: string): string => readFileSync(join(import.meta.dirname, file), "utf8");
const css = read("theme.css");
const flat = css.replace(/\/\*[\s\S]*?\*\//g, "");
const rules = [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sels: (m[1] as string).split(/,(?![^(]*\))/).map((x) => x.trim()), body: m[2] as string }));
const R = ":root[data-rome-theme]";
const bodies = (sel: string): string[] => rules.filter((r) => r.sels.some((s) => s === `${R} ${sel}` || s === sel)).map((r) => r.body);
const decl = (body: string, prop: string): string[] => [...body.matchAll(new RegExp(`(?:^|;)\\s*${prop}\\s*:([^;]*)`, "g"))].map((m) => (m[1] as string).trim());
const last = (sel: string, prop: string): string | undefined => bodies(sel).flatMap((b) => decl(b, prop)).pop();
/** The first declaration: the base look, before the fallbacks (solid cards without blur) that come later in the sheet. */
const first = (sel: string, prop: string): string | undefined => bodies(sel).flatMap((b) => decl(b, prop))[0];

describe("with the switch off nothing matches", () => {
  // Only the markup of the Theme choice itself (it renders only while the switch is on) may sit outside the attribute.
  const allowed = [/^:root\[data-rome-theme/, /^\.theme-(row|eyebrow|choice|pop|btn-root|btn)\b/, /^\.sg-menu \.theme-row$/];
  it("every rule in theme.css sits under :root[data-rome-theme], the Theme choice's own classes excepted", () => {
    const sels = ruleSelectors(css);
    expect(sels.length).toBeGreaterThan(100);
    for (const s of sels) expect(allowed.some((re) => re.test(s)), `unscoped selector in theme.css: ${s}`).toBe(true);
    expect(sels.some((s) => /body::before/.test(s)), "the field layer is a themed rule").toBe(true);
  });

  it("the stylesheets as they were do not know the attribute, and theme.css loads after them", () => {
    expect(read("globals.css")).not.toContain("data-rome-theme");
    expect(readFileSync(join(import.meta.dirname, "../newscreens/screens.css"), "utf8")).not.toContain("data-rome-theme");
    const layout = read("layout.tsx");
    expect(layout.indexOf('import "./theme.css"')).toBeGreaterThan(layout.indexOf('import "./globals.css"'));
    expect(layout).toContain("THEME_INIT");
  });
});

describe("the glass and its fallbacks", () => {
  it("has the lighter blur on phones, a solid card without blur support and under reduced transparency", () => {
    expect(css).toMatch(/@media \(max-width: 720px\)[\s\S]*--card-blur-sm/);
    expect(css).toMatch(/@media \(prefers-reduced-transparency: reduce\)/);
    expect(css).toMatch(/@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\)/);
    expect(css).toContain("var(--card-solid)");
  });
  it("every card is the glass card: the glass, the lit edge and the shadow, one radius", () => {
    for (const card of [".sg-card", ".sg-flight", ".sg-empty-card"]) {
      expect(first(card, "background"), `${card} background`).toContain("var(--card-bg)");
      expect(first(card, "backdrop-filter"), `${card} blur`).toBe("var(--card-blur)");
      expect(first(card, "box-shadow"), `${card} shadow`).toContain("var(--card-shadow)");
      expect(first(card, "border-radius"), `${card} radius`).toBe("var(--rad-card)");
    }
  });
  it("no card gives up its blur for a dialog: a dialog is drawn into document.body (Dialog.tsx), where a blurred card cannot trap it", () => {
    expect(css).not.toContain(":has(.sg-veil)");
    expect(readFileSync(join(import.meta.dirname, "../newscreens/Dialog.tsx"), "utf8")).toContain("createPortal(");
  });
});

describe("one system", () => {
  it("every control takes its base edge from --btn2-edge and its hover and focus edge from --ring, never --line", () => {
    const CONTROLS = [".sg-icon-btn", ".sg-chip", ".sg-tchip", ".sg-pill", ".sg-flip button", ".sg-close", ".sg-tile", ".sg-ghost", ".sg-payopt", ".sg-pct", ".sg-search", ".sg-mint", ".sg a.sg-pilla", ".sg-ns input",
      ".sg-chooser .wallet", ".theme-choice", ".wallet", ".sg-box"];
    const edgeOf = (b: string): string[] => [...decl(b, "border"), ...decl(b, "border-color")].filter((v) => /var\(--|#|rgb|color-mix/.test(v));
    for (const c of CONTROLS) {
      const base = [...rules.filter((r) => r.sels.some((s) => s === `${R} ${c}` || s === c)).map((r) => r.body)].filter((b) => edgeOf(b).length);
      expect(base.length, `${c} has a base edge rule`).toBeGreaterThan(0);
      expect(edgeOf(base[base.length - 1] as string).pop(), `${c} base edge`).toMatch(/var\(--btn2-edge\)/);
      for (const r of rules) for (const s of r.sels) {
        if (!s.startsWith(`${R} ${c}`) && !s.startsWith(c)) continue;
        const tail = s.replace(`${R} `, "").slice(c.length);
        if (!/:(hover|focus|focus-visible|focus-within)|\[aria-expanded/.test(tail)) continue;
        for (const e of edgeOf(r.body)) expect(e, `${s} edge is ${e}, never lighter than the base`).toMatch(/var\(--(ring|btn2-edge|sel-line)\)/);
      }
    }
  });

  it("keeps the state its own rules outrank: a field's error edge", () => {
    expect(last(".sg-ns input[aria-invalid=\"true\"]", "border-color")).toBe("var(--down)");
  });

  it("the logomark is white on Aurora, and the wallet menu is wide enough for the Theme row", () => {
    expect(flat).toMatch(/:root\[data-rome-theme="dark"\] \.sg-brand img[^{]*\{[^}]*filter:\s*brightness\(0\) invert\(1\)/);
    expect(last(".sg-menu:has(.theme-row)", "min-width")).toBe("260px");
  });

  it("the one loud primary is the gradient (the big button), white on every stop; every flat button is --btn with white", () => {
    for (const c of [".sg-cta"]) {
      expect(last(c, "background"), `${c} background`).toMatch(/linear-gradient\(var\(--btn-angle\), var\(--btn-1\)[^)]*var\(--btn-2\)[^)]*var\(--btn-3\)/);
      expect(last(c, "color"), `${c} text`).toBe("var(--on-btn)");
      expect(last(`${c}:hover:not(:disabled)`, "background") ?? last(`${c}:hover`, "background"), `${c} hover`).toMatch(/var\(--btn-h1\)[^)]*var\(--btn-h2\)[^)]*var\(--btn-h3\)/);
    }
    for (const c of [".sg-act"]) {
      expect(last(c, "background"), `${c} background`).toBe("var(--btn)");
      expect(last(c, "color"), `${c} text`).toBe("var(--on-btn)");
    }
    // anything else that paints with a button colour carries the button's white text
    // (a hover rule only changes the fill: the text is already white)
    for (const r of rules) if (/background[^;]*var\(--btn(-[123h]|-hover)?\)/.test(r.body) && !r.sels.every((x) => x.includes(":hover"))) expect(r.body, `${r.sels[0]} paints with a button colour`).toMatch(/color:\s*var\(--on-btn\)/);
  });

  it("the chosen tab, segment and choice are the --sel colours", () => {
    for (const c of [".sg-tab[aria-current=\"page\"]"]) {
      expect(last(c, "background"), c).toBe("var(--sel-bg)");
      expect(last(c, "color"), c).toBe("var(--sel-ink)");
    }
    expect(last(".theme-choice button[aria-pressed=\"true\"]", "background")).toBe("var(--sel-bg)");
    expect(last(".theme-choice button[aria-pressed=\"true\"]", "color")).toBe("var(--sel-ink)");
  });

  it("notes sit on a solid well, so their text reads the same wherever the card sits over the field", () => {
    for (const c of [".sg-note", ".sg-ans.bad", ".sg-rt-line.bad"]) {
      expect(last(c, "background"), `${c} is laid over the well`).toMatch(/var\(--down-dim\).*var\(--panel-2\)/);
      expect(last(c, "color"), c).toBe("var(--down)");
    }
  });

  it("titles are the serif at one weight, and the gradient title is on the page title only", () => {
    expect(last("h1, h2, h3", "font-weight") ?? bodies("h1").flatMap((b) => decl(b, "font-weight")).pop()).toBe("400");
    expect(decl((rules.find((r) => r.sels.includes(R)) as { body: string }).body, "--serif")[0]).toMatch(/^var\(--font-serif\), Literata/);
    const gradient = rules.filter((r) => /background-clip:\s*text/.test(r.body));
    expect(gradient.length).toBeGreaterThan(0);
    for (const r of gradient) for (const s of r.sels) expect(s, `gradient on ${s}`).toMatch(/^:root\[data-rome-theme\] (\.sg h1\.sg-title)$/);
  });

  it("the sans, the serif and the mono are the only faces, and only the headline figure is bold", () => {
    const bold = rules.filter((r) => /font-weight:\s*(600|700|800|bold)/.test(r.body)).flatMap((r) => r.sels.map((s) => s.replace(/\s+/g, " ")));
    expect(bold).toEqual([`${R} .sg-flight-sum .amt`]);
    expect(flat).not.toMatch(/@font-face/);
  });

  it("the headline figure is Untitled Sans Bold at -.03em, up to 38 px (26 px on a phone), and amounts and tables are in the sans too", () => {
    expect(last(".sg-flight-sum .amt", "font-family")).toBe("var(--sans)");
    expect(last(".sg-flight-sum .amt", "font-weight")).toBe("700");
    expect(last(".sg-flight-sum .amt", "letter-spacing")).toBe("-.03em");
    expect(bodies(".sg-flight-sum .amt").flatMap((b) => decl(b, "font-size"))[1]).toMatch(/clamp\(.*--n.*38px\)$/);
    expect(css).toMatch(/@media \(max-width: 640px\) \{[^@]*\.sg-flight-sum \.amt \{[^}]*26px\)/);
    for (const amount of [".sg-amt", ".sg-amount"]) expect(bodies(amount).flatMap((b) => decl(b, "font-family")), `${amount} is sans`).not.toContain("var(--mono)");
  });

  it("the page is the field, not a flat colour: the html root is the ground, the body and the new screens are clear over the field layer", () => {
    expect(decl((rules.find((r) => r.sels.includes(R)) as { body: string }).body, "background")[0]).toBe("var(--ground)");
    expect(last("body", "background")).toBe("transparent");
    expect(last(".sg", "background")).toBe("transparent");
    expect(last("body::before", "background-image")).toContain("var(--field)");
  });

  it("the top bar is glass, and sits above the page so the Theme choice's popover is never covered", () => {
    expect(first(".sg-nav", "background")).toBe("var(--top-bg)");
    expect(first(".sg-nav", "backdrop-filter")).toBe("var(--card-blur-sm)");
    expect(Number(first(".sg-nav", "z-index"))).toBeGreaterThanOrEqual(20);
  });
});
