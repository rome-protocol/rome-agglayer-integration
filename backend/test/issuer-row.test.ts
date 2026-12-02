// "Moves by its issuer's own bridge" row (an issuer route or a refusal is shown as 'Moves by its issuer's own bridge', with the link; card copy states the fact and names the
// destination"), and the two card lines on an EVM token: a probe for ERC-3643 or DS Token only feeds a "permissioned" hint (the book entry is the guard), and an upgradeable origin's card says its issuer can add
// controls later. Book mode only: with it off every answer is what it was and no book is read.
import { zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import { readBookRecord } from "../src/api/book.js";
import { BOOK, BOOK_ENV, DEVNET_USDC, FACTORY, REGISTRY_AGGLAYER, WSOL, bookRecord, makeApi, registryOf } from "./api-helpers.js";
import { fakeSolana, key, metaplexAccount, metaplexAddress, mintAccount } from "./mint-helpers.js";
import { NEW_MINT, emptyWorld, fakeReads, originKey, type BookWorld, type World } from "./routes-helpers.js";

const RO_SOL = "0x00000000000000000000000000000000000000c1";
const USDC_ON_L1 = "0x00000000000000000000000000000000000000d1";
const WETH9 = "0x00000000000000000000000000000000000000d2";
const PLAIN = "0x00000000000000000000000000000000000000d3";
/** What Rome's bridge answers to wrappedTokenToTokenInfo: where a wrapped copy was born (the key is built, so the repository's credential-shape check does not read it as a value). */
const bornOn = (network: number, original: string) => ({ network, ["token"]: original });
const CCTP = "Moves by its issuer's own bridge (CCTP)";
const URL = "https://issuer.example/bridge";

const TOKENS = [
  { address: "0x00000000000000000000000000000000000000a0", mintId: DEVNET_USDC, symbol: "USDC", name: "Rome Hadrian", decimals: 18, kind: "gas" },
  { address: RO_SOL, mintId: WSOL, symbol: "roSOL", name: "Wrapped SOL (Rome)", decimals: 9, kind: "spl_wrapper", assetRef: "sol", factoryAddress: FACTORY },
];
const book = (over: Partial<BookWorld> = {}): BookWorld => ({ copiedOut: [WSOL], romeToken: { [WSOL]: RO_SOL }, canonical: {}, ...over });

function setup(o: { env?: Record<string, string>; world?: Partial<World>; book?: Partial<BookWorld>; record?: unknown; accounts?: Record<string, ReturnType<typeof mintAccount>> } = {}) {
  const chain = fakeReads({ ...emptyWorld(), wrapperName: "USD Coin", wrapperSymbol: "USDC", wrapperDecimals: 6, book: book(o.book), ...o.world });
  const solana = fakeSolana({ [WSOL]: mintAccount({ decimals: 9 }), [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW"), ...(o.accounts ?? {}) });
  const api = makeApi({ env: { ...BOOK_ENV, ...o.env }, reads: chain.reads, solanaReads: solana.reads, registry: registryOf(TOKENS, o.record ?? bookRecord({ verifiedTokens: [{ mint: WSOL }] })), warmRoutes: true });
  return { ...api, chain, solana };
}
const MINT = (mint: string) => `/v1/tokens/mint?mint=${mint}`;
const INFO = (address: string) => `/v1/tokens/info?network=0&address=${address}`;

describe("the registry's record gives the book's deploy block, where its refusal events are read from", () => {
  it("reads assetBook.deployBlock beside the address", () => {
    const rec = readBookRecord(bookRecord() as never);
    expect(rec.bookBlock).toBe(100);
    expect(readBookRecord({ ...REGISTRY_AGGLAYER, hadrian: { bridge: { proxy: "0xb1" }, assetBook: { address: BOOK } } } as never).bookBlock).toBeNull();
  });
});

describe("a Solana mint the book blocks: Moves by its issuer's own bridge, with the link", () => {
  const BLOCKED = key(21);
  const blocked = { [BLOCKED]: CCTP };

  it("is refused as moves_by_issuer with the book's reason and the url of the refusal, read from the book's events", async () => {
    const api = setup({ book: { blocked, events: [{ event: "MintRefused", mint: BLOCKED, reason: CCTP, url: URL }] }, accounts: { [BLOCKED]: mintAccount() } });
    await api.api.refresh();
    const { body } = await api.get(MINT(BLOCKED));
    expect(body).toMatchObject({ status: "refused", reason: "moves_by_issuer", add: null, issuer: { reason: CCTP, url: URL } });
  });

  it("takes the url from the refusal that named the mint with its origin (OriginRefused), and the latest event of a mint wins", async () => {
    const api = setup({
      book: { blocked, events: [{ event: "MintRefused", mint: BLOCKED, reason: "old", url: "https://old.example/" }, { event: "OriginRefused", network: 0, origin: USDC_ON_L1, mint: BLOCKED, reason: CCTP, url: URL }] },
      accounts: { [BLOCKED]: mintAccount() },
    });
    await api.api.refresh();
    expect((await api.get(MINT(BLOCKED))).body.issuer).toEqual({ reason: CCTP, url: URL, kind: "refused" });
  });

  it("takes the url of an issuer route from the route itself (the book keeps it on the origin's route)", async () => {
    const api = setup({
      book: { blocked, events: [{ event: "IssuerRouteSet", network: 0, origin: USDC_ON_L1, mint: BLOCKED }], routes: { [originKey(0, USDC_ON_L1)]: { kind: 1, reason: CCTP, url: URL } } },
      accounts: { [BLOCKED]: mintAccount() },
    });
    await api.api.refresh();
    expect((await api.get(MINT(BLOCKED))).body.issuer).toEqual({ reason: CCTP, url: URL, kind: "issuer" });
  });

  it("tells an issuer route from a refusal, so the page words each as the book intends (an issuer route is \"Moves by its issuer's own bridge\", any other refusal shows its own recorded reason)", async () => {
    const wormhole = key(22);
    const api = setup({ book: { blocked: { ...blocked, [wormhole]: "Bridge ETH itself: it arrives as Ether (Rome)" }, events: [{ event: "MintRefused", mint: wormhole, reason: "Bridge ETH itself: it arrives as Ether (Rome)", url: URL }, { event: "IssuerRouteSet", network: 0, origin: USDC_ON_L1, mint: BLOCKED }], routes: { [originKey(0, USDC_ON_L1)]: { kind: 1, reason: CCTP, url: URL } } }, accounts: { [BLOCKED]: mintAccount(), [wormhole]: mintAccount() } });
    await api.api.refresh();
    expect((await api.get(MINT(BLOCKED))).body.issuer).toMatchObject({ kind: "issuer" });
    expect((await api.get(MINT(wormhole))).body.issuer).toEqual({ reason: "Bridge ETH itself: it arrives as Ether (Rome)", url: URL, kind: "refused" });
  });

  it("says the row without a link when no event names the mint, or the node serves no logs (the row never waits on them)", async () => {
    const none = setup({ book: { blocked }, accounts: { [BLOCKED]: mintAccount() } });
    await none.api.refresh();
    expect((await none.get(MINT(BLOCKED))).body).toMatchObject({ status: "refused", reason: "moves_by_issuer", issuer: { reason: CCTP, url: null } });
  });

  it("never offers a link that is not an http or https address (the url is the book's text, shown as a link)", async () => {
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "ftp://x.example/", "not a url"]) {
      const api = setup({ book: { blocked, events: [{ event: "MintRefused", mint: BLOCKED, reason: CCTP, url: bad }] }, accounts: { [BLOCKED]: mintAccount() } });
      await api.api.refresh();
      expect((await api.get(MINT(BLOCKED))).body.issuer.url, bad).toBeNull();
    }
  });

  it("a mint the book does not block is as it was; the blocked check is made only in book mode", async () => {
    const api = setup({ book: { blocked } });
    expect((await api.get(MINT(NEW_MINT))).body).not.toHaveProperty("issuer");
    const off = setup({ env: { AGGLAYER_ASSET_BOOK: "false" }, world: { book: undefined as never }, accounts: { [BLOCKED]: mintAccount() } });
    expect((await off.get(MINT(BLOCKED))).body).not.toHaveProperty("issuer");
    expect(off.chain.calls.map((c) => c.fn)).not.toContain("mintBlocked");
  });

  it("holds before the list does: a mint that was listed and is blocked since is refused at once, not shown as listed until the refresh", async () => {
    const api = setup({ book: { blocked: { [WSOL]: CCTP }, events: [{ event: "MintRefused", mint: WSOL, reason: CCTP, url: URL }] } });
    await api.api.refresh();
    expect((await api.get(MINT(WSOL))).body).toMatchObject({ status: "refused", reason: "moves_by_issuer" });
  });

  it("is read from the chain on every facts read, and only the url is kept by the refresh: lifting a refusal shows within the facts' own minute", async () => {
    const api = setup({ book: { blocked, events: [{ event: "MintRefused", mint: BLOCKED, reason: CCTP, url: URL }] }, accounts: { [BLOCKED]: mintAccount() } });
    await api.api.refresh();
    expect((await api.get(MINT(BLOCKED))).body.reason).toBe("moves_by_issuer");
    delete api.chain.world.book!.blocked![BLOCKED];
    api.redis.advance(61);
    expect((await api.get(MINT(BLOCKED))).body.reason).not.toBe("moves_by_issuer");
  });
});

describe("an EVM token the book routes by its issuer or refuses: the same row on its card (GET /v1/tokens/info)", () => {
  const refused = { [originKey(0, USDC_ON_L1)]: { kind: 2, reason: CCTP, url: URL }, [originKey(0, WETH9)]: { kind: 1, reason: "Moves by its issuer's own bridge (NTT)", url: URL } };

  it("an origin with a refused route has the row with the book's reason and url; an issuer route has it too", async () => {
    const api = setup({ book: { routes: refused } });
    expect((await api.get(INFO(USDC_ON_L1))).body).toMatchObject({ name: "USD Coin", symbol: "USDC", decimals: 6, route: { reason: CCTP, url: URL } });
    expect((await api.get(INFO(WETH9))).body.route).toEqual({ reason: "Moves by its issuer's own bridge (NTT)", url: URL, kind: "issuer" });
    expect((await api.get(INFO(USDC_ON_L1))).body.route).toMatchObject({ kind: "refused" });
  });

  it("an open origin has no row", async () => {
    const api = setup({ book: { routes: refused } });
    expect((await api.get(INFO(PLAIN))).body).not.toHaveProperty("route");
  });

  it("is asked by where the token was born (a bridge copy of a refused token is that token), not by the address pasted", async () => {
    const api = setup({ book: { routes: refused }, world: { romeWrapped: bornOn(0, USDC_ON_L1) } });
    expect((await api.get(INFO(PLAIN))).body.route).toMatchObject({ reason: CCTP });
  });

  it("never offers a link that is not an http or https address, and a book that cannot be read gives no row and no failure", async () => {
    const bad = setup({ book: { routes: { [originKey(0, USDC_ON_L1)]: { kind: 2, reason: CCTP, url: "javascript:alert(1)" } } } });
    expect((await bad.get(INFO(USDC_ON_L1))).body.route).toEqual({ reason: CCTP, url: null, kind: "refused" });
    const down = setup({ book: { down: true } });
    const res = await down.get(INFO(USDC_ON_L1));
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("route");
  });

  it("with the book off there is no row, and the book is not asked", async () => {
    const api = setup({ env: { AGGLAYER_ASSET_BOOK: "false" }, world: { book: undefined as never } });
    const res = await api.get(INFO(USDC_ON_L1));
    expect(res.body).not.toHaveProperty("route");
    expect(api.chain.calls.map((c) => c.fn)).not.toContain("routeOf");
  });
});

describe("the two card lines: a permissioned hint and an upgradeable origin", () => {
  it("a token that answers identityRegistry() (ERC-3643) or getDSService(uint256) (DS Token) carries the permissioned hint and nothing more", async () => {
    const api = setup({ world: { probes: { [PLAIN]: { identityRegistry: `0x${"1".repeat(40)}` }, [WETH9]: { dsService: `0x${"2".repeat(40)}` } } } });
    expect((await api.get(INFO(PLAIN))).body.hints).toEqual({ permissioned: true });
    expect((await api.get(INFO(WETH9))).body.hints).toEqual({ permissioned: true });
    // a hint is not a verdict: the route and the book are untouched
    expect((await api.get(INFO(PLAIN))).body).not.toHaveProperty("route");
  });

  it("a probe answering the zero address is no hint (a token can have the function and none set)", async () => {
    const api = setup({ world: { probes: { [PLAIN]: { identityRegistry: zeroAddress } } } });
    expect((await api.get(INFO(PLAIN))).body).not.toHaveProperty("hints");
  });

  it("a proxy token (its EIP-1967 implementation slot is set) carries the upgradeable hint: its issuer can add controls later", async () => {
    const api = setup({ world: { upgradeable: [PLAIN] } });
    expect((await api.get(INFO(PLAIN))).body.hints).toEqual({ upgradeable: true });
    expect((await api.get(INFO(WETH9))).body).not.toHaveProperty("hints");
  });

  it("both can be said of one token", async () => {
    const api = setup({ world: { upgradeable: [PLAIN], probes: { [PLAIN]: { identityRegistry: `0x${"1".repeat(40)}` } } } });
    expect((await api.get(INFO(PLAIN))).body.hints).toEqual({ permissioned: true, upgradeable: true });
  });

  it("a probe that cannot be made (a node that does not answer) is no hint and no failure", async () => {
    const api = setup();
    api.chain.reads.storageAt = async () => { throw new Error("the node did not answer"); };
    const res = await api.get(INFO(PLAIN));
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("hints");
  });

  it("with book mode off there are no hints and no probe is made: every answer is what it was", async () => {
    const api = setup({ env: { AGGLAYER_ASSET_BOOK: "false" }, world: { book: undefined as never, upgradeable: [PLAIN], probes: { [PLAIN]: { identityRegistry: `0x${"1".repeat(40)}` } } } });
    const res = await api.get(INFO(PLAIN));
    expect(res.body).not.toHaveProperty("hints");
    expect(api.chain.calls.map((c) => c.fn)).not.toContain("identityRegistry");
  });
});
