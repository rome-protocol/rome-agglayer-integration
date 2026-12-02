import { describe, expect, it, vi } from "vitest";
import { USER_AGENT } from "../src/aggkit/client.js";
import { jupiterIcon, JUPITER_SEARCH_URL } from "../src/api/jupiter.js";
import { createMintLogos } from "../src/api/mintlogos.js";
import { createPresentation } from "../src/api/presentation.js";
import { createCache } from "../src/db/cache.js";
import { REGISTRY_AGGLAYER, fakeRedis } from "./api-helpers.js";
import { PNG, fakeInternet, memoryLogos, type Page } from "./token-details-helpers.js";

const MINT = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const ICON = "https://img.jup.example/jup.png";
const META = "https://meta.example.com/jup.json";
const META_IMAGE = "https://img.example.com/jup-own.png";
const search = (mint: string) => `${JUPITER_SEARCH_URL}?query=${mint}`;
const meta = (image: string): Page => ({ body: JSON.stringify({ name: "Jup", image }) });
const list = (...entries: object[]): Page => ({ body: JSON.stringify(entries) });

// The Jupiter verified list is the second step of the guide's logo order (registry, Jupiter verified list by mint, the mint's own metadata, letter). It is read by the API, through the logo fetch,
// so the page still never loads a third-party image.
describe("Jupiter's verified icon for a mint", () => {
  it("is the icon of the entry whose id is the mint and that Jupiter marks verified", async () => {
    const net = fakeInternet({ [search(MINT)]: list({ id: "Other11111111111111111111111111111111111111", isVerified: true, icon: "https://x.example/other.png" }, { id: MINT, isVerified: true, icon: ICON }) });
    expect(await jupiterIcon(MINT, net.fetch)).toBe(ICON);
    expect(net.connected).toEqual([search(MINT)]);
    expect(net.sent[0]!["user-agent"]).toBe(USER_AGENT);
  });
  it("is nothing for an entry that is not verified, one for another mint, and an icon that is not an https address of a host", async () => {
    for (const body of [list({ id: MINT, isVerified: false, icon: ICON }), list({ id: "Other11111111111111111111111111111111111111", isVerified: true, icon: ICON }), list({ id: MINT, isVerified: true, icon: "http://img.example/x.png" }), list({ id: MINT, isVerified: true, icon: "data:image/png;base64,AAAA" }), list({ id: MINT, isVerified: true }), list()]) {
      expect(await jupiterIcon(MINT, fakeInternet({ [search(MINT)]: body }).fetch)).toBeNull();
    }
  });
  it("is nothing for a 404, an answer that is not JSON, a list that is not a list, and a refused address: it never fails the caller", async () => {
    for (const page of [{ status: 404 }, { body: "<html>" }, { body: JSON.stringify({ id: MINT }) }, { status: 500, body: "x" }] as Page[]) {
      expect(await jupiterIcon(MINT, fakeInternet({ [search(MINT)]: page }).fetch)).toBeNull();
    }
    expect(await jupiterIcon(MINT, fakeInternet({ [search(MINT)]: list({ id: MINT, isVerified: true, icon: ICON }) }, { "lite-api.jup.ag": ["10.0.0.1"] }).fetch)).toBeNull();
  });
});

describe("a mint's logo in the guide's order", () => {
  const setup = (pages: Record<string, Page>, o: { jupiter: boolean; uri?: string | null }) => {
    const net = fakeInternet(pages);
    const logos = memoryLogos();
    const mintLogos = createMintLogos({ store: logos.store, uriOf: async () => (o.uri === undefined ? META : o.uri), fetch: net.fetch, cache: createCache(fakeRedis().redis), romeChainId: 200010, ...(o.jupiter && { jupiter: (m, signal) => jupiterIcon(m, net.fetch, signal) }) });
    return { net, logos, mintLogos };
  };

  it("takes Jupiter's icon first, and never reads the mint's own metadata when that is stored", async () => {
    const t = setup({ [search(MINT)]: list({ id: MINT, isVerified: true, icon: ICON }), [ICON]: { body: PNG }, [META]: meta(META_IMAGE), [META_IMAGE]: { body: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]) } }, { jupiter: true });
    expect(await t.mintLogos.ingest(MINT)).toBe(true);
    expect(t.logos.rows.get(MINT)).toEqual({ type: "image/png", body: Buffer.from(PNG) });
    expect(t.net.connected).toEqual([search(MINT), ICON]);
  });
  it("falls back to the mint's own metadata image when Jupiter has no verified entry, or its icon is not an accepted image", async () => {
    for (const jupiterPage of [list(), list({ id: MINT, isVerified: true, icon: ICON })]) {
      const t = setup({ [search(MINT)]: jupiterPage, [ICON]: { body: new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><rect/></svg>") }, [META]: meta(META_IMAGE), [META_IMAGE]: { body: PNG } }, { jupiter: true });
      expect(await t.mintLogos.ingest(MINT)).toBe(true);
      expect(t.logos.rows.get(MINT)?.type).toBe("image/png");
      expect(t.net.connected.at(-1)).toBe(META_IMAGE);
    }
  });
  it("is the mint's own metadata alone when Jupiter is not wired (its switch is off): the same reads as before", async () => {
    const t = setup({ [META]: meta(META_IMAGE), [META_IMAGE]: { body: PNG } }, { jupiter: false });
    expect(await t.mintLogos.ingest(MINT)).toBe(true);
    expect(t.net.connected).toEqual([META, META_IMAGE]);
  });
  it("is none when neither gives one, and the mint is not asked again for an hour", async () => {
    const t = setup({}, { jupiter: true, uri: null });
    expect(await t.mintLogos.ingest(MINT)).toBe(false);
    const asked = t.net.connected.length;
    expect(await t.mintLogos.ingest(MINT)).toBe(false);
    expect(t.net.connected).toHaveLength(asked);
  });
});

describe("Jupiter's icon behind its own switch (AGGLAYER_JUPITER_LOGOS)", () => {
  // The whole API: a mint added through the page reads Jupiter first only when the switch is on; off, the reads are the mint's own metadata alone, as before.
  it("is gated by its own switch alone, with token details on or off", async () => {
    const { makeApi } = await import("./api-helpers.js");
    const { fakeSolana, metaplexAccount, metaplexAddress, mintAccount } = await import("./mint-helpers.js");
    const { NEW_MINT, emptyWorld, fakeReads } = await import("./routes-helpers.js");
    const { memoryAdded } = await import("./token-details-helpers.js");
    const run = async (env: Record<string, string>) => {
      const net = fakeInternet({ [search(NEW_MINT)]: list({ id: NEW_MINT, isVerified: true, icon: ICON }), [ICON]: { body: PNG }, [META]: meta(META_IMAGE), [META_IMAGE]: { body: PNG } });
      const logos = memoryLogos();
      const chain = fakeReads({ ...emptyWorld(), factoryWrapper: "0x00000000000000000000000000000000000000a9", wrapperMint: NEW_MINT, wrapperSymbol: "FOO", wrapperName: "Foo coin" });
      const api = makeApi({ env: { AGGLAYER_TOKEN_DETAILS: "true", ...env }, reads: chain.reads, solanaReads: fakeSolana({ [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Foo coin", "FOO", META) }).reads, warmRoutes: true, added: memoryAdded().store, mintLogoStore: logos.store, mintLogoFetch: net.fetch });
      await api.post("/v1/tokens/added", { mint: NEW_MINT });
      return net.connected;
    };
    expect(await run({})).toEqual([META, META_IMAGE]);
    expect((await run({ AGGLAYER_JUPITER_LOGOS: "true" }))[0]).toContain("lite-api.jup.ag");
    expect(await run({ AGGLAYER_TOKEN_DETAILS: "false" })).toEqual([META, META_IMAGE]);
    expect((await run({ AGGLAYER_TOKEN_DETAILS: "false", AGGLAYER_JUPITER_LOGOS: "true" }))[0]).toContain("lite-api.jup.ag");
  });
});

describe("a requester's logo and the listed mints in the token list", () => {
  const ADAPTER = "0x00000000000000000000000000000000000000ad";
  const token = (over: object = {}) => ({ address: "0x00000000000000000000000000000000000000c3", mint: MINT, symbol: "JUP", name: "Jupiter", decimals: 6, addedBy: "rome" as const, ...over });
  const make = (tokens: object[], extra: { requesterLogos?: { adapters(): Promise<string[]> }; mintLogos?: object } = {}) => createPresentation({
    registry: { agglayer: async () => REGISTRY_AGGLAYER } as never, tokens: { list: async () => ({ tokens, stale: false }) } as never, chains: {} as never, cache: createCache(fakeRedis().redis), romeChainId: 200010, romeNetworkId: 7,
    bridgeAddress: async () => null, coins: { coinOf: async () => { throw new Error("no chain"); } }, read: async () => { throw new Error("no chain"); }, ...extra,
  } as never);

  it("lists the requester's logo for a token they set up, after the registry's and the mint's own", async () => {
    const requesterLogos = { adapters: async () => [ADAPTER.toUpperCase().replace("0X", "0x")] };
    const p = make([token({ adapter: ADAPTER })], { requesterLogos });
    expect((await p.list()).tokens[0]!.logo).toBe(`/v1/logos/requester/${ADAPTER}`);
    const stored = { stored: async () => new Set([MINT]), ingest: vi.fn(async () => true), full: () => false, get: vi.fn() };
    const both = make([token({ adapter: ADAPTER })], { requesterLogos, mintLogos: stored });
    expect((await both.list()).tokens[0]!.logo).toBe(`/v1/logos/mint/${MINT}`);
    const registry = make([token({ adapter: ADAPTER, logo: "/v1/logos/jup" })], { requesterLogos, mintLogos: stored });
    expect((await registry.list()).tokens[0]!.logo).toBe("/v1/logos/jup");
  });
  it("lists none for a token whose requester left no logo, and when the store cannot be read", async () => {
    expect((await make([token({ adapter: ADAPTER })], { requesterLogos: { adapters: async () => [] } }).list()).tokens[0]!.logo).toBeUndefined();
    expect((await make([token({ adapter: ADAPTER })], { requesterLogos: { adapters: async () => { throw new Error("down"); } } }).list()).tokens[0]!.logo).toBeUndefined();
  });
  it("starts one read of the logo of a listed mint that has none, once for the life of the process, and never waits for it", async () => {
    let finish: () => void = () => undefined;
    const ingest = vi.fn(() => new Promise<boolean>((r) => { finish = () => r(true); }));
    const p = make([token(), token({ mint: "Other11111111111111111111111111111111111111", address: "0x00000000000000000000000000000000000000c4", symbol: "OTH" })], { mintLogos: { full: () => false, stored: async () => new Set(["Other11111111111111111111111111111111111111"]), ingest, get: vi.fn() } });
    const first = await p.list();
    expect(first.tokens).toHaveLength(2);
    expect(ingest).toHaveBeenCalledTimes(1);
    expect(ingest).toHaveBeenCalledWith(MINT);
    await p.list();
    expect(ingest).toHaveBeenCalledTimes(1);
    finish();
  });
});
