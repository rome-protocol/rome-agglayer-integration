import { describe, expect, it } from "vitest";
import { USER_AGENT } from "../src/aggkit/client.js";
import { createAddTokenService } from "../src/api/addtoken.js";
import { LOGO_MAX_BYTES } from "../src/api/logos.js";
import { makeApi } from "./api-helpers.js";
import { fakeSolana, metaplexAccount, metaplexAddress, mintAccount } from "./mint-helpers.js";
import { NEW_MINT, emptyWorld, fakeReads } from "./routes-helpers.js";
import { GIF, JPEG, PNG, PUBLIC_IP, SVG, WEBP, fakeInternet, gifOf, pngOf, memoryAdded, memoryLogos, type Page } from "./token-details-helpers.js";

const FOO_WRAPPER = "0x00000000000000000000000000000000000000a9";
const META = "https://meta.example.com/foo.json";
const IMAGE = "https://img.example.com/foo.png";
const json = (image: unknown): Page => ({ body: JSON.stringify({ name: "Foo coin", image }) });
const redirect = (to: string): Page => ({ status: 302, headers: { location: to } });

/** The API over a fake Solana (NEW_MINT declares `uri` in Metaplex), a fake Rome that holds the wrapper, and a fake internet. */
function setup(pages: Record<string, Page>, o: { uri?: string; env?: Record<string, string>; hosts?: Record<string, string[]>; token2022?: boolean } = {}) {
  const uri = o.uri ?? META;
  const net = fakeInternet(pages, o.hosts);
  const logos = memoryLogos();
  const added = memoryAdded();
  const accounts = o.token2022
    ? { [NEW_MINT]: mintAccount({ program: "token-2022", metadataPointer: NEW_MINT, metadata: { name: "Foo coin", symbol: "FOO", uri, mint: NEW_MINT } }) }
    : { [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Foo coin", "FOO", uri) };
  const chain = fakeReads({ ...emptyWorld(), factoryWrapper: FOO_WRAPPER, wrapperMint: NEW_MINT, wrapperSymbol: "FOO", wrapperName: "Foo coin" });
  const api = makeApi({ env: { AGGLAYER_TOKEN_DETAILS: "true", ...o.env }, reads: chain.reads, solanaReads: fakeSolana(accounts).reads, warmRoutes: true, added: added.store, mintLogoStore: logos.store, mintLogoFetch: net.fetch });
  const add = () => api.post("/v1/tokens/added", { mint: NEW_MINT });
  return { ...api, net, logos, added, add };
}

describe("a mint's own logo", () => {
  it("is read from the metadata uri's JSON and its image when the token is added, stored once, and served under /v1/logos with the rules of a logo", async () => {
    const api = setup({ [META]: json(IMAGE), [IMAGE]: { body: PNG, headers: { "content-type": "image/svg+xml" } } });
    expect((await api.add()).status).toBe(201);
    expect(api.logos.rows.get(NEW_MINT)).toEqual({ type: "image/png", body: Buffer.from(PNG) });
    const res = await api.raw(`/v1/logos/mint/${NEW_MINT}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.rawPayload.equals(Buffer.from(PNG))).toBe(true);
    // Served from the table: no further reads of the internet.
    const before = api.net.connected.length;
    await api.raw(`/v1/logos/mint/${NEW_MINT}`);
    expect(api.net.connected).toHaveLength(before);
    // The list carries it as the token's logo.
    const token = ((await api.get("/v1/tokens")).body.tokens as { mint: string; logo?: string }[]).find((t) => t.mint === NEW_MINT);
    expect(token?.logo).toBe(`/v1/logos/mint/${NEW_MINT}`);
  });

  it("reads the uri of Token-2022 metadata held in the mint, resolves a relative image, and takes JPEG, WebP and GIF", async () => {
    for (const [bytes, type] of [[JPEG, "image/jpeg"], [WEBP, "image/webp"], [GIF, "image/gif"]] as const) {
      const api = setup({ [META]: json("/img/foo.bin"), ["https://meta.example.com/img/foo.bin"]: { body: bytes } }, { token2022: true });
      await api.add();
      expect(api.logos.rows.get(NEW_MINT)?.type).toBe(type);
    }
  });

  it("sends the project's User-Agent and reads nothing else of the JSON than its image field", async () => {
    const api = setup({ [META]: { body: JSON.stringify({ image: IMAGE, name: "x", animation_url: "https://evil.example.com/a.png", properties: { files: [{ uri: "https://evil.example.com/b.png" }] } }) }, [IMAGE]: { body: PNG } });
    await api.add();
    expect(api.net.connected).toEqual([META, IMAGE]);
    expect(api.net.sent.map((h) => h["user-agent"])).toEqual([USER_AGENT, USER_AGENT]);
  });

  it("refuses an SVG from a mint's uri, and anything that is not an image", async () => {
    for (const body of [SVG, new TextEncoder().encode("<html>hi</html>"), new Uint8Array(0)]) {
      const api = setup({ [META]: json(IMAGE), [IMAGE]: { body } });
      expect((await api.add()).status).toBe(201);
      expect(api.logos.rows.size).toBe(0);
      expect((await api.raw(`/v1/logos/mint/${NEW_MINT}`)).statusCode).toBe(404);
    }
  });

  it("refuses a JSON over 64 KB and an image over 256 KB, whether the size is announced or only counted", async () => {
    const bigJson = JSON.stringify({ image: IMAGE, pad: "x".repeat(64 * 1024) });
    const a = setup({ [META]: { body: bigJson }, [IMAGE]: { body: PNG } });
    await a.add();
    expect(a.logos.rows.size).toBe(0);
    expect(a.net.connected).toEqual([META]);
    const bigPng = new Uint8Array(LOGO_MAX_BYTES + 1);
    bigPng.set(PNG);
    for (const headers of [{}, { "content-length": String(bigPng.length) }]) {
      const b = setup({ [META]: json(IMAGE), [IMAGE]: { body: bigPng, headers } });
      await b.add();
      expect(b.logos.rows.size).toBe(0);
    }
    const edge = new Uint8Array(LOGO_MAX_BYTES);
    edge.set(PNG);
    const c = setup({ [META]: json(IMAGE), [IMAGE]: { body: edge } });
    await c.add();
    expect(c.logos.rows.size).toBe(1);
  });

  it("stores nothing for an image over 2048 px on a side or a GIF of more than 300 frames, and the token is still added", async () => {
    for (const body of [pngOf(4096, 4096), pngOf(16, 2049), gifOf(8, 8, 301)]) {
      const api = setup({ [META]: json(IMAGE), [IMAGE]: { body } });
      expect((await api.add()).status).toBe(201);
      expect(api.logos.rows.size).toBe(0);
    }
    const ok = setup({ [META]: json(IMAGE), [IMAGE]: { body: pngOf(2048, 2048) } });
    await ok.add();
    expect(ok.logos.rows.size).toBe(1);
  });

  it("stores nothing for no uri, a JSON that is not JSON or names no image, a 404, and an address that is not https", async () => {
    const cases: [string, Record<string, Page>, string?][] = [
      ["no uri", {}, ""],
      ["not JSON", { [META]: { body: "<html>" } }],
      ["a list", { [META]: { body: "[1,2]" } }],
      ["no image field", { [META]: { body: JSON.stringify({ name: "x" }) } }],
      ["image not text", { [META]: json(42) }],
      ["image over http", { [META]: json("http://img.example.com/foo.png"), "http://img.example.com/foo.png": { body: PNG } }],
      ["image is a data URL", { [META]: json("data:image/png;base64,iVBORw0KGgo=") }],
      ["image is ipfs", { [META]: json("ipfs://bafy/foo.png") }],
      ["json 404", {}],
      ["image 404", { [META]: json(IMAGE) }],
      ["uri over http", { "http://meta.example.com/foo.json": json(IMAGE), [IMAGE]: { body: PNG } }, "http://meta.example.com/foo.json"],
    ];
    for (const [name, pages, uri] of cases) {
      const api = setup(pages, uri === undefined ? {} : { uri });
      expect((await api.add()).status, name).toBe(201);
      expect(api.logos.rows.size, name).toBe(0);
    }
  });

  it("resolves a relative image against the address the JSON came from after a redirect to another host", async () => {
    const api = setup({ [META]: redirect("https://cdn.example.org/meta/foo.json"), "https://cdn.example.org/meta/foo.json": json("art/foo.png"), "https://cdn.example.org/meta/art/foo.png": { body: PNG } });
    await api.add();
    expect(api.logos.rows.get(NEW_MINT)?.type).toBe("image/png");
    expect(api.net.connected).toEqual([META, "https://cdn.example.org/meta/foo.json", "https://cdn.example.org/meta/art/foo.png"]);
  });

  it("an answer with a status no Response can carry gives no logo and the add stands", async () => {
    const api = setup({ [META]: { status: 999, body: "" } });
    expect((await api.add()).status).toBe(201);
    expect(api.logos.rows.size).toBe(0);
  });

  it("follows at most three redirects, each one checked again", async () => {
    const hop = (n: number) => `https://meta.example.com/r${n}`;
    const ok = setup({ [META]: redirect(hop(1)), [hop(1)]: redirect(hop(2)), [hop(2)]: redirect(hop(3)), [hop(3)]: json(IMAGE), [IMAGE]: { body: PNG } });
    await ok.add();
    expect(ok.logos.rows.size).toBe(1);
    const tooFar = setup({ [META]: redirect(hop(1)), [hop(1)]: redirect(hop(2)), [hop(2)]: redirect(hop(3)), [hop(3)]: redirect(hop(4)), [hop(4)]: json(IMAGE), [IMAGE]: { body: PNG } });
    await tooFar.add();
    expect(tooFar.logos.rows.size).toBe(0);
  });
});

describe("a mint's uri is anyone's: the API connects only to a public unicast address", () => {
  it("refuses a name that resolves to a private address, for the JSON and for the image, and never connects", async () => {
    for (const bad of ["0.0.0.0", "127.0.0.1", "10.1.2.3", "169.254.169.254", "::1", "fd00::5", "::ffff:127.0.0.1", "192.168.0.9"]) {
      const json404 = setup({ [META]: json(IMAGE), [IMAGE]: { body: PNG } }, { hosts: { "meta.example.com": [bad] } });
      await json404.add();
      expect(json404.logos.rows.size, bad).toBe(0);
      expect(json404.net.connected, bad).toEqual([]);
      const image = setup({ [META]: json(IMAGE), [IMAGE]: { body: PNG } }, { hosts: { "img.example.com": [bad] } });
      await image.add();
      expect(image.logos.rows.size, bad).toBe(0);
      expect(image.net.connected, bad).toEqual([META]);
    }
  });

  it("refuses a redirect to a private address, and a name that answers a private address among public ones", async () => {
    const redirected = setup({ [META]: redirect("https://internal.example.com/foo.json"), "https://internal.example.com/foo.json": json(IMAGE), [IMAGE]: { body: PNG } }, { hosts: { "internal.example.com": ["10.0.0.7"] } });
    await redirected.add();
    expect(redirected.logos.rows.size).toBe(0);
    expect(redirected.net.connected).toEqual([META]);
    const mixed = setup({ [META]: json(IMAGE), [IMAGE]: { body: PNG } }, { hosts: { "meta.example.com": [PUBLIC_IP, "127.0.0.1"] } });
    await mixed.add();
    expect(mixed.net.connected).toEqual([]);
  });
});

describe("where a mint's logo is read and kept", () => {
  it("the free mint reads store nothing and read no uri: a mint pasted for the first time shows letters until it is added", async () => {
    const api = setup({ [META]: json(IMAGE), [IMAGE]: { body: PNG } });
    expect((await api.get(`/v1/tokens/mint?mint=${NEW_MINT}`)).status).toBe(200);
    expect(api.logos.rows.size).toBe(0);
    expect(api.net.connected).toEqual([]);
    expect(api.net.resolved).toEqual([]);
    expect((await api.raw(`/v1/logos/mint/${NEW_MINT}`)).statusCode).toBe(404);
  });

  it("is read once for a token the list already carries, and never again when the logo is stored", async () => {
    const api = setup({ [META]: json(IMAGE), [IMAGE]: { body: PNG } });
    await api.add();
    const first = api.net.connected.length;
    expect((await api.add()).status).toBe(200);
    expect(api.net.connected).toHaveLength(first);
  });

  it("a mint that gave no logo is not read again for an hour, however often its token is added", async () => {
    const api = setup({ [META]: json(IMAGE) });
    expect((await api.add()).status).toBe(201);
    const connected = api.net.connected.length;
    const resolved = api.net.resolved.length;
    expect(connected).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) expect((await api.add()).status).toBe(200);
    expect(api.net.connected).toHaveLength(connected);
    expect(api.net.resolved).toHaveLength(resolved);
  });

  it("a token set up in the factory is not read: its image is Solgate's own JSON, which Rome can replace or remove", async () => {
    const mint = NEW_MINT;
    const setUp = { address: FOO_WRAPPER, mint, symbol: "FOO", name: "Foo", decimals: 6, addedBy: "rome" as const, adapter: "0x00000000000000000000000000000000000000b1" };
    const ingested: string[] = [];
    const service = createAddTokenService({
      mints: {} as never, wrapperOf: async () => null, wrapperInfo: async () => null, cache: {} as never, store: memoryAdded().store,
      tokens: { list: async () => ({ tokens: [setUp], stale: false }) } as never,
      ingestLogo: async (m) => { ingested.push(m); },
    });
    expect((await service.record!({ mint })).created).toBe(false);
    expect(ingested).toEqual([]);
    // The same token with no adapter (added through the page) is read.
    const noAdapter = { address: FOO_WRAPPER, mint, symbol: "FOO", name: "Foo", decimals: 6 };
    const plain = createAddTokenService({
      mints: {} as never, wrapperOf: async () => null, wrapperInfo: async () => null, cache: {} as never, store: memoryAdded().store,
      tokens: { list: async () => ({ tokens: [{ ...noAdapter, addedBy: "user" as const }], stale: false }) } as never,
      ingestLogo: async (m) => { ingested.push(m); },
    });
    await plain.record!({ mint });
    expect(ingested).toEqual([mint]);
  });

  it("an add never fails because the image does not come: no answer, no logo, the add stands", async () => {
    const api = setup({ [META]: json(IMAGE) }, { hosts: { "img.example.com": [] } });
    const res = await api.add();
    expect(res.status).toBe(201);
    expect(api.added.rows.size).toBe(1);
  });

  it("answers 404 to a ref that is not a mint, and is limited like the other logos", async () => {
    const clock = 0;
    const api = setup({}, {});
    expect((await api.raw("/v1/logos/mint/not-a-mint")).statusCode).toBe(404);
    const limited = makeApi({ env: { AGGLAYER_TOKEN_DETAILS: "true" }, mintLogoStore: memoryLogos().store, logoLimit: { max: 1, windowMs: 1000, now: () => clock } });
    expect((await limited.raw(`/v1/logos/mint/${NEW_MINT}`)).statusCode).toBe(404);
    expect((await limited.raw(`/v1/logos/mint/${NEW_MINT}`)).statusCode).toBe(429);
  });
});
