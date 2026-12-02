// The token JSON's symbol is what the chain holds for the adapter. only the "ro" SYMBOL prefix is dropped, the name stays "<origin name> (Rome)".
// An adapter of the configured factory (v4 and later) has its Metaplex symbol written as the origin's own, cut to 10 bytes, and the JSON says the same. An adapter an EARLIER factory made has whatever that factory wrote:
// "ro" + the origin's symbol cut to 8 for factory v2 and v3, the origin's own cut to 10 for factory v1 and for a v4 that has since moved to the legacy list. The JSON reads it from the adapter's wrapper, never infers "ro".
import { describe, expect, it } from "vitest";
import { createRequester } from "../src/api/requester.js";

const FACTORY = "0x00000000000000000000000000000000000000f5";
const EARLIER = "0x00000000000000000000000000000000000000f3";
const ADAPTER = "0x00000000000000000000000000000000000000d1";
const WRAPPER = "0x00000000000000000000000000000000000000b1";

/** `madeBy`: which factory knows the adapter. `held`: the symbol an earlier factory's wrapper holds (what that factory wrote). */
function make(name: string, symbol: string, o: { madeBy?: "configured" | "earlier"; held?: string; cache?: Map<string, unknown>; factory?: string; calls?: string[] } = {}) {
  const store = o.cache ?? new Map<string, unknown>();
  const cache = { getOrLoad: async <T>(key: string, _ttl: number, load: () => Promise<T>) => { if (store.has(key)) return store.get(key) as T; const v = await load(); store.set(key, v); return v; } };
  const factory = o.factory ?? FACTORY;
  const read = async (_n: number, to: string, _abi: unknown, fn: string): Promise<unknown> => {
    o.calls?.push(fn);
    if (fn === "isAdapter") return (o.madeBy ?? "configured") === "configured" ? to === factory : to === EARLIER;
    if (fn === "name") return name;
    if (fn === "symbol") return to === WRAPPER ? o.held : symbol;
    if (fn === "mintId") return `0x${"11".repeat(32)}`;
    if (fn === "wrapper") return WRAPPER;
    throw new Error(`unexpected ${fn}`);
  };
  return createRequester({
    factory: factory as never, romeChainId: 1, romeNetworkId: 7, publicUrl: undefined, store: undefined,
    begun: { find: async () => null } as never,
    presentation: { originOf: async () => undefined, verifiedOf: async () => undefined, removed: async () => false } as never,
    cache: cache as never, read: read as never,
    legacyFactories: async () => [EARLIER] as never,
  });
}

describe("the token JSON's symbol of an adapter of the configured factory (the \"ro\" prefix is dropped)", () => {
  it("is the origin's own symbol, and the name keeps \" (Rome)\"", async () => {
    expect(await make("Dai Stablecoin", "DAI").json(ADAPTER)).toMatchObject({ name: "Dai Stablecoin (Rome)", symbol: "DAI" });
    expect(await make("Tether USD", "USDT").json(ADAPTER)).toMatchObject({ name: "Tether USD (Rome)", symbol: "USDT" });
  });

  it("is cut to 10 bytes (Metaplex's limit) on a character boundary, the name to 25 bytes before \" (Rome)\"", async () => {
    expect((await make("Long", "ABCDEFGHIJK").json(ADAPTER))?.symbol).toBe("ABCDEFGHIJ");
    // 9 one-byte letters then a two-byte letter ends at byte 11: the cut at 10 falls inside it, so it falls before.
    expect((await make("Long", "ABCDEFGHIé").json(ADAPTER))?.symbol).toBe("ABCDEFGHI");
    expect((await make("A".repeat(30), "AAA").json(ADAPTER))?.name).toBe(`${"A".repeat(25)} (Rome)`);
  });

  it("does not read a wrapper", async () => {
    const calls: string[] = [];
    await make("Dai Stablecoin", "DAI", { calls }).json(ADAPTER);
    expect(calls).not.toContain("wrapper");
  });
});

describe("the token JSON's symbol of an adapter an earlier factory made is the one its wrapper holds", () => {
  const earlier = (held: string) => ({ madeBy: "earlier", held }) as const;

  it("factory v2 and v3 wrote \"ro\" + the origin's symbol: the JSON keeps \"roDAI\"; the name is unchanged", async () => {
    expect(await make("Dai Stablecoin", "DAI", earlier("roDAI")).json(ADAPTER)).toMatchObject({ name: "Dai Stablecoin (Rome)", symbol: "roDAI" });
    expect((await make("Long", "ABCDEFGHIJ", earlier("roABCDEFGH")).json(ADAPTER))?.symbol).toBe("roABCDEFGH");
  });

  it("factory v1, and a v4 that has moved to the legacy list, wrote the plain symbol: the JSON stays plain, no \"ro\" is inferred", async () => {
    expect(await make("Dai Stablecoin", "DAI", earlier("DAI")).json(ADAPTER)).toMatchObject({ name: "Dai Stablecoin (Rome)", symbol: "DAI" });
    expect((await make("Long", "ABCDEFGHIJK", earlier("ABCDEFGHIJ")).json(ADAPTER))?.symbol).toBe("ABCDEFGHIJ");
  });
});

describe("the facts are kept per configured factory", () => {
  it("an entry another factory's run kept is not served, and an old-shape entry (no factory in its key) is not either", async () => {
    const cache = new Map<string, unknown>();
    cache.set(`token-json:1:${ADAPTER}`, { name: "Dai Stablecoin", symbol: "DAI", mint: "x" });
    await make("Dai Stablecoin", "roDAI", { madeBy: "earlier", held: "roDAI", cache }).json(ADAPTER);
    expect([...cache.keys()].filter((k) => k.includes(FACTORY) && k.startsWith("token-json:")).length).toBe(1);
    // The same cache read again by the app with another configured factory (the factory moved on): the earlier entry is not reused.
    const NEXT = "0x00000000000000000000000000000000000000f6";
    const calls: string[] = [];
    await make("Dai Stablecoin", "DAI", { madeBy: "earlier", held: "roDAI", cache, factory: NEXT, calls }).json(ADAPTER).catch(() => null);
    expect(calls).toContain("isAdapter");
  });
});
