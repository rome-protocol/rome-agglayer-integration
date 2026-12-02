// The two palettes in theme.css (Aurora dark, Cream light): readability, not brand mixing. Every text/background pair
// the app uses, and every hover pair, meets WCAG AA in both themes: 4.5:1 for text, 3:1 for large text and for the edge of a control told apart by its edge
// alone, including text over the brightest part of the background field. A palette change that breaks readability fails here.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { THEME_COLOUR } from "./themeModel";
import { contrast, over, paletteTokens, rgbaToken } from "./themePalette";

const css = readFileSync(join(import.meta.dirname, "theme.css"), "utf8");
const SEL = { light: ':root[data-rome-theme="light"]', dark: ':root[data-rome-theme="dark"]' } as const;
const shared = paletteTokens(css, ":root[data-rome-theme]");
const palettes = { light: { ...shared, ...paletteTokens(css, SEL.light) }, dark: { ...shared, ...paletteTokens(css, SEL.dark) } };

type Tokens = Record<string, string>;
const val = (t: Tokens, name: string): string => {
  const v = t[name];
  if (!v) throw new Error(`--${name} is not a plain #RRGGBB in this palette`);
  return v;
};
const atLeast = (t: Tokens, fg: string, bg: string, min: number): void => {
  const r = contrast(val(t, fg), val(t, bg));
  expect(r, `--${fg} on --${bg} is ${r.toFixed(2)}:1, needs ${min}:1`).toBeGreaterThanOrEqual(min);
};

// Every surface text sits on: the page, the opaque panel, the wells, the raised and hovered rows, the chip, the secondary button, the tooltip, the chosen row, and what a
// glass card falls back to; and the three lights behind a glass card at their strongest.
const SURFACES = ["ground", "panel", "panel-2", "panel-3", "hover", "chip-bg", "btn2-bg", "tip-bg", "sel-soft", "card-solid"];
const FIELD = ["field-1", "field-2", "field-3"];

describe.each(["light", "dark"] as const)("%s palette", (mode) => {
  const t = palettes[mode];

  it("defines the whole token set as plain colours, the field, and the glass card with its fallbacks", () => {
    for (const name of ["ground", "panel", "panel-2", "panel-3", "card-solid", "ink", "muted", "faint", "bridge", "bridge-2", "btn", "btn-hover", "btn-1", "btn-2", "btn-3", "btn-h1", "btn-h2", "btn-h3", "on-btn",
      "btn2-bg", "btn2-hover", "btn2-edge", "chip-bg", "sel-bg", "sel-ink", "sel-line", "sel-soft", "hover", "ring", "tip-bg", "up", "up-text", "down", "warn", "evm", "sol",
      "title-1", "title-2", "title-3", "field-1", "field-2", "field-3"]) expect(t[name], `--${name}`).toMatch(/^#[0-9A-F]{6}$/);
    const block = css.slice(css.indexOf(`${SEL[mode]} {`), css.indexOf("\n}", css.indexOf(`${SEL[mode]} {`)));
    for (const name of ["--field:", "--field-dots:", "--card-bg:", "--card-edge:", "--card-shadow:", "--card-blur:", "--card-blur-sm:", "--btn-shadow:", "--top-bg:", "--overlay:", "--shadow-lg:", "--line:", "--line-2:", "--tip-line:"]) expect(block, `${mode} sets ${name}`).toContain(name);
  });

  it("ink, muted and faint text are 4.5:1 on every surface and over every light of the field", () => {
    for (const fg of ["ink", "muted", "faint"]) for (const bg of [...SURFACES, ...FIELD]) atLeast(t, fg, bg, 4.5);
  });

  it("links, status and lane colours are 4.5:1 on the cards and the inset surfaces, and straight on every light of the field", () => {
    for (const fg of ["bridge", "bridge-2", "up-text", "down", "warn", "evm", "sol"]) for (const bg of ["ground", "panel", "panel-2", "panel-3", "card-solid", ...FIELD]) atLeast(t, fg, bg, 4.5);
    for (const fg of ["up", "up-text", "down", "warn", "evm", "sol"]) for (const bg of FIELD) atLeast(t, fg, bg, 4.5);
    for (const bg of ["hover", "chip-bg", "sel-soft"]) for (const fg of ["bridge", "bridge-2"]) atLeast(t, fg, bg, 4.5);
  });

  it("the primary gradient, the flat button and their hovers carry white at 4.5:1, at every stop", () => {
    for (const bg of ["btn", "btn-hover", "btn-1", "btn-2", "btn-3", "btn-h1", "btn-h2", "btn-h3"]) atLeast(t, "on-btn", bg, 4.5);
  });

  it("chosen states, chips, rows, secondary buttons (and their hovers) and tooltips read at 4.5:1", () => {
    const pairs = [["sel-ink", "sel-bg"], ["ink", "sel-soft"], ["ink", "hover"], ["ink", "btn2-bg"], ["ink", "btn2-hover"], ["muted", "btn2-hover"], ["ink", "chip-bg"], ["muted", "chip-bg"],
      ["ink", "tip-bg"], ["muted", "tip-bg"], ["bridge", "hover"], ["bridge", "chip-bg"], ["bridge", "btn2-hover"], ["muted", "hover"], ["faint", "hover"]] as const;
    for (const [fg, bg] of pairs) atLeast(t, fg, bg, 4.5);
  });

  it("UI edges reach 3:1: the focus ring and hover edge, the edge of every input, chip and secondary button, and the chosen state against the page", () => {
    for (const bg of ["ground", "panel", "panel-2", "chip-bg", "card-solid", "sel-soft"]) atLeast(t, "ring", bg, 3);
    // a secondary button (white on a white dialog in light) is told apart by its edge alone
    for (const bg of ["ground", "panel", "panel-2", "btn2-bg", "chip-bg", "card-solid"]) atLeast(t, "btn2-edge", bg, 3);
    expect(Math.max(contrast(val(t, "sel-bg"), val(t, "ground")), contrast(val(t, "sel-line"), val(t, "ground"))), "the chosen state is 3:1 against the page").toBeGreaterThanOrEqual(3);
  });

  it("the gradient title is large text, 3:1 or better at every stop over the page and the field", () => {
    for (const stop of ["title-1", "title-2", "title-3"]) for (const bg of ["ground", "panel", "card-solid", ...FIELD]) atLeast(t, stop, bg, 3);
  });

  it("status and lane text is 4.5:1 on its own tint, laid over a panel well or any light of the field", () => {
    for (const [fg, dim] of [["up-text", "up-dim"], ["down", "down-dim"], ["evm", "evm-dim"], ["sol", "sol-dim"]] as const) {
      const tint = rgbaToken(css, SEL[mode], dim);
      for (const bg of ["panel", "panel-2", "panel-3", "card-solid", ...FIELD]) {
        const r = contrast(val(t, fg), over(tint, val(t, bg)));
        expect(r, `--${fg} on --${dim} over --${bg} is ${r.toFixed(2)}:1, needs 4.5:1`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("the light palette is Cream", () => {
  const light = palettes.light;
  it("takes the guide's page, paper, ink, chosen state and purple, and the phone bar paints the page's own colour", () => {
    expect(val(light, "ground")).toBe("#F0EEE9");
    expect(val(light, "panel-2")).toBe("#F7F4EF");
    expect(["ink", "muted", "faint", "line", "line-2", "panel-3", "sel-bg", "sel-ink", "sel-line", "up", "up-text", "down", "warn", "evm", "sol", "title-1"].map((n) => val(light, n))).toEqual(["#200F24", "#554D41", "#6A6253", "#D8D1C3", "#E9E4DB", "#ECE9E5", "#F1E6EF", "#4A0750", "#8E4F91", "#156038", "#135931", "#8E2424", "#8B4007", "#185277", "#7A2B7E", "#3D0A5E"]);
    expect(val(light, "bridge")).toBe("#5E0A60");
    expect(val(light, "btn-2")).toBe("#5E0A60");
    expect(THEME_COLOUR.light).toBe(val(light, "ground"));
  });
  it("is cream, not pink: on the page, the wells and the field lights red never leads green by more than 16 steps", () => {
    const rgb = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    for (const name of ["ground", "panel-2", "panel-3", "hover", "field-1", "field-2", "field-3"]) {
      const [r, g] = rgb(val(light, name)) as [number, number, number];
      // pink is red and blue well above green (the old field was #F8CAEB: 46 apart); cream, paper and the faint frost and lavender lights stay close
      expect(r - g, `--${name}`).toBeLessThanOrEqual(16);
    }
  });
});

describe("both palettes", () => {
  it("the token letter marks carry white letters at 4.5:1", () => {
    for (let i = 0; i < 6; i++) expect(contrast("#FFFFFF", val(shared, `mark-${i}`)), `--mark-${i}`).toBeGreaterThanOrEqual(4.5);
  });

  it("light is a light page with white cards, dark is a dark page", () => {
    expect(contrast(val(palettes.light, "ground"), "#FFFFFF")).toBeLessThan(1.2);
    expect(contrast(val(palettes.dark, "ground"), "#000000")).toBeLessThan(1.5);
    expect(val(palettes.light, "panel")).toBe("#FFFFFF");
  });
});
