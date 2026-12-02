import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The one font that ships is IBM Plex Mono (SIL OFL 1.1, its licence text next to the files), as IBM's own complete woff2 release files, unmodified. The sans and the serif are the system's.
const DIR = join(import.meta.dirname, "fonts");
const layout = readFileSync(join(import.meta.dirname, "layout.tsx"), "utf8");

describe("the font files", () => {
  it("are all woff2, besides the licence text: no OTF or TTF is left to ship", () => {
    expect(readdirSync(DIR).filter((f) => !f.endsWith(".woff2") && f !== "IBMPlexMono-OFL.txt")).toEqual([]);
  });
  it("are the two faces the page loads, each named by the layout, with the licence text and nothing else", () => {
    const named = [...layout.matchAll(/path: "\.\/fonts\/([^"]+)"/g)].map((m) => m[1]);
    expect(named.sort()).toEqual(["IBMPlexMono-Medium.woff2", "IBMPlexMono-Regular.woff2"]);
    for (const f of named) expect(existsSync(join(DIR, f as string)), f).toBe(true);
    expect(readdirSync(DIR).sort()).toEqual(["IBMPlexMono-Medium.woff2", "IBMPlexMono-OFL.txt", "IBMPlexMono-Regular.woff2"]);
  });
  it("keep the mono weights, 400 and 500, and the sans and the serif are the system's", () => {
    const family = (v: string): string => layout.slice(layout.indexOf(`variable: "${v}"`) - 700, layout.indexOf(`variable: "${v}"`));
    const weights = (v: string): string[] => [...family(v).slice(family(v).lastIndexOf("localFont")).matchAll(/weight: "(\d+)"/g)].map((m) => m[1] as string);
    expect(layout).not.toMatch(/--font-sans|--font-serif/);
    expect(readFileSync(join(import.meta.dirname, "globals.css"), "utf8")).toMatch(/--font-sans: system-ui; --font-serif: Georgia;/);
    expect(weights("--font-mono")).toEqual(["400", "500"]);
  });
  it("are IBM's own release files, unmodified: the complete woff2 of @ibm/plex-mono 2.5.0, by sha256", () => {
    const sha = (f: string): string => createHash("sha256").update(readFileSync(join(DIR, f))).digest("hex");
    expect(sha("IBMPlexMono-Regular.woff2")).toBe("ba204497f16b6d334cee9d1e963a831b73e3a56e1d6300a8489d18df7214b350");
    expect(sha("IBMPlexMono-Medium.woff2")).toBe("33faf307fa6031fb4062276d7320a6d632de890cbb347576fd80cfa01077bc25");
  });
  it("load one family, the mono: the old screens' second serif and mono families are gone", () => {
    expect(layout).not.toMatch(/serifSg|monoSg|font-serif-sg|font-mono-sg/);
    expect([...layout.matchAll(/localFont\(/g)]).toHaveLength(1);
  });
  it("take the system monospace as the mono's fallback, which is as wide as Plex Mono, so the swap moves nothing", () => {
    const mono = layout.slice(layout.indexOf('variable: "--font-mono"'));
    expect(mono.slice(0, mono.indexOf("});"))).toMatch(/adjustFontFallback: false/);
    expect(layout.slice(0, layout.indexOf('variable: "--font-mono"'))).not.toMatch(/adjustFontFallback/);
    expect(readFileSync(join(import.meta.dirname, "globals.css"), "utf8")).toMatch(/--mono: var\(--font-mono\), ui-monospace, "SF Mono", Menlo, Consolas, monospace;/);
  });
});
