import type { Pool } from "pg";
import type { Cache } from "../db/cache.js";
import { zeroAddress, type Hex } from "viem";
import { ApiError, viaUpstream } from "./errors.js";
import { clientKey, createRateLimiter } from "./ratelimit.js";

// The tokens on a Rome chain that are a bridge copy of a foreign token, and what each one's setup for Solana is: the read side of the index (routes/romeindex.ts writes it). A request reads Postgres through a short cache and
// never the chain: the background refresh finds the tokens (the bridge's NewWrappedToken events) and confirms each against the bridge's mapping and the factory's setup state.

/** unchecked: found, not confirmed yet (never listed). eligible: nothing set up, nothing pending. pending: a setup is under way. set_up: the factory's adapter is the bridge's mapping, so there is a path into Solana. remapped: the bridge maps the token to something else. unmapped: the bridge maps nothing for its origin now (a node that is behind): never listed, and checked again each rotation. */
export type RomeTokenState = "unchecked" | "eligible" | "pending" | "set_up" | "remapped" | "unmapped";
/** What the list shows when no state is asked for: every token that has no path into Solana yet. */
export const OPEN_STATES: readonly RomeTokenState[] = ["eligible", "pending"];
/** The states a request may ask for: never an unconfirmed token. */
const ASKABLE: readonly RomeTokenState[] = ["eligible", "pending", "set_up", "remapped"];

export interface NewRomeTokenRow {
  /** The bridge's default ERC-20 for the token on Rome, lower case. */
  wrapped: string;
  originNetwork: number;
  /** Lower case. */
  originToken: string;
  name: string;
  symbol: string;
  decimals: number;
  /** Where the event is: its block and its index in the block. */
  block: number;
  index: number;
}
export interface RomeTokenRow extends NewRomeTokenRow {
  state: RomeTokenState;
  checkedAt: Date | null;
}
/** Where a list continues: the place of the last row it gave, newest first. */
export interface RomeTokenCursor {
  block: number;
  index: number;
  wrapped: string;
}

/** Which Rome chain's list, and which bridge and factory it was read for. `networkId` is the chain's AggLayer network id, so two Rome chains' rows never meet; `key` is "<bridge>:<factory>", lower case, so a new bridge or factory on the same chain starts clean. */
export interface RomeScope {
  networkId: number;
  key: string;
}

export interface RomeTokenStore {
  /** How far the bridge's events have been read for a scope (only ever up to the chain's finalized block), when a run last had read to the finalized block with every token confirmed, and the error of the last run whose node refused the finalized tag (null when it did not); null before the first batch or refusal. */
  checkpoint(scope: RomeScope): Promise<{ next: number; caughtUpAt: Date | null; error: string | null } | null>;
  /** Keeps the tokens a batch of events named and moves the position forward, in one transaction. A token already there is left as it is, its state and last check too: a finalized event never changes, so a second read of it says the same. The position never moves back. */
  add(scope: RomeScope, rows: NewRomeTokenRow[], next: number): Promise<void>;
  /** A run had read to the chain's finalized block, with every token confirmed, at this time. */
  caughtUp(scope: RomeScope, at: Date): Promise<void>;
  /** What a run found when it asked the node for the finalized block: the refusal (the list is then not ready, whatever it was before; the position stays), or null when the node gave a block (a refusal recorded before is cleared). */
  finalizedRead(scope: RomeScope, refused: string | null): Promise<void>;
  /** How many tokens have never been confirmed. */
  unchecked(scope: RomeScope): Promise<number>;
  /** The tokens to confirm next: those never confirmed, then the longest ago. */
  due(scope: RomeScope, limit: number): Promise<RomeTokenRow[]>;
  /** Records a confirmation. */
  settle(scope: RomeScope, wrapped: string, state: RomeTokenState, at: Date): Promise<void>;
  /** A page of tokens in these states, newest event first, from after the cursor, and only those that match `search` when it is given (see `matchOf`). */
  page(scope: RomeScope, q: { states: readonly RomeTokenState[]; limit: number; after?: RomeTokenCursor | undefined; search?: string | undefined }): Promise<RomeTokenRow[]>;
  /** The token born at this address on this network, as the index holds it (the token's copy on the chain is its `wrapped`); null when the index has none, or the bridge maps nothing for it now (`unmapped`). */
  byOrigin(scope: RomeScope, originNetwork: number, originToken: string): Promise<RomeTokenRow | null>;
}

/** The longest search the list takes. */
export const MAX_SEARCH = 64;
const HEX_PREFIX = /^0x[0-9a-f]{1,40}$/i;
const escapeLike = (text: string): string => text.replace(/[\\%_]/g, (c) => `\\${c}`);
/**
 * What a search asks of a row: the first digits of an address (or all of it) match the token's address on the chain or the one it was born at; any other text is part of the symbol or the name, whatever the case. The text is
 * matched as it is: a percent sign or an underscore is itself. Addresses are kept in lower case, so they are matched by prefix and need no case folding; symbol and name are matched without a leading wildcard only for addresses.
 */
export function matchOf(search: string): { sql: (n: number) => string; param: string } {
  const text = search.trim();
  if (HEX_PREFIX.test(text)) return { sql: (n) => `(wrapped LIKE $${n} OR origin_token LIKE $${n})`, param: `${text.toLowerCase()}%` };
  return { sql: (n) => `(symbol ILIKE $${n} ESCAPE '\\' OR name ILIKE $${n} ESCAPE '\\')`, param: `%${escapeLike(text)}%` };
}

type Db = { wrapped: string; origin_network: string; origin_token: string; name: string; symbol: string; decimals: number; state: RomeTokenState; block: string; log_index: number; checked_at: Date | null };
const toRow = (r: Db): RomeTokenRow => ({ wrapped: r.wrapped, originNetwork: Number(r.origin_network), originToken: r.origin_token, name: r.name, symbol: r.symbol, decimals: r.decimals, state: r.state, block: Number(r.block), index: r.log_index, checkedAt: r.checked_at });
const COLUMNS = "wrapped, origin_network, origin_token, name, symbol, decimals, state, block, log_index, checked_at";
/** Newest event first: the order of the list and of its cursor. */
const newer = (a: RomeTokenRow, b: RomeTokenRow): number => b.block - a.block || b.index - a.index || (a.wrapped < b.wrapped ? 1 : a.wrapped > b.wrapped ? -1 : 0);

export function createRomeTokenStore(pool: Pool): RomeTokenStore {
  return {
    async checkpoint(scope) {
      const { rows } = await pool.query<{ next_block: string; caught_up_at: Date | null; finalized_error: string | null }>("SELECT next_block, caught_up_at, finalized_error FROM rome_scan WHERE network_id = $1 AND scope = $2", [scope.networkId, scope.key]);
      return rows[0] ? { next: Number(rows[0].next_block), caughtUpAt: rows[0].caught_up_at, error: rows[0].finalized_error } : null;
    },
    async add(scope, rows, next) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const r of rows) {
          await client.query(
            `INSERT INTO rome_tokens (network_id, scope, wrapped, origin_network, origin_token, name, symbol, decimals, block, log_index)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (network_id, scope, wrapped) DO NOTHING`,
            [scope.networkId, scope.key, r.wrapped.toLowerCase(), r.originNetwork, r.originToken.toLowerCase(), r.name, r.symbol, r.decimals, r.block, r.index]);
        }
        await client.query(
          `INSERT INTO rome_scan (network_id, scope, next_block) VALUES ($1, $2, $3)
           ON CONFLICT (network_id, scope) DO UPDATE SET next_block = GREATEST(rome_scan.next_block, EXCLUDED.next_block), updated_at = date_trunc('milliseconds', now())`, [scope.networkId, scope.key, next]);
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw e;
      } finally {
        client.release();
      }
    },
    async caughtUp(scope, at) {
      await pool.query(
        `INSERT INTO rome_scan (network_id, scope, next_block, caught_up_at) VALUES ($1, $2, 0, $3)
         ON CONFLICT (network_id, scope) DO UPDATE SET caught_up_at = EXCLUDED.caught_up_at`, [scope.networkId, scope.key, at]);
    },
    async finalizedRead(scope, refused) {
      if (refused === null) {
        await pool.query("UPDATE rome_scan SET finalized_error = NULL WHERE network_id = $1 AND scope = $2 AND finalized_error IS NOT NULL", [scope.networkId, scope.key]);
        return;
      }
      // A refusal: not ready until a run reads the finalized block again and has caught up. The position stays where it is.
      await pool.query(
        `INSERT INTO rome_scan (network_id, scope, next_block, finalized_error) VALUES ($1, $2, 0, $3)
         ON CONFLICT (network_id, scope) DO UPDATE SET caught_up_at = NULL, finalized_error = EXCLUDED.finalized_error, updated_at = date_trunc('milliseconds', now())`, [scope.networkId, scope.key, refused.slice(0, 300)]);
    },
    async unchecked(scope) {
      const { rows } = await pool.query<{ n: string }>("SELECT count(*) AS n FROM rome_tokens WHERE network_id = $1 AND scope = $2 AND state = 'unchecked'", [scope.networkId, scope.key]);
      return Number(rows[0]?.n ?? 0);
    },
    async due(scope, limit) {
      const { rows } = await pool.query<Db>(`SELECT ${COLUMNS} FROM rome_tokens WHERE network_id = $1 AND scope = $2 ORDER BY checked_at NULLS FIRST, block, wrapped LIMIT $3`, [scope.networkId, scope.key, limit]);
      return rows.map(toRow);
    },
    async settle(scope, wrapped, state, at) {
      await pool.query("UPDATE rome_tokens SET state = $4, checked_at = $5 WHERE network_id = $1 AND scope = $2 AND wrapped = $3", [scope.networkId, scope.key, wrapped.toLowerCase(), state, at]);
    },
    async page(scope, q) {
      // One indexed read per state (the list index leads with the chain, the scope and the state), merged here: a list of two states never scans the third.
      const lists = await Promise.all(q.states.map(async (state) => {
        const after = q.after;
        const params: unknown[] = [scope.networkId, scope.key, state, q.limit, ...(after ? [after.block, after.index, after.wrapped] : [])];
        const search = q.search?.trim() ? matchOf(q.search) : null;
        if (search) params.push(search.param);
        const { rows } = await pool.query<Db>(
          `SELECT ${COLUMNS} FROM rome_tokens WHERE network_id = $1 AND scope = $2 AND state = $3
           ${after ? "AND (block, log_index, wrapped) < ($5, $6, $7)" : ""}
           ${search ? `AND ${search.sql(params.length)}` : ""}
           ORDER BY block DESC, log_index DESC, wrapped DESC LIMIT $4`,
          params);
        return rows.map(toRow);
      }));
      return lists.flat().sort(newer).slice(0, q.limit);
    },
    async byOrigin(scope, originNetwork, originToken) {
      const { rows } = await pool.query<Db>(
        `SELECT ${COLUMNS} FROM rome_tokens WHERE network_id = $1 AND scope = $2 AND origin_network = $3 AND origin_token = $4 AND state <> 'unmapped'
         ORDER BY block DESC, log_index DESC LIMIT 1`,
        [scope.networkId, scope.key, originNetwork, originToken.toLowerCase()]);
      return rows[0] ? toRow(rows[0]) : null;
    },
  };
}

/** What the page shows of a token: the origin, the copy on Rome, what the token says of itself, and where its setup stands. */
export interface RomeToken {
  /** The Rome chain the token is on, by its AggLayer network id (the same id /v1/chains lists for it). */
  romeNetworkId: number;
  originNetwork: number;
  originToken: string;
  /** The token's default ERC-20 on Rome. */
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  state: RomeTokenState;
}
export interface RomeTokenPage {
  /** The Rome chain this list is for. */
  romeNetworkId: number;
  tokens: RomeToken[];
  /** The cursor of the next page, or null on the last. */
  next: string | null;
  /** Whether the index has read the bridge's whole history up to the chain's finalized block and confirmed every token it found, at least once, and the node still serves the finalized tag: before that, the list can be short. */
  ready: boolean;
  /** The block the index has read up to (exclusive; never past the chain's finalized block), and when it last had read to the finalized block with every token confirmed. Null before then. */
  indexedTo: number | null;
  updatedAt: string | null;
}

export const DEFAULT_LIMIT = 50;
/** A page a client asks for with a cursor is one the cache may not hold (any valid cursor is a key): a client gets this many a minute. The first page of each list is one key and is never limited. */
const CURSOR_LIMIT = { max: 120, windowMs: 60_000 };
/** The last good copy of a page is kept this long when Postgres is down: an hour, not the day other lists keep, since a page with a cursor is one of many keys. */
const LAST_GOOD_SECONDS = 3600;
export const MAX_LIMIT = 100;
/** A page is kept this long: a token whose setup begins shows within it. The refresh confirms a token on its own schedule (routes/romeindex.ts), so a shorter life would show nothing newer. */
export const ROME_TOKENS_TTL_SECONDS = 15;
const CURSOR = /^(\d{1,15})\.(\d{1,9})\.(0x[0-9a-f]{40})$/;

export const encodeCursor = (c: RomeTokenCursor): string => Buffer.from(`${c.block}.${c.index}.${c.wrapped}`).toString("base64url");
function decodeCursor(text: string): RomeTokenCursor {
  const bad = () => new ApiError(400, "bad_cursor", "cursor must be one this list gave.");
  if (text.length > 120 || !/^[A-Za-z0-9_-]+$/.test(text)) throw bad();
  const m = CURSOR.exec(Buffer.from(text, "base64url").toString("utf8"));
  if (!m) throw bad();
  const block = Number(m[1]);
  const index = Number(m[2]);
  if (!Number.isSafeInteger(block) || index > 2_147_483_647) throw bad();
  return { block, index, wrapped: m[3] as string };
}

/** A Rome chain this deployment lists tokens for: its network id, and the bridge and factory its rows are read for ("<bridge>:<factory>", lower case). One today; each further Rome chain is one more entry. */
export interface RomeTokenChain {
  networkId: number;
  scope: () => Promise<string>;
}

/** Where a token born elsewhere has its copy on a Rome chain, and where its setup stands (null: the index has not confirmed it yet, so only the bridge's mapping says there is a copy). */
export interface RomeCopy {
  romeNetworkId: number;
  /** The token's default ERC-20 on the Rome chain. */
  address: string;
  state: RomeTokenState | null;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function createRomeTokens(deps: {
  store: RomeTokenStore; cache: Cache; chains: readonly RomeTokenChain[]; rateLimit?: { max: number; windowMs: number; now?: () => number };
  /** What a Rome chain's own bridge maps the token born at this address on this network to (the zero address when it maps nothing), for a token the index has not read yet. Absent: only the index answers. */
  mapped?: (networkId: number, originNetwork: number, originToken: string) => Promise<Hex>;
  /** Book mode: whether the asset book of this Rome chain already carries the token born at this origin (it has a canonical adapter, so there is a path into Solana). The index can lag a setup, and a copy it still shows as eligible (or has not confirmed) is then set up. Asked for each Rome chain's own copy; a read that fails leaves the index's word. */
  bridgeable?: (networkId: number, originNetwork: number, originToken: string) => Promise<boolean>;
}) {
  const limit = createRateLimiter(deps.rateLimit ?? CURSOR_LIMIT);
  /** A copy is asked for with an origin the cache has not seen: its own allowance, apart from the pages. */
  const copyLimit = createRateLimiter(deps.rateLimit ?? CURSOR_LIMIT);
  return {
    /** Whether this client may ask for another page by cursor, or for a search. */
    allow: (ip: string): boolean => limit(clientKey(ip)),
    /** Whether this client may ask where a token's copy is. */
    allowCopy: (ip: string): boolean => copyLimit(clientKey(ip)),
    /**
 * Where the token born at `originToken` on network `originNetwork` has its copy, on each Rome chain served (GET /v1/rome/copy). The index answers for a token it has read and confirmed; for any other the Rome chain's own bridge is asked
 * once (the mapping a claim sets, so a token claimed a moment ago shows before the index, which reads only finalized blocks, has it). One chain read at most for each Rome chain, kept for the page's own life.
 */
    async copies(q: { originNetwork?: string | undefined; originToken?: string | undefined }): Promise<{ originNetwork: number; originToken: string; copies: RomeCopy[]; stale: boolean }> {
      if (!/^\d{1,10}$/.test(q.originNetwork ?? "") || Number(q.originNetwork) > 4_294_967_295) throw new ApiError(400, "bad_origin_network", "originNetwork must be an AggLayer network id.");
      if (!ADDRESS.test(q.originToken ?? "")) throw new ApiError(400, "bad_origin_token", "originToken must be a 0x token address.");
      const originNetwork = Number(q.originNetwork);
      const token = (q.originToken as string).toLowerCase();
      const { value, stale } = await viaUpstream(deps.cache.getOrLoadStale<RomeCopy[]>(`rome-copy:${deps.chains.map((c) => c.networkId).join(",")}:${originNetwork}:${token}`, ROME_TOKENS_TTL_SECONDS, async () => {
        const found = await Promise.all(deps.chains.map(async (chain): Promise<RomeCopy | null> => {
          const row = await deps.store.byOrigin({ networkId: chain.networkId, key: await chain.scope() }, originNetwork, token);
          if (row && row.state !== "unchecked") return { romeNetworkId: chain.networkId, address: row.wrapped, state: row.state };
          if (!deps.mapped) return row ? { romeNetworkId: chain.networkId, address: row.wrapped, state: null } : null;
          const to = await deps.mapped(chain.networkId, originNetwork, token);
          return to === zeroAddress ? null : { romeNetworkId: chain.networkId, address: to.toLowerCase(), state: null };
        }));
        const copies = found.filter((c): c is RomeCopy => c !== null);
        // The book's word beats the index's: a copy not yet shown as set up (eligible, pending, unconfirmed) whose origin its Rome chain's book already carries has nothing left to make bridgeable.
        const bridgeable = deps.bridgeable;
        if (!bridgeable) return copies;
        return Promise.all(copies.map(async (c): Promise<RomeCopy> => {
          if (c.state === "set_up" || c.state === "remapped") return c;
          const carried = await bridgeable(c.romeNetworkId, originNetwork, token).catch(() => false);
          return carried ? { ...c, state: "set_up" as const } : c;
        }));
      }, LAST_GOOD_SECONDS));
      return { originNetwork, originToken: token, copies: value, stale };
    },
    /** The list for `?network=<a Rome chain's network id>&state=eligible|pending|set_up|remapped&limit=1..100&cursor=<from the last page>`; no state is every token with no path into Solana yet (eligible and pending). */
    async list(q: { network?: string | undefined; state?: string | undefined; limit?: string | undefined; cursor?: string | undefined; q?: string | undefined }): Promise<RomeTokenPage & { stale: boolean }> {
      // The page always names the Rome chain it shows (the one chosen from /v1/chains), however many are served.
      if (q.network === undefined || q.network === "") throw new ApiError(400, "network_required", "network must name a Rome chain's network id.");
      if (!/^\d{1,10}$/.test(q.network)) throw new ApiError(400, "bad_network", "network must be a Rome chain's network id.");
      const chain = deps.chains.find((c) => c.networkId === Number(q.network));
      if (!chain) throw new ApiError(400, "unknown_chain", "No tokens are listed for that network.");
      const networkId = chain.networkId;
      let states: readonly RomeTokenState[] = OPEN_STATES;
      if (q.state !== undefined) {
        if (!ASKABLE.includes(q.state as RomeTokenState)) throw new ApiError(400, "bad_state", "state must be eligible, pending, set_up or remapped.");
        states = [q.state as RomeTokenState];
      }
      let limit = DEFAULT_LIMIT;
      if (q.limit !== undefined) {
        if (!/^\d{1,3}$/.test(q.limit) || Number(q.limit) < 1 || Number(q.limit) > MAX_LIMIT) throw new ApiError(400, "bad_limit", `limit must be a whole number from 1 to ${MAX_LIMIT}.`);
        limit = Number(q.limit);
      }
      const after = q.cursor === undefined || q.cursor === "" ? undefined : decodeCursor(q.cursor);
      // A search is part of the symbol or name, or the first digits of an address; blank is no search. Its words are kept in lower case, so the same words in any case are one page.
      const search = (q.q ?? "").trim().toLowerCase();
      if (search.length > MAX_SEARCH) throw new ApiError(400, "bad_query", `The search can be at most ${MAX_SEARCH} characters.`);
      const scopeKey = await viaUpstream(chain.scope());
      const scope: RomeScope = { networkId, key: scopeKey };
      const key = `rome-tokens:${networkId}:${scopeKey}:${states.join("+")}:${limit}:${q.cursor ?? ""}:${encodeURIComponent(search)}`;
      const { value, stale } = await viaUpstream(deps.cache.getOrLoadStale<RomeTokenPage>(key, ROME_TOKENS_TTL_SECONDS, async () => {
        const [rows, saved] = await Promise.all([deps.store.page(scope, { states, limit: limit + 1, after, search }), deps.store.checkpoint(scope)]);
        const shown = rows.slice(0, limit);
        const last = shown[shown.length - 1];
        return {
          romeNetworkId: networkId,
          tokens: shown.map((r): RomeToken => ({ romeNetworkId: networkId, originNetwork: r.originNetwork, originToken: r.originToken, address: r.wrapped, name: r.name, symbol: r.symbol, decimals: r.decimals, state: r.state })),
          next: rows.length > limit && last ? encodeCursor({ block: last.block, index: last.index, wrapped: last.wrapped }) : null,
          ready: Boolean(saved?.caughtUpAt) && !saved?.error,
          indexedTo: saved && saved.next > 0 ? saved.next : null,
          updatedAt: saved?.caughtUpAt ? saved.caughtUpAt.toISOString() : null,
        };
      }, LAST_GOOD_SECONDS));
      return { ...value, stale };
    },
  };
}

export type RomeTokensService = ReturnType<typeof createRomeTokens>;
