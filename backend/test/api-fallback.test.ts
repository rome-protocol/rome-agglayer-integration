import { describe, expect, it } from "vitest";
import { createFallbackStore, type FallbackStore } from "../src/api/fallbacks.js";
import { migrateUp } from "../src/db/migrate.js";
import { RECEIVE_ENV, makeApi } from "./api-helpers.js";
import { haveServices, useTestDb } from "./helpers.js";

const URL = "/v1/receive/fallback";
// 2026-11-03 23:59:59 UTC and one second later: the day is the UTC day.
const BEFORE_MIDNIGHT = Date.UTC(2026, 10, 3, 23, 59, 59);

/** An in-memory stand-in for the fallback table: one count per (day, kind). */
function memoryStore() {
  const counts = new Map<string, number>();
  const calls: unknown[][] = [];
  const store: FallbackStore = {
    async add(...args) {
      calls.push(args);
      const key = `${args[0]} ${args[1]}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    },
  };
  return { counts, calls, store };
}

function setup(o: { now?: () => number; limit?: { max: number; windowMs: number; now?: () => number }; store?: FallbackStore } = {}) {
  const mem = memoryStore();
  const api = makeApi({ env: RECEIVE_ENV, fallbackStore: o.store ?? mem.store, ...(o.now && { now: o.now }), ...(o.limit && { fallbackLimit: o.limit }) });
  return { ...api, mem };
}

describe("the two-approval fallback record (POST /v1/receive/fallback)", () => {
  it("counts each kind under the UTC day and answers 204 with nothing else", async () => {
    const t = setup({ now: () => BEFORE_MIDNIGHT });
    const a = await t.app.inject({ method: "POST", url: URL, payload: { kind: "two-approvals" } });
    expect(a.statusCode).toBe(204);
    expect(a.body).toBe("");
    expect(a.headers["cache-control"]).toBe("no-store");
    await t.app.inject({ method: "POST", url: URL, payload: { kind: "two-signature" } });
    await t.app.inject({ method: "POST", url: URL, payload: { kind: "two-approvals" } });
    expect(Object.fromEntries(t.mem.counts)).toEqual({ "2026-11-03 two-approvals": 2, "2026-11-03 two-signature": 1 });
  });

  it("the day changes at UTC midnight", async () => {
    let now = BEFORE_MIDNIGHT;
    const t = setup({ now: () => now });
    await t.app.inject({ method: "POST", url: URL, payload: { kind: "two-approvals" } });
    now += 1000;
    await t.app.inject({ method: "POST", url: URL, payload: { kind: "two-approvals" } });
    expect([...t.mem.counts.keys()]).toEqual(["2026-11-03 two-approvals", "2026-11-04 two-approvals"]);
  });

  it("keeps only the kind and the day: a wallet or anything else in the body is dropped, and the store is given nothing else", async () => {
    const t = setup({ now: () => BEFORE_MIDNIGHT });
    const res = await t.app.inject({ method: "POST", url: URL, remoteAddress: "203.0.113.9", payload: { kind: "two-signature", wallet: "0x0000000000000000000000000000000000000001", transferId: "abc" } });
    expect(res.statusCode).toBe(204);
    expect(t.mem.calls).toEqual([["2026-11-03", "two-signature"]]);
    expect(JSON.stringify(t.mem.calls)).not.toContain("203.0.113.9");
  });

  it("answers 400 bad_request for a missing body, a missing kind or a kind that is not one of the two, and stores nothing", async () => {
    const t = setup();
    for (const payload of [undefined, {}, { kind: "" }, { kind: "one-approval" }, { kind: 1 }, { kind: ["two-approvals"] }, [], null]) {
      const res = await t.app.inject({ method: "POST", url: URL, ...(payload !== undefined && { payload: payload as object }) });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe("bad_request");
    }
    expect(t.mem.calls).toEqual([]);
  });

  it("is rate limited by client like the other limiters: 429 past the limit, another client is not affected, and the window frees it", async () => {
    let clock = 0;
    const t = setup({ limit: { max: 2, windowMs: 1000, now: () => clock } });
    const send = (remoteAddress: string) => t.app.inject({ method: "POST", url: URL, remoteAddress, payload: { kind: "two-approvals" } });
    expect((await send("203.0.113.1")).statusCode).toBe(204);
    expect((await send("203.0.113.1")).statusCode).toBe(204);
    const limited = await send("203.0.113.1");
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error).toBe("rate_limited");
    expect((await send("203.0.113.2")).statusCode).toBe(204);
    // A limited call counts nothing.
    expect(t.mem.calls).toHaveLength(3);
    clock = 1001;
    expect((await send("203.0.113.1")).statusCode).toBe(204);
  });

  it("answers a plain 503 when the count cannot be kept, and the service goes on", async () => {
    let fail = true;
    const t = setup({ store: { async add() { if (fail) throw new Error("db down"); } } });
    const res = await t.app.inject({ method: "POST", url: URL, payload: { kind: "two-approvals" } });
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe("upstream_unavailable");
    fail = false;
    expect((await t.app.inject({ method: "POST", url: URL, payload: { kind: "two-approvals" } })).statusCode).toBe(204);
  });

  it("is not served without the data layer", async () => {
    const t = makeApi({ env: RECEIVE_ENV });
    expect((await t.app.inject({ method: "POST", url: URL, payload: { kind: "two-approvals" } })).statusCode).toBe(404);
  });

  it("is not served with Receive OFF, even with the data layer, and nothing is counted", async () => {
    const mem = memoryStore();
    const t = makeApi({ fallbackStore: mem.store });
    expect((await t.app.inject({ method: "POST", url: URL, payload: { kind: "two-approvals" } })).statusCode).toBe(404);
    expect(mem.calls).toEqual([]);
  });

  it("writes no request log line for a report, so the client's address is not kept in the logs either", async () => {
    const t = setup({ now: () => BEFORE_MIDNIGHT });
    const levels: string[] = [];
    t.app.addHook("onRequest", async (req) => { levels.push(req.log.level); });
    expect((await t.app.inject({ method: "POST", url: URL, remoteAddress: "203.0.113.9", payload: { kind: "two-signature" } })).statusCode).toBe(204);
    expect(levels).toEqual(["warn"]);
  });
});

describe.skipIf(!haveServices)("the fallback table", () => {
  const db = useTestDb();
  it("adds one to the day's count per kind, and a new day or kind starts at one", async () => {
    await migrateUp(db.pool());
    const store = createFallbackStore(db.pool());
    await store.add("2026-11-03", "two-approvals");
    await store.add("2026-11-03", "two-approvals");
    await store.add("2026-11-03", "two-signature");
    await store.add("2026-11-04", "two-approvals");
    const { rows } = await db.pool().query("SELECT to_char(day, 'YYYY-MM-DD') AS day, kind, count::int AS count FROM receive_fallbacks ORDER BY day, kind");
    expect(rows).toEqual([
      { day: "2026-11-03", kind: "two-approvals", count: 2 },
      { day: "2026-11-03", kind: "two-signature", count: 1 },
      { day: "2026-11-04", kind: "two-approvals", count: 1 },
    ]);
  });
  it("adds correctly when many reports arrive at once", async () => {
    const store = createFallbackStore(db.pool());
    await Promise.all(Array.from({ length: 20 }, () => store.add("2026-12-01", "two-signature")));
    const { rows } = await db.pool().query("SELECT count::int AS count FROM receive_fallbacks WHERE day = '2026-12-01'");
    expect(rows).toEqual([{ count: 20 }]);
  });
});
