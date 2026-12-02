import { isAssetRef } from "./registry.js";
import { isSolanaAddress } from "./solana.js";
import type { TokenEntry } from "./tokens.js";

// The verified list. It lives in the app's internal registry record, apps/agglayer/<chain>.json, as the field
// `verifiedTokens`: a list of entries, one per curated token. Until a record has the field, the list is empty and no token is verified.
//
// { "mint": "<Solana mint>", "assetRef": "<assets/<ref>.json>" } a token born on Solana, named by its mint
// { "originNetwork": 0, "originToken": "0x<address>", "assetRef": "<ref>" } a token born on an EVM chain, named by its home chain and address there
//
// `assetRef` is optional: the registry asset (assets/<ref>.json) whose logo the token shows. An entry names a token by its address or mint, never by its name.

export interface VerifiedEntry {
  mint?: string;
  originNetwork?: number;
  /** Lowercase. */
  originToken?: string;
  assetRef?: string;
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** The entries of a record's `verifiedTokens`: an empty list when the field is missing or not a list, and each malformed entry skipped (an entry names exactly one of a mint or a home chain and address). */
export function parseVerifiedList(field: unknown): VerifiedEntry[] {
  if (!Array.isArray(field)) return [];
  const out: VerifiedEntry[] = [];
  for (const raw of field as unknown[]) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const e = raw as Record<string, unknown>;
    const byMint = typeof e["mint"] === "string" && isSolanaAddress(e["mint"]);
    const byOrigin = typeof e["originNetwork"] === "number" && Number.isInteger(e["originNetwork"]) && e["originNetwork"] >= 0 && typeof e["originToken"] === "string" && EVM_ADDRESS.test(e["originToken"]);
    if (byMint === byOrigin) continue;
    const assetRef = typeof e["assetRef"] === "string" && isAssetRef(e["assetRef"]) ? { assetRef: e["assetRef"] } : {};
    out.push(byMint ? { mint: e["mint"] as string, ...assetRef } : { originNetwork: e["originNetwork"] as number, originToken: (e["originToken"] as string).toLowerCase(), ...assetRef });
  }
  return out;
}

/** The entry that names this token: by its mint, or by where it was born. Never by its name or symbol. */
export function verifiedEntryOf(t: Pick<TokenEntry, "mint" | "originNetwork" | "originToken">, list: VerifiedEntry[]): VerifiedEntry | undefined {
  return list.find((e) => (e.mint !== undefined && e.mint === t.mint) || (e.originNetwork !== undefined && e.originNetwork === t.originNetwork && e.originToken === t.originToken?.toLowerCase()));
}

export type Provenance = "Added by a user" | "Set up by a user";

/**
 * How an unverified token came, as the words the page shows: a mint added through the page, or a token whose setup a requester began (the caller of its Begun event was not the factory's owner when it began). A token on Rome's own list (the registry), one Rome's owner set up (ownerBegin) and one with no known setup say nothing; so does a token when the owner could not be read:
 * a setup Rome made is never called a user's. A verified token says nothing either: the caller of this leaves it out.
 */
export function provenanceOf(t: Pick<TokenEntry, "addedBy" | "adapter">, setup?: { caller: string; owner: string | null }): Provenance | undefined {
  if (t.addedBy === "user") return "Added by a user";
  return t.adapter && setup?.owner && setup.caller.toLowerCase() !== setup.owner.toLowerCase() ? "Set up by a user" : undefined;
}
