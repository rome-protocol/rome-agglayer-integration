/** A token amount in its smallest units, written as a decimal string. */
export function formatUnits(value: bigint, decimals: number, maxFraction = 6): string {
  const base = 10n ** BigInt(decimals);
  const frac = (value % base).toString().padStart(decimals, "0").slice(0, maxFraction).replace(/0+$/, "");
  return `${value / base}${frac ? `.${frac}` : ""}`;
}

/** A decimal string in a token's units, or null when it is not a plain amount that fits the token's decimals. */
export function parseUnits(text: string, decimals: number): bigint | null {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!m || (m[2]?.length ?? 0) > decimals) return null;
  return BigInt(m[1]!) * 10n ** BigInt(decimals) + BigInt((m[2] ?? "").padEnd(decimals, "0") || "0");
}

const EN = new Intl.NumberFormat("en", { useGrouping: true, maximumFractionDigits: 0 });

/**
 * A plain amount written for the eye: the whole part grouped the browser's way for the en locale (12,345,678), the decimals exactly as they are (never rounded). Only for numbers the page shows;
 * the box a person types in and everything sent to the API stay plain digits. Anything that is not a plain amount (words, a dash, a figure with a typed trailing point, one already grouped) is returned as it is.
 */
export function groupDigits(text: string): string {
  const m = /^(\d+)(\.\d+)?$/.exec(text);
  if (!m || /^0\d/.test(m[1]!)) return text;
  return `${EN.format(BigInt(m[1]!))}${m[2] ?? ""}`;
}
