// The Activity filter as an address (?tab=activity&from=&to=&token=): chain ids and a token key, all public facts, never a wallet or anything that gives access. Pure helpers, plus the one write to the address bar.
import { FILTER_QUERY, type ChainView, type ListFilters } from "./api";

/** The query parameters the filter uses. */
export const FILTER_PARAMS: readonly string[] = Object.values(FILTER_QUERY);
const FILTER_KEYS = Object.keys(FILTER_QUERY) as readonly (keyof typeof FILTER_QUERY)[];
/** The filter the page holds: absent keys are "Any". `asset` is a token key (see tokenKey). */
export type ActivityFilter = Partial<Record<keyof typeof FILTER_QUERY, string>>;
export const NO_FILTER: ActivityFilter = {};
/** The chain value of Solana: the API's word for a row that reads Solana. */
export const SOLANA = "solana";

const NETWORK_MAX = 4_294_967_295;
const networkOf = (v: string): boolean => /^\d{1,10}$/.test(v) && Number(v) <= NETWORK_MAX;
const TOKEN_KEY = /^(\d{1,10}):(0x[0-9a-f]{40})$/i;

/** A token's key as the API compares it: where it was born and its address there, lower case. */
export const tokenKey = (originNetwork: number, address: string): string => `${originNetwork}:${address.toLowerCase()}`;

const isChain = (v: string): boolean => v === SOLANA || networkOf(v);
/** Whether a text is a token key the API takes. */
export const isTokenKey = (v: string): boolean => { const m = TOKEN_KEY.exec(v); return m !== null && Number(m[1]) <= NETWORK_MAX; };

/** The filter an address names. A value of the wrong shape is left out, never an error. */
export function filterOf(search: string): ActivityFilter {
  const q = new URLSearchParams(search);
  const out: ActivityFilter = {};
  const from = q.get(FILTER_QUERY.from);
  const to = q.get(FILTER_QUERY.to);
  const raw = q.get(FILTER_QUERY.asset);
  if (from !== null && isChain(from)) out.from = from;
  if (to !== null && isChain(to)) out.to = to;
  if (raw !== null && isTokenKey(raw)) out.asset = raw.toLowerCase();
  return out;
}

/** The filter without a chain the list of chains does not hold (while the list is not read, nothing is dropped). */
export function knownFilter(f: ActivityFilter, chains: readonly ChainView[] | null): ActivityFilter {
  if (!chains) return f;
  const known = (v: string | undefined): boolean => v === undefined || v === SOLANA || chains.some((c) => String(c.networkId) === v);
  const out: ActivityFilter = { ...f };
  if (!known(f.from)) delete out.from;
  if (!known(f.to)) delete out.to;
  return out;
}

export const hasFilter = (f: ActivityFilter | undefined): f is ActivityFilter => f !== undefined && FILTER_KEYS.some((k) => f[k] !== undefined);
/** A stable text for a filter, to key a read on. */
export const filterKey = (f: ActivityFilter | undefined): string => (hasFilter(f) ? FILTER_KEYS.map((k) => f[k] ?? "").join("|") : "");
/** What the API is asked: only the keys that are set. */
export const asked = (f: ActivityFilter | undefined): ListFilters | undefined => (hasFilter(f) ? f : undefined);

/** The address with the filter in it (every other part kept), or with none of it. */
export function filterHref(href: string, f: ActivityFilter): string {
  const url = new URL(href, "https://solgate.invalid");
  for (const k of FILTER_KEYS) { const v = f[k]; if (v !== undefined) url.searchParams.set(FILTER_QUERY[k], v); else url.searchParams.delete(FILTER_QUERY[k]); }
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Puts the filter in the address bar in place of the entry now there (one history entry per tab, not one per click). An address bar that cannot be changed is not a failure of the page. */
export function replaceFilter(f: ActivityFilter): void {
  try {
    const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const next = filterHref(here, f);
    if (next !== here) window.history.replaceState(null, "", next);
  } catch { /* nothing to do */ }
}
