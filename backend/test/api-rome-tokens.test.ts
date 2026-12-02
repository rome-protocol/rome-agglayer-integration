// GET /v1/rome/tokens: the tokens on a Rome chain that are a bridge copy of a foreign token and have no path into Solana yet, served from Postgres and Redis. A request reads no chain.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createRomeTokens, createRomeTokenStore, type RomeScope, type RomeTokenStore } from "../src/api/rometokens.js";
import { createCache } from "../src/db/cache.js";
import { migrateUp } from "../src/db/migrate.js";
import { FACTORY as REGISTRY_FACTORY, ROME_BRIDGE, fakeRedis, makeApi } from "./api-helpers.js";
import { fixtureAddress, originOf, wrappedOf } from "./rome-token-helpers.js";
import { haveServices, useTestDb } from "./helpers.js";

const ON = { AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_SPL_ADAPTER_FACTORY: REGISTRY_FACTORY, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "0" };
const SCOPE: RomeScope = { networkId: 7, key: `${ROME_BRIDGE}:${REGISTRY_FACTORY}` };
const NOW = new Date("2026-11-04T12:00:00Z");
const p95 = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1]!;

type Seed = { n: number; state?: "unchecked" | "eligible" | "pending" | "set_up" | "remapped"; block?: number };
async function seed(store: RomeTokenStore, rows: Seed[], scope = SCOPE): Promise<void> {
  await store.add(scope, rows.map((r) => ({ wrapped: wrappedOf(r.n), originNetwork: r.n % 2 ? 0 : 11155111, originToken: originOf(r.n), name: `Token ${r.n}`, symbol: `T${r.n}`, decimals: 18, block: r.block ?? r.n * 10, index: 0 })), 1_000_000);
  for (const r of rows) await store.settle(scope, wrappedOf(r.n), r.state ?? "eligible", NOW);
}

describe.skipIf(!haveServices)("GET /v1/rome/tokens", () => {
  const db = useTestDb();
  const setup = async (env: Record<string, string> = ON, cache?: ReturnType<typeof createCache>) => {
    await migrateUp(db.pool());
    await db.pool().query("TRUNCATE rome_tokens, rome_scan");
    const store = createRomeTokenStore(db.pool());
    // Counts what a request asks Postgres.
    const spy = { page: 0, checkpoint: 0, fail: false };
    const counted: RomeTokenStore = {
      ...store,
      page: async (...a) => { spy.page += 1; if (spy.fail) throw new Error("postgres down"); return store.page(...a); },
      checkpoint: async (...a) => { spy.checkpoint += 1; if (spy.fail) throw new Error("postgres down"); return store.checkpoint(...a); },
    };
    const redis = fakeRedis();
    const chainReads = { calls: 0 };
    const reads = {
      async evmCall() { chainReads.calls += 1; throw new Error("a request must not read the chain"); },
      async solanaAccountExists() { chainReads.calls += 1; throw new Error("a request must not read the chain"); },
      async blockNumber() { chainReads.calls += 1; throw new Error("a request must not read the chain"); },
      async logs() { chainReads.calls += 1; throw new Error("a request must not read the chain"); },
    };
    const made = makeApi({ env, romeTokenStore: counted, ...(cache ? { cache } : { redis }), reads, warmRoutes: true });
    return { ...made, store, spy, redis, chainReads, redisClock: redis };
  };

  it("lists the eligible and pending tokens, newest first, with each one's origin, Rome address, name, symbol, decimals and state, and says how far the index has read", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1 }, { n: 2, state: "pending" }, { n: 3, state: "set_up" }, { n: 4, state: "remapped" }, { n: 5, state: "unchecked" }]);
    await t.store.caughtUp(SCOPE, NOW);
    const { status, body } = await t.get("/v1/rome/tokens?network=7");
    expect(status).toBe(200);
    expect(body.tokens).toEqual([
      { romeNetworkId: 7, originNetwork: 11155111, originToken: originOf(2), address: wrappedOf(2), name: "Token 2", symbol: "T2", decimals: 18, state: "pending" },
      { romeNetworkId: 7, originNetwork: 0, originToken: originOf(1), address: wrappedOf(1), name: "Token 1", symbol: "T1", decimals: 18, state: "eligible" },
    ]);
    expect(body).toMatchObject({ romeNetworkId: 7, next: null, ready: true, indexedTo: 1_000_000, updatedAt: NOW.toISOString(), stale: false });
  });

  it("filters by one state, and refuses a state it does not know", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1 }, { n: 2, state: "pending" }, { n: 3, state: "set_up" }]);
    expect((await t.get("/v1/rome/tokens?network=7&state=set_up")).body.tokens.map((x: { symbol: string }) => x.symbol)).toEqual(["T3"]);
    expect((await t.get("/v1/rome/tokens?network=7&state=eligible")).body.tokens.map((x: { symbol: string }) => x.symbol)).toEqual(["T1"]);
    expect((await t.get("/v1/rome/tokens?network=7&state=unchecked")).status).toBe(400);
    expect((await t.get("/v1/rome/tokens?network=7&state=all")).status).toBe(400);
    // A token the bridge does not map now is hidden and can not be asked for either.
    expect((await t.get("/v1/rome/tokens?network=7&state=unmapped")).status).toBe(400);
  });

  it("says it is not ready, with no tokens, before the first pass has reached the chain", async () => {
    const t = await setup();
    const { body } = await t.get("/v1/rome/tokens?network=7");
    expect(body).toMatchObject({ tokens: [], next: null, ready: false, indexedTo: null, updatedAt: null });
  });

  it("a refusal before any batch was read says indexedTo null, not 0", async () => {
    const t = await setup();
    await t.store.finalizedRead(SCOPE, "eth_getBlockByNumber: the node refused the finalized tag");
    const { body } = await t.get("/v1/rome/tokens?network=7");
    expect(body).toMatchObject({ tokens: [], ready: false, indexedTo: null, updatedAt: null });
  });

  it("says it is not ready even if a second process marked it caught up after a refusal was recorded", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1 }]);
    await t.store.finalizedRead(SCOPE, "eth_getBlockByNumber: the node refused the finalized tag");
    await t.store.caughtUp(SCOPE, NOW);
    expect((await t.get("/v1/rome/tokens?network=7")).body).toMatchObject({ ready: false });
  });

  it("says it is not ready while the Rome chain's node refuses the finalized tag, however much was read before", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1 }]);
    await t.store.caughtUp(SCOPE, NOW);
    expect((await t.get("/v1/rome/tokens?network=7")).body).toMatchObject({ ready: true });
    await t.store.finalizedRead(SCOPE, "eth_getBlockByNumber: the node refused the finalized tag");
    t.redis.advance(16); // past the page's 15 s life
    const { body } = await t.get("/v1/rome/tokens?network=7");
    expect(body).toMatchObject({ ready: false, updatedAt: null, indexedTo: 1_000_000 });
    expect(body.tokens).toHaveLength(1); // what was found stays listed
  });

  it("pages with a cursor: every token once, in order, and tokens that arrive meanwhile do not move the later pages", async () => {
    const t = await setup();
    await seed(t.store, Array.from({ length: 7 }, (_, i) => ({ n: i + 1 })));
    const first = (await t.get("/v1/rome/tokens?network=7&limit=3")).body;
    expect(first.tokens.map((x: { symbol: string }) => x.symbol)).toEqual(["T7", "T6", "T5"]);
    expect(first.next).toEqual(expect.any(String));
    // A newer token arrives between the pages.
    await seed(t.store, [{ n: 8 }]);
    const second = (await t.get(`/v1/rome/tokens?network=7&limit=3&cursor=${encodeURIComponent(first.next)}`)).body;
    expect(second.tokens.map((x: { symbol: string }) => x.symbol)).toEqual(["T4", "T3", "T2"]);
    const third = (await t.get(`/v1/rome/tokens?network=7&limit=3&cursor=${encodeURIComponent(second.next)}`)).body;
    expect(third.tokens.map((x: { symbol: string }) => x.symbol)).toEqual(["T1"]);
    expect(third.next).toBeNull();
  });

  it("orders by the event's block, then its index, then the address, and a cursor never skips or repeats a token that shares a block", async () => {
    const t = await setup();
    await t.store.add(SCOPE, [1, 2, 3, 4].map((n) => ({ wrapped: wrappedOf(n), originNetwork: 0, originToken: originOf(n), name: `T${n}`, symbol: `T${n}`, decimals: 6, block: 500, index: n % 2 })), 600);
    for (const n of [1, 2, 3, 4]) await t.store.settle(SCOPE, wrappedOf(n), "eligible", NOW);
    const seen: string[] = [];
    let cursor = "";
    for (let i = 0; i < 10; i++) {
      const { body } = await t.get(`/v1/rome/tokens?network=7&limit=1${cursor}`);
      seen.push(...body.tokens.map((x: { symbol: string }) => x.symbol));
      if (!body.next) break;
      cursor = `&cursor=${encodeURIComponent(body.next)}`;
    }
    expect(seen).toHaveLength(4);
    expect(new Set(seen).size).toBe(4);
  });

  it("refuses a limit that is not 1 to 100 and a cursor that is not one it made", async () => {
    const t = await setup();
    for (const bad of ["limit=0", "limit=101", "limit=abc", "limit=-1", "limit=1.5"]) expect((await t.get(`/v1/rome/tokens?network=7&${bad}`)).status, bad).toBe(400);
    for (const bad of ["x", "!!!", Buffer.from("1.2").toString("base64url"), Buffer.from("a.b.c").toString("base64url"), Buffer.from("1.2.0xzz").toString("base64url"), "A".repeat(300)]) {
      const res = await t.get(`/v1/rome/tokens?network=7&cursor=${encodeURIComponent(bad)}`);
      expect(res.status, bad).toBe(400);
      expect(res.body.error).toBe("bad_cursor");
    }
    expect((await t.get("/v1/rome/tokens?network=7&limit=100")).status).toBe(200);
  });

  it("is not served with the foreign-token switch off, or with no factory", async () => {
    expect((await (await setup({})).get("/v1/rome/tokens")).status).toBe(404);
    expect((await (await setup({ AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_ASSET_BOOK: "true" })).get("/v1/rome/tokens")).status).toBe(404);
    expect((await (await setup({ AGGLAYER_SPL_ADAPTER_FACTORY: REGISTRY_FACTORY, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "0" })).get("/v1/rome/tokens")).status).toBe(404);
  });

  it("shows only the current bridge's and factory's rows", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1 }]);
    await seed(t.store, [{ n: 2 }], { networkId: 7, key: `${fixtureAddress("another bridge")}:${fixtureAddress("another factory")}` });
    expect((await t.get("/v1/rome/tokens?network=7")).body.tokens.map((x: { symbol: string }) => x.symbol)).toEqual(["T1"]);
  });

  it("names the Rome chain by its network id: ?network= for the served chain answers, any other is unknown (400 unknown_chain), a malformed or missing one is refused", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1 }]);
    const ok = await t.get("/v1/rome/tokens?network=7");
    expect(ok.status).toBe(200);
    expect(ok.body.romeNetworkId).toBe(7);
    expect((await t.get("/v1/rome/tokens?network=9")).status).toBe(400);
    expect((await t.get("/v1/rome/tokens?network=abc")).status).toBe(400);
    // The page always says which Rome chain it asks for, even while only one is served.
    const bare = await t.get("/v1/rome/tokens");
    expect(bare.status).toBe(400);
    expect(bare.body.error).toBe("network_required");
    expect((await t.get("/v1/rome/tokens?network=")).status).toBe(400);
  });

  it("reads no chain, and asks Postgres once for a page however often it is asked inside the cache's life", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1 }, { n: 2 }]);
    for (let i = 0; i < 20; i++) expect((await t.get("/v1/rome/tokens?network=7")).status).toBe(200);
    expect(t.chainReads.calls).toBe(0);
    expect(t.spy.page).toBe(1);
  });

  it("a stale read: a page already cached is served for its life even though Postgres has moved, then the new one", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1 }]);
    expect((await t.get("/v1/rome/tokens?network=7")).body.tokens).toHaveLength(1);
    await seed(t.store, [{ n: 2 }]);
    expect((await t.get("/v1/rome/tokens?network=7")).body.tokens).toHaveLength(1); // the cached page
    t.redis.advance(16);
    expect((await t.get("/v1/rome/tokens?network=7")).body.tokens).toHaveLength(2);
  });

  it("when Postgres is down the last good page is served, marked stale; with no copy at all it is a 503", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1 }]);
    await t.get("/v1/rome/tokens?network=7");
    t.spy.fail = true;
    t.redis.advance(16);
    const down = await t.get("/v1/rome/tokens?network=7");
    expect(down.status).toBe(200);
    expect(down.body).toMatchObject({ stale: true });
    expect(down.body.tokens).toHaveLength(1);
    const cold = await t.get("/v1/rome/tokens?network=7&limit=5");
    expect(cold.status).toBe(503);
    expect(cold.body.error).toBe("upstream_unavailable");
  });

  it("limits the pages that carry a cursor per client (each is a page not cached before), and never the first page", async () => {
    await migrateUp(db.pool());
    await db.pool().query("TRUNCATE rome_tokens, rome_scan");
    const store = createRomeTokenStore(db.pool());
    await seed(store, Array.from({ length: 6 }, (_, i) => ({ n: i + 1 })));
    let clock = 0;
    const made = makeApi({ env: ON, romeTokenStore: store, warmRoutes: true, romeTokensLimit: { max: 3, windowMs: 60_000, now: () => clock } });
    const first = (await made.get("/v1/rome/tokens?network=7&limit=1")).body;
    const cursor = `/v1/rome/tokens?network=7&limit=1&cursor=${encodeURIComponent(first.next)}`;
    for (let i = 0; i < 10; i++) expect((await made.get("/v1/rome/tokens?network=7&limit=1")).status).toBe(200);
    for (let i = 0; i < 3; i++) expect((await made.get(cursor)).status).toBe(200);
    const limited = await made.get(cursor);
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe("rate_limited");
    expect((await made.get("/v1/rome/tokens?network=7&limit=1")).status).toBe(200);
    clock += 61_000;
    expect((await made.get(cursor)).status).toBe(200);
  });

  it("a page can be kept by a browser for the cache's life, no longer", async () => {
    const t = await setup();
    // The route facts are loaded by the first request (a page is never kept for an answer that failed).
    await t.get("/v1/rome/tokens?network=7");
    const res = await t.app.inject({ method: "GET", url: "/v1/rome/tokens?network=7" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("public, max-age=15");
  });
});

describe.skipIf(!haveServices)("GET /v1/rome/tokens latency (API reads p95 under 200 ms)", () => {
  const db = useTestDb();

  it("3,000 indexed tokens: a warm page and a cold page (a cursor not asked before) both answer under 200 ms at p95, against real Postgres and Redis", async () => {
    await migrateUp(db.pool());
    const store = createRomeTokenStore(db.pool());
    const rows = Array.from({ length: 3000 }, (_, i) => ({ wrapped: wrappedOf(i + 1), originNetwork: i % 3, originToken: originOf(i + 1), name: `Token ${i}`, symbol: `T${i}`, decimals: 18, block: 1000 + i, index: 0 }));
    // A second Rome chain holds as many rows (the same addresses, even the same bridge and factory): the list for the first never touches them.
    const OTHER_CHAIN: RomeScope = { networkId: 8, key: SCOPE.key };
    for (let i = 0; i < rows.length; i += 500) {
      await store.add(SCOPE, rows.slice(i, i + 500), 10_000);
      await store.add(OTHER_CHAIN, rows.slice(i, i + 500), 10_000);
    }
    await db.pool().query("UPDATE rome_tokens SET state = 'eligible', checked_at = now() WHERE scope = $1", [SCOPE.key]);
    await store.caughtUp(SCOPE, NOW);
    const made = makeApi({ env: ON, romeTokenStore: store, cache: createCache(db.redis(), `${db.prefix()}${randomUUID()}:`), warmRoutes: true });
    const first = await made.get("/v1/rome/tokens?network=7&limit=50");
    expect(first.body.tokens).toHaveLength(50);
    const warm: number[] = [];
    for (let i = 0; i < 200; i++) {
      const t = performance.now();
      const res = await made.get("/v1/rome/tokens?network=7&limit=50");
      warm.push(performance.now() - t);
      expect(res.status).toBe(200);
    }
    // Cold: walk the whole list by cursor, each page a miss.
    const cold: number[] = [];
    let cursor = "";
    let pages = 0;
    for (;;) {
      const t = performance.now();
      const res = await made.get(`/v1/rome/tokens?network=7&limit=50${cursor}`);
      cold.push(performance.now() - t);
      pages += 1;
      if (!res.body.next) break;
      cursor = `&cursor=${encodeURIComponent(res.body.next)}`;
    }
    expect(pages).toBe(60);
    console.log(`rome tokens latency: warm p95 ${p95(warm).toFixed(1)} ms, cold (a page not cached, 3,000 rows) p95 ${p95(cold).toFixed(1)} ms`);
    expect(p95(warm)).toBeLessThan(200);
    expect(p95(cold)).toBeLessThan(200);
  });
});

describe.skipIf(!haveServices)("GET /v1/rome/tokens with two Rome chains served", () => {
  const db = useTestDb();
  const FIRST: RomeScope = { networkId: 7, key: SCOPE.key };
  // The same bridge and factory on the other chain: only the network id tells their rows apart.
  const SECOND: RomeScope = { networkId: 9, key: SCOPE.key };
  const setup = async (chains: { networkId: number }[]) => {
    await migrateUp(db.pool());
    await db.pool().query("TRUNCATE rome_tokens, rome_scan");
    const store = createRomeTokenStore(db.pool());
    const service = createRomeTokens({ store, cache: createCache(db.redis(), `${db.prefix()}${randomUUID()}:`), chains: chains.map((c) => ({ networkId: c.networkId, scope: async () => SCOPE.key })) });
    return { store, service };
  };

  it("lists each chain's tokens apart, with that chain's network id on the page and on every token, and the same address on both chains is two tokens", async () => {
    const t = await setup([FIRST, SECOND]);
    await seed(t.store, [{ n: 1 }, { n: 2 }], FIRST);
    await seed(t.store, [{ n: 1, state: "pending" }, { n: 3 }], SECOND);
    await t.store.caughtUp(FIRST, NOW);
    const a = await t.service.list({ network: "7" });
    const b = await t.service.list({ network: "9" });
    expect(a.tokens.map((x) => [x.romeNetworkId, x.address, x.state])).toEqual([[7, wrappedOf(2), "eligible"], [7, wrappedOf(1), "eligible"]]);
    expect(b.tokens.map((x) => [x.romeNetworkId, x.address, x.state])).toEqual([[9, wrappedOf(3), "eligible"], [9, wrappedOf(1), "pending"]]);
    expect([a.romeNetworkId, b.romeNetworkId]).toEqual([7, 9]);
    // Each chain's own position: only the first has caught up.
    expect([a.ready, b.ready]).toEqual([true, false]);
  });

  it("a page cached for one chain is never served for the other, and a cursor from one chain's list works on that chain", async () => {
    const t = await setup([FIRST, SECOND]);
    await seed(t.store, Array.from({ length: 5 }, (_, i) => ({ n: i + 1 })), FIRST);
    await seed(t.store, [{ n: 9 }], SECOND);
    const firstPage = await t.service.list({ network: "7", limit: "2" });
    expect(firstPage.tokens).toHaveLength(2);
    expect((await t.service.list({ network: "9", limit: "2" })).tokens.map((x) => x.address)).toEqual([wrappedOf(9)]);
    const next = await t.service.list({ network: "7", limit: "2", cursor: firstPage.next! });
    expect(next.tokens.map((x) => x.address)).toEqual([wrappedOf(3), wrappedOf(2)]);
  });

  it("with two chains served the network must be named; unknown and malformed are both 400", async () => {
    const t = await setup([FIRST, SECOND]);
    await expect(t.service.list({})).rejects.toMatchObject({ status: 400, code: "network_required" });
    await expect(t.service.list({ network: "8" })).rejects.toMatchObject({ status: 400, code: "unknown_chain" });
    await expect(t.service.list({ network: "7x" })).rejects.toMatchObject({ status: 400, code: "bad_network" });
  });

  it("with one chain served the network must still be named", async () => {
    const t = await setup([FIRST]);
    await seed(t.store, [{ n: 1 }], FIRST);
    await expect(t.service.list({})).rejects.toMatchObject({ status: 400, code: "network_required" });
    expect((await t.service.list({ network: "7" })).tokens.map((x) => x.romeNetworkId)).toEqual([7]);
  });
});
