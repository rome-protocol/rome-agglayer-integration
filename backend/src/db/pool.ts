import { availableParallelism } from "node:os";
import { Redis } from "ioredis";
import { Pool } from "pg";

/**
 * Two connections per core, 4 to 20. The API and the worker run as separate processes, so with 8 each
 * that is 16 connections against Postgres's default limit of 100.
 */
export function defaultPoolSize(cpus: number = availableParallelism()): number {
  return Math.min(20, Math.max(4, cpus * 2));
}

export function createPool(connectionString: string, opts: { max?: number; statementTimeoutMs?: number } = {}): Pool {
  const pool = new Pool({
    connectionString,
    max: opts.max ?? defaultPoolSize(),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000, // fail a request rather than queue forever behind a dead database
    statement_timeout: opts.statementTimeoutMs ?? 5_000, // no request path runs a slow query; migrations lift this for their own connection
  });
  // An idle client dropping (a database restart) must not crash the process.
  pool.on("error", (e) => console.error("postgres pool error:", e.message));
  return pool;
}

/** Short timeouts: the cache is an optimisation, so a slow Redis must not slow a page down. */
export function createRedis(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: 1, connectTimeout: 2_000, commandTimeout: 500 });
}
