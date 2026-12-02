import { describe, expect, it } from "vitest";
import { REGISTRY_CHAIN, REGISTRY_TOKENS, WSOL, WSOL_WRAPPER, fakeRegistry, makeApi } from "./api-helpers.js";

const p95 = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1]!;

describe("page loads with a dead, slow registry", () => {
  it("answer under 200 ms (p95) and never call the registry, long after the old 5 and 10 minute TTLs", async () => {
    const tokens = [...REGISTRY_TOKENS, { address: "0x00000000000000000000000000000000000000b1", mintId: WSOL, symbol: "T", name: "T", decimals: 9, kind: "spl_wrapper" }];
    const api = makeApi({ registry: fakeRegistry({ tokens, chain: REGISTRY_CHAIN }) });
    await api.get("/v1/tokens"); // the startup load
    await api.get("/v1/chains");
    api.registry.state.fail = true;
    api.registry.state.delayMs = 600; // a registry that times out
    api.redis.advance(1000);
    const before = { ...api.registry.state };
    const paths = ["/v1/tokens", "/v1/chains", "/v1/switches", `/v1/quote?direction=out&token=${WSOL_WRAPPER}&destination=0&amount=5`];
    const times: number[] = [];
    for (let i = 0; i < 40; i++) {
      const t = performance.now();
      const res = await api.get(paths[i % paths.length]!);
      times.push(performance.now() - t);
      expect(res.status).toBe(200);
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(p95(times)).toBeLessThan(200);
    expect(Math.max(...times)).toBeLessThan(200); // no request is the one that pays for a refresh
    expect(api.registry.state.tokenCalls).toBe(before.tokenCalls);
    expect(api.registry.state.chainCalls).toBe(before.chainCalls);
  });
});
