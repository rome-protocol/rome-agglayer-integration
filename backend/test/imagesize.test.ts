import { describe, expect, it } from "vitest";
import { LOGO_MAX_FRAMES, LOGO_MAX_SIDE, imageRefusal, imageSize } from "../src/api/imagesize.js";
import { sniffImage } from "../src/api/logos.js";
import { GIF, JPEG, PNG, WEBP } from "./token-details-helpers.js";

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const le16 = (n: number) => [n & 255, (n >> 8) & 255];
const le24 = (n: number) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];

const png = (w: number, h: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...be32(w), ...be32(h), 8, 6, 0, 0, 0, 0, 0, 0, 0]);
/** An APP0 segment, a DHT-like segment (marker C4, which is not a frame), then SOF2 (progressive). */
const jpeg = (w: number, h: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc4, 0, 3, 0, 0xff, 0xc2, 0, 11, 8, (h >> 8) & 255, h & 255, (w >> 8) & 255, w & 255, 1, 1, 0x11, 0, 0xff, 0xd9]);
const gif = (w: number, h: number, frames: number) => {
  const frame = [0x21, 0xf9, 4, 0, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, ...le16(w), ...le16(h), 0, 2, 1, 0x44, 0];
  return new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, ...le16(w), ...le16(h), 0, 0, 0, ...Array.from({ length: frames }, () => frame).flat(), 0x3b]);
};
/** A GIF with a small logical screen and one frame of its own size and place. */
const gifFrame = (screenW: number, screenH: number, left: number, top: number, w: number, h: number) =>
  new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, ...le16(screenW), ...le16(screenH), 0, 0, 0, 0x2c, ...le16(left), ...le16(top), ...le16(w), ...le16(h), 0, 2, 1, 0x44, 0, 0x3b]);
/** A PNG with an acTL chunk (an animated PNG) between IHDR and IDAT. */
const apng = (w: number, h: number, frames: number) => {
  const base = png(w, h);
  return new Uint8Array([...base, 0, 0, 0, 8, 0x61, 0x63, 0x54, 0x4c, ...be32(frames), 0, 0, 0, 0, 0, 0, 0, 0]);
};
const chunk = (kind: string, data: number[]) => [...[...kind].map((c) => c.charCodeAt(0)), data.length & 255, (data.length >> 8) & 255, 0, 0, ...data, ...(data.length & 1 ? [0] : [])];
const riff = (...chunks: number[][]) => new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, ...chunks.flat()]);
const webpX = (w: number, h: number) => chunk("VP8X", [0, 0, 0, 0, ...le24(w - 1), ...le24(h - 1)]);
const webpL = (w: number, h: number) => {
  const bits = (w - 1) | ((h - 1) << 14);
  return chunk("VP8L", [0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >>> 24) & 255]);
};
const webpLossy = (w: number, h: number) => chunk("VP8 ", [0, 0, 0, 0x9d, 0x01, 0x2a, ...le16(w), ...le16(h)]);
const anmf = () => chunk("ANMF", [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);

describe("imageSize reads the headers", () => {
  it("PNG, JPEG (a non-frame segment first, progressive too), GIF, and the three WebP forms", () => {
    expect(imageSize(png(300, 200), "image/png")).toEqual({ width: 300, height: 200, frames: 1 });
    expect(imageSize(jpeg(640, 480), "image/jpeg")).toEqual({ width: 640, height: 480, frames: 1 });
    expect(imageSize(gif(64, 32, 3), "image/gif")).toEqual({ width: 64, height: 32, frames: 3 });
    expect(imageSize(riff(webpX(500, 400)), "image/webp")).toEqual({ width: 500, height: 400, frames: 1 });
    expect(imageSize(riff(webpL(120, 80)), "image/webp")).toEqual({ width: 120, height: 80, frames: 1 });
    expect(imageSize(riff(webpLossy(90, 70)), "image/webp")).toEqual({ width: 90, height: 70, frames: 1 });
    expect(imageSize(riff(webpX(10, 10), anmf(), anmf()), "image/webp")).toEqual({ width: 10, height: 10, frames: 2 });
  });

  it("is null for headers that are cut or not what they say", () => {
    expect(imageSize(PNG.subarray(0, 14), "image/png")).toBeNull();
    expect(imageSize(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]), "image/jpeg")).toBeNull();
    expect(imageSize(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1]), "image/gif")).toBeNull();
    expect(imageSize(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2]), "image/webp")).toBeNull();
    expect(imageSize(png(1, 1), "image/svg+xml")).toBeNull();
  });
});

describe("imageRefusal", () => {
  it("takes an image up to the cap on each side, whatever the type", () => {
    for (const [bytes, type] of [[png(LOGO_MAX_SIDE, LOGO_MAX_SIDE), "image/png"], [jpeg(LOGO_MAX_SIDE, 10), "image/jpeg"], [gif(LOGO_MAX_SIDE, 5, 2), "image/gif"], [riff(webpX(LOGO_MAX_SIDE, 7)), "image/webp"]] as const) {
      expect(imageRefusal(bytes, type)).toBeNull();
    }
  });

  it("refuses one past the cap on either side, in a plain line", () => {
    for (const [bytes, type] of [[png(LOGO_MAX_SIDE + 1, 10), "image/png"], [png(10, 40_000), "image/png"], [jpeg(10, LOGO_MAX_SIDE + 1), "image/jpeg"], [gif(LOGO_MAX_SIDE + 1, 5, 1), "image/gif"], [riff(webpX(16_384, 16_384)), "image/webp"], [riff(webpL(3000, 20)), "image/webp"], [riff(webpLossy(20, 3000)), "image/webp"]] as const) {
      expect(imageRefusal(bytes, type)).toBe(`The image is larger than ${LOGO_MAX_SIDE} px on a side.`);
    }
  });

  it("refuses an animation of more than the cap's frames, and takes one at the cap", () => {
    expect(imageRefusal(gif(8, 8, LOGO_MAX_FRAMES), "image/gif")).toBeNull();
    expect(imageRefusal(gif(8, 8, LOGO_MAX_FRAMES + 1), "image/gif")).toBe(`The image has more than ${LOGO_MAX_FRAMES} frames.`);
    expect(imageRefusal(riff(webpX(8, 8), ...Array.from({ length: LOGO_MAX_FRAMES + 1 }, anmf)), "image/webp")).toBe(`The image has more than ${LOGO_MAX_FRAMES} frames.`);
  });

  it("reads a GIF's frames as well as its screen: a small screen with a huge frame is refused", () => {
    expect(imageRefusal(gifFrame(8, 8, 0, 0, 30_000, 30_000), "image/gif")).toBe(`The image is larger than ${LOGO_MAX_SIDE} px on a side.`);
    expect(imageRefusal(gifFrame(8, 8, 2000, 0, 100, 8), "image/gif")).toBe(`The image is larger than ${LOGO_MAX_SIDE} px on a side.`);
    expect(imageSize(gifFrame(8, 8, 0, 0, 64, 32), "image/gif")).toEqual({ width: 64, height: 32, frames: 1 });
    expect(imageRefusal(gifFrame(64, 64, 0, 0, 32, 32), "image/gif")).toBeNull();
  });

  it("counts an animated PNG's frames like a GIF's", () => {
    expect(imageSize(apng(8, 8, 3), "image/png")).toEqual({ width: 8, height: 8, frames: 3 });
    expect(imageRefusal(apng(8, 8, LOGO_MAX_FRAMES), "image/png")).toBeNull();
    expect(imageRefusal(apng(8, 8, LOGO_MAX_FRAMES + 1), "image/png")).toBe(`The image has more than ${LOGO_MAX_FRAMES} frames.`);
    expect(imageSize(png(8, 8), "image/png")?.frames).toBe(1);
  });

  it("refuses a header that cannot be read, and a zero side", () => {
    expect(imageRefusal(PNG.subarray(0, 14), "image/png")).toBe("The image could not be read.");
    expect(imageRefusal(png(0, 8), "image/png")).toBe("The image could not be read.");
  });

  it("the small fixtures the other logo tests use are within the caps and keep their type", () => {
    for (const bytes of [PNG, JPEG, GIF, WEBP]) expect(imageRefusal(bytes, sniffImage(bytes)!)).toBeNull();
  });
});
