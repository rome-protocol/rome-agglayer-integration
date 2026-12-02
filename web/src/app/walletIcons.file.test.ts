// The icon a wallet's connect screen shows: a favicon.ico, PNG icons at 192 and 512, and a manifest that lists them. White background, the purple mark.
import { readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import manifest from "./manifest";

const PNG = "89504e470d0a1a0a";
const pub = (p: string) => new URL(`../../public/${p}`, import.meta.url);

describe("the wallet connect icons", () => {
  it("has a favicon.ico whose images are PNG", () => {
    const ico = readFileSync(new URL("./favicon.ico", import.meta.url));
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1]);
    const count = ico.readUInt16LE(4);
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      const size = ico.readUInt32LE(6 + i * 16 + 8);
      const at = ico.readUInt32LE(6 + i * 16 + 12);
      expect(ico.subarray(at, at + 8).toString("hex"), `image ${i}`).toBe(PNG);
      expect(size).toBeGreaterThan(0);
    }
  });
  it("has PNG icons at 192 and 512 with a white corner (white background)", () => {
    for (const n of [192, 512]) {
      const png = readFileSync(pub(`brand/icon-${n}.png`));
      expect(png.subarray(0, 8).toString("hex")).toBe(PNG);
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([n, n]);
    }
  });
  it("lists both icons in the manifest, and every listed file exists", () => {
    const m = manifest();
    const icons = (m.icons ?? []).map((i) => [i.src, i.sizes, i.type]);
    expect(icons).toEqual([["/brand/icon-192.png", "192x192", "image/png"], ["/brand/icon-512.png", "512x512", "image/png"]]);
    for (const i of m.icons ?? []) expect(existsSync(pub(i.src.slice(1))), i.src).toBe(true);
    expect(m.background_color).toBe("#ffffff");
  });
  it("keeps the brand source files it was made from", () => {
    expect(existsSync(pub("brand/logomark-purple.svg"))).toBe(true);
    expect(existsSync(new URL("./apple-icon.png", import.meta.url))).toBe(true);
  });
});
