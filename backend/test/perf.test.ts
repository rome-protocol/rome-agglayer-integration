import { describe, expect, it } from "vitest";
import { migrateUp } from "../src/db/migrate.js";
import {
  FILTER_WINDOW, filteredHistorySql, type ActivityFilter,
  CLAIMABLE_NEXT_SQL, CLAIMABLE_SQL, HISTORY_FIRST_SQL, HISTORY_NEXT_SQL, MESSAGES_BY_RECEIVER_FIRST_SQL, MESSAGES_BY_RECEIVER_NEXT_SQL, MESSAGES_BY_SENDER_FIRST_SQL, MESSAGES_BY_SENDER_NEXT_SQL, MESSAGES_BY_WALLET_FIRST_SQL,
  MESSAGES_BY_WALLET_NEXT_SQL, MESSAGES_FEED_SQL, WORK_QUEUE_MESSAGES_AFTER_SQL, WORK_QUEUE_MESSAGES_SQL, WORK_QUEUE_SQL, WORK_QUEUE_TOKENS_SQL,
} from "../src/transfers/store.js";
import { haveServices, useTestDb } from "./helpers.js";

interface Plan { "Node Type": string; "Index Name"?: string; "Plan Rows"?: number; Plans?: Plan[] }
const walk = (p: Plan): Plan[] => [p, ...(p.Plans ?? []).flatMap(walk)];

describe.skipIf(!haveServices)("performance with 100k rows", () => {
  const db = useTestDb();

  async function explain(sql: string, params: unknown[]): Promise<Plan[]> {
    const { rows } = await db.pool().query<{ "QUERY PLAN": [{ Plan: Plan }] }>(`EXPLAIN (FORMAT JSON) ${sql}`, params);
    return walk(rows[0]!["QUERY PLAN"][0].Plan);
  }
  async function p95(sql: string, params: unknown[]): Promise<number> {
    const times: number[] = [];
    for (let i = 0; i < 100; i++) {
      const t = performance.now();
      await db.pool().query(sql, params);
      times.push(performance.now() - t);
    }
    return times.sort((a, b) => a - b)[94]!;
  }

  it("history and the worker queue use their indexes and answer under 20 ms (p95), with a large open set per status", async () => {
    await migrateUp(db.pool());
    // 100k rows over 2,000 wallets; about 1% are still open, the rest received.
    await db.pool().query(`
      INSERT INTO transfers (direction, origin_network, destination_network, deposit_count, user_address, recipient_address,
                             token_origin_network, token_address, amount, source_tx_hash, status, created_at, updated_at)
      SELECT 'out', 1, 0, n, 'user' || (n % 2000), '0xabc', 1, '0x0', 1000, '0x' || n,
             CASE WHEN n % 100 = 0 THEN 'settled' ELSE 'received' END::transfer_status,
             '2026-01-01'::timestamptz + n * interval '1 second', '2026-01-01'::timestamptz + n * interval '1 second'
      FROM generate_series(1, 100000) AS n`);
    // The open set is large per status: wallets that never press Move keep rows open indefinitely.
    await db.pool().query(`
      INSERT INTO transfers (direction, origin_network, destination_network, deposit_count, user_address, recipient_address,
                             token_origin_network, token_address, amount, source_tx_hash, status, created_at, updated_at)
      SELECT 'in', 1, 0, n, 'user' || (n % 2000), '0xabc', 1, '0x0', 1000, '0x' || n,
             (ARRAY['in_rome_account', 'in_rome_account', 'in_rome_account', 'in_rome_account', 'in_rome_account',
                    'in_rome_account', 'in_rome_account', 'in_rome_account', 'sent', 'ready_to_claim'])[1 + n % 10]::transfer_status,
             '2026-02-01'::timestamptz + (n % 997) * interval '1 second', '2026-02-01'::timestamptz + (n % 997) * interval '1 second'
      FROM generate_series(200001, 225000) AS n`);
    // A few thousand messages in one status (the worker reads them in a batch of their own), of wallets the history cases do not read.
    await db.pool().query(`
      INSERT INTO transfers (direction, origin_network, destination_network, deposit_count, user_address, recipient_address,
                             token_origin_network, token_address, amount, source_tx_hash, status, leaf_type, data_hash, created_at, updated_at)
      SELECT 'in', 5, 0, n, 'msguser' || (n % 50), 'msgreceiver' || (n % 50), 5, 'msgsender' || (n % 50), 0, '0x' || n, 'settled'::transfer_status, 1, '0x' || repeat('9', 64),
             '2026-02-01'::timestamptz + (n % 997) * interval '1 second', '2026-02-01'::timestamptz + (n % 997) * interval '1 second'
      FROM generate_series(1, 3000) AS n`);
    // The statistics target 10000 samples 3M rows, more than the table holds, so ANALYZE reads every row and the planner's estimates (and the plans) are the same on every run.
    await db.pool().query("SET default_statistics_target = 10000; ANALYZE transfers; RESET default_statistics_target");

    const cursor = ["2026-01-01T20:00:00Z", "00000000-0000-4000-8000-000000000000"];
    // A wallet's list reads the sender's index and the recipient's, a page each, and merges the two pages: a sort of at most two pages, never of a wallet's rows. '0xabc' is the recipient of every row here (a very large recipient set).
    const sides = ["transfers_user_created_idx", "transfers_recipient_created_idx"];
    const claimSides = ["transfers_claimable_idx", "transfers_recipient_claimable_idx"];
    const cases: [string, string, unknown[], string[], boolean][] = [
      ["history first page", HISTORY_FIRST_SQL, ["user42", 21], sides, true],
      ["history next page", HISTORY_NEXT_SQL, ["user42", ...cursor, 21], sides, true],
      ["history of a recipient of every row", HISTORY_FIRST_SQL, ["0xabc", 21], sides, true],
      ["history next page of that recipient", HISTORY_NEXT_SQL, ["0xabc", ...cursor, 21], sides, true],
      ["claimable", CLAIMABLE_SQL, ["user42", 21], claimSides, true],
      ["claimable next page", CLAIMABLE_NEXT_SQL, ["user42", ...cursor, 21], claimSides, true],
      ["claimable of a recipient of every row", CLAIMABLE_SQL, ["0xabc", 21], claimSides, true],
      ...(["sent", "settled", "ready_to_claim", "in_rome_account"] as const).map(
        (status): [string, string, unknown[], string[], boolean] => [`worker queue (${status})`, WORK_QUEUE_SQL, [status, 50], ["transfers_active_idx"], false],
      ),
      ...(["sent", "settled", "ready_to_claim", "in_rome_account"] as const).flatMap((status): [string, string, unknown[], string[], boolean][] => [
        [`worker queue of tokens (${status})`, WORK_QUEUE_TOKENS_SQL, [status, 50], ["transfers_active_idx"], false],
        [`worker queue of messages (${status})`, WORK_QUEUE_MESSAGES_SQL, [status, 50], ["transfers_active_message_idx"], true],
        [`worker queue of messages after a position (${status})`, WORK_QUEUE_MESSAGES_AFTER_SQL, [status, 50, "2026-02-01T00:10:00.000Z", "00000000-0000-0000-0000-000000000000"], ["transfers_active_message_idx"], true],
      ]),
    ];
    // The messages API's lists and feed (migration 16): each reads an index of message rows only, in order, a page long: no list or feed query is a Seq Scan. The 3,000 messages above are of 50 senders, 50 receivers and 50 accounts.
    // A wallet's list reads the user index and the receiver index and merges two pages (a sort of at most two pages, and the one that makes the union distinct).
    const feedFrom = ["2026-02-01T00:10:00.000Z", "00000000-0000-0000-0000-000000000000"];
    const messageCases: [string, string, unknown[], string[], boolean][] = [
      ["messages of a sender", MESSAGES_BY_SENDER_FIRST_SQL, ["msgsender7", null, null, null, null, 21], ["transfers_msg_sender_idx"], false],
      ["messages of a sender, filtered", MESSAGES_BY_SENDER_FIRST_SQL, ["msgsender7", 5, 0, "settled", null, 21], [], true],
      ["messages of a sender, next page", MESSAGES_BY_SENDER_NEXT_SQL, ["msgsender7", null, null, null, null, ...cursor, 21], ["transfers_msg_sender_idx"], false],
      ["messages of a receiver", MESSAGES_BY_RECEIVER_FIRST_SQL, ["msgreceiver7", null, null, null, 21], ["transfers_msg_receiver_idx"], false],
      ["messages of a receiver, filtered", MESSAGES_BY_RECEIVER_FIRST_SQL, ["msgreceiver7", 5, 0, "settled", 21], [], true],
      ["messages of a receiver, next page", MESSAGES_BY_RECEIVER_NEXT_SQL, ["msgreceiver7", null, null, null, ...cursor, 21], ["transfers_msg_receiver_idx"], false],
      ["messages of a wallet", MESSAGES_BY_WALLET_FIRST_SQL, ["msguser7", null, null, null, 21], ["transfers_msg_user_idx", "transfers_msg_receiver_idx"], true],
      ["messages of a wallet, filtered, next page", MESSAGES_BY_WALLET_NEXT_SQL, ["msguser7", 5, 0, "settled", ...cursor, 21], [], true],
      ["messages feed", MESSAGES_FEED_SQL, [...feedFrom, null, null, null, null, null, 21, 1000], ["transfers_msg_feed_idx"], false],
      // With filters (a network, a status) the planner may read another index of message rows (by network, or the worker's) and sort what matches: those cases check only that nothing is a Seq Scan and that at most two sorts happen.
      ["messages feed, filtered", MESSAGES_FEED_SQL, [...feedFrom, 5, 0, "settled", null, null, 21, 1000], [], true],
    ];
    cases.push(...messageCases);
    for (const [name, sql, params, indexes, merged] of cases) {
      const nodes = await explain(sql, params);
      for (const index of indexes) expect(nodes.map((n) => n["Index Name"]), name).toContain(index);
      expect(nodes.map((n) => n["Node Type"]), name).not.toContain("Seq Scan");
      // An index that does not serve the ORDER BY shows up as a sort over every row it matches. Only a sort of more than two pages is counted: a wallet's list sorts the merge of its two pages (at most 2 x 21 rows), and a sort over a near-empty side is no harm. Never sort a wallet's whole set.
      const sorts = nodes.filter((n) => (n["Node Type"] === "Sort" || n["Node Type"] === "Incremental Sort") && (n["Plan Rows"] ?? 0) > 2 * 21);
      expect(sorts.length, `${name}: ${nodes.map((n) => n["Node Type"] + (n["Index Name"] ? `(${n["Index Name"]})` : "") + (n["Plan Rows"] !== undefined ? `[${n["Plan Rows"]}]` : "")).join(" > ")}`).toBeLessThanOrEqual(merged ? 2 : 0);
      expect(await p95(sql, params), name).toBeLessThan(20);
    }

    // The filtered Activity read (AGGLAYER_ACTIVITY_FILTERS): each side is an Index Scan on its existing index under a LIMIT of FILTER_WINDOW rows, no Seq Scan anywhere, and the filter runs on the window only, so a filter that matches nothing costs the same
    // as one that matches everything. '0xabc' is the recipient of every row (125k+), the worst case; every filter below matches none of its rows.
    const filteredCases: [string, ActivityFilter][] = [
      ["from solana", { from: "solana" }], ["to a chain never used", { to: 4242 }], ["a token never sent", { token: { network: 9, address: "0x" + "ee".repeat(20) } }],
      ["all three together", { from: "solana", to: 4242, token: { network: 9, address: "0x" + "ee".repeat(20) } }],
      ["from the Rome chain to nowhere", { from: 1, to: 4242 }],
    ];
    for (const [name, filter] of filteredCases) {
      for (const [page, cursorOn] of [["first page", false], ["next page", true]] as const) {
        const { sql, values } = filteredHistorySql(cursorOn, filter);
        for (const wallet of ["0xabc", "user42"]) {
          const params = cursorOn ? [wallet, ...cursor, FILTER_WINDOW, 21, ...values] : [wallet, FILTER_WINDOW, 21, ...values];
          const label = `filtered ${name}, ${page}, ${wallet}`;
          const nodes = await explain(sql, params);
          const kinds = nodes.map((n) => n["Node Type"] + (n["Index Name"] ? `(${n["Index Name"]})` : "") + (n["Plan Rows"] !== undefined ? `[${n["Plan Rows"]}]` : "")).join(" > ");
          for (const index of sides) expect(nodes.map((n) => n["Index Name"]), `${label}: ${kinds}`).toContain(index);
          expect(nodes.map((n) => n["Node Type"]), `${label}: ${kinds}`).not.toContain("Seq Scan");
          // The window's own LIMIT sits over each side (a child of a Limit shows its whole estimate, so the plan's row counts say nothing here; the limit node does).
          expect(nodes.filter((n) => n["Node Type"] === "Limit").length, `${label}: ${kinds}`).toBeGreaterThanOrEqual(3);
          expect(await p95(sql, params), label).toBeLessThan(20);
        }
      }
    }
  });
});
