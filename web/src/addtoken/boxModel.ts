// What the one box of Add a token says and decides, as plain functions: what is typed, which tokens match, which shelf each token is in, and the line for a wallet that holds too little.
// Nothing here is written for one Rome chain: the chain's name comes from the API's chain list (the caller passes it).
import { isEvmAddress, isSolanaAddress } from "../app/address";
import type { TokenEntry, TokenOrigin } from "../app/api";
import { fmtAmount } from "../app/format";
import { formatUnits } from "../app/units";
import { shelve } from "../newscreens/favorites";
import { approxSol, approxUsdc } from "../setup/model";
import type { Lookup, NotYet } from "./lookup";
import type { RomeListToken } from "./romeModel";

export const LEDE = "Pick a token, or paste its address.";
export const PLACEHOLDER = "Search, or paste a mint or 0x address";
export const NO_MATCH = "No match. Paste a mint or 0x address.";
export const NO_TOKEN = "No token found at that address.";

/** What is typed: nothing, an EVM address (the Rome copy, or the token's own address on its home chain), a Solana mint, or words. */
export type Typed = { kind: "empty" } | { kind: "evm"; address: string } | { kind: "mint"; mint: string } | { kind: "word"; words: string };
export function typedOf(text: string): Typed {
  const t = text.trim();
  if (t === "") return { kind: "empty" };
  if (isEvmAddress(t)) return { kind: "evm", address: t };
  if (isSolanaAddress(t)) return { kind: "mint", mint: t };
  return { kind: "word", words: t };
}

/** A Solana token of the lists: one of the page's token list, or what was saved of one. */
export type MintToken = Pick<TokenEntry, "mint" | "symbol" | "name"> & Partial<Pick<TokenEntry, "logo" | "addedBy">>;
/** A row of the list: a token on a Rome chain with no path into Solana yet, or a Solana token Solgate lists. `key` is the favorites' key. */
export type BoxRow =
  | { kind: "rome"; key: string; token: RomeListToken & { fromSaved?: true } }
  | { kind: "mint"; key: string; token: MintToken };

/** Whether every word is in the token's symbol or name, in any case. */
export function matchesWords(t: { symbol: string; name: string }, words: string): boolean {
  const hay = `${t.symbol} ${t.name}`.toLowerCase();
  return words.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/** The tokens Solgate lists that the words match, at most `max` (the page's own list: no ask of the API). */
export function listedMatches(tokens: readonly TokenEntry[] | null | undefined, words: string, max: number): TokenEntry[] {
  if (words.trim() === "") return [];
  // A legacy row is never listed.
  return (tokens ?? []).filter((t) => t.legacy !== true && matchesWords(t, words)).slice(0, max);
}

export interface Shelves { favorites: BoxRow[]; received: BoxRow[]; recent: BoxRow[]; rest: BoxRow[]; /** Solana tokens Solgate lists that the words match. */ listed: BoxRow[] }

/**
 * The list's shelves, each token in one only: Favorites first, then what was received on the Rome chain, then Recent (under an empty box), then the rest: the tokens on the Rome chain with no path into Solana
 * yet, and (for words typed) the Solana tokens Solgate lists. `rome` and `mints` are what is listed now (a search narrows them); the pools are everything each list offers, for a favorite or a recent that a search leaves out.
 */
export function composeShelves(o: { rome: readonly BoxRow[]; romePool: readonly BoxRow[]; mints: readonly BoxRow[]; mintPool: readonly BoxRow[]; received: readonly BoxRow[]; favorites: ReadonlySet<string>; recents: readonly string[]; searching: boolean }): Shelves {
  const s = shelve<BoxRow>({ items: [...o.rome, ...o.mints], pool: [...o.romePool, ...o.mintPool], keyOf: (r) => r.key, favorites: o.favorites, recents: o.recents, showRecent: !o.searching });
  const starred = new Set(s.favorites.map((r) => r.key));
  const received = o.received.filter((r) => !starred.has(r.key));
  const got = new Set(received.map((r) => r.key));
  const recent = s.recent.filter((r) => !got.has(r.key));
  const rest = s.rest.filter((r) => !got.has(r.key));
  return { favorites: s.favorites, received, recent, rest: rest.filter((r) => r.kind === "rome"), listed: rest.filter((r) => r.kind === "mint") };
}

/** The one line for a paying wallet that holds less than the setup costs: what it holds and what the setup needs. Null while the balance is not known, and when it is enough. */
export function shortLine(o: { coin: "USDC" | "SOL"; have: bigint | null; decimals: number; need: number; where: string | null }): { have: string; need: string } | null {
  if (o.have === null) return null;
  const held = Number(formatUnits(o.have, o.decimals, o.decimals));
  if (held >= o.need) return null;
  const shown = fmtAmount(formatUnits(o.have, o.decimals, o.decimals));
  return { have: `${shown} ${o.coin}${o.where ? ` on ${o.where}` : ""}`, need: `≈ ${o.coin === "USDC" ? approxUsdc(o.need) : approxSol(o.need)} ${o.coin}` };
}

/** What a row of the list picked, or what a paste opens: a token on a Rome chain (its address there), a Solana mint, or a token on its home chain that no Rome chain has. */
export type Picked = { kind: "rome"; networkId: number; address: string; /** A token begun from its origin with no copy on the Rome chain yet: its steps are asked for by the origin. */ origin?: TokenOrigin | undefined } | { kind: "mint"; mint: string } | { kind: "notyet"; chain: number; address: string };
/** What the right column shows the card of. */
export type Target = { kind: "none" } | { kind: "rome"; networkId: number; address: string; origin?: TokenOrigin | undefined } | { kind: "mint"; mint: string } | { kind: "notyet"; item: NotYet };

/**
 * The token whose card is shown: the row picked; else for a pasted address the one token it is (when two chains have one, the rows are listed to choose from); else for a pasted mint, the mint.
 * `lookup` is the read of the pasted address, once it is in.
 */
export function targetOf(picked: Picked | null, typed: Typed, lookup: { kind: "idle" } | { kind: "reading" } | Lookup): Target {
  const notYet = (chain: number): NotYet | undefined => (lookup.kind === "found" ? lookup.notYet.find((n) => n.chain.networkId === chain) : undefined);
  if (picked?.kind === "rome") return picked;
  if (picked?.kind === "mint") return picked;
  if (picked?.kind === "notyet") { const item = notYet(picked.chain); return item ? { kind: "notyet", item } : { kind: "none" }; }
  if (typed.kind === "mint") return { kind: "mint", mint: typed.mint };
  if (typed.kind === "evm" && lookup.kind === "found" && lookup.rome.length + lookup.notYet.length === 1) {
    const hit = lookup.rome[0];
    return hit ? { kind: "rome", networkId: hit.networkId, address: hit.address } : { kind: "notyet", item: lookup.notYet[0]! };
  }
  return { kind: "none" };
}
