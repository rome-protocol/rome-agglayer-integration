// The theme switch: AGGLAYER_THEME says whether the Rome app look (Aurora and Daylight) is shown. It is "on" (everyone), "off", or a list of wallets
// (on only for those wallets, so the look can reach chosen wallets first). A wallet is an EVM address (compared lower-cased) or a Solana public key (compared exactly).
// A missing, unset or invalid setting is off, with a warning in the log; a bad theme value turns only theme off. This gates what the page SHOWS. It is not access control.
// GET /v1/switches serves it as "on", "off" or { wallets: [sha256 hex,...] }, so the page never lists a wallet.
import { createHash } from "node:crypto";
import { isSolanaAddress } from "./api/solana.js";

/** What the setting says: everyone, nobody, or these wallets (each in its canonical form). */
export type ThemeState = "on" | "off" | string[];
/** What /v1/switches answers for theme. */
export type ThemeServed = "on" | "off" | { wallets: string[] };

const EVM = /^0x[0-9a-fA-F]{40}$/;

/** The form a wallet is compared in: an EVM address lower-cased, a Solana public key as it is. Null when it is neither. */
export function canonicalWallet(address: unknown): string | null {
  if (typeof address !== "string") return null;
  if (EVM.test(address)) return address.toLowerCase();
  return isSolanaAddress(address) ? address : null;
}

/** SHA-256 hex of the canonical wallet. The page computes the same with Web Crypto (web/src/app/themeSwitch.ts). */
export function hashWallet(address: string): string {
  return createHash("sha256").update(canonicalWallet(address) ?? address).digest("hex");
}

const OFF = (why: string): { state: ThemeState; warnings: string[] } => ({ state: "off", warnings: [`AGGLAYER_THEME ${why}: theme is off`] });

/**
 * Reads the AGGLAYER_THEME text: "on", "off" (any case), or a list of wallets as a JSON array of strings or as text separated by commas or spaces. It never throws: what it cannot use is
 * off, and `warnings` says why. One bad wallet turns the whole list off, never part of it on. An empty list is off.
 */
export function parseTheme(raw: string | undefined): { state: ThemeState; warnings: string[] } {
  const text = raw?.trim() ?? "";
  if (!text) return OFF("is not set");
  const word = text.toLowerCase();
  if (word === "on" || word === "off") return { state: word, warnings: [] };
  let entries: unknown[];
  if (text.startsWith("[")) {
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { return OFF("is not valid JSON"); }
    if (!Array.isArray(parsed)) return OFF("is not a list");
    entries = parsed;
  } else {
    entries = text.split(/[\s,]+/).filter(Boolean);
  }
  const wallets: string[] = [];
  for (const entry of entries) {
    const wallet = canonicalWallet(entry);
    if (wallet === null) return OFF('must be "on", "off" or a list of wallets (EVM addresses or Solana public keys), and one entry is neither');
    if (!wallets.includes(wallet)) wallets.push(wallet);
  }
  return { state: wallets.length ? wallets : "off", warnings: [] };
}

/** The state the page is served: wallets hashed, so the page does not list them. */
export function serveTheme(state: ThemeState): ThemeServed {
  return typeof state === "string" ? state : { wallets: state.map(hashWallet) };
}
