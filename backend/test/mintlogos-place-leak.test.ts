// Probe: a place is given back on every way out of ingest (a stored logo, a kept miss, a read that stores).
import { describe, expect, it } from "vitest";
import type { Cache } from "../src/db/cache.js";
import { createMintLogos, type MintLogoStore } from "../src/api/mintlogos.js";
function memoryCache(): Cache {
  const kept = new Map<string, unknown>();
  return { async getOrLoad(key: string, _t: number, load: () => Promise<unknown>) { if (kept.has(key)) return kept.get(key); const v = await load(); if (v !== null) kept.set(key, v); return v; } } as unknown as Cache;
}
describe("places are given back", () => {
  it("after a mint whose logo is stored and a mint with a kept miss", async () => {
    const store: MintLogoStore = { has: async (m: string) => m === "stored", get: async () => null, mints: async () => [], put: async () => true };
    const cache = memoryCache();
    await cache.getOrLoad("mint-logo-miss:1:missed", 3600, async () => true);
    const logos = createMintLogos({ store, uriOf: () => new Promise<string | null>(() => undefined), fetch: (async () => { throw new Error("x"); }) as never, cache, romeChainId: 1, queue: { atOnce: 1, queueMax: 1 } });
    expect(await logos.ingest("stored")).toBe(true);
    expect(await logos.ingest("missed")).toBe(false);
    void logos.ingest("hung");
    expect(logos.full()).toBe(false);
  });
});
