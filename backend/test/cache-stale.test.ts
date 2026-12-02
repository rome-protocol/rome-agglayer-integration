import { describe, expect, it } from "vitest";
import { createCache, LAST_GOOD_TTL_SECONDS, RETRY_AFTER_FAILURE_SECONDS } from "../src/db/cache.js";
import { fakeRedis } from "./api-helpers.js";

describe("cache with a last good value", () => {
  it("loads once and serves the cached value until the TTL", async () => {
    const r = fakeRedis();
    const cache = createCache(r.redis);
    let loads = 0;
    const load = async () => ({ n: ++loads });
    expect(await cache.getOrLoadStale("k", 30, load)).toEqual({ value: { n: 1 }, stale: false });
    expect(await cache.getOrLoadStale("k", 30, load)).toEqual({ value: { n: 1 }, stale: false });
    expect(loads).toBe(1);
    expect(r.ttls.get("agglayer:k")).toBe(30);
  });

  it("keeps a last good copy for a day", async () => {
    const r = fakeRedis();
    await createCache(r.redis).getOrLoadStale("k", 30, async () => "v");
    expect(r.ttls.get("agglayer:k:last")).toBe(LAST_GOOD_TTL_SECONDS);
    expect(LAST_GOOD_TTL_SECONDS).toBeGreaterThanOrEqual(3600);
  });

  it("serves the last good value, marked stale, when the loader fails, and does not retry at once", async () => {
    const r = fakeRedis();
    const cache = createCache(r.redis);
    await cache.getOrLoadStale("k", 30, async () => "good");
    r.data.delete("agglayer:k"); // the 30 s TTL ran out
    let tries = 0;
    const failing = async (): Promise<string> => { tries += 1; throw new Error("upstream down"); };
    expect(await cache.getOrLoadStale("k", 30, failing)).toEqual({ value: "good", stale: true });
    expect(await cache.getOrLoadStale("k", 30, failing)).toEqual({ value: "good", stale: true });
    expect(tries).toBe(1); // a short hold stops every request from waiting on a dead upstream
    expect(r.ttls.get("agglayer:k")).toBe(RETRY_AFTER_FAILURE_SECONDS);
    expect(RETRY_AFTER_FAILURE_SECONDS).toBeLessThanOrEqual(10);
  });

  it("throws when the loader fails and there is no last good value", async () => {
    const cache = createCache(fakeRedis().redis);
    await expect(cache.getOrLoadStale("k", 30, async () => { throw new Error("upstream down"); })).rejects.toThrow("upstream down");
  });

  it("shares one load between concurrent misses", async () => {
    const cache = createCache(fakeRedis().redis);
    let loads = 0;
    const load = async () => { loads += 1; await new Promise((r) => setTimeout(r, 20)); return "v"; };
    await Promise.all([1, 2, 3, 4, 5].map(() => cache.getOrLoadStale("k", 30, load)));
    expect(loads).toBe(1);
  });

  it("falls through to the loader when Redis fails", async () => {
    const broken = { get: async () => { throw new Error("redis down"); }, set: async () => { throw new Error("redis down"); }, del: async () => { throw new Error("redis down"); } };
    const cache = createCache(broken as never);
    expect(await cache.getOrLoadStale("k", 30, async () => "v")).toEqual({ value: "v", stale: false });
  });
});
