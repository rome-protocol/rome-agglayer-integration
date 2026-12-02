import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { Redis } from "ioredis";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { NewTransfer } from "../src/transfers/types.js";

// The tests run against a real Postgres and Redis (service containers in CI). Each file gets its
// own throwaway database and its own Redis key prefix, so files never see each other's rows.
export const dbUrl = process.env["TEST_DATABASE_URL"];
export const redisUrl = process.env["TEST_REDIS_URL"];
export const haveServices = Boolean(dbUrl && redisUrl);

// A CI run with the services missing fails here instead of skipping every data-layer test.
it.runIf(Boolean(process.env["CI"]))("has Postgres and Redis in CI", () => {
  expect(haveServices).toBe(true);
});

export function useTestDb(): { pool: () => Pool; redis: () => Redis; prefix: () => string; url: () => string } {
  let pool: Pool;
  let redis: Redis;
  let name = "";
  let prefix = "";
  let url = "";
  let admin: Pool;
  beforeAll(async () => {
    if (!dbUrl || !redisUrl) return;
    name = `t_${randomUUID().replaceAll("-", "")}`;
    admin = new Pool({ connectionString: dbUrl, max: 1 });
    await admin.query(`CREATE DATABASE ${name}`);
    const u = new URL(dbUrl);
    u.pathname = `/${name}`;
    url = u.toString();
    pool = new Pool({ connectionString: url, max: 4 });
    redis = new Redis(redisUrl);
    prefix = `test:${name}:`;
  });
  afterAll(async () => {
    if (!dbUrl || !redisUrl) return;
    await pool.end();
    redis.disconnect();
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  });
  return { pool: () => pool, redis: () => redis, prefix: () => prefix, url: () => url };
}

let counter = 0;
export function newTransfer(over: Partial<NewTransfer> = {}): NewTransfer {
  counter += 1;
  return {
    direction: "out",
    originNetwork: 1,
    destinationNetwork: 0,
    depositCount: counter,
    // A user_address is a Rome address, so a Solana wallet appears here as keccak256(pubkey)[12..32].
    userAddress: "0x1111AAAA22223333444455556666777788889999",
    recipientAddress: "0xAbCdEf0000000000000000000000000000000001",
    tokenOriginNetwork: 1,
    tokenAddress: "0x0000000000000000000000000000000000000000",
    amount: "1000000000",
    sourceTxHash: `0x${counter.toString(16).padStart(64, "0")}`,
    ...over,
  };
}
