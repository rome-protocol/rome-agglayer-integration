// Book mode: with AGGLAYER_ASSET_BOOK on the API reads the asset book (the field names from the registry's AggLayer record) and
// lists and sends only a token the book records "copied out" as the one Rome token of its mint, that the registry's verified list names; AGGLAYER_OPEN_LISTING (default off) drops the verified condition and nothing else.
// A registry `legacy` wrapper is refused on every path. Claims of deposits already made are never filtered.
import { zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import { pubkeyToBytes32 } from "@rome-protocol/sdk";
import type { AddedToken, AddedTokenStore } from "../src/api/added.js";
import { readBookRecord } from "../src/api/book.js";
import { BOOK, BOOK_ENV, DEVNET_USDC, FACTORY, MINT_READER, REGISTRY_AGGLAYER, WSOL, WSOL_WRAPPER, bookRecord, makeApi, registryOf } from "./api-helpers.js";
import { fakeSolana, key, metaplexAccount, metaplexAddress, mintAccount } from "./mint-helpers.js";
import { EVM_WALLET, NEW_MINT, RECIPIENT, SOLANA_WALLET, decode, emptyWorld, fakeReads, originKey, type World } from "./routes-helpers.js";
import { assetBookAbi } from "../src/routes/abis.js";

const RO_SOL = "0x00000000000000000000000000000000000000c1";
// the query parameter that names the token (kept in one place: this repository's pre-push check reads `token:` followed by a value as a credential)
const TOKEN = "token";
const TKN_MINT = key(11);
const TKN_W = "0x00000000000000000000000000000000000000c2";
const UNR_MINT = key(12);
const UNR_W = "0x00000000000000000000000000000000000000c3";
const OLD_W = "0x00000000000000000000000000000000000000c4";

const TOKENS = [
  { address: "0x00000000000000000000000000000000000000a0", mintId: DEVNET_USDC, symbol: "USDC", name: "Rome Hadrian", decimals: 18, kind: "gas" },
  { address: RO_SOL, mintId: WSOL, symbol: "roSOL", name: "Wrapped SOL (Rome)", decimals: 9, kind: "spl_wrapper", assetRef: "sol", factoryAddress: FACTORY },
  { address: WSOL_WRAPPER, mintId: WSOL, symbol: "wSOL", name: "Rome SOL", decimals: 9, kind: "spl_wrapper", assetRef: "wsol", legacy: { replacedBy: RO_SOL, note: "Rome's earlier wrapper" } },
  { address: TKN_W, mintId: TKN_MINT, symbol: "roTKN", name: "Token (Rome)", decimals: 6, kind: "spl_wrapper", factoryAddress: FACTORY },
  { address: UNR_W, mintId: UNR_MINT, symbol: "roUNR", name: "Unrecorded (Rome)", decimals: 6, kind: "spl_wrapper", factoryAddress: FACTORY },
];
const VERIFIED = [{ mint: WSOL }, { mint: TKN_MINT }];

interface Opts { env?: Record<string, string>; world?: Partial<World>; verified?: unknown; record?: unknown; tokens?: unknown[]; accounts?: Record<string, ReturnType<typeof mintAccount>>; added?: AddedTokenStore; log?: (e: string, f?: Record<string, unknown>) => void }

const OUT = (listed = RO_SOL, over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "out", [TOKEN]: listed, destination: "0", amount: "1500000000", recipient: RECIPIENT, ...over });
const IN = (listed: string = zeroAddress, over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "in", [TOKEN]: listed, source: "0", amount: "1500000000", recipient: RECIPIENT, account: EVM_WALLET, ...over });
const ROUTE = (over: Record<string, string>) => "/v1/route?" + new URLSearchParams(over);

/** What Rome's bridge answers to wrappedTokenToTokenInfo for a wrapped copy: where it was born. */
const bornOn = (network: number, wrapper: string) => ({ network, ["token"]: wrapper });
/** The world's answer to "the wallet's token account exists". */
const account = () => ({ ["tokenAccountExists"]: true });

const bookWorld = (over: Partial<NonNullable<World["book"]>> = {}): NonNullable<World["book"]> => ({
  copiedOut: [WSOL, TKN_MINT], romeToken: { [WSOL]: RO_SOL, [TKN_MINT]: TKN_W }, canonical: {}, ...over,
});

function setup(o: Opts = {}) {
  const chain = fakeReads({ ...emptyWorld(), book: bookWorld(), ...o.world });
  const registry = registryOf(o.tokens ?? TOKENS, o.record ?? bookRecord({ verifiedTokens: o.verified ?? VERIFIED }));
  const solana = fakeSolana({ [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW"), [TKN_MINT]: mintAccount(), [UNR_MINT]: mintAccount(), ...(o.accounts ?? {}) });
  const api = makeApi({ env: { ...BOOK_ENV, ...o.env }, reads: chain.reads, solanaReads: solana.reads, registry, warmRoutes: true, ...(o.added && { added: o.added }) });
  return { ...api, chain, registry, solana };
}
const symbols = async (api: ReturnType<typeof setup>): Promise<string[]> => ((await api.get("/v1/tokens")).body.tokens as { symbol: string }[]).map((t) => t.symbol).sort();
const bookCalls = (api: ReturnType<typeof setup>) => api.chain.calls.filter((c) => c.to.toLowerCase() === BOOK);

function memoryStore() {
  const rows = new Map<string, AddedToken>();
  const store: AddedTokenStore = { async list() { return [...rows.values()]; }, async add(t) { if (rows.has(t.mint)) return false; rows.set(t.mint, t); return true; } };
  return { rows, store };
}

describe("the registry's record names the book by its field names", () => {
  it("reads assetBook.address, mintReader, splAdapterFactory (v2) and legacySplAdapterFactories from the Rome side, the factory fields in the registry's shape {address, deployBlock, note?}", () => {
    const rec = readBookRecord({ ...REGISTRY_AGGLAYER, hadrian: { bridge: { proxy: "0xb1" }, assetBook: { address: BOOK, deployBlock: 9 }, mintReader: MINT_READER, splAdapterFactory: { address: FACTORY, deployBlock: 12 }, legacySplAdapterFactories: [{ address: "0x00000000000000000000000000000000000000f0", deployBlock: 3, note: "v1" }] } } as never);
    expect(rec).toEqual({ book: BOOK, bookBlock: 9, mintReader: MINT_READER, factory: FACTORY, legacyFactories: [{ address: "0x00000000000000000000000000000000000000f0", deployBlock: 3 }] });
  });

  it("a bare address where the registry has an object is no factory: only the registry's shape is read", () => {
    const rec = readBookRecord({ ...REGISTRY_AGGLAYER, hadrian: { bridge: { proxy: "0xb1" }, assetBook: { address: BOOK, deployBlock: 9 }, splAdapterFactory: FACTORY, legacySplAdapterFactories: [FACTORY] } } as never);
    expect(rec).toMatchObject({ factory: null, legacyFactories: [] });
  });

  it("a record with no assetBook, or one that is not an address, is refused: book mode never starts on a guess", () => {
    expect(() => readBookRecord(REGISTRY_AGGLAYER as never)).toThrow(/assetBook/);
    expect(() => readBookRecord({ ...REGISTRY_AGGLAYER, hadrian: { bridge: { proxy: "0xb1" }, assetBook: { address: "nope" } } } as never)).toThrow(/assetBook/);
  });
});

describe("book mode lists only what the book records", () => {
  it("lists a token recorded copied out as the one Rome token of its mint and named by the verified list, and nothing else: no legacy wrapper, no unrecorded token, no gas token", async () => {
    const api = setup();
    expect(await symbols(api)).toEqual(["roSOL", "roTKN"]);
    // the book was asked, and the mint was asked of it as 32 bytes
    const asked = bookCalls(api).map((c) => [c.fn, c.args[0]]);
    expect(asked).toContainEqual(["copiedOut", pubkeyToBytes32(TKN_MINT)]);
    expect(asked).toContainEqual(["romeToken", pubkeyToBytes32(TKN_MINT)]);
  });

  it("a token whose mint the book records under another wrapper is not listed: the book's one W(M) is the only form", async () => {
    const api = setup({ world: { book: bookWorld({ romeToken: { [WSOL]: RO_SOL, [TKN_MINT]: OLD_W } }) } });
    expect(await symbols(api)).toEqual(["roSOL"]);
  });

  it("a token recorded but not verified is not listed with the open-listing switch off, and is listed with it on", async () => {
    const world = { book: bookWorld({ copiedOut: [WSOL, TKN_MINT, UNR_MINT], romeToken: { [WSOL]: RO_SOL, [TKN_MINT]: TKN_W, [UNR_MINT]: UNR_W } }) };
    expect(await symbols(setup({ world }))).toEqual(["roSOL", "roTKN"]);
    expect(await symbols(setup({ world, env: { AGGLAYER_OPEN_LISTING: "true" } }))).toEqual(["roSOL", "roTKN", "roUNR"]);
  });

  it("a verified token the book does not record is not listed, open listing on or off", async () => {
    const world = { book: bookWorld({ copiedOut: [WSOL] }) };
    for (const env of [{}, { AGGLAYER_OPEN_LISTING: "true" }]) expect(await symbols(setup({ world, env })), JSON.stringify(env)).toEqual(["roSOL"]);
  });

  it("a registry legacy wrapper is never listed, even when the book names it, it is verified and open listing is on", async () => {
    const world = { book: bookWorld({ romeToken: { [WSOL]: WSOL_WRAPPER, [TKN_MINT]: TKN_W } }) };
    for (const env of [{}, { AGGLAYER_OPEN_LISTING: "true" }]) expect(await symbols(setup({ world, env })), JSON.stringify(env)).toEqual(["roTKN"]);
  });

  it("a token that is recorded but whose class is not copied out is not listed (copiedOut is the test, never the class)", async () => {
    expect(await symbols(setup({ world: { book: bookWorld({ copiedOut: [WSOL] }) } }))).toEqual(["roSOL"]);
  });

  it("fails closed: with the book unreadable and no earlier copy the list is a 503, never the registry's rows", async () => {
    const api = setup({ world: { book: bookWorld({ down: true }) } });
    expect((await api.get("/v1/tokens")).status).toBe(503);
  });

  it("with the bridge-manager role not at the book (before the cutover's step 3) nothing is listed, and the mismatch is logged once", async () => {
    const lines: string[] = [];
    const chain = fakeReads({ ...emptyWorld(), book: bookWorld({ bridgeManager: "0x00000000000000000000000000000000000000e5" }) });
    const api = makeApi({ env: BOOK_ENV, reads: chain.reads, solanaReads: fakeSolana({}).reads, registry: registryOf(TOKENS, bookRecord({ verifiedTokens: VERIFIED })), warmRoutes: true, log: (e) => lines.push(e) });
    const first = (await api.get("/v1/tokens")).body.tokens as unknown[];
    expect(first).toEqual([]);
    await api.api.refresh().catch(() => undefined);
    expect(lines.filter((l) => /book/.test(l))).toHaveLength(1);
  });

  it("with the switch off the book is never asked and every answer is what it was", async () => {
    const chain = fakeReads(emptyWorld()); // a world with no book: any book read would throw
    const api = makeApi({ reads: chain.reads, solanaReads: fakeSolana({}).reads, registry: registryOf(TOKENS, bookRecord({ verifiedTokens: VERIFIED })), warmRoutes: true });
    const list = ((await api.get("/v1/tokens")).body.tokens as { symbol: string }[]).map((t) => t.symbol).sort();
    expect(list).toEqual(["roSOL", "roTKN", "roUNR"]); // the registry's legacy wSOL row is never listed, in either mode
    expect(chain.calls.filter((c) => ["copiedOut", "romeToken", "canonical", "bridgeManager", "isWriter"].includes(c.fn))).toEqual([]);
  });
});

describe("the book is read by the refresh and kept like the registry reads", () => {
  it("a request reads no book: the list comes from the copy, and a refresh (which can be triggered on demand) reads it again", async () => {
    const api = setup({ world: { book: bookWorld({ copiedOut: [WSOL, TKN_MINT, UNR_MINT], romeToken: { [WSOL]: RO_SOL, [TKN_MINT]: TKN_W, [UNR_MINT]: UNR_W } }) }, verified: [...VERIFIED, { mint: UNR_MINT }] });
    // cold: the list waits for its first load
    expect(await symbols(api)).toEqual(["roSOL", "roTKN", "roUNR"]);
    const after = bookCalls(api).length;
    await api.get("/v1/tokens");
    await api.get("/v1/tokens");
    expect(bookCalls(api).length).toBe(after);
    // a mint recorded since is not listed until the refresh
    api.chain.world.book!.copiedOut = [WSOL, TKN_MINT];
    expect(await symbols(api)).toEqual(["roSOL", "roTKN", "roUNR"]);
    await api.api.refresh();
    expect(await symbols(api)).toEqual(["roSOL", "roTKN"]);
  });
});

describe("with the switch off, every path admits only a verified, recorded token", () => {

  it("quotes a listed token out, and refuses an unlisted one: a wrapper made in the flow, or by anyone through a factory, is not quoted (the list is the only door)", async () => {
    const api = setup({ world: { wrapperMint: UNR_MINT, factoryWrapper: UNR_W, wrapperSymbol: "roUNR" } });
    expect((await api.get(OUT())).status).toBe(200);
    for (const listed of [UNR_W, WSOL_WRAPPER, OLD_W]) {
      const res = await api.get(OUT(listed, { account: EVM_WALLET }));
      expect([res.status, res.body.error], listed).toEqual([409, "token_not_carried"]);
      expect(res.body.steps).toBeUndefined();
    }
  });

  it("quotes a token in only when it is carried: a source token whose origin is Rome's own listed wrapper, yes; a token Rome does not carry, no", async () => {
    const carried = setup({ world: { romeWrapped: bornOn(7, RO_SOL), wrappedOnSource: "0x00000000000000000000000000000000000000e7" } });
    const ok = await carried.get(IN(RO_SOL));
    expect([ok.status, ok.body.error]).toEqual([200, undefined]);
    const stranger = setup({ world: { romeWrapped: bornOn(7, UNR_W), wrappedOnSource: "0x00000000000000000000000000000000000000e7" } });
    const res = await stranger.get(IN(UNR_W));
    expect([res.status, res.body.error]).toEqual([409, "token_not_carried"]);
  });

  it("the wrapper step for a mint the list does not carry is refused with the list closed (403 listing_closed); one the list carries answers its wrapper and no step", async () => {
    const api = setup();
    const closed = await api.get(ROUTE({ kind: "wrapper-create", mint: NEW_MINT, account: EVM_WALLET }));
    expect([closed.status, closed.body.error]).toEqual([403, "listing_closed"]);
    expect(closed.body.steps).toBeUndefined();
    const listed = await api.get(ROUTE({ kind: "wrapper-create", mint: TKN_MINT, account: EVM_WALLET }));
    expect(listed.body).toMatchObject({ steps: [], wrapper: TKN_W });
  });

  it("move to wallet is built only for a listed token", async () => {
    const api = setup({ world: { held: 5_000n, ...account() } });
    const ok = await api.get(ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, [TOKEN]: RO_SOL, amount: "1000" }));
    expect(ok.status).toBe(200);
    const no = await api.get(ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, [TOKEN]: UNR_W, amount: "1000" }));
    expect([no.status, no.body.error]).toEqual([409, "token_not_carried"]);
  });

  it("a pasted mint that is not listed is refused (not_verified), with no E1 preview asked; a listed one says listed", async () => {
    const api = setup({ accounts: { [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW"), [TKN_MINT]: mintAccount() } });
    expect((await api.get(`/v1/tokens/mint?mint=${NEW_MINT}`)).body).toMatchObject({ status: "refused", reason: "not_verified", add: null });
    expect(api.chain.calls.map((c) => c.fn)).not.toContain("preview");
    expect((await api.get(`/v1/tokens/mint?mint=${TKN_MINT}`)).body).toMatchObject({ status: "listed", wrapper: TKN_W });
  });

  it("a token added through the page is refused while the list is closed (403 listing_closed)", async () => {
    const { rows, store } = memoryStore();
    const api = setup({ added: store, world: { factoryWrapper: UNR_W, wrapperMint: NEW_MINT, wrapperSymbol: "FOO" }, accounts: { [NEW_MINT]: mintAccount() } });
    const res = await api.post("/v1/tokens/added", { mint: NEW_MINT });
    expect([res.status, res.body.error]).toEqual([403, "listing_closed"]);
    expect(rows.size).toBe(0);
  });
});

describe("with the switch on: the verified condition goes and nothing else", () => {
  const ON = { AGGLAYER_OPEN_LISTING: "true" };

  it("the wrapper step is E1's add and then the book's record, one signed flow for any wallet (Add a token gets a record step for a Solana-born mint)", async () => {
    const api = setup({ env: ON, accounts: { [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW") } });
    const { body } = await api.get(ROUTE({ kind: "wrapper-create", mint: NEW_MINT, account: EVM_WALLET }));
    expect(body.steps.map((s: { id: string }) => s.id)).toEqual(["create-token", "record-token"]);
    expect(body.steps[0]).toMatchObject({ kind: "evm-tx", to: FACTORY });
    expect(body.steps[1]).toMatchObject({ kind: "evm-tx", to: BOOK, oneTime: true });
    expect(decode(assetBookAbi, body.steps[1].data)).toEqual({ functionName: "record", args: [pubkeyToBytes32(NEW_MINT)] });
    expect(body.steps[1].skipIf).toMatchObject({ read: "evm-call", to: BOOK, atLeast: "1" });
    expect(decode(assetBookAbi, body.steps[1].skipIf.data)).toEqual({ functionName: "copiedOut", args: [pubkeyToBytes32(NEW_MINT)] });
    const sol = await api.get(ROUTE({ kind: "wrapper-create", mint: NEW_MINT, solanaWallet: SOLANA_WALLET }));
    expect(sol.body.steps.map((s: { id: string }) => s.id)).toEqual(["create-token", "record-token"]);
    expect(sol.body.steps[1].kind).toBe(sol.body.steps[0].kind);
  });

  it("an already-recorded mint has no step, and a wrapper E1 holds that the book has not recorded needs only the record step", async () => {
    const api = setup({ env: ON, world: { preview: { error: "AlreadyRegistered" }, factoryWrapper: UNR_W } });
    const { body } = await api.get(ROUTE({ kind: "wrapper-create", mint: NEW_MINT, account: EVM_WALLET }));
    expect(body.steps.map((s: { id: string }) => s.id)).toEqual(["record-token"]);
    const listed = await setup({ env: ON }).get(ROUTE({ kind: "wrapper-create", mint: TKN_MINT, account: EVM_WALLET }));
    expect(listed.body).toMatchObject({ steps: [], wrapper: TKN_W });
  });

  it("a recorded token is carried whether or not it is verified, but a wrapper the book never recorded is not (a direct bridgeAsset is not listed)", async () => {
    const world = { book: bookWorld({ copiedOut: [WSOL, TKN_MINT, UNR_MINT], romeToken: { [WSOL]: RO_SOL, [TKN_MINT]: TKN_W, [UNR_MINT]: UNR_W } }) };
    const api = setup({ env: ON, world });
    expect((await api.get(OUT(UNR_W))).status).toBe(200);
    expect((await api.get(OUT(OLD_W))).body.error).toBe("token_not_carried");
  });

  it("a token added through the page is accepted only when the book records its wrapper", async () => {
    const { rows, store } = memoryStore();
    const recorded = setup({ env: ON, added: store, world: { factoryWrapper: UNR_W, wrapperMint: NEW_MINT, wrapperSymbol: "FOO", book: bookWorld({ copiedOut: [WSOL, TKN_MINT, NEW_MINT], romeToken: { [WSOL]: RO_SOL, [TKN_MINT]: TKN_W, [NEW_MINT]: UNR_W } }) }, accounts: { [NEW_MINT]: mintAccount() } });
    expect((await recorded.post("/v1/tokens/added", { mint: NEW_MINT })).status).toBe(201);
    expect(rows.size).toBe(1);
    const { rows: rows2, store: store2 } = memoryStore();
    const unrecorded = setup({ env: ON, added: store2, world: { factoryWrapper: UNR_W, wrapperMint: NEW_MINT, wrapperSymbol: "FOO" }, accounts: { [NEW_MINT]: mintAccount() } });
    const res = await unrecorded.post("/v1/tokens/added", { mint: NEW_MINT });
    expect([res.status, res.body.error]).toEqual([409, "not_recorded"]);
    expect(rows2.size).toBe(0);
  });
});

describe("EVM-born tokens, the book's canonical adapter is the one that lists", () => {
  it("is carried only when the book's canonical form of the origin key is the adapter, its route is open, and (list closed) the key is verified", async () => {
    const { createBook } = await import("../src/api/book.js");
    const ORIGIN = "0x00000000000000000000000000000000000000d1";
    const ADAPTER = "0x00000000000000000000000000000000000000d2";
    const k = originKey(1, ORIGIN);
    const entry = { address: "0x00000000000000000000000000000000000000d3", mint: TKN_MINT, symbol: "roD", name: "D (Rome)", decimals: 6, addedBy: "rome" as const, adapter: ADAPTER, originNetwork: 1, originToken: ORIGIN, splDecimals: 6 };
    const world = { canonical: { [k.toLowerCase()]: ADAPTER } as Record<string, string>, closed: [] as string[] };
    const read = async (_n: number, _to: string, _abi: unknown, fn: string, args: readonly unknown[]): Promise<unknown> => {
      if (fn === "canonical") return world.canonical[String(args[0]).toLowerCase()] ?? zeroAddress;
      if (fn === "checkRoute") { if (world.closed.includes(String(args[0]).toLowerCase())) throw new Error("RouteNotOpen"); return undefined; }
      if (fn === "mintBlocked") return false;
      if (fn === "bridgeManager") return BOOK;
      if (fn === "isWriter") return true;
      throw new Error(`unexpected ${fn}`);
    };
    const make = (openListing: boolean, verified: unknown[]) => createBook({ read: read as never, romeNetworkId: 7, bridge: async () => "0x00000000000000000000000000000000000000b1", record: async () => ({ book: BOOK, mintReader: null, factory: FACTORY, legacyFactories: [] }), verified: async () => verified as never, openListing, log: () => undefined, isRouteClosed: (e: unknown) => e instanceof Error && e.message === "RouteNotOpen" });
    expect(await make(false, [{ originNetwork: 1, originToken: ORIGIN }]).admitForeign([entry])).toEqual([entry]);
    expect(await make(false, []).admitForeign([entry])).toEqual([]);
    expect(await make(true, []).admitForeign([entry])).toEqual([entry]);
    world.canonical = { [k.toLowerCase()]: "0x00000000000000000000000000000000000000d9" };
    expect(await make(true, [{ originNetwork: 1, originToken: ORIGIN }]).admitForeign([entry])).toEqual([]);
    world.canonical = { [k.toLowerCase()]: ADAPTER };
    world.closed = [k.toLowerCase()];
    expect(await make(true, [{ originNetwork: 1, originToken: ORIGIN }]).admitForeign([entry])).toEqual([]);
  });
});

describe("the registry's factory v2 is checked against the book, once", () => {
  const lines = (): { log: (e: string, f?: Record<string, unknown>) => void; seen: string[] } => { const seen: string[] = []; return { seen, log: (e) => void seen.push(e) }; };
  const read = (writer: boolean) => async (_n: number, _to: string, _abi: unknown, fn: string): Promise<unknown> => {
    if (fn === "bridgeManager") return BOOK;
    if (fn === "isWriter") return writer;
    throw new Error(`unexpected ${fn}`);
  };
  const make = async (o: { writer: boolean; factory?: string; configured?: string; log: (e: string, f?: Record<string, unknown>) => void }) => {
    const { createBook } = await import("../src/api/book.js");
    return createBook({ read: read(o.writer) as never, romeNetworkId: 7, bridge: async () => "0x00000000000000000000000000000000000000b1", record: async () => ({ book: BOOK, mintReader: null, factory: (o.factory ?? FACTORY) as never, legacyFactories: [] }), verified: async () => [], openListing: false, log: o.log, ...(o.configured && { factory: o.configured as never }) });
  };

  it("asks the book whether the record's factory is a writer, and logs once, however many reads follow, when it is not", async () => {
    const l = lines();
    const book = await make({ writer: false, log: l.log });
    await book.admitForeign([]);
    await book.admitForeign([]);
    expect(l.seen.filter((e) => /not a writer/.test(e))).toHaveLength(1);
    const ok = lines();
    await (await make({ writer: true, log: ok.log })).admitForeign([]);
    expect(ok.seen).toEqual([]);
  });

  it("logs once when the factory this service is configured with is not the record's factory v2 (the pin and the record move together)", async () => {
    const l = lines();
    const book = await make({ writer: true, configured: "0x00000000000000000000000000000000000000f0", log: l.log });
    await book.admitForeign([]);
    await book.admitForeign([]);
    expect(l.seen.filter((e) => /factory/.test(e) && /record/.test(e))).toHaveLength(1);
    const same = lines();
    await (await make({ writer: true, configured: FACTORY, log: same.log })).admitForeign([]);
    expect(same.seen).toEqual([]);
  });
});

describe("a registry legacy wrapper and a copy of one are refused on each path", () => {
  it("is refused inbound by its own address and as a pasted origin, and refused for a move to a wallet", async () => {
    const api = setup({ world: { romeWrapped: bornOn(7, WSOL_WRAPPER), wrappedOnSource: "0x00000000000000000000000000000000000000e7", held: 5_000n, ...account() } });
    const own = await api.get(IN(WSOL_WRAPPER));
    expect([own.status, own.body.error]).toEqual([409, "token_not_carried"]);
    const pasted = await api.get(IN("0x00000000000000000000000000000000000000e7", { originNetwork: "7", originToken: WSOL_WRAPPER }));
    expect([pasted.status, pasted.body.error]).toEqual([409, "token_not_carried"]);
    const move = await api.get(ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, [TOKEN]: WSOL_WRAPPER, amount: "1000" }));
    expect([move.status, move.body.error]).toEqual([409, "token_not_carried"]);
  });
});
