// The Rome tab's search (GET /v1/rome/tokens?q=) and the Rome copy of a token born elsewhere (GET /v1/rome/copy): both answered from Postgres through a short cache; the copy asks the bridge's own mapping once for a token the index has not read yet.
import { randomUUID } from "node:crypto";
import { zeroAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { createRomeTokens, createRomeTokenStore, type RomeScope, type RomeTokenStore } from "../src/api/rometokens.js";
import { createCache } from "../src/db/cache.js";
import { migrateUp } from "../src/db/migrate.js";
import { FACTORY as REGISTRY_FACTORY, ROME_BRIDGE, makeApi } from "./api-helpers.js";
import { fakeChain, originOf, wrappedOf } from "./rome-token-helpers.js";
import { haveServices, useTestDb } from "./helpers.js";

const ON = { AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_SPL_ADAPTER_FACTORY: REGISTRY_FACTORY, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "0" };
const SCOPE: RomeScope = { networkId: 7, key: `${ROME_BRIDGE}:${REGISTRY_FACTORY}` };
const NOW = new Date("2026-11-04T12:00:00Z");
const SEPOLIA = 11155111;
const p95 = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1]!;

type Seed = { n: number; symbol?: string; name?: string; state?: "unchecked" | "eligible" | "pending" | "set_up" | "remapped" | "unmapped"; network?: number };
async function seed(store: RomeTokenStore, rows: Seed[], scope = SCOPE): Promise<void> {
  await store.add(scope, rows.map((r) => ({ wrapped: wrappedOf(r.n), originNetwork: r.network ?? SEPOLIA, originToken: originOf(r.n), name: r.name ?? `Token ${r.n}`, symbol: r.symbol ?? `T${r.n}`, decimals: 18, block: r.n * 10, index: 0 })), 1_000_000);
  for (const r of rows) await store.settle(scope, wrappedOf(r.n), r.state ?? "eligible", NOW);
}
const symbols = (body: { tokens: { symbol: string }[] }): string[] => body.tokens.map((t) => t.symbol);

describe.skipIf(!haveServices)("searching the Rome chain's list (GET /v1/rome/tokens?q=)", () => {
  const db = useTestDb();
  const setup = async () => {
    await migrateUp(db.pool());
    await db.pool().query("TRUNCATE rome_tokens, rome_scan");
    const store = createRomeTokenStore(db.pool());
    const spy = { page: 0 };
    const counted: RomeTokenStore = { ...store, page: async (...a) => { spy.page += 1; return store.page(...a); } };
    const made = makeApi({ env: ON, romeTokenStore: counted, warmRoutes: true });
    return { ...made, store, spy };
  };
  const list = (q: string, more = "") => `/v1/rome/tokens?network=7&q=${encodeURIComponent(q)}${more}`;

  it("finds a token by part of its symbol or name, in any letter case, and by nothing else on the row", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1, symbol: "LINK", name: "ChainLink Token" }, { n: 2, symbol: "USDC", name: "USD Coin" }, { n: 3, symbol: "LNK2", name: "Other" }]);
    expect(symbols((await t.get(list("link"))).body)).toEqual(["LINK"]);
    expect(symbols((await t.get(list("CHAINLINK"))).body)).toEqual(["LINK"]);
    expect(symbols((await t.get(list("usd"))).body)).toEqual(["USDC"]);
    expect(symbols((await t.get(list("  coin  "))).body)).toEqual(["USDC"]);
    expect((await t.get(list("nothing like it"))).body.tokens).toEqual([]);
  });

  it("finds a token by its address on the Rome chain or the address it was born at, whole or its first digits, in any letter case", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1, symbol: "AAA" }, { n: 2, symbol: "BBB" }]);
    expect(symbols((await t.get(list(wrappedOf(2).toUpperCase().replace("0X", "0x")))).body)).toEqual(["BBB"]);
    expect(symbols((await t.get(list(originOf(1)))).body)).toEqual(["AAA"]);
    // The first digits: both wrapped addresses start 0xb0, both origins 0xa0.
    expect(symbols((await t.get(list(wrappedOf(1).slice(0, 8)))).body)).toEqual(["BBB", "AAA"]);
    expect(symbols((await t.get(list(originOf(2).slice(0, 6)))).body)).toEqual(["BBB", "AAA"]);
    expect((await t.get(list(`0x${"c".repeat(40)}`))).body.tokens).toEqual([]);
  });

  it("takes the characters of a search as they are: a percent sign or an underscore matches only itself", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1, symbol: "AB", name: "Plain" }, { n: 2, symbol: "A_B", name: "100% Token" }]);
    expect(symbols((await t.get(list("%"))).body)).toEqual(["A_B"]);
    expect(symbols((await t.get(list("_"))).body)).toEqual(["A_B"]);
    expect(symbols((await t.get(list("a_b"))).body)).toEqual(["A_B"]);
    expect(symbols((await t.get(list("a\\b"))).body)).toEqual([]);
  });

  it("searches the same tokens the list shows (eligible and pending), or the state asked for, never an unconfirmed one", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1, symbol: "KEEP1" }, { n: 2, symbol: "KEEP2", state: "pending" }, { n: 3, symbol: "KEEP3", state: "set_up" }, { n: 4, symbol: "KEEP4", state: "unchecked" }, { n: 5, symbol: "KEEP5", state: "unmapped" }]);
    expect(symbols((await t.get(list("keep"))).body)).toEqual(["KEEP2", "KEEP1"]);
    expect(symbols((await t.get(list("keep", "&state=set_up"))).body)).toEqual(["KEEP3"]);
  });

  it("finds a token among far more rows than a page, and pages the matches with a cursor, newest first", async () => {
    const t = await setup();
    const rows = Array.from({ length: 1500 }, (_, i) => ({ n: i + 1, symbol: `S${i + 1}`, name: i % 500 === 0 ? `Match ${i + 1}` : `Other ${i + 1}` }));
    for (let i = 0; i < rows.length; i += 500) await seed(t.store, rows.slice(i, i + 500));
    // Token 1 is the oldest of 1,500: no list of the newest 1,000 holds it.
    const first = (await t.get(list("match", "&limit=2"))).body;
    expect(symbols(first)).toEqual(["S1001", "S501"]);
    const second = (await t.get(list("match", `&limit=2&cursor=${encodeURIComponent(first.next)}`))).body;
    expect(symbols(second)).toEqual(["S1"]);
    expect(second.next).toBeNull();
    expect(symbols((await t.get(list(originOf(1)))).body)).toEqual(["S1"]);
  });

  it("refuses a search longer than 64 characters, and treats a blank one as no search", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1 }, { n: 2 }]);
    const long = await t.get(list("x".repeat(65)));
    expect(long.status).toBe(400);
    expect(long.body.error).toBe("bad_query");
    expect((await t.get(list("x".repeat(64)))).status).toBe(200);
    expect((await t.get(list("   "))).body.tokens).toHaveLength(2);
  });

  it("never lets a browser or a cache keep an error answer of the list or a search", async () => {
    const t = await setup();
    for (const url of [list("x".repeat(65)), "/v1/rome/tokens?network=9&q=a", "/v1/rome/tokens?network=7&limit=0", "/v1/rome/tokens?network=7&cursor=!"]) {
      const res = await t.app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBeGreaterThanOrEqual(400);
      expect(res.headers["cache-control"], url).toBeUndefined();
    }
  });

  it("keeps the answer of a search like a page: the same words, in any case, ask Postgres once; the answer is for the chain and the words asked", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1, symbol: "LINK" }]);
    await t.get(list("link"));
    await t.get(list("LINK"));
    await t.get(list(" link "));
    expect(t.spy.page).toBe(1);
    await t.get(list("lin"));
    expect(t.spy.page).toBe(2);
    expect((await t.get("/v1/rome/tokens?network=7")).body.tokens).toHaveLength(1);
    expect(t.spy.page).toBe(3);
  });

  it("limits searches per client like pages with a cursor (each is a page not cached before), and never the plain first page", async () => {
    await migrateUp(db.pool());
    await db.pool().query("TRUNCATE rome_tokens, rome_scan");
    const store = createRomeTokenStore(db.pool());
    await seed(store, [{ n: 1 }]);
    let clock = 0;
    const made = makeApi({ env: ON, romeTokenStore: store, warmRoutes: true, romeTokensLimit: { max: 3, windowMs: 60_000, now: () => clock } });
    for (let i = 0; i < 3; i++) expect((await made.get(list(`t${i}`))).status).toBe(200);
    const limited = await made.get(list("t9"));
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe("rate_limited");
    expect((await made.get("/v1/rome/tokens?network=7")).status).toBe(200);
    clock += 61_000;
    expect((await made.get(list("t9"))).status).toBe(200);
  });

  it("answers a search over 5,000 indexed tokens under 200 ms at p95 against real Postgres and Redis", async () => {
    await migrateUp(db.pool());
    await db.pool().query("TRUNCATE rome_tokens, rome_scan");
    const store = createRomeTokenStore(db.pool());
    const rows = Array.from({ length: 5000 }, (_, i) => ({ wrapped: wrappedOf(i + 1), originNetwork: i % 3, originToken: originOf(i + 1), name: `Token number ${i}`, symbol: `T${i}`, decimals: 18, block: 1000 + i, index: 0 }));
    for (let i = 0; i < rows.length; i += 500) await store.add(SCOPE, rows.slice(i, i + 500), 10_000);
    await db.pool().query("UPDATE rome_tokens SET state = 'eligible', checked_at = now() WHERE scope = $1", [SCOPE.key]);
    const made = makeApi({ env: ON, romeTokenStore: store, cache: createCache(db.redis(), `${db.prefix()}${randomUUID()}:`), warmRoutes: true, romeTokensLimit: { max: 100_000, windowMs: 60_000 } });
    const times: number[] = [];
    for (const q of ["number 4999", "t4321", "NUMBER", "zzz", "t1", "0xa0", "token"]) {
      for (let i = 0; i < 6; i++) {
        const t = performance.now();
        const res = await made.get(list(`${q}${" ".repeat(i)}${i === 0 ? "" : String(i)}`));
        times.push(performance.now() - t);
        expect(res.status).toBe(200);
      }
    }
    console.log(`rome search latency: p95 ${p95(times).toFixed(1)} ms over 5,000 tokens`);
    expect(p95(times)).toBeLessThan(200);
  });
});

describe.skipIf(!haveServices)("the Rome copy of a token born elsewhere (GET /v1/rome/copy)", () => {
  const db = useTestDb();
  const copyUrl = (network: number, token: string) => `/v1/rome/copy?originNetwork=${network}&originToken=${token}`;
  const setup = async (count = 0) => {
    await migrateUp(db.pool());
    await db.pool().query("TRUNCATE rome_tokens, rome_scan");
    const store = createRomeTokenStore(db.pool());
    const world = fakeChain(0, { head: 1_000 });
    for (let n = 1; n <= count; n++) world.chain.mapped.set(world.key(SEPOLIA, originOf(n)), wrappedOf(n));
    const lookups = { index: 0 };
    const counted: RomeTokenStore = { ...store, byOrigin: async (...a) => { lookups.index += 1; return store.byOrigin(...a); } };
    const made = makeApi({ env: ON, romeTokenStore: counted, reads: { ...world.reads, solanaAccountExists: async () => false }, warmRoutes: true });
    const bridgeReads = () => world.chain.asked.filter((a) => a === "bridge:getTokenWrappedAddress").length;
    return { ...made, store, world, lookups, bridgeReads };
  };

  it("says where the token's copy is on the Rome chain from the index, with its state, and asks the chain nothing", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1, state: "eligible" }, { n: 2, state: "pending" }, { n: 3, state: "set_up" }]);
    const one = await t.get(copyUrl(SEPOLIA, originOf(1)));
    expect(one.status).toBe(200);
    expect(one.body).toEqual({ originNetwork: SEPOLIA, originToken: originOf(1), copies: [{ romeNetworkId: 7, address: wrappedOf(1), state: "eligible" }], stale: false });
    expect((await t.get(copyUrl(SEPOLIA, originOf(2)))).body.copies[0].state).toBe("pending");
    expect((await t.get(copyUrl(SEPOLIA, originOf(3)))).body.copies[0].state).toBe("set_up");
    expect(t.bridgeReads()).toBe(0);
  });

  it("takes the origin address in any letter case", async () => {
    const t = await setup();
    await seed(t.store, [{ n: 1 }]);
    expect((await t.get(copyUrl(SEPOLIA, originOf(1).toUpperCase().replace("0X", "0x")))).body.copies).toHaveLength(1);
  });

  it("asks the bridge's own mapping for a token the index has not read yet (a token claimed a moment ago), once, and gives its address with no state", async () => {
    const t = await setup(2);
    const a = await t.get(copyUrl(SEPOLIA, originOf(2)));
    expect(a.body.copies).toEqual([{ romeNetworkId: 7, address: wrappedOf(2), state: null }]);
    expect(t.bridgeReads()).toBe(1);
    await t.get(copyUrl(SEPOLIA, originOf(2)));
    expect(t.bridgeReads()).toBe(1);
  });

  it("asks the bridge when the index has the token but has not confirmed it, or says the bridge maps nothing for it now", async () => {
    const t = await setup(1);
    await seed(t.store, [{ n: 1, state: "unchecked" }, { n: 2, state: "unmapped" }]);
    expect((await t.get(copyUrl(SEPOLIA, originOf(1)))).body.copies).toEqual([{ romeNetworkId: 7, address: wrappedOf(1), state: null }]);
    expect((await t.get(copyUrl(SEPOLIA, originOf(2)))).body.copies).toEqual([]);
    expect(t.bridgeReads()).toBe(2);
  });

  it("says a token with no copy has none, and a token born on the Rome chain itself has none there", async () => {
    const t = await setup();
    const none = await t.get(copyUrl(SEPOLIA, originOf(9)));
    expect(none.status).toBe(200);
    expect(none.body.copies).toEqual([]);
    expect((await t.get(copyUrl(7, originOf(9)))).body.copies).toEqual([]);
  });

  it("keeps the answer for the page's own cache life (15 s), then asks again: a token claimed meanwhile shows", async () => {
    const t = await setup();
    expect((await t.get(copyUrl(SEPOLIA, originOf(1)))).body.copies).toEqual([]);
    t.world.chain.mapped.set(t.world.key(SEPOLIA, originOf(1)), wrappedOf(1));
    await t.get(copyUrl(SEPOLIA, originOf(1)));
    expect(t.bridgeReads()).toBe(1);
    t.redis.advance(16);
    expect((await t.get(copyUrl(SEPOLIA, originOf(1)))).body.copies).toEqual([{ romeNetworkId: 7, address: wrappedOf(1), state: null }]);
    expect((await t.app.inject({ method: "GET", url: copyUrl(SEPOLIA, originOf(1)) })).headers["cache-control"]).toBe("public, max-age=15");
  });

  it("refuses an origin that is not a network id or an address, and answers 503 when the chain cannot be asked and the index has nothing", async () => {
    const t = await setup();
    expect((await t.get(copyUrl(SEPOLIA, "0x12"))).body.error).toBe("bad_origin_token");
    expect((await t.get("/v1/rome/copy?originNetwork=x&originToken=" + originOf(1))).body.error).toBe("bad_origin_network");
    expect((await t.get(`/v1/rome/copy?originNetwork=4294967296&originToken=${originOf(1)}`)).body.error).toBe("bad_origin_network");
    expect((await t.get("/v1/rome/copy")).status).toBe(400);
    expect((await t.get(copyUrl(SEPOLIA, zeroAddress))).status).toBe(200);
    t.world.chain.down = true;
    const down = await t.get(copyUrl(SEPOLIA, originOf(5)));
    expect(down.status).toBe(503);
    expect(down.body.error).toBe("upstream_unavailable");
    // An error is never kept by a browser or a cache: only the success carries a cache life.
    for (const url of [copyUrl(SEPOLIA, originOf(6)), copyUrl(SEPOLIA, "0x12"), "/v1/rome/copy"]) {
      const res = await t.app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBeGreaterThanOrEqual(400);
      expect(res.headers["cache-control"], url).toBeUndefined();
    }
  });

  it("is not served with the foreign-token switch off", async () => {
    await migrateUp(db.pool());
    const made = makeApi({ env: {}, warmRoutes: true });
    expect((await made.get(copyUrl(SEPOLIA, originOf(1)))).status).toBe(404);
  });

  it("limits how often a client may ask, per client, the plain list never", async () => {
    await migrateUp(db.pool());
    const store = createRomeTokenStore(db.pool());
    let clock = 0;
    const made = makeApi({ env: ON, romeTokenStore: store, warmRoutes: true, reads: { ...fakeChain(0).reads, solanaAccountExists: async () => false }, romeTokensLimit: { max: 2, windowMs: 60_000, now: () => clock } });
    for (let i = 1; i <= 2; i++) expect((await made.get(copyUrl(SEPOLIA, originOf(i)))).status).toBe(200);
    const limited = await made.get(copyUrl(SEPOLIA, originOf(3)));
    expect(limited.status).toBe(429);
    expect((await made.get("/v1/rome/tokens?network=7")).status).toBe(200);
    clock += 61_000;
    expect((await made.get(copyUrl(SEPOLIA, originOf(3)))).status).toBe(200);
  });
});

describe.skipIf(!haveServices)("the Rome copy with two Rome chains served", () => {
  const db = useTestDb();
  const FIRST: RomeScope = { networkId: 7, key: SCOPE.key };
  const SECOND: RomeScope = { networkId: 9, key: SCOPE.key };

  it("answers for each Rome chain by its own network id: the index for one, the bridge's own mapping for the other", async () => {
    await migrateUp(db.pool());
    await db.pool().query("TRUNCATE rome_tokens, rome_scan");
    const store = createRomeTokenStore(db.pool());
    await seed(store, [{ n: 1, state: "pending" }], FIRST);
    const asked: string[] = [];
    const mapped = async (networkId: number, originNetwork: number, originToken: string): Promise<Hex> => { asked.push(`${networkId}:${originNetwork}:${originToken}`); return networkId === 9 ? wrappedOf(8) : zeroAddress; };
    const service = createRomeTokens({ store, cache: createCache(db.redis(), `${db.prefix()}${randomUUID()}:`), mapped, chains: [FIRST, SECOND].map((c) => ({ networkId: c.networkId, scope: async () => SCOPE.key })) });
    const out = await service.copies({ originNetwork: String(SEPOLIA), originToken: originOf(1) });
    expect(out.copies).toEqual([{ romeNetworkId: 7, address: wrappedOf(1), state: "pending" }, { romeNetworkId: 9, address: wrappedOf(8), state: null }]);
    // The chain whose index had the token was not asked.
    expect(asked).toEqual([`9:${SEPOLIA}:${originOf(1)}`]);
  });
});
