// Address checks for a recipient the visitor types or pastes. Plain functions with no wallet library, so the first
// page stays light.
import type { Lane } from "../wallet/controller";

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** An EVM address: 0x and 40 hex digits. Any letter case passes; the checksum is not enforced. */
export function isEvmAddress(text: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(text);
}

/** The EVM zero address: nothing sent there reaches anyone, so it is never a recipient. */
export function isZeroEvmAddress(text: string): boolean {
  return /^0x0{40}$/i.test(text);
}

/** A Solana address: base58 text that decodes to exactly 32 bytes. */
export function isSolanaAddress(text: string): boolean {
  if (text.length < 32 || text.length > 44) return false;
  let n = 0n;
  for (const ch of text) {
    const d = BASE58.indexOf(ch);
    if (d < 0) return false;
    n = n * 58n + BigInt(d);
  }
  let zeros = 0;
  while (zeros < text.length && text[zeros] === "1") zeros++;
  const hexDigits = n === 0n ? 0 : n.toString(16).length;
  return zeros + Math.ceil(hexDigits / 2) === 32;
}

/** The address as the lane writes it, or null when it is not one. Surrounding spaces are ignored. */
export function checkAddress(lane: Lane, text: string): string | null {
  const t = text.trim();
  return (lane === "evm" ? isEvmAddress(t) && !isZeroEvmAddress(t) : isSolanaAddress(t)) ? t : null;
}

/** Whether two addresses of a lane are the same: an 0x address in any letter case, a Solana address as written. */
export function sameAddress(lane: Lane, a: string, b: string): boolean {
  return lane === "evm" ? a.toLowerCase() === b.toLowerCase() : a === b;
}
