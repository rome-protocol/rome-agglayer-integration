// Favorites and recent tokens, kept in this browser only (localStorage): one versioned key for the favorites and one for each list's recents. Every read and write is guarded, so a browser
// that blocks or clears its storage shows no favorites and no recents and no error.
import type { TokenEntry } from "../app/api";
// A token is told by its chain and its address, never its symbol: "solana:<mint>" for a Solana token, "<network id>:<address>" for a token on a Rome chain.

/** Where a token is: Solana, or a Rome chain by its AggLayer network id. */
export type Where = "solana" | number;

/** A token a person starred or picked. `symbol` and `name` are what it was called when it was saved, for a list that has no token list of its own to read them from (the Solana tab). */
export interface Saved { where: Where; address: string; symbol?: string; name?: string }

/** The lists that keep recents, each its own: the bridge's picker, the Rome tab of Add a token and its Solana tab. */
export type RecentKind = "bridge" | "rome" | "solana";

export const FAVORITES_KEY = "agglayer.favorites.v1";
export const recentsKey = (kind: RecentKind): string => `agglayer.recents.${kind}.v1`;
/** How many recent tokens a list keeps (for each Rome chain on the Rome tab). */
export const RECENT_MAX = 5;
const FAVORITES_MAX = 100;
const LABEL_MAX = 40;

const clean = (t: Saved): Saved => ({ where: t.where, address: t.address, ...(label(t.symbol) && { symbol: label(t.symbol)! }), ...(label(t.name) && { name: label(t.name)! }) });

/** A token's key: its chain, then its address (an EVM address in lower case, a Solana mint as it is). */
export const keyOf = (where: Where, address: string): string => `${where}:${where === "solana" ? address : address.toLowerCase()}`;
export const keyOfSaved = (s: Saved): string => keyOf(s.where, s.address);

// ---- storage ----
const listeners = new Set<() => void>();

/** The stored text; nothing when the browser refuses its storage. */
function readRaw(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
/** Writes the text (removes the key for null); a browser that refuses its storage keeps nothing and raises nothing. */
function writeRaw(key: string, value: string | null): void {
  try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value); } catch { /* nothing is kept */ }
  for (const l of [...listeners]) l();
}

const isWhere = (c: unknown): c is Where => c === "solana" || (typeof c === "number" && Number.isInteger(c) && c >= 0);
/** What an address looks like where it is kept: a Solana mint is base58, an address on a Rome chain is 0x and 40 hex digits. Nothing else is read back. */
const looksRight = (where: Where, a: string): boolean => (where === "solana" ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a) : /^0x[0-9a-fA-F]{40}$/.test(a));
const label = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v.slice(0, LABEL_MAX) : undefined);

/** What the storage holds as a list of tokens: anything unreadable (not JSON, not a list, an entry without a chain or an address) is left out. */
function parse(raw: string | null): Saved[] {
  if (raw === null) return [];
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  const out: Saved[] = [];
  for (const e of data) {
    if (typeof e !== "object" || e === null) continue;
    const { c, a, s, n } = e as Record<string, unknown>;
    if (!isWhere(c) || typeof a !== "string" || !looksRight(c, a)) continue;
    const saved: Saved = { where: c, address: a };
    const symbol = label(s);
    const name = label(n);
    if (symbol) saved.symbol = symbol;
    if (name) saved.name = name;
    const k = keyOfSaved(saved);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(saved);
  }
  return out;
}
const serialize = (list: readonly Saved[]): string => JSON.stringify(list.map((s) => ({ c: s.where, a: s.address, ...(s.symbol && { s: s.symbol }), ...(s.name && { n: s.name }) })));

// One parsed list for each key, the same object until the stored text changes (what a React store needs).
const parsed = new Map<string, { raw: string | null; list: Saved[] }>();
function read(key: string): Saved[] {
  const raw = readRaw(key);
  const have = parsed.get(key);
  if (have && have.raw === raw) return have.list;
  const list = parse(raw);
  parsed.set(key, { raw, list });
  return list;
}
const write = (key: string, list: readonly Saved[]): void => writeRaw(key, list.length === 0 ? null : serialize(list));

/** Called when the stored lists change, in this page or in another tab of this browser. Returns what stops it. */
export function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => { if (e.key === null || e.key === FAVORITES_KEY || e.key.startsWith("agglayer.recents.")) fn(); };
  try { window.addEventListener("storage", onStorage); } catch { /* no window to listen on */ }
  return () => {
    listeners.delete(fn);
    try { window.removeEventListener("storage", onStorage); } catch { /* as above */ }
  };
}

// ---- favorites ----
export const readFavorites = (): Saved[] => read(FAVORITES_KEY);

/** Adds the token to the favorites, or removes it when it is there. */
export function toggleFavorite(t: Saved): void {
  const k = keyOfSaved(t);
  const have = readFavorites();
  if (have.some((f) => keyOfSaved(f) === k)) { write(FAVORITES_KEY, have.filter((f) => keyOfSaved(f) !== k)); return; }
  write(FAVORITES_KEY, [...have, clean(t)].slice(-FAVORITES_MAX));
}

/** A token as the Solana lists keep it: the Solana token, by its mint. */
export const solanaSaved = (t: Pick<TokenEntry, "mint" | "symbol" | "name">): Saved => ({ where: "solana", address: t.mint, symbol: t.symbol, name: t.name });

// ---- recents ----
export const readRecents = (kind: RecentKind): Saved[] => read(recentsKey(kind));

/** Puts the token first in the list's recents (once), and keeps the newest five for its chain. */
export function addRecent(kind: RecentKind, t: Saved): void {
  const k = keyOfSaved(t);
  const entry = clean(t);
  const count = new Map<Where, number>();
  const next = [entry, ...readRecents(kind).filter((r) => keyOfSaved(r) !== k)].filter((r) => {
    const n = (count.get(r.where) ?? 0) + 1;
    count.set(r.where, n);
    return n <= RECENT_MAX;
  });
  write(recentsKey(kind), next);
}

/** Empties the list's recents; with `where`, only that chain's (the Rome tab keeps each Rome chain's apart). */
export function clearRecents(kind: RecentKind, where?: Where): void {
  write(recentsKey(kind), where === undefined ? [] : readRecents(kind).filter((r) => r.where !== where));
}

// ---- the shelves of a list ----
export interface Shelves<T> { favorites: T[]; recent: T[]; rest: T[] }

/**
 * A list split into its Favorites (in the list's own order), its Recent (newest first, at most five) and the rest; a token is in one place only. `items` is what is listed now (a search narrows it); `pool`
 * is everything the list offers. Under an empty box (`showRecent`) the favorites and the recents are looked for in the pool, so a token reached only by pasting its address comes back, and a token that is
 * no longer offered is left out; while a search is typed, the favorites are among the matches and no recent shows.
 */
export function shelve<T>(o: { items: readonly T[]; pool?: readonly T[] | undefined; keyOf: (t: T) => string; favorites: ReadonlySet<string>; recents: readonly string[]; showRecent: boolean }): Shelves<T> {
  const starred = (t: T) => o.favorites.has(o.keyOf(t));
  const wide = o.showRecent ? o.pool ?? o.items : o.items;
  const favorites = wide.filter(starred);
  const offered = new Map((o.pool ?? o.items).map((t) => [o.keyOf(t), t] as const));
  const recent = o.showRecent ? o.recents.flatMap((k) => { const t = offered.get(k); return t && !starred(t) ? [t] : []; }).slice(0, RECENT_MAX) : [];
  const shown = new Set(recent.map(o.keyOf));
  const rest = o.items.filter((t) => !starred(t) && !shown.has(o.keyOf(t)));
  return { favorites, recent, rest };
}
