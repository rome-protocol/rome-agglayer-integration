import { Redis } from "ioredis";
import { describe, expect, it } from "vitest";
import { checkHealth } from "../src/db/health.js";
import { haveServices, useTestDb } from "./helpers.js";

describe.skipIf(!haveServices)("health", () => {
  const db = useTestDb();

  it("reports Postgres and Redis up", async () => {
    const report = await checkHealth({ pool: db.pool(), redis: db.redis() });
    expect(report).toMatchObject({ ok: true, postgres: { ok: true }, redis: { ok: true } });
  });

  it("reports the one that is down, and answers within the timeout", async () => {
    const dead = new Redis("redis://127.0.0.1:1", { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null });
    const start = performance.now();
    const report = await checkHealth({ pool: db.pool(), redis: dead }, 500);
    expect(report).toMatchObject({ ok: false, postgres: { ok: true }, redis: { ok: false } });
    expect(performance.now() - start).toBeLessThan(1500);
    dead.disconnect();
  });
});
