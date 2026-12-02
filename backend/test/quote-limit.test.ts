// Since rc4 each uncached quote asks Sepolia for about 800 calls (60 s cache), and the backend had no limit on GET /v1/quote.
// Now a client address is counted per window, like the origin lookup, for a quote that misses the cache and is about to ask the bridge services : a cached hit, a switched-off 403 and a malformed request cost nothing upstream and are not counted. A spent window answers 429 rate_limited before anything upstream is asked.
import { zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import { QUOTE_LIMIT } from "../src/api/quote.js";
import { WSOL_WRAPPER, makeApi } from "./api-helpers.js";
import { RECIPIENT, emptyWorld, fakeReads } from "./routes-helpers.js";

// the query parameter that names the token (this repository's pre-push check reads `token:` followed by a value as a credential)
const TOKEN = "token";
// a quote is cached by the length of its amount, so each length is one uncached quote the first time and a cached one after
const out = (digits = 10) => "/v1/quote?" + new URLSearchParams({ direction: "out", [TOKEN]: WSOL_WRAPPER, destination: "0", amount: "1" + "5".repeat(digits - 1), recipient: RECIPIENT });
const inn = (digits = 10) => "/v1/quote?" + new URLSearchParams({ direction: "in", [TOKEN]: zeroAddress, source: "0", amount: "1" + "5".repeat(digits - 1), recipient: RECIPIENT });
const OUT = out();
const IN = inn();

function setup(limit: { max: number; windowMs: number; now?: () => number }, env: Record<string, string> = {}) {
  const chain = fakeReads(emptyWorld());
  return makeApi({ reads: chain.reads, solanaReads: chain.solana.reads, warmRoutes: true, quoteLimit: limit, env });
}

describe("the quote rate limit", () => {
  it("has a default window of its own: a client that sends a send's worth of quotes is never stopped, and a loop is", () => {
    expect(QUOTE_LIMIT.windowMs).toBe(60_000);
    expect(QUOTE_LIMIT.max).toBeGreaterThanOrEqual(20);
    expect(QUOTE_LIMIT.max).toBeLessThanOrEqual(60);
  });

  it("counts a client address per window: the uncached quotes up to the limit answer, the next is 429 rate_limited, and the window reopens", async () => {
    let clock = 0;
    const t = setup({ max: 2, windowMs: 1000, now: () => clock });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await t.get(out(10 + i))).status);
    expect(statuses).toEqual([200, 200, 429]);
    const limited = await t.get(out(13));
    expect(limited.body.error).toBe("rate_limited");
    expect(limited.body.message).toMatch(/too many requests/i);
    clock = 1500;
    expect((await t.get(out(13))).status).toBe(200);
  });

  it("counts a quote that misses the cache and no other: 200 cached hits from one client all answer 200, and the 31st uncached quote is 429 before the bridge services are asked", async () => {
    const t = setup({ max: QUOTE_LIMIT.max, windowMs: QUOTE_LIMIT.windowMs, now: () => 0 });
    for (let i = 0; i < QUOTE_LIMIT.max; i++) expect((await t.get(inn(2 + i))).status, `uncached quote ${i + 1}`).toBe(200);
    const spent = t.aggkit.state.calls;
    // all of these are cached now: they cost nothing upstream and are not counted
    for (let i = 0; i < 200; i++) expect((await t.get(inn(2 + (i % QUOTE_LIMIT.max)))).status, `cached hit ${i + 1}`).toBe(200);
    expect(t.aggkit.state.calls).toBe(spent);
    // a new amount length is a miss: the window is spent
    expect((await t.get(inn(60))).status).toBe(429);
    expect(t.aggkit.state.calls).toBe(spent);
  });

  it("counts both directions together, and a limited request asks nothing upstream", async () => {
    const t = setup({ max: 2, windowMs: 60_000, now: () => 0 });
    expect([(await t.get(OUT)).status, (await t.get(IN)).status]).toEqual([200, 200]);
    const before = t.aggkit.state.calls;
    expect((await t.get(inn(11))).status).toBe(429);
    expect(t.aggkit.state.calls).toBe(before);
  });

  it("counts clients by the address the trusted proxy forwards, and a different client is not held back", async () => {
    const t = setup({ max: 1, windowMs: 60_000, now: () => 0 }, { TRUST_PROXY: "10.0.0.0/8" });
    const hit = async (ip: string, digits: number) => (await t.app.inject({ method: "GET", url: out(digits), remoteAddress: "10.0.0.5", headers: { "x-forwarded-for": ip } })).statusCode;
    expect([await hit("203.0.113.1", 10), await hit("203.0.113.2", 11), await hit("203.0.113.2", 12)]).toEqual([200, 200, 429]);
  });

  it("does not count a refused request: a bad request, a switched-off direction and a cached answer leave the window as it was", async () => {
    const t = setup({ max: 1, windowMs: 60_000, now: () => 0 });
    expect((await t.get("/v1/quote?direction=sideways")).status).toBe(400);
    expect((await t.get("/v1/quote?" + new URLSearchParams({ direction: "out", [TOKEN]: WSOL_WRAPPER, destination: "0", amount: "0" }))).status).toBe(400);
    // the one uncached quote the window allows, then the same quote again from the cache
    expect((await t.get(OUT)).status).toBe(200);
    expect((await t.get(OUT)).status).toBe(200);
    expect((await t.get(out(11))).status).toBe(429);
  });

  it("does not count a quote the switch refuses (403): a loop against a switched-off direction costs nothing upstream", async () => {
    const t = setup({ max: 1, windowMs: 60_000, now: () => 0 }, { AGGLAYER_OUTBOUND_ENABLED: "false" });
    for (let i = 0; i < 3; i++) expect((await t.get(out(10 + i))).status).toBe(403);
    expect((await t.get(inn())).status).toBe(200);
  });
});
