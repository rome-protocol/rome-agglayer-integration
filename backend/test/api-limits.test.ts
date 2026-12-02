import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerApiRoutes } from "../src/api/routes.js";
import { createRateLimiter } from "../src/api/ratelimit.js";
import { ROUTE_LIMIT } from "../src/routes/index.js";
import { WSOL_WRAPPER, makeApi } from "./api-helpers.js";
import { SOLANA_WALLET, emptyWorld, fakeReads } from "./routes-helpers.js";

describe("the rate limiter with a full map", () => {
  it("admits a new key when the map is full by dropping the oldest, wipes no other count, and so locks no new client out", () => {
    let t = 0;
    const allow = createRateLimiter({ max: 2, windowMs: 1000, now: () => t, maxKeys: 3 });
    expect([allow("a"), allow("a"), allow("a")]).toEqual([true, true, false]);
    expect([allow("b"), allow("c")]).toEqual([true, true]);
    // Full: the new key is admitted and the oldest (a) goes; the others keep their counts.
    expect(allow("d")).toBe(true);
    expect(allow.size()).toBe(3);
    expect([allow("c"), allow("c")]).toEqual([true, false]);
    expect([allow("b"), allow("b")]).toEqual([true, false]);
    // a was the oldest, so its count went: it starts again (and takes the place of the oldest left).
    expect(allow("a")).toBe(true);
    expect(allow.size()).toBe(3);
    // A flood of new keys never gets a key refused.
    for (let i = 0; i < 50; i++) expect(allow(`flood${i}`)).toBe(true);
    expect(allow.size()).toBe(3);
    // The window turns: the sweep frees the room.
    t = 1000;
    expect(allow("a")).toBe(true);
    expect(allow.size()).toBe(1);
  });
});

describe("reads of transfers are limited apart from the sends", () => {
  it("answers 429 on the record and on the list once the client's reads are used up", async () => {
    const app = Fastify();
    const allowRead = createRateLimiter({ max: 2, windowMs: 60_000, now: () => 0 });
    registerApiRoutes(app, {
      addToken: {},
      transfers: { allow: () => true, allowClaim: () => true, allowRead: (ip: string) => allowRead(ip), get: async () => ({ id: "x" }), list: async () => [] },
    } as never);
    const codes: number[] = [];
    for (const url of ["/v1/transfers/x", "/v1/transfers?wallet=0x1", "/v1/transfers/x", "/v1/transfers?wallet=0x1"]) codes.push((await app.inject({ method: "GET", url })).statusCode);
    expect(codes).toEqual([200, 200, 429, 429]);
    expect((await app.inject({ method: "GET", url: "/v1/transfers/x" })).json()).toMatchObject({ error: "rate_limited" });
  });
});

describe("/v1/route is limited on a miss only", () => {
  const setup = () => {
    const chain = fakeReads({ ...emptyWorld(), held: 5_000n });
    return makeApi({ reads: chain.reads, solanaReads: chain.solana.reads, warmRoutes: true });
  };
  const MOVE = (amount: number) => `/v1/route?kind=move-to-wallet&solanaWallet=${SOLANA_WALLET}&token=${WSOL_WRAPPER}&amount=${amount}`;

  it(`builds ${ROUTE_LIMIT.max} different routes a minute for one client, then 429; a route already built is served from the cache and costs nothing`, async () => {
    const api = setup();
    for (let i = 1; i <= ROUTE_LIMIT.max; i++) expect((await api.get(MOVE(1000 + i))).status, `route ${i}`).toBe(200);
    const over = await api.get(MOVE(5000));
    expect([over.status, over.body.error]).toEqual([429, "rate_limited"]);
    // Built before: a cache hit, never counted.
    expect((await api.get(MOVE(1001))).status).toBe(200);
    expect((await api.get(MOVE(1001))).status).toBe(200);
  });

  it("counts a client by its own address: another client still builds", async () => {
    const api = setup();
    await api.get("/v1/switches"); // loads the route facts, as the server does at start
    const from = (ip: string, amount: number) => api.app.inject({ method: "GET", url: MOVE(amount), remoteAddress: ip }).then((r) => r.statusCode);
    for (let i = 1; i <= ROUTE_LIMIT.max; i++) expect(await from("203.0.113.1", 2000 + i)).toBe(200);
    expect(await from("203.0.113.1", 4000)).toBe(429);
    expect(await from("203.0.113.2", 4000)).toBe(200);
  });
});
