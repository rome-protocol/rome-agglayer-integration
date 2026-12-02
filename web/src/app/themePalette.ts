// Helpers for the palette test (themePalette.test.ts): they read the colour tokens and the selectors out of theme.css and do the contrast maths.
// Nothing here runs in the page.

const toRgb = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lin = (v: number): number => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const lum = (h: string): number => { const [r, g, b] = toRgb(h) as [number, number, number]; return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); };

/** WCAG contrast ratio of two #RRGGBB colours. */
export function contrast(a: string, b: string): number {
  const x = lum(a);
  const y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** A translucent value "rgba(r,g,b,a)" laid over a solid #RRGGBB, as the solid colour it composites to. */
export function over(rgba: string, bg: string): string {
  const m = /rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)/.exec(rgba);
  if (!m) throw new Error(`not an rgba colour: ${rgba}`);
  const a = Number(m[4]);
  const under = toRgb(bg);
  return "#" + [1, 2, 3].map((i, k) => Math.round(Number(m[i]) * a + (under[k] as number) * (1 - a)).toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** The body of the rule with this exact selector. */
function bodyOf(css: string, selector: string): string {
  const at = css.indexOf(selector + " {");
  if (at < 0) throw new Error(`no rule for ${selector}`);
  return css.slice(css.indexOf("{", at) + 1, css.indexOf("\n}", at));
}

/** The rgba value of "--name" in the rule with this exact selector (the dim and line tokens are translucent, so paletteTokens skips them). */
export function rgbaToken(css: string, selector: string, name: string): string {
  const m = new RegExp(`--${name}:\\s*(rgba\\([^)]*\\))`).exec(bodyOf(css, selector));
  if (!m) throw new Error(`no --${name} in ${selector}`);
  return m[1] as string;
}

/** Every "--name: #RRGGBB" in the rule with this exact selector, as { name: "#RRGGBB" } (rgba and gradient values are not colours to test). */
export function paletteTokens(css: string, selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of bodyOf(css, selector).matchAll(/--([\w-]+):\s*(#[0-9A-Fa-f]{6})\s*[;\s]/g)) out[m[1] as string] = (m[2] as string).toUpperCase();
  return out;
}

/** The selector of every style rule in the file, however deeply it sits in @media or @supports (comments stripped, lists split on commas). */
export function ruleSelectors(css: string): string[] {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: string[] = [];
  const walk = (text: string): void => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf("{", i);
      if (open < 0) break;
      const head = text.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < text.length && depth) { if (text[j] === "{") depth++; else if (text[j] === "}") depth--; j++; }
      const body = text.slice(open + 1, j - 1);
      if (head.startsWith("@")) { if (/^@(media|supports)/.test(head)) walk(body); }
      else if (!/^(from|to|\d+%)/.test(head)) out.push(...head.split(/,(?![^(]*\))/).map((s) => s.trim()).filter(Boolean));
      i = j;
    }
  };
  walk(src);
  return out;
}
