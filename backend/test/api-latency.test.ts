import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createCache } from "../src/db/cache.js";
import { REGISTRY_CHAIN, REGISTRY_TOKENS, WSOL_WRAPPER, WSOL, fakeAggkit, fakeRegistry, makeApi } from "./api-helpers.js";
import { haveServices, useTestDb } from "./helpers.js";

const p95 = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1]!;

async function timed(n: number, run: (i: number) => Promise<{ status: number }>): Promise<number[]> {
  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    const res = await run(i);
    times.push(performance.now() - t);
    expect(res.status).toBe(200);
  }
  return times;
}

describe.skipIf(!haveServices)("API latency against real Redis", () => {
  const db = useTestDb();
  const apiOver = (extra: { aggkit?: ReturnType<typeof fakeAggkit>; registry?: ReturnType<typeof fakeRegistry> } = {}) =>
    makeApi({ cache: createCache(db.redis(), `${db.prefix()}${randomUUID()}:`), quoteLimit: { max: 100_000, windowMs: 60_000 }, ...extra });

  it("page-load reads (tokens, chains, switches) call no upstream once warm, and answer under 200 ms (p95)", async () => {
    const api = apiOver();
    await Promise.all(["/v1/tokens", "/v1/chains"].map((u) => api.get(u))); // warm
    const registryBefore = { ...api.registry.state };
    const paths = ["/v1/tokens", "/v1/chains", "/v1/switches"];
    const times = await timed(200, async (i) => ({ status: (await api.get(paths[i % paths.length]!)).status }));
    expect(p95(times)).toBeLessThan(200);
    expect(api.aggkit.state.calls).toBe(0); // a page load never reaches AggKit
    expect(api.registry.state.tokenCalls).toBe(registryBefore.tokenCalls);
    expect(api.registry.state.chainCalls).toBe(registryBefore.chainCalls);
  });

  it("a cold token list and chain config call the registry once each, never AggKit", async () => {
    const api = apiOver();
    await Promise.all([api.get("/v1/tokens"), api.get("/v1/tokens"), api.get("/v1/chains"), api.get("/v1/chains")]);
    expect(api.registry.state).toMatchObject({ tokenCalls: 1, chainCalls: 1 });
    expect(api.aggkit.state.calls).toBe(0);
  });

  it("a quote miss answers under 600 ms (p95) with a bridge service that takes 100 ms per call, and a hit under 200 ms", async () => {
    const tokens = Array.from({ length: 60 }, (_, i) => ({
      address: `0x${(i + 1).toString(16).padStart(40, "0")}`, mintId: WSOL, symbol: `T${i}`, name: `Token ${i}`, decimals: 9, kind: "spl_wrapper",
    }));
    const api = apiOver({ aggkit: fakeAggkit({ delayMs: 100 }), registry: fakeRegistry({ tokens: [...REGISTRY_TOKENS, ...tokens], chain: REGISTRY_CHAIN }) });
    const url = (token: string) => `/v1/quote?direction=out&token=${token}&destination=0&amount=1500000000`;
    const misses = await timed(tokens.length, (i) => api.get(url(tokens[i]!.address)));
    expect(p95(misses)).toBeLessThan(600);
    const hits = await timed(200, () => api.get(url(tokens[0]!.address)));
    expect(p95(hits)).toBeLessThan(200);
    expect(api.aggkit.state.calls).toBe(tokens.length * 2); // two upstream calls per miss, none for a hit
  });

  it("the quote's two upstream calls run side by side, not one after the other", async () => {
    const api = apiOver({ aggkit: fakeAggkit({ delayMs: 200 }) });
    const t = performance.now();
    await api.get(`/v1/quote?direction=out&token=${WSOL_WRAPPER}&destination=0&amount=5`);
    expect(performance.now() - t).toBeLessThan(380);
  });
});
