import type { Pool } from "pg";
import { MAX_LEAVES } from "../api/record.js";
import { AGGLAYER_RECORD_KIND } from "../api/registry.js";
import type { Cache } from "../db/cache.js";
import type { HistoryPage, NewTransfer, StageRecord, StatusView, Transfer, TransferStatus } from "./types.js";

/** Redis copy of a transfer's status. Short, and deleted on every write. */
export const STATUS_TTL_SECONDS = 5;
export const HISTORY_PAGE_SIZE = 20;

const COLUMNS = `id, direction, origin_network, destination_network, deposit_count, user_address, recipient_address,
  token_origin_network, token_address, amount, source_tx_hash, claim_tx_hash, status, needs_attention, attention_reason, created_at, updated_at,
  to_solana_wallet, from_solana_wallet, bridge_kind, leaf_type, data_hash, claim_after, posted, stages`;
const NOW_MS = "date_trunc('milliseconds', now())";

// The queries the indexes were made for; the performance test runs EXPLAIN on these exact strings.
// A wallet's transfers are the rows it acts on (user_address: the sender of a send, the receiver of a deposit) and the rows addressed to it (recipient_address: a send out of Rome to that wallet on another chain), so a wallet that
// comes back as the other side of a send still finds it. Each side reads its own index in order, a page long, and the two pages are merged: never a sort of every row of a wallet.
const sideOf = (column: "user_address" | "recipient_address", filter: string, cursor: boolean, limit: string): string =>
  `(SELECT ${COLUMNS} FROM transfers WHERE ${column} = $1${filter}${cursor ? " AND (created_at, id) < ($2::timestamptz, $3::uuid)" : ""} ORDER BY created_at DESC, id DESC LIMIT ${limit})`;
const bothSides = (filter: string, cursor: boolean): string => {
  const limit = cursor ? "$4" : "$2";
  return `SELECT ${COLUMNS} FROM (${sideOf("user_address", filter, cursor, limit)} UNION ${sideOf("recipient_address", filter, cursor, limit)}) t ORDER BY created_at DESC, id DESC LIMIT ${limit}`;
};
export const HISTORY_FIRST_SQL = bothSides("", false);
export const HISTORY_NEXT_SQL = bothSides("", true);
// The filtered Activity read (AGGLAYER_ACTIVITY_FILTERS): a filter column is in neither index (and the Solana split is a direction plus a flag, no column), so the filter never reaches an index. A page looks at no more than FILTER_WINDOW of the wallet's
// newest rows after the cursor: each side reads its own index in order with LIMIT FILTER_WINDOW, the two are merged and cut to the newest FILTER_WINDOW (`seen`, materialised so the filter cannot be pushed into the sides), and the filter runs on `seen` only.
// One statement returns the matching rows (at most the limit plus one) and, in every row, how many rows `seen` held and its last (created_at, id), so a page with no match can still say where to look next. No new index, no migration.
/** The most rows of a wallet one filtered page looks at after its cursor. */
export const FILTER_WINDOW = 1000;
/** One stored token key: the network the token was born on and its lowercase address. */
export interface TokenKey { network: number; address: string }
/**
 * The filters of an Activity list. A network id or "solana" for the two ends; a token is its stored pair (its origin network and its lowercase address), or the set of stored pairs that are one token (its bridgeable key, its legacy wrappers and its Rome copy).
 * `solana` is only for a list read for a Solana wallet: the wallet's Rome address and the Rome chain's network id. Its open deposit not yet marked to Solana (the list marks it after the read, `namedBy`) counts as to Solana in the filter, so the mark never changes what a filter finds.
 */
export interface ActivityFilter {
  from?: number | "solana" | undefined;
  to?: number | "solana" | undefined;
  token?: TokenKey | readonly TokenKey[] | undefined;
  solana?: { recipient: string; romeNetwork: number } | undefined;
}
/** A deposit that is not claimed yet (the status order puts these before `claimed`): the rows `markSolanaWallet` may still mark. */
const OPEN_DEPOSIT_SQL = "('sent', 'certified', 'settled', 'ready_to_claim')";
/** The fixed filter clauses of a filtered read, and its values in the order the clauses name them (`first` is the number of the first filter parameter). Only these fragments are ever assembled: every value is a bound parameter. */
function filterClauses(f: ActivityFilter, first: number): { sql: string; values: unknown[] } {
  const clauses: string[] = [];
  const values: unknown[] = [];
  const next = (v: unknown): string => {
    values.push(v);
    return `$${first + values.length - 1}`;
  };
  // A deposit to a Solana wallet: marked, or (a list for that wallet) open and addressed to the wallet, which the list marks after this read.
  const toSolana = (): string => {
    const s = f.solana;
    if (!s) return "(direction = 'in' AND to_solana_wallet)";
    return `(direction = 'in' AND (to_solana_wallet OR (leaf_type = 0 AND recipient_address = ${next(s.recipient)}::text AND destination_network = ${next(s.romeNetwork)}::bigint AND status IN ${OPEN_DEPOSIT_SQL})))`;
  };
  if (f.from === "solana") clauses.push("(direction = 'out' AND from_solana_wallet)");
  else if (f.from !== undefined) clauses.push(`(origin_network = ${next(f.from)}::bigint AND NOT (direction = 'out' AND from_solana_wallet))`);
  if (f.to === "solana") clauses.push(toSolana());
  else if (f.to !== undefined) clauses.push(`(destination_network = ${next(f.to)}::bigint AND NOT ${toSolana()})`);
  if (f.token) {
    const keys: readonly TokenKey[] = "network" in f.token ? [f.token] : f.token;
    if (keys.length === 1) clauses.push(`(leaf_type = 0 AND token_origin_network = ${next(keys[0]!.network)}::bigint AND token_address = ${next(keys[0]!.address)}::text)`);
    else clauses.push(`(leaf_type = 0 AND (token_origin_network, token_address) IN (SELECT * FROM unnest(${next(keys.map((k) => k.network))}::bigint[], ${next(keys.map((k) => k.address))}::text[])))`);
  }
  return { sql: clauses.length ? clauses.join(" AND ") : "true", values };
}
/**
 * Params: the wallet, [cursor time, cursor id], the window, the limit, then the filter values (see filterClauses). The rows are the matching rows newest first (none: one row whose transfer columns are null), each with
 * `seen_count` (how many rows the window held), `seen_created_at` and `seen_id` (the last of them, the oldest).
 */
export const filteredHistorySql = (cursor: boolean, filter: ActivityFilter): { sql: string; values: unknown[] } => {
  const window = cursor ? "$4" : "$2";
  const limit = cursor ? "$5" : "$3";
  const { sql: where, values } = filterClauses(filter, cursor ? 6 : 4);
  const sql = `WITH seen AS MATERIALIZED (SELECT ${COLUMNS} FROM (${sideOf("user_address", "", cursor, window)} UNION ${sideOf("recipient_address", "", cursor, window)}) t ORDER BY created_at DESC, id DESC LIMIT ${window}),
matched AS (SELECT ${COLUMNS} FROM seen WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ${limit}),
last_seen AS (SELECT count(*) OVER () AS seen_count, created_at AS seen_created_at, id AS seen_id FROM seen ORDER BY created_at ASC, id ASC LIMIT 1)
SELECT m.*, l.seen_count, l.seen_created_at, l.seen_id FROM (SELECT 1) one LEFT JOIN last_seen l ON true LEFT JOIN matched m ON true ORDER BY m.created_at DESC NULLS LAST, m.id DESC NULLS LAST`;
  return { sql, values };
};

// What needs the person: a row to claim, or a claimed row whose Solana receiver still has to move the tokens out of its Rome account (the
// worker leaves that one at claimed until they leave). The partial indexes transfers_claimable_idx and transfers_recipient_claimable_idx (migrations 3 and 13) serve this query; the status
// clause must stay identical to those indexes' predicate so the planner can prove an index applies. With Receive on, a deposit to Rome waits for its receiver:
// The worker moves it from settled to ready_to_claim, so it is listed here; this query and its index do not change (the claim route serves settled rows too).
const CLAIMABLE_FILTER = " AND (status = 'ready_to_claim' OR (status = 'claimed' AND to_solana_wallet))";
export const CLAIMABLE_SQL = bothSides(CLAIMABLE_FILTER, false);
export const CLAIMABLE_NEXT_SQL = bothSides(CLAIMABLE_FILTER, true);
// `status <> 'received'` repeats the partial index's own predicate. With a prepared statement the planner may not
// see the status value ($1), and without this clause it could not prove the index covers the query.
export const WORK_QUEUE_SQL = `SELECT ${COLUMNS} FROM transfers WHERE status = $1::transfer_status AND status <> 'received' ORDER BY updated_at, id LIMIT $2`;
// The same for one kind of leaf: the worker reads each kind in its own batch, so message rows that wait for their receiver's claim never push a token row out of its batch. The tokens read the same index and filter out the few messages;
// the messages have an index of their own (migration 14), whose predicate these clauses repeat so the planner can prove it applies (a message is rare: a scan of the status's rows would be a seq scan for most deployments).
export const WORK_QUEUE_TOKENS_SQL = `SELECT ${COLUMNS} FROM transfers WHERE status = $1::transfer_status AND status <> 'received' AND leaf_type = 0 ORDER BY updated_at, id LIMIT $2`;
export const WORK_QUEUE_MESSAGES_SQL = `SELECT ${COLUMNS} FROM transfers WHERE status = $1::transfer_status AND status <> 'received' AND leaf_type = 1 ORDER BY updated_at, id LIMIT $2`;
// The messages' queue after a position: the worker walks the open messages of a status in batches, from where its last batch ended, and never writes a row it only looked at (a write sets updated_at, and the feed shows every row again after its update).
export const WORK_QUEUE_MESSAGES_AFTER_SQL = `SELECT ${COLUMNS} FROM transfers WHERE status = $1::transfer_status AND status <> 'received' AND leaf_type = 1 AND (updated_at, id) > ($3::timestamptz, $4::uuid) ORDER BY updated_at, id LIMIT $2`;

// The messages API's lists (migration 16: partial indexes for message rows only). Every message query repeats the indexes' predicate (`leaf_type = 1`) so the planner can prove an index applies, and takes its optional filters as
// "$n IS NULL OR column = $n", which the planner removes once it knows the value. The anchors: the sender (the origin address, token_address on a message row), the receiver, a wallet (its rows and the rows addressed to it, each side on its own
// index, merged like the history), and the feed (every message in the order it was updated, oldest first, for a relayer that polls).
const MSG_FILTERS = ` AND ($2::bigint IS NULL OR origin_network = $2) AND ($3::bigint IS NULL OR destination_network = $3) AND ($4::text IS NULL OR status = $4::text::transfer_status)`;
const msgCursor = (n: number): string => ` AND (created_at, id) < ($${n}::timestamptz, $${n + 1}::uuid)`;
const msgOrder = "ORDER BY created_at DESC, id DESC";
/** Params: anchor, from, to, status, receiver, [cursor time, cursor id], limit. */
const msgBySender = (cursor: boolean): string =>
  `SELECT ${COLUMNS} FROM transfers WHERE leaf_type = 1 AND token_address = $1${MSG_FILTERS} AND ($5::text IS NULL OR recipient_address = $5)${cursor ? msgCursor(6) : ""} ${msgOrder} LIMIT $${cursor ? 8 : 6}`;
/** Params: anchor, from, to, status, [cursor time, cursor id], limit. */
const msgByReceiver = (cursor: boolean): string =>
  `SELECT ${COLUMNS} FROM transfers WHERE leaf_type = 1 AND recipient_address = $1${MSG_FILTERS}${cursor ? msgCursor(5) : ""} ${msgOrder} LIMIT $${cursor ? 7 : 5}`;
const msgSide = (column: "user_address" | "recipient_address", cursor: boolean, limit: string): string =>
  `(SELECT ${COLUMNS} FROM transfers WHERE leaf_type = 1 AND ${column} = $1${MSG_FILTERS}${cursor ? msgCursor(5) : ""} ${msgOrder} LIMIT ${limit})`;
const msgByWallet = (cursor: boolean): string => {
  const limit = cursor ? "$7" : "$5";
  return `SELECT ${COLUMNS} FROM (${msgSide("user_address", cursor, limit)} UNION ${msgSide("recipient_address", cursor, limit)}) t ${msgOrder} LIMIT ${limit}`;
};
export const MESSAGES_BY_SENDER_FIRST_SQL = msgBySender(false);
export const MESSAGES_BY_SENDER_NEXT_SQL = msgBySender(true);
export const MESSAGES_BY_RECEIVER_FIRST_SQL = msgByReceiver(false);
export const MESSAGES_BY_RECEIVER_NEXT_SQL = msgByReceiver(true);
export const MESSAGES_BY_WALLET_FIRST_SQL = msgByWallet(false);
export const MESSAGES_BY_WALLET_NEXT_SQL = msgByWallet(true);
/**
 * The feed: params are the cursor (time, id), from, to, status, sender, receiver, limit, settle (ms). Oldest first by (updated_at, id), the order of transfers_msg_feed_idx.
 * A row shows only once its time is `settle` ms old: a write that started before another but committed after it would otherwise land behind a cursor that has already passed it, and a poller would never see it.
 */
export const MESSAGES_FEED_SQL = `SELECT ${COLUMNS} FROM transfers WHERE leaf_type = 1 AND (updated_at, id) > ($1::timestamptz, $2::uuid) AND updated_at <= ${NOW_MS} - $9::int * interval '1 millisecond' AND ($3::bigint IS NULL OR origin_network = $3) AND ($4::bigint IS NULL OR destination_network = $4) AND ($5::text IS NULL OR status = $5::text::transfer_status) AND ($6::text IS NULL OR token_address = $6) AND ($7::text IS NULL OR recipient_address = $7) ORDER BY updated_at, id LIMIT $8`;
/** How old a row's update must be before the feed shows it (see MESSAGES_FEED_SQL): the longest a write can take between its start and its commit, which is the database's statement timeout (db/pool.ts), so no write commits behind a cursor already handed out. */
export const FEED_SETTLE_MS = 5000;

/** The filters every message list takes, all optional: the source and the destination network, and a status. */
export interface MessageFilters {
  from?: number | undefined;
  to?: number | undefined;
  status?: TransferStatus | undefined;
}

interface Row {
  id: string; direction: "out" | "in"; origin_network: string; destination_network: string; deposit_count: string; user_address: string;
  recipient_address: string; token_origin_network: string; token_address: string; amount: string; source_tx_hash: string;
  claim_tx_hash: string | null; status: TransferStatus; needs_attention: boolean; attention_reason: string | null; created_at: Date; updated_at: Date;
  to_solana_wallet: boolean; from_solana_wallet: boolean; bridge_kind: string; leaf_type: number; data_hash: string | null; claim_after: string | null; posted: boolean; stages: Partial<Record<TransferStatus, StageRecord>>;
}
/** A filtered read's row: the transfer's columns (all null when nothing matched) and what the window held. */
type FilteredRow = Row & { seen_count: string | number | null; seen_created_at: Date | null; seen_id: string | null };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// EVM addresses and hashes are stored lowercase so lookups match; a Solana address is case-sensitive.
const norm = (s: string): string => (s.startsWith("0x") ? s.toLowerCase() : s);
// user_address is a Rome address always (a Solana wallet is keccak256(pubkey)[12..32]). A base58 key would never match a lookup, so it is refused.
const normUser = (s: string): string => {
  if (!/^0x[0-9a-fA-F]{40}$/.test(s)) throw new Error("user_address must be a Rome address (0x and 40 hex digits)");
  return s.toLowerCase();
};

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** A page cursor: the last row's (created_at, id), opaque to the caller. Throws on one that is not ours. */
export function decodeCursor(cursor: string): [string, string] {
  let after: unknown;
  try {
    after = JSON.parse(Buffer.from(cursor, "base64url").toString());
  } catch {
    throw new Error("bad cursor");
  }
  if (!Array.isArray(after) || after.length !== 2 || !UUID.test(String(after[1])) || !ISO_TIME.test(String(after[0])) || Number.isNaN(Date.parse(String(after[0])))) throw new Error("bad cursor");
  return [String(after[0]), String(after[1])];
}
const encodeCursor = (last: { createdAt: Date; id: string }): string => Buffer.from(JSON.stringify([last.createdAt.toISOString(), last.id])).toString("base64url");
/** The feed's cursor: the last row's (updated_at, id). The same opaque shape as the list's. */
export const encodeFeedCursor = (last: { updatedAt: Date; id: string }): string => Buffer.from(JSON.stringify([last.updatedAt.toISOString(), last.id])).toString("base64url");
/** The lowest id: a feed started at a time (not at a cursor) reads every row updated after it. */
export const NIL_ID = "00000000-0000-0000-0000-000000000000";
/** A feed's start: a cursor from an earlier answer, or an ISO time (the rows updated after it). Throws on anything else. */
export function decodeSince(since: string): [string, string] {
  if (ISO_TIME.test(since) && !Number.isNaN(Date.parse(since))) return [new Date(since).toISOString(), NIL_ID];
  return decodeCursor(since);
}

function toTransfer(r: Row): Transfer {
  return {
    id: r["id"], direction: r["direction"], originNetwork: Number(r["origin_network"]), destinationNetwork: Number(r["destination_network"]),
    depositCount: Number(r["deposit_count"]), userAddress: r["user_address"], recipientAddress: r["recipient_address"],
    tokenOriginNetwork: Number(r["token_origin_network"]), tokenAddress: r["token_address"], amount: r["amount"],
    sourceTxHash: r["source_tx_hash"], claimTxHash: r["claim_tx_hash"], status: r["status"], needsAttention: r["needs_attention"],
    attentionReason: r["attention_reason"], createdAt: r["created_at"], updatedAt: r["updated_at"],
    toSolanaWallet: r["to_solana_wallet"], fromSolanaWallet: r["from_solana_wallet"], bridgeKind: r["bridge_kind"],
    leafType: r["leaf_type"] === 1 ? 1 : 0, dataHash: r["data_hash"], claimAfter: r["claim_after"] === null ? null : Number(r["claim_after"]), posted: r["posted"],
    // Postgres writes the time as +00:00; the API says ISO with Z.
    stages: Object.fromEntries(Object.entries(r["stages"]).map(([k, v]) => [k, { ...v, at: new Date(v.at).toISOString() }])),
  };
}

export function createTransferStore(pool: Pool, cache: Cache) {
  const statusKey = (id: string) => `transfer:status:${id}`;
  const one = async (sql: string, params: unknown[]): Promise<Transfer | null> => {
    const { rows } = await pool.query<Row>(sql, params);
    return rows[0] ? toTransfer(rows[0]) : null;
  };
  /** Every write ends here: the Redis copy is dropped so the next read is fresh. */
  const written = async (t: Transfer | null): Promise<Transfer | null> => {
    if (t) await cache.del(statusKey(t.id));
    return t;
  };

  /** One page of a wallet's rows by one of the two queries (first page, or after a cursor): a row more than the limit is read to know whether there is a next page. */
  const page = async (userAddress: string, opts: { limit?: number | undefined; cursor?: string | null | undefined }, first: string, next: string): Promise<HistoryPage> => {
    const limit = opts.limit ?? HISTORY_PAGE_SIZE;
    const user = normUser(userAddress);
    const after = opts.cursor ? decodeCursor(opts.cursor) : undefined;
    const { rows } = await pool.query<Row>(after ? next : first, after ? [user, after[0], after[1], limit + 1] : [user, limit + 1]);
    const items = rows.slice(0, limit).map(toTransfer);
    const last = items.at(-1);
    return { items, nextCursor: rows.length > limit && last ? encodeCursor(last) : null };
  };

  /**
 * One filtered page of a wallet's rows (see filteredHistorySql): the matches among the newest `window` rows after the cursor. `nextCursor` is the last returned row when more than a page matched; else the last row the window held when it was full
 * (a page may then be empty: look further back); else null. A wallet with fewer rows than the window gets the exact answer.
 */
  const filteredPage = async (userAddress: string, opts: { limit?: number | undefined; cursor?: string | null | undefined; window?: number | undefined }, filter: ActivityFilter): Promise<HistoryPage> => {
    const limit = opts.limit ?? HISTORY_PAGE_SIZE;
    const window = opts.window ?? FILTER_WINDOW;
    const user = normUser(userAddress);
    const after = opts.cursor ? decodeCursor(opts.cursor) : undefined;
    const { sql, values } = filteredHistorySql(Boolean(after), filter);
    const { rows } = await pool.query<FilteredRow>(sql, after ? [user, after[0], after[1], window, limit + 1, ...values] : [user, window, limit + 1, ...values]);
    const matched = rows.filter((r) => r.id !== null);
    const items = matched.slice(0, limit).map(toTransfer);
    const last = items.at(-1);
    if (matched.length > limit && last) return { items, nextCursor: encodeCursor(last) };
    const seen = rows[0];
    if (seen && seen.seen_created_at && seen.seen_id && Number(seen.seen_count) >= window) return { items, nextCursor: encodeCursor({ createdAt: seen.seen_created_at, id: seen.seen_id }) };
    return { items, nextCursor: null };
  };

  return {
    /** Inserts once per (origin network, deposit count). A replay returns the stored row and changes nothing. */
    async insert(n: NewTransfer): Promise<{ transfer: Transfer; created: boolean }> {
      const inserted = await one(
        `INSERT INTO transfers (direction, origin_network, destination_network, deposit_count, user_address, recipient_address,
           token_origin_network, token_address, amount, source_tx_hash, to_solana_wallet, from_solana_wallet, bridge_kind, leaf_type, data_hash, claim_after, posted, stages)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $18, jsonb_build_object('sent', jsonb_build_object('txHash', $10::text, 'at', COALESCE($17::timestamptz, ${NOW_MS})))) ON CONFLICT (origin_network, deposit_count) DO NOTHING RETURNING ${COLUMNS}`,
        [n.direction, n.originNetwork, n.destinationNetwork, n.depositCount, normUser(n.userAddress), norm(n.recipientAddress),
          n.tokenOriginNetwork, norm(n.tokenAddress), n.amount, norm(n.sourceTxHash), n.toSolanaWallet ?? false, n.fromSolanaWallet ?? false, n.bridgeKind ?? AGGLAYER_RECORD_KIND,
          n.leafType ?? 0, n.dataHash ?? null, n.claimAfter ?? null, n.sentAt ?? null, n.posted ?? false],
      );
      if (inserted) return { transfer: inserted, created: true };
      const existing = await one(`SELECT ${COLUMNS} FROM transfers WHERE origin_network = $1 AND deposit_count = $2`, [n.originNetwork, n.depositCount]);
      return { transfer: existing as Transfer, created: false };
    },

    get: (id: string): Promise<Transfer | null> => (UUID.test(id) ? one(`SELECT ${COLUMNS} FROM transfers WHERE id = $1`, [id]) : Promise.resolve(null)),

    /** The status page read: Redis for 5 seconds, then Postgres. */
    getStatus(id: string): Promise<StatusView | null> {
      if (!UUID.test(id)) return Promise.resolve(null);
      return cache.getOrLoad<StatusView>(statusKey(id), STATUS_TTL_SECONDS, async () => {
        const t = await one(`SELECT ${COLUMNS} FROM transfers WHERE id = $1`, [id]);
        return t && { status: t.status, needsAttention: t.needsAttention, claimTxHash: t.claimTxHash, updatedAt: t.updatedAt.toISOString() };
      });
    },

    /**
 * Moves a transfer to a later status and records the stage: its transaction hash (`txHash`, else `claimTxHash`) and time (`at`, else now),
 * plus `extra` fields. Null when the transfer is missing or already at or past that status.
 */
    async advance(id: string, status: TransferStatus, patch: { claimTxHash?: string; txHash?: string | null; at?: Date; extra?: Record<string, string> } = {}): Promise<Transfer | null> {
      if (!UUID.test(id)) return null;
      const stageTx = patch.txHash === undefined ? patch.claimTxHash : patch.txHash;
      return written(
        await one(
          `UPDATE transfers SET status = $2::text::transfer_status, claim_tx_hash = COALESCE($3, claim_tx_hash), needs_attention = false,
             attention_reason = NULL, updated_at = ${NOW_MS},
             stages = stages || jsonb_build_object($2::text, jsonb_build_object('txHash', $4::text, 'at', COALESCE($5::timestamptz, ${NOW_MS})) || $6::jsonb)
           WHERE id = $1 AND status < $2::text::transfer_status RETURNING ${COLUMNS}`,
          [id, status, patch.claimTxHash === undefined ? null : norm(patch.claimTxHash), stageTx == null ? null : norm(stageTx), patch.at ?? null, JSON.stringify(patch.extra ?? {})],
        ),
      );
    },

    /** Sets the Solana-receiver flag on a row not yet claimed, once. Null when the row is missing, already flagged or claimed. */
    async markSolanaWallet(id: string): Promise<Transfer | null> {
      if (!UUID.test(id)) return null;
      return written(
        await one(`UPDATE transfers SET to_solana_wallet = true, updated_at = ${NOW_MS} WHERE id = $1 AND NOT to_solana_wallet AND status < 'claimed' RETURNING ${COLUMNS}`, [id]),
      );
    },

    /** Marks a row as posted through the page or the API (POST /v1/transfers), with or without the Solana hint, once. Null when the row is missing or already marked. Leaves updated_at alone: it is no change the worker's queue or a feed shows. */
    async markPosted(id: string): Promise<Transfer | null> {
      if (!UUID.test(id)) return null;
      return written(await one(`UPDATE transfers SET posted = true WHERE id = $1 AND NOT posted RETURNING ${COLUMNS}`, [id]));
    },

    /**
 * How many sends the worker's hot key made since `since` (a claim that landed, `by: "worker"` on its claimed stage, or one that mined and reverted, the same marker on the ready_to_claim stage written after it), optionally to one recipient.
 * Counted from the stage records, so a restart of the worker loses nothing. `updated_at` is only a cheap first cut: a row's stage can never be newer than its last write.
 */
    async workerSends(since: Date, recipient?: string): Promise<number> {
      const sent = (stage: string) => `(CASE WHEN stages->'${stage}'->>'by' = 'worker' AND (stages->'${stage}'->>'at')::timestamptz >= $1 THEN 1 ELSE 0 END)`;
      const { rows } = await pool.query<{ n: string | null }>(
        `SELECT sum(${sent("claimed")} + ${sent("ready_to_claim")}) AS n FROM transfers WHERE updated_at >= $1 AND ($2::text IS NULL OR recipient_address = $2)`,
        [since, recipient === undefined ? null : norm(recipient)],
      );
      return Number(rows[0]?.n ?? 0);
    },

    /** Sets the Solana-sender flag (display only, so at any status), once. Null when the row is missing or already flagged. */
    async markFromSolanaWallet(id: string): Promise<Transfer | null> {
      if (!UUID.test(id)) return null;
      return written(
        await one(`UPDATE transfers SET from_solana_wallet = true, updated_at = ${NOW_MS} WHERE id = $1 AND NOT from_solana_wallet RETURNING ${COLUMNS}`, [id]),
      );
    },

    /** Moves a row to the back of its status's queue after a failed try, so a stuck row does not hold the batch. */
    async touch(id: string): Promise<void> {
      if (UUID.test(id)) await pool.query(`UPDATE transfers SET updated_at = ${NOW_MS} WHERE id = $1`, [id]);
    },

    /** Takes the "needs attention" flag off a row that stays at its status: the worker's reads work again. Null when the row is missing or not flagged. */
    async clearAttention(id: string): Promise<Transfer | null> {
      if (!UUID.test(id)) return null;
      return written(
        await one(`UPDATE transfers SET needs_attention = false, attention_reason = NULL, updated_at = ${NOW_MS} WHERE id = $1 AND needs_attention RETURNING ${COLUMNS}`, [id]),
      );
    },

    /** Flags a transfer the worker could not move ("needs attention"). The status stays where it is. */
    async markAttention(id: string, reason: string): Promise<Transfer | null> {
      if (!UUID.test(id)) return null;
      return written(
        await one(`UPDATE transfers SET needs_attention = true, attention_reason = $2, updated_at = ${NOW_MS} WHERE id = $1 RETURNING ${COLUMNS}`, [id, reason]),
      );
    },

    /**
 * One wallet's transfers (as the one that acts on them or the one they are addressed to), newest first, a page at a time. With a `filter` the read is the bounded one (filteredHistorySql); `window` (default FILTER_WINDOW) is for tests.
 * Without one, it is the plain page read, unchanged.
 */
    async history(userAddress: string, opts: { limit?: number; cursor?: string | null; filter?: ActivityFilter | undefined; window?: number } = {}): Promise<HistoryPage> {
      const { filter } = opts;
      if (filter && (filter.from !== undefined || filter.to !== undefined || filter.token !== undefined)) return filteredPage(userAddress, opts, filter);
      return page(userAddress, opts, HISTORY_FIRST_SQL, HISTORY_NEXT_SQL);
    },

    /** One wallet's transfers that need the person (see CLAIMABLE_SQL), newest first, a page at a time. */
    claimablePage(userAddress: string, opts: { limit?: number; cursor?: string | null } = {}): Promise<HistoryPage> {
      return page(userAddress, opts, CLAIMABLE_SQL, CLAIMABLE_NEXT_SQL);
    },

    /**
 * The message rows (leaf type 1) of one anchor, newest first, a page at a time: of a sender (the origin address; `receiver` narrows it), of a receiver, or of a wallet (the rows it acts on and the rows addressed to it).
 * Addresses are Rome addresses. A row more than the limit is read to know whether there is a next page.
 */
    async messagePage(q: ({ sender: string; receiver?: string | undefined } | { receiver: string; sender?: undefined } | { wallet: string }) & MessageFilters & { limit: number; cursor?: string | null | undefined }): Promise<HistoryPage> {
      const after = q.cursor ? decodeCursor(q.cursor) : undefined;
      const filters = [q.from ?? null, q.to ?? null, q.status ?? null];
      const tail = after ? [after[0], after[1], q.limit + 1] : [q.limit + 1];
      let sql: string;
      let params: unknown[];
      if ("wallet" in q) {
        sql = after ? MESSAGES_BY_WALLET_NEXT_SQL : MESSAGES_BY_WALLET_FIRST_SQL;
        params = [normUser(q.wallet), ...filters, ...tail];
      } else if (q.sender !== undefined) {
        sql = after ? MESSAGES_BY_SENDER_NEXT_SQL : MESSAGES_BY_SENDER_FIRST_SQL;
        params = [norm(q.sender), ...filters, q.receiver === undefined ? null : norm(q.receiver), ...tail];
      } else {
        sql = after ? MESSAGES_BY_RECEIVER_NEXT_SQL : MESSAGES_BY_RECEIVER_FIRST_SQL;
        params = [norm(q.receiver), ...filters, ...tail];
      }
      const { rows } = await pool.query<Row>(sql, params);
      const items = rows.slice(0, q.limit).map(toTransfer);
      const last = items.at(-1);
      return { items, nextCursor: rows.length > q.limit && last ? encodeCursor(last) : null };
    },

    /**
 * The message feed: the rows updated after `since` (a cursor or an ISO time), oldest first, a page of `limit`. `next` is the cursor to poll with: the last row's, or `since` again when there is nothing new.
 * A row that changes shows again after its change (it is read by when it was updated), so a poller never misses a change and sees a row once per change. A change shows once it is FEED_SETTLE_MS old.
 */
    async messageFeed(q: MessageFilters & { since: string; sender?: string | undefined; receiver?: string | undefined; limit: number; /** Test only: the settle window, in ms. */ settleMs?: number }): Promise<{ items: Transfer[]; next: string }> {
      const from = decodeSince(q.since);
      const { rows } = await pool.query<Row>(MESSAGES_FEED_SQL, [from[0], from[1], q.from ?? null, q.to ?? null, q.status ?? null, q.sender === undefined ? null : norm(q.sender), q.receiver === undefined ? null : norm(q.receiver), q.limit, q.settleMs ?? FEED_SETTLE_MS]);
      const items = rows.map(toTransfer);
      const last = items.at(-1);
      return { items, next: last ? encodeFeedCursor(last) : Buffer.from(JSON.stringify(from)).toString("base64url") };
    },

    /** The leaves one deposit transaction made (a token, a message, or both): the token first, then by deposit. Served by transfers_source_tx_idx. */
    async bySourceTx(txHash: string): Promise<Transfer[]> {
      return (await pool.query<Row>(`SELECT ${COLUMNS} FROM transfers WHERE source_tx_hash = $1 ORDER BY leaf_type, deposit_count LIMIT ${MAX_LEAVES}`, [norm(txHash)])).rows.map(toTransfer);
    },

    /**
 * The worker's tick for one status: that status's open transfers, least recently updated first. "received" is never open. `leafType`: only the tokens (0) or only the messages (1).
 * `after` (messages only): only the rows after that (updated_at, id), so the worker can walk the messages in batches without writing the rows it only looked at.
 */
    async workQueue(status: TransferStatus, limit: number, leafType?: 0 | 1, after?: { updatedAt: Date; id: string }): Promise<Transfer[]> {
      if (status === "received") return [];
      if (after && leafType === 1) return (await pool.query<Row>(WORK_QUEUE_MESSAGES_AFTER_SQL, [status, limit, after.updatedAt, after.id])).rows.map(toTransfer);
      const sql = leafType === undefined ? WORK_QUEUE_SQL : leafType === 0 ? WORK_QUEUE_TOKENS_SQL : WORK_QUEUE_MESSAGES_SQL;
      return (await pool.query<Row>(sql, [status, limit])).rows.map(toTransfer);
    },
  };
}

export type TransferStore = ReturnType<typeof createTransferStore>;
