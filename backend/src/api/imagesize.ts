/** The longest side, in pixels, of a logo a person or a token's own metadata gives us. */
export const LOGO_MAX_SIDE = 2048;
/** The most frames of an animated logo (a GIF, an APNG or an animated WebP). */
export const LOGO_MAX_FRAMES = 300;

export interface ImageSize { width: number; height: number; frames: number }

const u16be = (b: Uint8Array, i: number): number => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
const u16le = (b: Uint8Array, i: number): number => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, i: number): number => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8) | ((b[i + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, i: number): number => (((b[i] ?? 0) * 2 ** 24) + (((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0)));
const u32le = (b: Uint8Array, i: number): number => ((b[i] ?? 0) | ((b[i + 1] ?? 0) << 8) | ((b[i + 2] ?? 0) << 16)) + (b[i + 3] ?? 0) * 2 ** 24;
const tag = (b: Uint8Array, i: number): string => String.fromCharCode(b[i] ?? 0, b[i + 1] ?? 0, b[i + 2] ?? 0, b[i + 3] ?? 0);

function png(b: Uint8Array): ImageSize | null {
  // The signature, then the IHDR chunk first: length (4), "IHDR", width (4), height (4).
  if (b.length < 24 || tag(b, 12) !== "IHDR") return null;
  // An animated PNG says its frame count in an acTL chunk before the first IDAT.
  let frames = 1;
  for (let i = 33; i + 12 <= b.length;) {
    const kind = tag(b, i + 4);
    if (kind === "IDAT" || kind === "IEND") break;
    if (kind === "acTL") { frames = Math.max(u32be(b, i + 8), 1); break; }
    i += 12 + u32be(b, i);
  }
  return { width: u32be(b, 16), height: u32be(b, 20), frames };
}

function jpeg(b: Uint8Array): ImageSize | null {
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1] ?? 0;
    if (marker === 0xff) { i++; continue; }
    // Markers with no length, then the start of scan: no frame header came first.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = u16be(b, i + 2);
    // Start of frame: every SOFn except DHT, JPG and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (i + 9 > b.length) return null;
      return { height: u16be(b, i + 5), width: u16be(b, i + 7), frames: 1 };
    }
    if (length < 2) return null;
    i += 2 + length;
  }
  return null;
}

function gif(b: Uint8Array): ImageSize | null {
  if (b.length < 13) return null;
  let width = u16le(b, 6);
  let height = u16le(b, 8);
  let i = 13;
  if ((b[10] ?? 0) & 0x80) i += 3 * 2 ** (((b[10] ?? 0) & 7) + 1);
  const skipSubBlocks = (): void => {
    while (i < b.length) {
      const n = b[i++] ?? 0;
      if (n === 0) return;
      i += n;
    }
  };
  let frames = 0;
  while (i < b.length) {
    const block = b[i++];
    if (block === 0x3b) break;
    if (block === 0x21) { i++; skipSubBlocks(); continue; }
    if (block === 0x2c) {
      frames++;
      // A frame can be larger than the logical screen, and a decoder grows to fit it: the size is the largest reach of any frame.
      width = Math.max(width, u16le(b, i) + u16le(b, i + 4));
      height = Math.max(height, u16le(b, i + 2) + u16le(b, i + 6));
      // Past the cap there is no need to count on.
      if (frames > LOGO_MAX_FRAMES) break;
      const flags = b[i + 8] ?? 0;
      i += 9;
      if (flags & 0x80) i += 3 * 2 ** ((flags & 7) + 1);
      i++;
      skipSubBlocks();
      continue;
    }
    return null;
  }
  return { width, height, frames };
}

function webp(b: Uint8Array): ImageSize | null {
  let i = 12;
  let size: { width: number; height: number } | null = null;
  let frames = 0;
  while (i + 8 <= b.length) {
    const kind = tag(b, i);
    const length = u32le(b, i + 4);
    const data = i + 8;
    if (kind === "VP8X") size = { width: u24le(b, data + 4) + 1, height: u24le(b, data + 7) + 1 };
    else if (kind === "VP8L" && !size) {
      const bits = (b[data + 1] ?? 0) | ((b[data + 2] ?? 0) << 8) | ((b[data + 3] ?? 0) << 16) | ((b[data + 4] ?? 0) << 24);
      size = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    } else if (kind === "VP8 " && !size) size = { width: u16le(b, data + 6) & 0x3fff, height: u16le(b, data + 8) & 0x3fff };
    else if (kind === "ANMF") {
      frames++;
      if (frames > LOGO_MAX_FRAMES) break;
    }
    i = data + length + (length & 1);
  }
  return size && { ...size, frames: Math.max(frames, 1) };
}

/** The pixel size and the frame count read from an image's own headers, or null when the headers cannot be read (the bytes are cut or not what they say). SVG has no pixels and is not read here. */
export function imageSize(bytes: Uint8Array, type: string): ImageSize | null {
  try {
    if (type === "image/png") return png(bytes);
    if (type === "image/jpeg") return jpeg(bytes);
    if (type === "image/gif") return gif(bytes);
    if (type === "image/webp") return webp(bytes);
  } catch {
    return null;
  }
  return null;
}

/** Why a logo is refused for its size, in a plain line, or null when it is within the caps. A header that cannot be read is refused: a good image has one. */
export function imageRefusal(bytes: Uint8Array, type: string): string | null {
  const size = imageSize(bytes, type);
  if (!size || size.width < 1 || size.height < 1) return "The image could not be read.";
  if (size.width > LOGO_MAX_SIDE || size.height > LOGO_MAX_SIDE) return `The image is larger than ${LOGO_MAX_SIDE} px on a side.`;
  if (size.frames > LOGO_MAX_FRAMES) return `The image has more than ${LOGO_MAX_FRAMES} frames.`;
  return null;
}
