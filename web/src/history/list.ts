// The connected wallets' transfers for the Activity and Claim tabs: one request per connected address, merged newest first.
import { loadWalletPage, type ListFilters, type TransferPage, type TransferView } from "../app/api";

export const HISTORY_LIMIT = 20;

export type HistoryState =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "failed" }
  /** `partial`: one wallet's list could not be read, so the other's is shown alone. `next`: the cursor of each address whose list goes on (Show more); absent when none does. `ended`: the API answered and none does (so a full page is not "more"). */
  | { kind: "ready"; transfers: TransferView[]; partial: boolean; next?: Record<string, string>; ended?: true };

const at = (t: TransferView): number => {
  const ms = t.createdAt ? Date.parse(t.createdAt) : NaN;
  return Number.isNaN(ms) ? -Infinity : ms;
};

/** Newest first, each transfer once (two wallets can hold the same one), the newest `cap` (20 for the first page, all of what Show more has added after it). */
export function mergeNewest(lists: TransferView[][], cap = HISTORY_LIMIT): TransferView[] {
  const byId = new Map<string, TransferView>();
  for (const t of lists.flat()) if (!byId.has(t.id)) byId.set(t.id, t);
  return [...byId.values()].sort((a, b) => at(b) - at(a) || (a.id < b.id ? -1 : 1)).slice(0, cap);
}

/** A page as the loader answers it: a plain list is a last page. */
type Loaded = TransferView[] | TransferPage;
export type PageLoader = (wallet: string, limit: number, status?: "claimable", cursor?: string, filter?: ListFilters) => Promise<Loaded>;

const defaultLoad: PageLoader = (w, n, status, cursor, filter) => loadWalletPage(w, n, fetch, status, cursor, filter);
const pageOf = (l: Loaded): TransferPage => (Array.isArray(l) ? { items: l, next: null } : l);
/** One page of one address. `filter` (Activity only, never with `status`) goes with every page, the first and each Show more. */
const ask = (load: PageLoader, address: string, status: "claimable" | undefined, cursor: string | undefined, filter?: ListFilters): Promise<Loaded> =>
  filter ? load(address, HISTORY_LIMIT, undefined, cursor, filter) : cursor ? load(address, HISTORY_LIMIT, status, cursor) : status ? load(address, HISTORY_LIMIT, status) : load(address, HISTORY_LIMIT);

/** The first pages are merged whole (each address's page is already capped at 20 and its cursor points past it), so Show more never skips a row. `status`: "claimable" asks the API for the transfers that wait for the person (the Claim tab), so an old one is never cut off by the Activity cap. */
export async function loadHistory(
  wallets: { evm: string | null; solana: string | null },
  load: PageLoader = defaultLoad,
  status?: "claimable",
  filter?: ListFilters,
): Promise<HistoryState> {
  const addresses = [wallets.evm, wallets.solana].filter((a): a is string => a !== null);
  if (addresses.length === 0) return { kind: "none" };
  const results = await Promise.allSettled(addresses.map((a) => ask(load, a, status, undefined, filter)));
  const pages = results.flatMap((r, i) => (r.status === "fulfilled" ? [{ address: addresses[i]!, page: pageOf(r.value) }] : []));
  if (pages.length === 0) return { kind: "failed" };
  const next = Object.fromEntries(pages.flatMap((p) => (p.page.next ? [[p.address, p.page.next] as const] : [])));
  return { kind: "ready", transfers: mergeNewest(pages.map((p) => p.page.items), Infinity), partial: pages.length < results.length, ...(Object.keys(next).length > 0 ? { next } : pages.length === results.length ? { ended: true as const } : {}) };
}

/** What Show more read: the rows, the cursor of each address that goes on (a failed address keeps its old cursor, so it can be asked again), and whether any read failed. */
export interface MorePage { items: TransferView[]; next: Record<string, string>; failed: boolean }

/** The page after each of `cursors` (one request per address that has one), with the same filter the list was read with. */
export async function loadMore(cursors: Record<string, string>, load: PageLoader = defaultLoad, status?: "claimable", filter?: ListFilters): Promise<MorePage> {
  const entries = Object.entries(cursors);
  const results = await Promise.allSettled(entries.map(([address, cursor]) => ask(load, address, status, cursor, filter)));
  const items: TransferView[] = [];
  const next: Record<string, string> = {};
  let failed = false;
  results.forEach((r, i) => {
    const [address, cursor] = entries[i]!;
    if (r.status === "rejected") { failed = true; next[address] = cursor; return; }
    const page = pageOf(r.value);
    items.push(...page.items);
    if (page.next) next[address] = page.next;
  });
  return { items, next, failed };
}

/**
 * The Claim tab's list while it is open: the list as read, plus each row it already showed whose claim, move or receive was signed on this page (`signed`), so that row keeps saying
 * what happened (Claimed on <chain> with its link, Moved, Received, the way to Activity) after a later read no longer lists it. The tab numbers count the list as read.
 */
export function keepSigned(read: HistoryState, shown: TransferView[], signed: (id: string) => boolean): HistoryState {
  if (read.kind !== "ready") return read;
  const kept = shown.filter((t) => signed(t.id) && !read.transfers.some((r) => r.id === t.id));
  return kept.length === 0 ? read : { ...read, transfers: mergeNewest([read.transfers, kept], Infinity) };
}
