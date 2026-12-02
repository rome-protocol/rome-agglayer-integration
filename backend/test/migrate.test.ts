import { describe, expect, it } from "vitest";
import { migrateDown, migrateUp, LOCK_ID } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { haveServices, useTestDb } from "./helpers.js";

describe.skipIf(!haveServices)("migrations", () => {
  const db = useTestDb();
  const tables = async () =>
    (await db.pool().query<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'")).rows.map((r) => r.t);

  it("up creates the transfers table and its indexes, and a second up does nothing", async () => {
    expect(await migrateUp(db.pool())).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(await migrateUp(db.pool())).toEqual([]);
    const { rows } = await db.pool().query<{ indexname: string; indexdef: string }>(
      "SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'transfers'",
    );
    const defs = Object.fromEntries(rows.map((r) => [r.indexname, r.indexdef]));
    expect(defs["transfers_user_created_idx"]).toMatch(/\(user_address, created_at DESC/);
    expect(defs["transfers_active_idx"]).toMatch(/\(status, updated_at, id\) WHERE/);
    expect(defs["transfers_claimable_idx"]).toMatch(/\(user_address, created_at DESC, id DESC\) WHERE/);
    expect(defs["transfers_recipient_created_idx"]).toMatch(/\(recipient_address, created_at DESC, id DESC\)/);
    expect(defs["transfers_recipient_claimable_idx"]).toMatch(/\(recipient_address, created_at DESC, id DESC\) WHERE/);
    expect(defs["transfers_msg_sender_idx"]).toMatch(/\(token_address, created_at DESC, id DESC\) WHERE \(leaf_type = 1\)/);
    expect(defs["transfers_msg_receiver_idx"]).toMatch(/\(recipient_address, created_at DESC, id DESC\) WHERE \(leaf_type = 1\)/);
    expect(defs["transfers_msg_user_idx"]).toMatch(/\(user_address, created_at DESC, id DESC\) WHERE \(leaf_type = 1\)/);
    expect(defs["transfers_msg_feed_idx"]).toMatch(/\(updated_at, id\) WHERE \(leaf_type = 1\)/);
    expect(Object.keys(defs).sort()).toEqual(["transfers_active_idx", "transfers_active_message_idx", "transfers_claimable_idx", "transfers_deposit_key", "transfers_msg_feed_idx", "transfers_msg_receiver_idx", "transfers_msg_sender_idx", "transfers_msg_user_idx", "transfers_pkey", "transfers_recipient_claimable_idx", "transfers_recipient_created_idx", "transfers_source_tx_idx", "transfers_user_created_idx"]);
    expect(defs["transfers_source_tx_idx"]).toMatch(/\(source_tx_hash\)/);
    expect(defs["transfers_deposit_key"]).toMatch(/UNIQUE.*\(origin_network, deposit_count\)/);
  });

  it("down removes the posted column, then the message columns and the source transaction index, then the index by origin, then the index of tokens on a Rome chain and its scan positions, the fallback counts, the requester logos and their nonces, the mint logos, the bridge kind, the from-solana-wallet column, the added tokens, the claimable index, then the worker's stages, then the table and the status type, and up works again", async () => {
    expect(await tables()).toEqual(expect.arrayContaining(["mint_logos", "requester_logos", "logo_nonces", "receive_fallbacks", "rome_tokens", "rome_scan", "reports"]));
    expect(await migrateDown(db.pool())).toEqual([17]);
    expect((await db.pool().query("SELECT 1 FROM information_schema.columns WHERE table_name = 'transfers' AND column_name = 'posted'")).rows).toEqual([]);
    expect(await migrateDown(db.pool())).toEqual([16]);
    expect((await db.pool().query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename = 'transfers' AND indexname LIKE 'transfers_msg_%'")).rows).toEqual([]);
    expect(await migrateDown(db.pool())).toEqual([15]);
    expect(await tables()).not.toContain("reports");
    expect(await migrateDown(db.pool())).toEqual([14]);
    expect((await db.pool().query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename = 'transfers' AND indexname = 'transfers_active_message_idx'")).rows).toEqual([]);
    expect(await migrateDown(db.pool())).toEqual([13]);
    expect(await tables()).not.toContain("scan_positions");
    expect((await db.pool().query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename = 'transfers' AND indexname LIKE 'transfers_recipient%'")).rows).toEqual([]);
    expect(await migrateDown(db.pool())).toEqual([12]);
    const leafColumns = async () => (await db.pool().query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name = 'transfers' AND column_name IN ('leaf_type', 'data_hash', 'claim_after')")).rows;
    expect(await leafColumns()).toEqual([]);
    expect(await migrateDown(db.pool())).toEqual([11]);
    expect(await migrateDown(db.pool())).toEqual([10]);
    expect(await tables()).not.toContain("rome_tokens");
    expect(await tables()).not.toContain("rome_scan");
    expect(await migrateDown(db.pool())).toEqual([9]);
    expect(await tables()).not.toContain("receive_fallbacks");
    expect(await migrateDown(db.pool())).toEqual([8]);
    expect(await tables()).not.toContain("requester_logos");
    expect(await tables()).not.toContain("logo_nonces");
    expect(await migrateDown(db.pool())).toEqual([7]);
    expect(await tables()).not.toContain("mint_logos");
    expect(await migrateDown(db.pool())).toEqual([6]);
    expect(await migrateDown(db.pool())).toEqual([5]);
    expect(await migrateDown(db.pool())).toEqual([4]);
    expect(await tables()).not.toContain("added_tokens");
    expect(await migrateDown(db.pool())).toEqual([3]);
    expect(await migrateDown(db.pool())).toEqual([2]);
    expect(await tables()).toContain("transfers");
    expect((await db.pool().query("SELECT unnest(enum_range(NULL::transfer_status))::text AS s")).rows.map((r) => r.s)).toEqual(["sent", "settled", "ready_to_claim", "in_rome_account", "received"]);
    expect(await migrateDown(db.pool())).toEqual([1]);
    expect(await tables()).not.toContain("transfers");
    const { rowCount } = await db.pool().query("SELECT 1 FROM pg_type WHERE typname = 'transfer_status'");
    expect(rowCount).toBe(0);
    expect(await migrateUp(db.pool())).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(await tables()).toContain("transfers");
    expect(await tables()).toContain("added_tokens");
    expect(await tables()).toContain("mint_logos");
    expect(await tables()).toEqual(expect.arrayContaining(["rome_tokens", "rome_scan"]));
  });

  it("migration 9 keeps a count per day and kind, and nothing else: no wallet, no address", async () => {
    const cols = (await db.pool().query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name = 'receive_fallbacks' ORDER BY ordinal_position")).rows.map((r) => r.column_name);
    expect(cols).toEqual(["day", "kind", "count"]);
    await expect(db.pool().query("INSERT INTO receive_fallbacks (day, kind, count) VALUES ('2026-11-03', 'other', 1)")).rejects.toThrow();
  });

  it("migration 5 adds from_solana_wallet to an empty table and to one with rows, which stay false", async () => {
    const column = async () => (await db.pool().query<{ is_nullable: string; column_default: string }>(
      "SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name = 'transfers' AND column_name = 'from_solana_wallet'")).rows[0];
    await migrateDown(db.pool(), 17);
    expect(await column()).toBeUndefined();
    // Empty table.
    expect(await migrateUp(db.pool())).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect(await column()).toEqual({ is_nullable: "NO", column_default: "false" });
    // Populated table: rows written before the column keep working and read false.
    await migrateDown(db.pool(), 13);
    const user = "0x00000000000000000000000000000000000000f1";
    await db.pool().query(
      `INSERT INTO transfers (direction, origin_network, destination_network, deposit_count, user_address, recipient_address, token_origin_network, token_address, amount, source_tx_hash)
       VALUES ('out', 7, 9, 1, $1, $1, 7, $1, '1', '0x01'), ('in', 9, 7, 2, $1, $1, 9, $1, '2', '0x02')`, [user]);
    expect(await migrateUp(db.pool())).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    const { rows } = await db.pool().query("SELECT from_solana_wallet FROM transfers WHERE user_address = $1", [user]);
    expect(rows).toEqual([{ from_solana_wallet: false }, { from_solana_wallet: false }]);
    await db.pool().query("DELETE FROM transfers WHERE user_address = $1", [user]);
  });

  it("migration 6 gives every earlier row the AggLayer bridge kind", async () => {
    await migrateDown(db.pool(), 12);
    const user = "0x00000000000000000000000000000000000000f2";
    await db.pool().query(
      `INSERT INTO transfers (direction, origin_network, destination_network, deposit_count, user_address, recipient_address, token_origin_network, token_address, amount, source_tx_hash)
       VALUES ('out', 7, 9, 11, $1, $1, 7, $1, '1', '0x03')`, [user]);
    expect(await migrateUp(db.pool())).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
    const { rows } = await db.pool().query("SELECT bridge_kind FROM transfers WHERE user_address = $1", [user]);
    expect(rows).toEqual([{ bridge_kind: "agglayer" }]);
    await db.pool().query("DELETE FROM transfers WHERE user_address = $1", [user]);
  });

  it("migration 12 makes every earlier row a token, with no message data, and refuses a malformed one", async () => {
    await migrateDown(db.pool(), 6);
    const user = "0x00000000000000000000000000000000000000f3";
    await db.pool().query(
      `INSERT INTO transfers (direction, origin_network, destination_network, deposit_count, user_address, recipient_address, token_origin_network, token_address, amount, source_tx_hash)
       VALUES ('in', 9, 7, 21, $1, $1, 9, $1, '1', '0x04')`, [user]);
    expect(await migrateUp(db.pool())).toEqual([12, 13, 14, 15, 16, 17]);
    expect((await db.pool().query("SELECT leaf_type, data_hash, claim_after FROM transfers WHERE user_address = $1", [user])).rows).toEqual([{ leaf_type: 0, data_hash: null, claim_after: null }]);
    const bad = (cols: string, vals: string) => db.pool().query(
      `INSERT INTO transfers (direction, origin_network, destination_network, deposit_count, user_address, recipient_address, token_origin_network, token_address, amount, source_tx_hash, ${cols})
       VALUES ('in', 9, 7, 22, $1, $1, 9, $1, '1', '0x05', ${vals})`, [user]);
    await expect(bad("leaf_type", "2")).rejects.toThrow();
    await expect(bad("data_hash", "'0xabc'")).rejects.toThrow();
    await expect(bad("claim_after", "-1")).rejects.toThrow();
    await db.pool().query("DELETE FROM transfers WHERE user_address = $1", [user]);
  });

  it("migration 17 adds posted: every earlier row is unposted (an open row from before is left to its person), and a new row defaults to unposted", async () => {
    await migrateDown(db.pool(), 1);
    const user = "0x00000000000000000000000000000000000000f4";
    await db.pool().query(
      `INSERT INTO transfers (direction, origin_network, destination_network, deposit_count, user_address, recipient_address, token_origin_network, token_address, amount, source_tx_hash)
       VALUES ('in', 0, 7, 31, $1, $1, 0, $1, '1', '0x06')`, [user]);
    expect(await migrateUp(db.pool())).toEqual([17]);
    const column = (await db.pool().query<{ is_nullable: string; column_default: string }>("SELECT is_nullable, column_default FROM information_schema.columns WHERE table_name = 'transfers' AND column_name = 'posted'")).rows[0];
    expect(column).toEqual({ is_nullable: "NO", column_default: "false" });
    expect((await db.pool().query("SELECT posted FROM transfers WHERE user_address = $1", [user])).rows).toEqual([{ posted: false }]);
    await db.pool().query("DELETE FROM transfers WHERE user_address = $1", [user]);
  });

  it("two runners at once apply a migration once", async () => {
    await migrateDown(db.pool(), 17);
    const runs = await Promise.all([migrateUp(db.pool()), migrateUp(db.pool())]);
    expect(runs.flat()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
  });

  it("a runner waits for the lock past the pool's statement_timeout, and gives the setting back", async () => {
    // A pool with a short statement_timeout and one connection, so the same connection is seen before and after.
    const short = createPool(db.url(), { max: 1, statementTimeoutMs: 200 });
    try {
      const show = async () => (await short.query<{ statement_timeout: string }>("SHOW statement_timeout")).rows[0]!.statement_timeout;
      expect(await show()).toBe("200ms");
      await migrateUp(db.pool());
      // Another session holds the lock for 700 ms, longer than the pool's timeout.
      const holder = await db.pool().connect();
      let timer: NodeJS.Timeout | undefined;
      try {
        await holder.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
        const release = new Promise<void>((resolve) => { timer = setTimeout(() => void holder.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]).then(() => resolve()), 700); });
        expect(await migrateUp(short)).toEqual([]);
        await release;
      } finally {
        // A failed assertion must not leave the lock held: the hook would hang until its timeout.
        clearTimeout(timer);
        await holder.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]).catch(() => undefined);
        holder.release();
      }
      expect(await show()).toBe("200ms");
    } finally {
      await short.end();
    }
  });
});
