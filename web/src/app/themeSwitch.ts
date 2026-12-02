// The theme switch on the page (fitted to Solgate): what GET /v1/switches says for theme, and whether it is on for this visitor's wallets.
// No React and no wallet code, so every rule is tested on its own. The setting itself (AGGLAYER_THEME) is read by the backend (backend/src/theme.ts); the page only gets "on",
// "off" or the SHA-256 hashes of the wallets it is on for, never the wallets. This decides what the page shows. It is not access control.

/** What /v1/switches says for theme: on for everyone, or on for the wallets whose SHA-256 hashes are listed. Off is `"off"`. */
export type ThemeServed = "on" | "off" | { wallets: string[] };
export type ThemeStatus = "on" | "off" | "pending";

/** Reads what /v1/switches served for theme. Anything missing or malformed is off, so a bad answer never breaks the page. */
export function readServed(value: unknown): ThemeServed {
  if (value === "on") return "on";
  const wallets = typeof value === "object" && value !== null ? (value as { wallets?: unknown }).wallets : undefined;
  return Array.isArray(wallets) && wallets.every((h) => typeof h === "string") ? { wallets: wallets as string[] } : "off";
}

const EVM = /^0x[0-9a-fA-F]{40}$/;

/** The form a wallet is compared in: an EVM address lower-cased, a Solana public key as it is. (The backend only lists wallets of those two kinds.) */
export const canonicalWallet = (address: string): string => (EVM.test(address) ? address.toLowerCase() : address);

/** SHA-256 hex of the canonical wallet (Web Crypto: the backend's backend/src/theme.ts hashes the same text with node's crypto). */
export async function hashWallet(address: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalWallet(address)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Whether a served state is on, given the hashes of the connected wallets' addresses. */
export const isOn = (state: ThemeServed, hashes: readonly string[]): boolean => state === "on" || (typeof state === "object" && hashes.some((h) => state.wallets.includes(h)));

/**
 * The theme's state for this visitor. "pending" until the switches have answered, and, for a list of wallets, until the wallets and their hashes are known (a wallet that is
 * in the list turns it on at once, whatever the other one does). Pending paints nothing new and takes nothing away. Solgate can have an EVM and a Solana wallet connected, and
 * either one in the list turns the theme on.
 */
export function themeStatus(i: { served: ThemeServed | null; restored: boolean; wallets: readonly (string | null)[]; hashes: Readonly<Record<string, string>> }): ThemeStatus {
  if (i.served === null) return "pending";
  if (i.served === "on" || i.served === "off") return i.served;
  const connected = i.wallets.filter((w): w is string => !!w);
  const known = connected.map((w) => i.hashes[w]).filter((h): h is string => h !== undefined);
  if (isOn(i.served, known)) return "on";
  return !i.restored || known.length < connected.length ? "pending" : "off";
}
