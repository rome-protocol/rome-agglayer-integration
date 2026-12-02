// The browser-tab icon: the mark fills its box (the same mark in a wide canvas shows tiny in a tab).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("the browser-tab icon", () => {
  const svg = readFileSync(new URL("./icon.svg", import.meta.url), "utf8");
  it("crops to the mark: the viewBox is Rome DEX's own, not the wide canvas the mark was drawn on", () => {
    expect(/viewBox="([^"]+)"/.exec(svg)![1]).toBe("1052 136 2040 1184");
  });
  it("turns light on a dark tab: the mark's purple would vanish there", () => {
    expect(svg).toMatch(/@media \(prefers-color-scheme: dark\)[^}]*path \{ fill: #F3BFFF;/);
    expect(svg).toContain('fill="#5E0A60"');
  });
  it("has an Apple touch icon: a 180 x 180 PNG on the app's cream, made from the same mark", () => {
    const png = readFileSync(new URL("./apple-icon.png", import.meta.url));
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([180, 180]);
  });
});
