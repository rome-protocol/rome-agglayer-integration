const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Whether the text is a base58 string that decodes to exactly 32 bytes (a Solana public key, so a mint address). */
export function isSolanaAddress(text: string): boolean {
  if (text.length < 32 || text.length > 44) return false;
  let value = 0n;
  for (const ch of text) {
    const digit = ALPHABET.indexOf(ch);
    if (digit < 0) return false;
    value = value * 58n + BigInt(digit);
  }
  const leadingZeros = text.length - text.replace(/^1+/, "").length;
  const bytes = leadingZeros + (value === 0n ? 0 : Math.ceil(value.toString(16).length / 2));
  return bytes === 32;
}

/** Circle's USDC on Solana (mainnet and devnet): out of scope, Circle's CCTP covers it. */
export const USDC_MINTS: ReadonlySet<string> = new Set(["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"]);
