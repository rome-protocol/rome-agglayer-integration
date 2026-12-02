import { describe, expect, it } from "vitest";
import { migrateUp } from "../src/db/migrate.js";
import { WORK_QUEUE_MESSAGES_SQL, WORK_QUEUE_SQL } from "../src/transfers/store.js";
import { haveServices, useTestDb } from "./helpers.js";

interface Plan { "Node Type": string; "Index Name"?: string; Plans?: Plan[] }
const walk = (p: Plan): Plan[] => [p, ...(p.Plans ?? []).flatMap(walk)];

describe.skipIf(!haveServices)("worker queue under a generic plan", () => {
  const db = useTestDb();

  it("still uses the partial index when the status is a parameter the planner cannot see", async () => {
    await migrateUp(db.pool());
    await db.pool().query(`
      INSERT INTO transfers (direction, origin_network, destination_network, deposit_count, user_address, recipient_address,
                             token_origin_network, token_address, amount, source_tx_hash, status)
      SELECT 'in', 1, 0, n, '0xabc', '0xabc', 1, '0x0', 1000, '0x' || n,
             (CASE WHEN n % 50 = 0 THEN 'settled' ELSE 'received' END)::transfer_status
      FROM generate_series(1, 20000) AS n`);
    await db.pool().query("ANALYZE transfers");
    // A prepared statement runs on a generic plan once the driver reuses it; force that plan here.
    const client = await db.pool().connect();
    try {
      await client.query("SET plan_cache_mode = force_generic_plan");
      await client.query(`PREPARE work_queue (transfer_status, int) AS ${WORK_QUEUE_SQL}`);
      const { rows } = await client.query<{ "QUERY PLAN": [{ Plan: Plan }] }>("EXPLAIN (FORMAT JSON) EXECUTE work_queue('settled', 50)");
      const nodes = walk(rows[0]!["QUERY PLAN"][0].Plan);
      expect(nodes.map((n) => n["Index Name"])).toContain("transfers_active_idx");
      expect(nodes.map((n) => n["Node Type"])).not.toContain("Seq Scan");
      expect(nodes.map((n) => n["Node Type"])).not.toContain("Sort");
      // The message queue has an index of its own: a read of the messages never scans a status's token rows.
      await db.pool().query(`
        INSERT INTO transfers (direction, origin_network, destination_network, deposit_count, user_address, recipient_address,
                               token_origin_network, token_address, amount, source_tx_hash, status, leaf_type, data_hash)
        SELECT 'in', 2, 0, n, '0xabc', '0xabc', 2, '0x0', 0, '0x' || n, 'settled'::transfer_status, 1, '0x' || repeat('9', 64)
        FROM generate_series(1, 200) AS n`);
      await db.pool().query("ANALYZE transfers");
      await client.query(`PREPARE work_queue_messages (transfer_status, int) AS ${WORK_QUEUE_MESSAGES_SQL}`);
      const messagePlan = await client.query<{ "QUERY PLAN": [{ Plan: Plan }] }>("EXPLAIN (FORMAT JSON) EXECUTE work_queue_messages('settled', 50)");
      const messageNodes = walk(messagePlan.rows[0]!["QUERY PLAN"][0].Plan);
      expect(messageNodes.map((n) => n["Index Name"])).toContain("transfers_active_message_idx");
      expect(messageNodes.map((n) => n["Node Type"])).not.toContain("Seq Scan");
      expect(messageNodes.map((n) => n["Node Type"])).not.toContain("Sort");
    } finally {
      client.release();
    }
  });

  it("the query itself excludes received rows, so the planner can prove the partial index applies", () => {
    expect(WORK_QUEUE_SQL).toContain("status <> 'received'");
  });
});
