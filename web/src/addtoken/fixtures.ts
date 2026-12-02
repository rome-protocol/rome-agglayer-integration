import { PublicKey } from "@solana/web3.js";
import type { TokenEntry } from "../app/api";
import type { MintFacts } from "./api";

// Test-only: made-up 32-byte addresses, not any real token.
const address = (byte: number): string => new PublicKey(new Uint8Array(32).fill(byte)).toBase58();
export const MINT = address(1);
export const OTHER = address(2);
export const AUTH = address(3);

export const rome: TokenEntry = { address: "0xaa", mint: MINT, symbol: "wSOL", name: "Wrapped SOL", decimals: 9, addedBy: "rome" };
export const user: TokenEntry = { address: "0xbb", mint: OTHER, symbol: "USDT", name: "Tether", decimals: 6, addedBy: "user" };

/** A mint's facts as the API answers them; `over` changes what a test is about. */
export const facts = (over: Partial<MintFacts> = {}): MintFacts => ({
  mint: OTHER, status: "can_add", reason: null, addedBy: null, token: null, add: { call: "with_metadata" }, tokenProgram: "token", decimals: 6, supply: "1234567890000",
  mintAuthority: AUTH, freezeAuthority: null, extensions: null, name: "Tether", symbol: "USDT", ...over,
});
