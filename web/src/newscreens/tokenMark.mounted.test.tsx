// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TokenMark } from "./Parts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const mount = async (node: React.ReactNode) => { await act(async () => root.render(node)); };
const mark = () => host.querySelector<HTMLElement>(".sg-av")!;
const img = () => mark().querySelector<HTMLImageElement>("img");
const size = (el: HTMLImageElement, w: number, h: number) => { Object.defineProperty(el, "naturalWidth", { configurable: true, value: w }); Object.defineProperty(el, "naturalHeight", { configurable: true, value: h }); };
const loaded = async (w: number, h: number) => { const el = img()!; size(el, w, h); await act(async () => { el.dispatchEvent(new Event("load")); }); };
const failed = async () => { await act(async () => { img()!.dispatchEvent(new Event("error")); }); };

describe("a token's round mark", () => {
  it("is a letter on a palette colour when the token has no logo: the first letter, kept out of the page text", async () => {
    await mount(<TokenMark symbol="wSOL" />);
    expect(mark().dataset.letter).toBe("W");
    expect(mark().className).toMatch(/\bm[0-5]\b/);
    expect(mark().textContent).toBe("");
    expect(img()).toBeNull();
  });
  it("keeps the letter until the image has loaded, and then shows the image", async () => {
    await mount(<TokenMark symbol="mSOL" logo="/v1/logos/msol" />);
    expect(img()).not.toBeNull();
    expect(mark().dataset.letter).toBe("M");
    expect(img()!.hidden).toBe(true);
    await loaded(128, 128);
    expect(mark().dataset.letter).toBeUndefined();
    expect(img()!.hidden).toBe(false);
  });
  it("fills the circle with a square image, and draws any other shape whole, never cropped", async () => {
    await mount(<TokenMark symbol="mSOL" logo="/v1/logos/msol" />);
    await loaded(128, 128);
    expect(mark().dataset.fit).toBe("fill");
    await mount(<TokenMark symbol="mSOL" logo="/v1/logos/msol2" />);
    await loaded(101, 88);
    expect(mark().dataset.fit).toBe("whole");
  });
  it("brings the letter back when the image fails: never a broken-image box", async () => {
    await mount(<TokenMark symbol="JUP" logo="/v1/logos/jup" />);
    await loaded(64, 64);
    expect(mark().dataset.letter).toBeUndefined();
    await mount(<TokenMark symbol="JUP" logo="/v1/logos/jup-b" />);
    await failed();
    expect(mark().dataset.letter).toBe("J");
    expect(img()).toBeNull();
  });
  it("goes straight to the letter when the logo the API listed does not load: one answer for every screen, no second guess from the page", async () => {
    await mount(<TokenMark symbol="USDT" logo="/v1/logos/usdt" />);
    expect(img()!.getAttribute("src")).toContain("/v1/logos/usdt");
    await failed();
    expect(img()).toBeNull();
    expect(mark().dataset.letter).toBe("U");
  });
  it("never loads an image from another origin", async () => {
    await mount(<TokenMark symbol="XYZ" logo="https://cdn.example/x.png" />);
    expect(img()).toBeNull();
    expect(mark().dataset.letter).toBe("X");
  });
  it("is a circle in the stylesheet, a letter mark is white on the palette colour, and a logo that is not square is contained at 68%", () => {
    const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
    expect(css).toMatch(/\.sg-av \{[^}]*border-radius: 50%/);
    expect(css).toMatch(/\.sg-av\[data-fit="whole"\] img \{[^}]*object-fit: contain;[^}]*width: 68%/);
    expect(css).toMatch(/\.sg-av\[data-fit="fill"\] img \{[^}]*object-fit: cover/);
    for (let i = 0; i < 6; i++) expect(css).toContain(`.sg-av.m${i} { background: var(--mark-${i}); }`);
    expect(css).toMatch(/\.sg-av\[data-letter\]::before \{[^}]*content: attr\(data-letter\)/);
  });
});
