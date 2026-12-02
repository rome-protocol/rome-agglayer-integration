import type { Redis } from "ioredis";
import type { Pool } from "pg";

export interface Check { ok: boolean; ms: number }
export interface HealthReport { ok: boolean; postgres: Check; redis: Check }

async function timed(probe: () => Promise<unknown>, timeoutMs: number): Promise<Check> {
  const start = performance.now();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("timeout")), timeoutMs)));
  try {
    await Promise.race([probe(), timeout]);
    return { ok: true, ms: Math.round(performance.now() - start) };
  } catch {
    return { ok: false, ms: Math.round(performance.now() - start) };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkHealth(deps: { pool: Pool; redis: Redis }, timeoutMs = 2_000): Promise<HealthReport> {
  const [postgres, redis] = await Promise.all([
    timed(() => deps.pool.query("SELECT 1"), timeoutMs),
    timed(() => deps.redis.ping(), timeoutMs),
  ]);
  return { ok: postgres.ok && redis.ok, postgres, redis };
}
