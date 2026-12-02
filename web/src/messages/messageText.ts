// A message's data as the page shows and sends it: plain text is its UTF-8 bytes. Pure: no fetch, no React.

const encoder = new TextEncoder();
const strict = new TextDecoder("utf-8", { fatal: true });

/** The bytes of a text: UTF-8. */
export const toBytes = (text: string): Uint8Array => encoder.encode(text);

/** How many bytes a text is: bytes, not letters ("é" is 2). */
export const byteCount = (text: string): number => toBytes(text).length;

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** The text as the `data` of a message: 0x and the hex of its UTF-8 bytes. */
export const textToData = (text: string): string => `0x${hexOf(toBytes(text))}`;

/** Whole-byte hex after 0x as text, when the bytes are valid UTF-8; null for anything else (not hex, an odd digit, bytes that are not UTF-8). */
export function fromHex(data: string): string | null {
  const d = data.trim();
  if (!/^0x([0-9a-fA-F]{2})*$/.test(d)) return null;
  const bytes = new Uint8Array((d.length - 2) / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(d.slice(2 + i * 2, 4 + i * 2), 16);
  try { return strict.decode(bytes); } catch { return null; }
}

/** The most letters of a message's text a row shows. */
export const PREVIEW_LETTERS = 80;
/** A character that is not printable text: a control character other than a tab and a line break, a C1 control, a zero-width or direction mark (U+200B to U+200F, U+202A to U+202E, U+2066 to U+2069) or the byte order mark. Anyone can send a message to any address, so such a character could reorder or hide the letters around it. */
const hasControl = (text: string): boolean => Array.from(text).some((c) => {
  const n = c.codePointAt(0)!;
  return (n < 0x20 && n !== 0x09 && n !== 0x0a && n !== 0x0d) || (n >= 0x7f && n <= 0x9f) || (n >= 0x200b && n <= 0x200f) || (n >= 0x202a && n <= 0x202e) || (n >= 0x2066 && n <= 0x2069) || n === 0xfeff;
});

/**
 * What a row says of the message: its text in quotes when the bytes are valid UTF-8 and printable (cut at 80 letters), "N bytes" when they are not, and nothing while the data is null
 * (not indexed yet, or left out of a list because it is large) or is not hex.
 */
export function previewOf(data: string | null | undefined): string | null {
  if (typeof data !== "string") return null;
  const text = fromHex(data);
  const count = /^0x([0-9a-fA-F]{2})*$/.test(data.trim()) ? (data.trim().length - 2) / 2 : null;
  if (count === null) return null;
  if (text === null || text === "" || hasControl(text)) return `${count} ${count === 1 ? "byte" : "bytes"}`;
  const letters = Array.from(text.replace(/\s+/g, " "));
  return `"${letters.slice(0, PREVIEW_LETTERS).join("")}${letters.length > PREVIEW_LETTERS ? "…" : ""}"`;
}
