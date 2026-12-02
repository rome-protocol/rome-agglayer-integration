// How a name or symbol read from Solana is shown. The wrapper factory's `preview` decides what can be added; this is only the display parse, and it follows the wrapper factory's rules: a string is
// decoded fatally (bad UTF-8 shows nothing and is never replaced by U+FFFD), Metaplex's trailing zero padding is stripped, and a string holding a control or format character (Unicode categories Cc and Cf) shows nothing,
// so the add screen never renders a bidi override. Solgate keeps no copy of the wrapper factory's checks beyond this table, which is the wrapper factory's own (Unicode 16.0.0, general categories Cc and Cf; the same 23 ranges as the vector file
// contracts/test/fixtures/asset-naming/vectors.json, which backend/test/namerules.test.ts compares it with).

/** The first and last code point of each range of the table. */
export const CONTROL_FORMAT_RANGES: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f], [0x007f, 0x009f], [0x00ad, 0x00ad], [0x0600, 0x0605], [0x061c, 0x061c], [0x06dd, 0x06dd], [0x070f, 0x070f], [0x0890, 0x0891], [0x08e2, 0x08e2], [0x180e, 0x180e], [0x200b, 0x200f],
  [0x202a, 0x202e], [0x2060, 0x2064], [0x2066, 0x206f], [0xfeff, 0xfeff], [0xfff9, 0xfffb], [0x110bd, 0x110bd], [0x110cd, 0x110cd], [0x13430, 0x1343f], [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a],
  [0xe0001, 0xe0001], [0xe0020, 0xe007f],
];

export const isControlOrFormat = (cp: number): boolean => CONTROL_FORMAT_RANGES.some(([a, b]) => cp >= a && cp <= b);
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * The text of a string as the mint stores it, or null when it cannot be shown: empty (or all padding), not valid UTF-8, or holding a character of the table. Trailing zero padding is stripped first; a zero byte inside is a
 * control character like any other of the table.
 */
export function shownText(raw: Uint8Array): string | null {
  let end = raw.length;
  while (end > 0 && raw[end - 1] === 0) end--;
  if (end === 0) return null;
  let text: string;
  try {
    text = decoder.decode(raw.subarray(0, end));
  } catch {
    return null;
  }
  for (const ch of text) if (isControlOrFormat(ch.codePointAt(0) as number)) return null;
  return text;
}
