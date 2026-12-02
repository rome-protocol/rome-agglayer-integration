import type { Pool } from "pg";
import { migrations } from "./migrations.js";

// Any fixed number: two runners (API and worker at start) take turns instead of racing.
export const LOCK_ID = 727_001;

async function withLock<T>(pool: Pool, run: (q: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    // Before the lock: waiting for another runner's long migration must not hit the pool's short statement_timeout.
    await client.query("SET statement_timeout = 0");
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (id integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
    return await run((sql, params) => client.query(sql, params));
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]).catch(() => undefined);
    // The connection goes back to the pool with the pool's own timeout.
    await client.query("RESET statement_timeout").catch(() => undefined);
    client.release();
  }
}

/** Applies every migration not yet applied, oldest first. Returns the ids it applied. */
export function migrateUp(pool: Pool): Promise<number[]> {
  return withLock(pool, async (q) => {
    const done = new Set((await q("SELECT id FROM schema_migrations")).rows.map((r) => Number(r["id"])));
    const applied: number[] = [];
    for (const m of migrations.filter((m) => !done.has(m.id))) {
      await q("BEGIN");
      try {
        await q(m.up);
        await q("INSERT INTO schema_migrations (id, name) VALUES ($1, $2)", [m.id, m.name]);
        await q("COMMIT");
      } catch (e) {
        await q("ROLLBACK");
        throw e;
      }
      applied.push(m.id);
    }
    return applied;
  });
}

/** Reverts the newest `steps` migrations, newest first. Returns the ids it reverted. */
export function migrateDown(pool: Pool, steps = 1): Promise<number[]> {
  return withLock(pool, async (q) => {
    const done = (await q("SELECT id FROM schema_migrations ORDER BY id DESC LIMIT $1", [steps])).rows.map((r) => Number(r["id"]));
    for (const id of done) {
      const m = migrations.find((m) => m.id === id);
      if (!m) throw new Error(`migration ${id} is applied but unknown to this build`);
      await q("BEGIN");
      try {
        await q(m.down);
        await q("DELETE FROM schema_migrations WHERE id = $1", [id]);
        await q("COMMIT");
      } catch (e) {
        await q("ROLLBACK");
        throw e;
      }
    }
    return done;
  });
}
