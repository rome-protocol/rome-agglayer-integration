import { keccak256, encodeAbiParameters, type Hex } from "viem";
import { isControlOrFormat } from "./namerules.js";

// What Solgate attests for an origin token (factory v8's `verifyOrigin`): the API decides what to offer and the worker's attester decides what to send by the same rules, so a page never waits for an attestation the attester declines.

const u64Max = 2n ** 64n - 1n;

/**
 * The SPL decimals the app picks for a token it sets up (factory v6): the largest m at most min(decimals, 9) such that the origin's total supply, in whole tokens times 10^m (the supply in SPL base units, rounded up), is at most u64 max / H (a mint's supply is a
 * u64, and H keeps room for growth), and not below min(decimals, the factory's `minOpenSplDecimals`). `totalSupply` is the origin token's, in its own base units. Null when no m fits: the token's supply is too large to set up.
 */
export function pickSplDecimals(decimals: number, totalSupply: bigint, minOpen: number, headroomDivisor: bigint): number | null {
  const limit = u64Max / headroomDivisor;
  const floor = Math.min(decimals, minOpen);
  const den = 10n ** BigInt(decimals);
  for (let m = Math.min(decimals, 9); m >= floor; m--) if ((totalSupply * 10n ** BigInt(m) + den - 1n) / den <= limit) return m;
  return null;
}

/** The origin token's name, symbol and decimals, as read on its own chain. */
export interface OriginValues { name: string; symbol: string; decimals: number }

/** The hash the factory stores and compares a `begin` against: `keccak256(abi.encode(name, symbol, decimals))`. */
export const valuesHash = (v: OriginValues): Hex => keccak256(encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], [v.name, v.symbol, v.decimals]));

/** The factory's `MAX_ORIGIN_DECIMALS`: `verifyOrigin` and `begin` refuse more. */
export const MAX_ORIGIN_DECIMALS = 86;
const NAME_CUT_BYTES = 25;
const SYMBOL_CUT_BYTES = 10;

const isDefaultIgnorable = (c: number): boolean =>
  c === 0xad || c === 0x34f || c === 0x61c || c === 0x115f || c === 0x1160 || c === 0x17b4 || c === 0x17b5 || (c >= 0x180b && c <= 0x180f) || (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) ||
  (c >= 0x2060 && c <= 0x206f) || c === 0x3164 || (c >= 0xfe00 && c <= 0xfe0f) || c === 0xfeff || c === 0xffa0 || (c >= 0xfff0 && c <= 0xfff8) || (c >= 0x1bca0 && c <= 0x1bca3) || (c >= 0x1d173 && c <= 0x1d17a) ||
  (c >= 0xe0000 && c <= 0xe0fff);
const isHiddenBlank = (c: number): boolean => c === 0x2028 || c === 0x2029 || c === 0x2800 || c === 0xfffc || c === 0x1d159;
const isSpace = (c: number | undefined): boolean => c === 0x20 || c === 0xa0 || c === 0x1680 || (c !== undefined && ((c >= 0x2000 && c <= 0x200a) || c === 0x202f || c === 0x205f || c === 0x3000));

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const points = (s: string): number[] => Array.from(s, (ch) => ch.codePointAt(0) as number);

/**
 * The factory's strict-names check (`MplMetadata.checkName` and `checkSymbol` with strict ON, its default): not empty, not a fallback text, valid UTF-8, no control, format, default-ignorable or hidden-blank
 * code point, and no space at the start, at the end, or at the end of the cut to `cut` bytes (on a UTF-8 boundary). Unlike the display parse (namerules.ts) it strips no padding: a zero byte is a control.
 */
function factoryAccepts(raw: Uint8Array, fallback: string, cut: number): boolean {
  if (raw.length === 0) return false;
  let text: string;
  try {
    text = decoder.decode(raw);
  } catch {
    return false;
  }
  if (text === fallback || text === "NOT_VALID_ENCODING") return false;
  const all = points(text);
  if (all.some((c) => isControlOrFormat(c) || isDefaultIgnorable(c) || isHiddenBlank(c))) return false;
  if (isSpace(all[0]) || isSpace(all[all.length - 1])) return false;
  if (raw.length <= cut) return true;
  let end = cut;
  while (end !== 0 && ((raw[end] as number) & 0xc0) === 0x80) end--;
  const kept = points(decoder.decode(raw.subarray(0, end)));
  return !isSpace(kept[kept.length - 1]);
}

/** Why the attester declines an origin, or null when it attests it: what the factory's `verifyOrigin` would refuse (decimals above 86, a name or symbol that fails the strict-names check) or a supply with no room on Solana at any allowed decimals. */
export function declineReason(v: OriginValues, totalSupply: bigint, minOpenSplDecimals: number, headroomDivisor: bigint): "name" | "decimals" | "supply" | null {
  if (!Number.isInteger(v.decimals) || v.decimals < 0 || v.decimals > MAX_ORIGIN_DECIMALS) return "decimals";
  const encode = (s: string): Uint8Array => new TextEncoder().encode(s);
  if (!factoryAccepts(encode(v.name), "NO_NAME", NAME_CUT_BYTES) || !factoryAccepts(encode(v.symbol), "NO_SYMBOL", SYMBOL_CUT_BYTES)) return "name";
  return pickSplDecimals(v.decimals, totalSupply, minOpenSplDecimals, headroomDivisor) === null ? "supply" : null;
}
