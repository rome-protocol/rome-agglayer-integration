// The letter mark a token gets when it has no logo (or the logo has not loaded), and how a loaded logo is drawn in the round mark.
// Pure, so every rule is tested on its own.

/** How many palette colours there are (theme.css --mark-0 to --mark-5, the classes.m0 to.m5). */
export const MARK_COLORS = 6;

/** The letter drawn for a symbol: its first letter or digit, upper case; "?" when it has none. */
export function markLetter(symbol: string | null | undefined): string {
  const m = /[\p{L}\p{N}]/u.exec(String(symbol ?? "").trim());
  return m ? m[0].toUpperCase() : "?";
}

/** Which palette colour a symbol gets: a stable hash of the whole symbol, so "tRDA" and "tRDB" are not tied to the same first letter. */
export function markColor(symbol: string | null | undefined): number {
  let h = 2166136261;
  for (const ch of String(symbol ?? "").trim().toLowerCase()) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h % MARK_COLORS;
}

/** A square image (width and height within 5% of each other) is a token icon and fills the circle; any other shape, such as the 101x88 Solana mark, is drawn whole, contained and centred, so no part is cut. */
export const SQUARE_TOLERANCE = 0.05;
export function markFit(width: number, height: number): "fill" | "whole" {
  const w = Number(width), h = Number(height);
  // An image that reports no size (some SVGs) has no shape to judge and is treated as a square icon.
  if (!(w > 0) || !(h > 0)) return "fill";
  return Math.abs(w - h) / Math.max(w, h) <= SQUARE_TOLERANCE ? "fill" : "whole";
}
