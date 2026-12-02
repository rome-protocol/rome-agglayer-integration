// The logo placeholder (the circle with the token's symbol) keeps its text in the middle of the circle, whatever the symbol's length, the size of the circle or the box it sits in.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TokenMark } from "./Parts";

const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
const rules = [...css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));

describe("the logo placeholder", () => {
  it("is a circle that centres its text both ways, by the circle itself, for any symbol", () => {
    const own = rules.filter((r) => r.selector === ".sg-av");
    expect(own.length).toBeGreaterThan(0);
    expect(own.map((r) => r.body).join(" ")).toMatch(/display:\s*grid/);
    expect(own.map((r) => r.body).join(" ")).toMatch(/place-items:\s*center/);
  });
  it("is not turned into a column by a rule meant for the text beside it: no rule sets the layout of every span in a box without leaving the mark out", () => {
    const stray = rules.filter((r) => /(^|[\s>])span(?![-.#:\w[])/.test(r.selector.split(",").pop()!.trim().replace(/^.*[\s>]/, "")) && /display\s*:/.test(r.body) && !r.selector.includes(":not(.sg-av)"));
    expect(stray.map((r) => r.selector)).toEqual([]);
  });
  it("shows the first letter of the symbol, drawn by the stylesheet from data-letter so it is never page text", () => {
    const html = (symbol: string) => renderToStaticMarkup(<TokenMark symbol={symbol} />);
    expect(["USD", "LINK", "MATIC", "wETH", "3CRV"].map((s) => /data-letter="(.)"/.exec(html(s))?.[1])).toEqual(["U", "L", "M", "W", "3"]);
    expect(html("LINK").replace(/<[^>]*>/g, "")).toBe("");
    expect(rules.filter((r) => r.selector === ".sg-av[data-letter]::before").map((r) => r.body).join(" ")).toMatch(/font-size:\s*46cqw/);
  });
});
