// The tokens on a Rome chain that have no path into Solana yet, as the API lists them (GET /v1/rome/tokens, paged, newest first, and searched by symbol, name or address with `q`). The page reads this list and never a node:
// the API keeps it from the Rome chain's bridge and factory, per Rome chain (the chain's AggLayer network id, as /v1/chains lists it). Where a token born elsewhere has its copy on a Rome chain is the API's answer too (GET /v1/rome/copy).
import { useEffect, useRef, useState } from "react";
import { config } from "../app/config";
import type { RomeListToken } from "./romeModel";

export type { RomeListToken } from "./romeModel";

export interface RomeTokenPage {
  romeNetworkId: number;
  tokens: RomeListToken[];
  /** The cursor of the next page, or null on the last. */
  next: string | null;
  /** The index has read the Rome chain's whole history to its finalized block and confirmed every token it found: before that the list can be short. */
  ready: boolean;
  indexedTo: number | null;
  updatedAt: string | null;
  /** A copy served while the API's database is down. */
  stale: boolean;
}

const PAGE_SIZE = 50;
const STATES: readonly string[] = ["eligible", "pending", "set_up", "remapped"];
const isAddress = (a: unknown): a is string => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);

/** A row of the list, or null when it is not a token (the page leaves such a row out, never the whole list). */
function toToken(r: unknown): RomeListToken | null {
  const t = r as Partial<RomeListToken> | null;
  if (!t || !isAddress(t.address) || !isAddress(t.originToken) || typeof t.symbol !== "string" || typeof t.name !== "string") return null;
  if (!Number.isInteger(t.romeNetworkId) || !Number.isInteger(t.originNetwork) || !Number.isInteger(t.decimals) || typeof t.state !== "string" || !STATES.includes(t.state)) return null;
  return t as RomeListToken;
}

/** One page of the list for a Rome chain, by its network id; `cursor` is the `next` the last page gave; `query` narrows it to the tokens whose symbol or name holds the words, or whose address starts with them (the API searches; a blank query is the plain list). Throws when the API cannot be asked or answers something that is not a page. */
export async function loadRomeTokens(q: { network: number; cursor?: string | null | undefined; limit?: number | undefined; query?: string | undefined }, f: typeof fetch = fetch): Promise<RomeTokenPage> {
  const params = new URLSearchParams({ network: String(q.network), limit: String(q.limit ?? PAGE_SIZE) });
  if (q.cursor) params.set("cursor", q.cursor);
  if (q.query?.trim()) params.set("q", q.query.trim());
  const res = await f(`${config.apiBase}/v1/rome/tokens?${params}`);
  if (!res.ok) throw new Error(`The token list answered ${res.status}.`);
  const body = (await res.json()) as Partial<RomeTokenPage> | null;
  if (!body || !Array.isArray(body.tokens) || typeof body.ready !== "boolean" || !(body.next === null || typeof body.next === "string")) throw new Error("The token list answer is not a page.");
  return {
    romeNetworkId: Number(body.romeNetworkId ?? q.network), tokens: body.tokens.map(toToken).filter((t): t is RomeListToken => t !== null), next: body.next ?? null,
    ready: body.ready, indexedTo: typeof body.indexedTo === "number" ? body.indexedTo : null, updatedAt: typeof body.updatedAt === "string" ? body.updatedAt : null, stale: body.stale === true,
  };
}

/** A page added after the last: a token already listed is kept where it was, never listed twice. */
export function mergePages(have: readonly RomeListToken[], more: readonly RomeListToken[]): RomeListToken[] {
  const seen = new Set(have.map((t) => t.address.toLowerCase()));
  return [...have, ...more.filter((t) => !seen.has(t.address.toLowerCase()))];
}

/** Where a token has its copy on a Rome chain. */
export interface RomeCopy { romeNetworkId: number; address: string }

/** What the API says of a token's copies (GET /v1/rome/copy): one for each Rome chain that has one, with where its setup stands (null: the index has not confirmed it yet, so only the bridge says the copy exists). */
export interface RomeCopyAnswer {
  originNetwork: number;
  originToken: string;
  copies: { romeNetworkId: number; address: string; state: RomeListToken["state"] | "unchecked" | null }[];
}
const COPY_STATES: readonly unknown[] = [...STATES, "unchecked", null];

/** The copies of the token born at `origin` on each Rome chain, asked of the API in one request: from the index for a token it has read, else from the Rome chain's own bridge. Throws when the API cannot be asked or answers something that is not an answer. */
export async function loadRomeCopies(origin: { network: number; token: string }, f: typeof fetch = fetch): Promise<RomeCopyAnswer> {
  const res = await f(`${config.apiBase}/v1/rome/copy?${new URLSearchParams({ originNetwork: String(origin.network), originToken: origin.token })}`);
  if (!res.ok) throw new Error(`The copy answer was ${res.status}.`);
  const body = (await res.json()) as Partial<RomeCopyAnswer> | null;
  if (!body || !Array.isArray(body.copies)) throw new Error("The copy answer is not a list of copies.");
  return {
    originNetwork: Number(body.originNetwork ?? origin.network), originToken: String(body.originToken ?? origin.token),
    copies: body.copies.filter((c): c is RomeCopyAnswer["copies"][number] => Number.isInteger(c?.romeNetworkId) && isAddress(c?.address) && COPY_STATES.includes(c?.state ?? null)).map((c) => ({ ...c, state: c.state ?? null })),
  };
}

/**
 * The copy the token born at `origin` has on the first Rome chain of `networkIds` (in that order) that has one still to be made bridgeable: one read of the API, whatever the size of the Rome chain's list. A copy already set up (or
 * remapped by Rome) has nothing left to make bridgeable. `stop` ends it (the card is gone); an API that cannot be asked finds nothing, as the card then offers nothing more than it did.
 */
export async function findRomeCopy(origin: { network: number; token: string }, networkIds: readonly number[], read: typeof loadRomeCopies = loadRomeCopies, o: { stop?: () => boolean } = {}): Promise<RomeCopy | null> {
  let answer: RomeCopyAnswer;
  try { answer = await read(origin); } catch { return null; }
  if (o.stop?.()) return null;
  for (const network of networkIds) {
    const hit = answer.copies.find((c) => c.romeNetworkId === network && c.state !== "set_up" && c.state !== "remapped");
    if (hit) return { romeNetworkId: network, address: hit.address };
  }
  return null;
}

/** What the tab shows of the list: on its way, failed, or the tokens read so far with whether the index is ready, where it goes on, and how asking for the next page stands. */
export type RomeListState =
  /** `searching`: the words of a search are being asked, not the plain list. */
  | { kind: "loading"; searching?: boolean }
  | { kind: "failed" }
  /** `query` is the words the list was read for ("" for the plain list); `next` goes on with the same words. */
  | { kind: "ready"; tokens: RomeListToken[]; next: string | null; ready: boolean; more: "idle" | "loading" | "failed"; query: string };

/**
 * The list of one Rome chain as a small controller (no React): `start` reads the first page, `more` the next one. Every answer is bound to the generation it was asked in, so a late page of a chain the
 * tab has left (or of a list read again) is never added to the list now shown.
 */
export function createRomeListLoader(read: typeof loadRomeTokens, onState: (s: RomeListState, networkId: number | null) => void) {
  let gen = 0;
  let net: number | null = null;
  /** The words the list is read for; the next page asks for the same ones. */
  let query = "";
  let state: RomeListState = { kind: "loading" };
  const set = (s: RomeListState) => { state = s; onState(s, net); };
  return {
    start(networkId: number | null, words = "") {
      const g = ++gen;
      net = networkId;
      query = words.trim();
      set(query === "" ? { kind: "loading" } : { kind: "loading", searching: true });
      if (networkId === null) return;
      const asked = query;
      void read({ network: networkId, ...(asked !== "" && { query: asked }) }).then(
        (p) => { if (g === gen) set({ kind: "ready", tokens: p.tokens, next: p.next, ready: p.ready, more: "idle", query: asked }); },
        () => { if (g === gen) set({ kind: "failed" }); },
      );
    },
    more() {
      if (net === null || state.kind !== "ready" || !state.next || state.more === "loading") return;
      const g = gen;
      const cursor = state.next;
      const network = net;
      set({ ...state, more: "loading" });
      const words = query;
      void read({ network, cursor, ...(words !== "" && { query: words }) }).then(
        (p) => { if (g === gen && state.kind === "ready" && state.next === cursor) set({ kind: "ready", tokens: mergePages(state.tokens, p.tokens), next: p.next, ready: p.ready, more: "idle", query: words }); },
        () => { if (g === gen && state.kind === "ready" && state.next === cursor) set({ ...state, more: "failed" }); },
      );
    },
    /** The tab has gone: no answer still on its way is used. */
    stop() { gen++; },
  };
}

/** The list for a Rome chain: the first page when the chain is named (and again when `again` goes up or the words change), and the next one on `more`. `query` is the words searched for ("" is the plain list). The list is kept with the chain it was read for: after the chain changes, until the new one answers, it says loading. */
export function useRomeTokenList(networkId: number | null, again = 0, read: typeof loadRomeTokens = loadRomeTokens, query = ""): { list: RomeListState; more: () => void } {
  const [held, setHeld] = useState<{ net: number | null; list: RomeListState }>({ net: networkId, list: { kind: "loading" } });
  const loader = useRef<ReturnType<typeof createRomeListLoader> | null>(null);
  loader.current ??= createRomeListLoader(read, (list, net) => setHeld({ net, list }));
  useEffect(() => {
    loader.current?.start(networkId, query);
    return () => loader.current?.stop();
  }, [networkId, again, query]);
  return { list: held.net === networkId ? held.list : { kind: "loading" }, more: () => loader.current?.more() };
}

/** How long a search waits after the last key before it asks the API. */
export const SEARCH_PAUSE_MS = 300;

/** The words typed, as the API is asked for them: after a pause with no key, so a word typed fast is one request, not one for each letter. Clearing the box is at once. */
export function useDebounced(text: string, ms = SEARCH_PAUSE_MS): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    if (text === "") { setSettled(""); return; }
    const timer = setTimeout(() => setSettled(text), ms);
    return () => clearTimeout(timer);
  }, [text, ms]);
  return text === "" ? "" : settled;
}
