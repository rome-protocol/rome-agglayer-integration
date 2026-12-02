import type { Pool } from "pg";

/** Where a reader of a chain's events stopped (the next block to read), kept in Postgres so a restart goes on from there. Keyed by a name that says which reader, which chain and which contract. */
export interface ScanPositions {
  load(key: string): Promise<number | undefined>;
  save(key: string, next: number): Promise<void>;
}

export function createScanPositions(pool: Pick<Pool, "query">): ScanPositions {
  return {
    async load(key) {
      const { rows } = await pool.query<{ next_block: string }>("SELECT next_block FROM scan_positions WHERE key = $1", [key]);
      const n = rows[0] ? Number(rows[0].next_block) : undefined;
      return n !== undefined && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
    },
    async save(key, next) {
      if (!Number.isSafeInteger(next) || next < 0) throw new Error("a scan position is a whole number of blocks");
      await pool.query(
        "INSERT INTO scan_positions (key, next_block) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET next_block = EXCLUDED.next_block, updated_at = now()",
        [key, next],
      );
    },
  };
}
