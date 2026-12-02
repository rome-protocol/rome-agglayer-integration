// The queue of outside logo reads, and the miss the token JSON keeps for an address that is no adapter.
import { describe, expect, it, vi } from "vitest";
import type { Cache } from "../src/db/cache.js";
import { createMintLogos, type MintLogoStore } from "../src/api/mintlogos.js";
import { createPresentation } from "../src/api/presentation.js";
import { createRequester } from "../src/api/requester.js";
import { CallReverted } from "../src/routes/reader.js";
import { testConfig } from "./net-env.js";
import { makeApi } from "./api-helpers.js";
import { chainWith, setupRequester, tok } from "./requester-helpers.js";

/** A cache that keeps what it is given, as Redis does (a null from the load is never kept). */
function memoryCache(): Cache {
  const kept = new Map<string, unknown>();
  const cache = {
    async getOrLoad<T>(key: string, _ttl: number, load: () => Promise<T | null>): Promise<T | null> {
      if (kept.has(key)) return kept.get(key) as T;
      const value = await load();
      if (value !== null) kept.set(key, value);
      return value;
    },
    async getOrLoadStale<T>(_key: string, _ttl: number, load: () => Promise<T>): Promise<{ value: T; stale: boolean }> { return { value: await load(), stale: false }; },
    async del(key: string): Promise<void> { kept.delete(key); },
    async peek(): Promise<null> { return null; },
    async copy<T>(_key: string, load: () => Promise<T>): Promise<{ value: T; stale: boolean }> { return { value: await load(), stale: false }; },
  };
  return cache as unknown as Cache;
}

const noStore: MintLogoStore = { has: async () => false, get: async () => null, mints: async () => [], put: async () => true };

describe("the queue of outside logo reads", () => {
  /** Mints whose metadata read waits until the test lets it go: the read of a mint has started once its uri was asked. */
  function setup(queue: { atOnce: number; queueMax: number } | undefined) {
    const started: string[] = [];
    const release = new Map<string, () => void>();
    const uriOf = (mint: string) => new Promise<string | null>((resolve) => { started.push(mint); release.set(mint, () => resolve(null)); });
    const logos = createMintLogos({ store: noStore, uriOf, fetch: (async () => { throw new Error("no fetch"); }) as never, cache: memoryCache(), romeChainId: 1, ...(queue && { queue }) });
    return { logos, started, release };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("runs at most `atOnce` reads together, holds `queueMax` more, makes none beyond that and keeps no miss for one it did not make, and starts a waiting read when a running one ends", async () => {
    const { logos, started, release } = setup({ atOnce: 2, queueMax: 1 });
    const results = ["m1", "m2", "m3"].map((m) => logos.ingest(m));
    await tick();
    expect(started).toEqual(["m1", "m2"]);
    expect(logos.full()).toBe(true);
    // The queue is full: this read is not made, at once.
    expect(await logos.ingest("m4")).toBe(false);
    expect(started).toEqual(["m1", "m2"]);
    release.get("m1")!();
    await tick();
    expect(started).toEqual(["m1", "m2", "m3"]);
    expect(logos.full()).toBe(false);
    // m4 was never read and no miss was kept for it: asked again with room, it is read.
    release.get("m2")!();
    const again = logos.ingest("m4");
    await tick();
    expect(started).toContain("m4");
    release.get("m3")!();
    release.get("m4")!();
    expect(await Promise.all([...results, again])).toEqual([false, false, false, false]);
    expect(logos.full()).toBe(false);
  });

  it("never has more than `atOnce` reads running, also after a running read hands its place to a waiting one", async () => {
    let inFlight = 0;
    let most = 0;
    const started: string[] = [];
    const release = new Map<string, () => void>();
    const uriOf = (mint: string) => new Promise<string | null>((resolve) => {
      started.push(mint);
      inFlight += 1;
      most = Math.max(most, inFlight);
      release.set(mint, () => { inFlight -= 1; resolve(null); });
    });
    const logos = createMintLogos({ store: noStore, uriOf, fetch: (async () => { throw new Error("no fetch"); }) as never, cache: memoryCache(), romeChainId: 1, queue: { atOnce: 2, queueMax: 3 } });
    const results = ["m1", "m2", "m3", "m4", "m5"].map((m) => logos.ingest(m));
    await tick();
    expect(started).toEqual(["m1", "m2"]);
    release.get("m1")!();
    await tick();
    expect(started).toEqual(["m1", "m2", "m3"]);
    expect(inFlight).toBe(2);
    // A read asked after the hand-over waits its turn: the place that was handed over is still counted as running.
    results.push(logos.ingest("m6"));
    await tick();
    expect(started).toEqual(["m1", "m2", "m3"]);
    release.get("m2")!();
    release.get("m3")!();
    await tick();
    release.get("m4")!();
    release.get("m5")!();
    await tick();
    release.get("m6")!();
    await Promise.all(results);
    expect(started).toEqual(["m1", "m2", "m3", "m4", "m5", "m6"]);
    expect(most).toBe(2);
    expect(logos.full()).toBe(false);
  });

  it("counts a read as soon as it is asked: full() is true right after the ask, and the store and the cache are not read for a mint the queue drops", async () => {
    const has = vi.fn(async () => false);
    const store: MintLogoStore = { ...noStore, has };
    const logos = createMintLogos({ store, uriOf: () => new Promise<string | null>(() => undefined), fetch: (async () => { throw new Error("no fetch"); }) as never, cache: memoryCache(), romeChainId: 1, queue: { atOnce: 1, queueMax: 1 } });
    void logos.ingest("m1");
    expect(logos.full()).toBe(false);
    void logos.ingest("m2");
    expect(logos.full()).toBe(true);
    expect(await logos.ingest("m3")).toBe(false);
    await tick();
    expect(has).toHaveBeenCalledTimes(1);
  });

  it("takes its numbers from the settings (AGGLAYER_LOGO_FETCH_AT_ONCE 4 and AGGLAYER_LOGO_FETCH_QUEUE_MAX 32 by default), and frees its places when a read fails", async () => {
    const cfg = testConfig({});
    expect(cfg.logoFetch).toEqual({ atOnce: 4, queueMax: 32 });
    expect(testConfig({ AGGLAYER_LOGO_FETCH_AT_ONCE: "1", AGGLAYER_LOGO_FETCH_QUEUE_MAX: "5" }).logoFetch).toEqual({ atOnce: 1, queueMax: 5 });
    for (const bad of ["0", "-1", "1.5", "abc"]) {
      expect(() => testConfig({ AGGLAYER_LOGO_FETCH_AT_ONCE: bad }), bad).toThrow(/AGGLAYER_LOGO_FETCH_AT_ONCE/);
      expect(() => testConfig({ AGGLAYER_LOGO_FETCH_QUEUE_MAX: bad }), bad).toThrow(/AGGLAYER_LOGO_FETCH_QUEUE_MAX/);
    }
    const failing = createMintLogos({ store: noStore, uriOf: async () => { throw new Error("no answer"); }, fetch: fetch, cache: memoryCache(), romeChainId: 1, queue: { atOnce: 1, queueMax: 0 } });
    expect(await failing.ingest("a")).toBe(false);
    expect(failing.full()).toBe(false);
    expect(await failing.ingest("b")).toBe(false);
  });
});

describe("the list's first read of logos", () => {
  const base = { address: "0xa", symbol: "S", name: "N", decimals: 6 };
  const tokens = ["m1", "m2", "m3"].map((mint) => ({ ...base, mint }));
  const presentationWith = (mintLogos: unknown) => createPresentation({
    registry: { agglayer: async () => ({}) } as never, tokens: { list: async () => ({ tokens, stale: false }) } as never, chains: {} as never,
    cache: memoryCache(), romeChainId: 1, romeNetworkId: 7, bridgeAddress: async () => null, coins: { coinOf: async () => { throw new Error("no chain"); } }, read: async () => { throw new Error("no chain"); },
    mintLogos: mintLogos as never,
  });

  it("starts no more reads once the queue is full, and leaves the mints it did not start to the next list", async () => {
    let room = 1;
    const ingest = vi.fn(async () => { room -= 1; return false; });
    const logos = { stored: async () => new Set<string>(), ingest, full: () => room <= 0 };
    const presentation = presentationWith(logos);
    await presentation.list();
    expect(ingest.mock.calls.map((c) => (c as unknown as string[])[0])).toEqual(["m1"]);
    room = 5;
    await presentation.list();
    expect(ingest.mock.calls.map((c) => (c as unknown as string[])[0])).toEqual(["m1", "m2", "m3"]);
  });
});

describe("one list larger than the queue (the real queue and the real list)", () => {
  const base = { address: "0xa", symbol: "S", name: "N", decimals: 6 };
  const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0)); };
  const mints = (n: number) => Array.from({ length: n }, (_, i) => ({ ...base, mint: "m" + String(i) }));

  it("starts only what the queue can hold, and the mints it left are asked again by a later list until every one has been read", async () => {
    const started: string[] = [];
    const release: (() => void)[] = [];
    const uriOf = (mint: string) => new Promise<string | null>((resolve) => { started.push(mint); release.push(() => resolve(null)); });
    const logos = createMintLogos({ store: noStore, uriOf, fetch: (async () => { throw new Error("no fetch"); }) as never, cache: memoryCache(), romeChainId: 1, queue: { atOnce: 1, queueMax: 1 } });
    const tokens = ["m1", "m2", "m3", "m4", "m5"].map((mint) => ({ ...base, mint }));
    const presentation = createPresentation({
      registry: { agglayer: async () => ({}) } as never, tokens: { list: async () => ({ tokens, stale: false }) } as never, chains: {} as never,
      cache: memoryCache(), romeChainId: 1, romeNetworkId: 7, bridgeAddress: async () => null, coins: { coinOf: async () => { throw new Error("no chain"); } }, read: async () => { throw new Error("no chain"); },
      mintLogos: logos,
    });
    const drain = async () => { while (release.length) { release.shift()!(); await settle(); } };
    // The first list holds atOnce + queueMax reads and drops the rest.
    await presentation.list();
    await settle();
    expect(started).toEqual(["m1"]);
    await drain();
    expect(started).toEqual(["m1", "m2"]);
    await presentation.list();
    await settle();
    await drain();
    expect(started).toEqual(["m1", "m2", "m3", "m4"]);
    await presentation.list();
    await settle();
    await drain();
    expect(started).toEqual(["m1", "m2", "m3", "m4", "m5"]);
    // Every mint has now been asked once: a list asks for none of them again.
    await presentation.list();
    await settle();
    expect(started).toHaveLength(5);
  });

  it("reads 36 of 40 logoless mints in the first list at the default queue (4 at once, 32 waiting) and the other 4 in the next", async () => {
    const started: string[] = [];
    const release: (() => void)[] = [];
    const uriOf = (mint: string) => new Promise<string | null>((resolve) => { started.push(mint); release.push(() => resolve(null)); });
    const logos = createMintLogos({ store: noStore, uriOf, fetch: (async () => { throw new Error("no fetch"); }) as never, cache: memoryCache(), romeChainId: 1 });
    const tokens = mints(40);
    const presentation = createPresentation({
      registry: { agglayer: async () => ({}) } as never, tokens: { list: async () => ({ tokens, stale: false }) } as never, chains: {} as never,
      cache: memoryCache(), romeChainId: 1, romeNetworkId: 7, bridgeAddress: async () => null, coins: { coinOf: async () => { throw new Error("no chain"); } }, read: async () => { throw new Error("no chain"); },
      mintLogos: logos,
    });
    await presentation.list();
    await settle();
    expect(started).toHaveLength(4);
    while (release.length) { release.shift()!(); await settle(); }
    expect(started).toHaveLength(36);
    await presentation.list();
    await settle();
    while (release.length) { release.shift()!(); await settle(); }
    expect(new Set(started).size).toBe(40);
  });
});

describe("the settings reach the queue and the miss cache (services.ts)", () => {
  it("builds the logo queue from AGGLAYER_LOGO_FETCH_AT_ONCE and AGGLAYER_LOGO_FETCH_QUEUE_MAX", async () => {
    const hung = { async account(): Promise<never> { return new Promise<never>(() => undefined); } };
    const api = makeApi({ env: { AGGLAYER_LOGO_FETCH_AT_ONCE: "1", AGGLAYER_LOGO_FETCH_QUEUE_MAX: "1" }, solanaReads: hung, mintLogoStore: noStore });
    const logos = api.api.mintLogos!;
    void logos.ingest("m1");
    void logos.ingest("m2");
    expect(logos.full()).toBe(true);
    const roomy = makeApi({ solanaReads: hung, mintLogoStore: noStore }).api.mintLogos!;
    void roomy.ingest("m1");
    void roomy.ingest("m2");
    expect(roomy.full()).toBe(false);
  });

  it("keeps the token JSON miss for AGGLAYER_TOKEN_JSON_MISS_SECONDS (60 by default), and writes none at 0", async () => {
    const missTtls = async (env: Record<string, string>) => {
      const api = setupRequester(chainWith([], []), { env });
      await api.warm();
      expect((await api.raw(`/v1/token-json/${tok(9).adapter}`)).statusCode).toBe(404);
      return [...api.redis.ttls].filter(([k]) => k.includes("token-json-miss")).map(([, ttl]) => ttl);
    };
    expect(await missTtls({})).toEqual([60]);
    expect(await missTtls({ AGGLAYER_TOKEN_JSON_MISS_SECONDS: "300" })).toEqual([300]);
    expect(await missTtls({ AGGLAYER_TOKEN_JSON_MISS_SECONDS: "0" })).toEqual([]);
  });
});

describe("the token JSON of an address that is no adapter", () => {
  const FACTORY = "0x00000000000000000000000000000000000000f5";
  const ADAPTER = "0x00000000000000000000000000000000000000d1";
  const OTHER = "0x00000000000000000000000000000000000000d2";
  function make(o: { missSeconds?: number; begun?: (a: string) => unknown; failOnce?: boolean } = {}) {
    const asked: string[] = [];
    let failed = false;
    const read = async (_n: number, to: string, _abi: unknown, fn: string, args: readonly unknown[]): Promise<unknown> => {
      if (fn === "isAdapter") {
        asked.push(String(args[0]));
        if (o.failOnce && !failed) { failed = true; throw new Error("proxy down"); }
        if (String(args[0]) === ADAPTER && o.begun === undefined && to === FACTORY) return true;
        return false;
      }
      if (fn === "name") return "Ether";
      if (fn === "symbol") return "ETH";
      if (fn === "mintId") return `0x${"11".repeat(32)}`;
      throw new Error(`unexpected ${fn}`);
    };
    const requester = createRequester({
      factory: FACTORY, romeChainId: 1, romeNetworkId: 7, publicUrl: undefined, store: undefined,
      begun: { find: async (a: string) => (o.begun ? o.begun(a) : null) } as never,
      presentation: { originOf: async () => undefined, verifiedOf: async () => undefined, removed: async () => false } as never,
      cache: memoryCache(), read: read as never,
      ...(o.missSeconds !== undefined && { missSeconds: o.missSeconds }),
    });
    return { requester, asked };
  }

  it("is asked of the chain once, then answered from the kept miss, per address", async () => {
    const { requester, asked } = make();
    expect(await requester.json(OTHER)).toBeNull();
    expect(await requester.json(OTHER)).toBeNull();
    expect(await requester.json(OTHER)).toBeNull();
    expect(asked).toEqual([OTHER]);
    // Another address is its own miss; an adapter is served and kept as before.
    expect(await requester.json("0x00000000000000000000000000000000000000d3")).toBeNull();
    expect(asked).toHaveLength(2);
    expect(await requester.json(ADAPTER)).toMatchObject({ name: "Ether (Rome)", symbol: "ETH" });
  });

  it("keeps no miss with the setting at 0 (the chain is asked every time, as before), and keeps none for a read that failed", async () => {
    const off = make({ missSeconds: 0 });
    await off.requester.json(OTHER);
    await off.requester.json(OTHER);
    expect(off.asked).toEqual([OTHER, OTHER]);
    const flaky = make({ failOnce: true });
    await expect(flaky.requester.json(OTHER)).rejects.toThrow();
    expect(await flaky.requester.json(OTHER)).toBeNull();
    expect(await flaky.requester.json(OTHER)).toBeNull();
    expect(flaky.asked).toEqual([OTHER, OTHER]);
  });

  it("never answers from a miss for an address the Begun copy knows (a pending setup)", async () => {
    let known = false;
    const { requester } = make({ begun: () => (known ? { network: 1, token: "0x1" } : null) });
    expect(await requester.json(OTHER)).toBeNull();
    known = true;
    expect(await requester.json(OTHER)).toMatchObject({ name: "Ether (Rome)" });
  });

  it("is the setting AGGLAYER_TOKEN_JSON_MISS_SECONDS: 60 by default, 0 turns it off, anything but a whole number is refused", () => {
    expect(testConfig({}).tokenJsonMissSeconds).toBe(60);
    expect(testConfig({ AGGLAYER_TOKEN_JSON_MISS_SECONDS: "0" }).tokenJsonMissSeconds).toBe(0);
    expect(testConfig({ AGGLAYER_TOKEN_JSON_MISS_SECONDS: "300" }).tokenJsonMissSeconds).toBe(300);
    for (const bad of ["-1", "1.5", "abc"]) expect(() => testConfig({ AGGLAYER_TOKEN_JSON_MISS_SECONDS: bad }), bad).toThrow(/AGGLAYER_TOKEN_JSON_MISS_SECONDS/);
    void CallReverted;
  });
});
