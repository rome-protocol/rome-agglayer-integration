import { describe, expect, it, vi } from "vitest";
import { REGISTRY_RAW_BASE, createRegistrySource, isAssetRef, isRegistryPath } from "../src/api/registry.js";
import { LOGO_MAX_BYTES, isLogoUrl, sniffImage } from "../src/api/logos.js";
import { patAuth } from "../src/api/registry-auth.js";
import { REGISTRY_TOKENS, WSOL, WSOL_WRAPPER, fakeRegistry, makeApi } from "./api-helpers.js";

const enc = (text: string) => new TextEncoder().encode(text);
const SVG = enc('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>');
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const CDN_SOL = "https://cdn.jsdelivr.net/gh/example-org/assets@v0.1.0/assets/sol.svg";

/** A CDN that answers by URL. Calls are counted. */
function cdn(files: Record<string, { body: Uint8Array | string; status?: number; type?: string; headers?: Record<string, string> }>) {
  const calls: { url: string; headers: Record<string, string>; redirect: string | undefined }[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, headers: { ...((init?.headers ?? {}) as Record<string, string>) }, redirect: init?.redirect });
    const f = files[u];
    if (!f) return new Response("nope", { status: 404 });
    return new Response(f.body as ConstructorParameters<typeof Response>[0], { status: f.status ?? 200, headers: { "content-type": f.type ?? "text/plain", ...(f.headers ?? {}) } });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const TOKENS = REGISTRY_TOKENS.map((t) => (t.symbol === "roSOL" ? { ...t, assetRef: "sol" } : t.symbol === "roETH" ? { ...t, assetRef: "eth" } : t));
const ASSETS = { sol: { symbol: "SOL", logoURI: CDN_SOL }, eth: { symbol: "ETH" }, msol: { symbol: "mSOL", logoURI: "assets/msol.svg" }, agglayer: { symbol: "AGG", logoURI: "assets/agglayer.svg" } };

/** A registry whose token list names each asset (a token with that assetRef), as the API serves only the logos it lists. */
function listing(assets: Record<string, unknown>, files?: Record<string, Uint8Array>) {
  const wrappers = Object.keys(assets).map((ref, i) => ({ address: `0x${(0xb0 + i).toString(16).padStart(40, "0")}`, mintId: `Mint${ref}`, symbol: ref.toUpperCase(), name: ref, decimals: 6, kind: "spl_wrapper", assetRef: ref }));
  return fakeRegistry({ tokens: [...REGISTRY_TOKENS, ...wrappers], assets, ...(files && { files }) });
}

describe("GET /v1/logos/<ref>", () => {
  it("serves an absolute https logo from the API, with its type taken from the bytes, caching and nosniff, and for an SVG the locked-down policy", async () => {
    const c = cdn({ [CDN_SOL]: { body: SVG, type: "text/plain; charset=utf-8" } });
    const api = makeApi({ registry: listing(ASSETS), logoFetch: c.fn });
    const res = await api.raw("/v1/logos/sol");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/svg+xml");
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["content-security-policy"]).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(res.rawPayload.equals(Buffer.from(SVG))).toBe(true);
    // The CDN is asked once, with the project's own name, and the next answer is the copy.
    await api.raw("/v1/logos/sol");
    expect(c.calls).toHaveLength(1);
    expect(c.calls[0]!.headers["user-agent"]).toBe("solgate (rome@romeprotocol.com)");
    expect(c.calls[0]!.redirect).toBe("manual");
  });

  it("reads a relative logoURI from the internal registry, not from a CDN, and a PNG goes out as image/png without the SVG policy", async () => {
    const c = cdn({});
    const registry = listing(ASSETS, { "assets/msol.svg": PNG });
    const api = makeApi({ registry, logoFetch: c.fn });
    const res = await api.raw("/v1/logos/msol");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["content-security-policy"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(registry.state.fileCalls).toEqual(["assets/msol.svg"]);
    expect(c.calls).toHaveLength(0);
  });

  it("answers 404 for an asset with no logo, a logo the registry does not have, a name that is not an asset and an unknown asset", async () => {
    const c = cdn({});
    const api = makeApi({ registry: listing(ASSETS), logoFetch: c.fn });
    for (const ref of ["eth", "msol", "UPPER", "a.b", "nothing"]) {
      const res = await api.raw(`/v1/logos/${ref}`);
      expect(res.statusCode, ref).toBe(404);
      expect(res.json().error).toBe("no_logo");
    }
  });

  it("refuses anything that is not an image: an HTML page, a script and a 404 page at the logo's address", async () => {
    const c = cdn({
      "https://cdn.example/page.svg": { body: "<html><script>alert(1)</script></html>", type: "image/svg+xml" },
      "https://cdn.example/script.png": { body: "alert(1)", type: "image/png" },
    });
    const logs: string[] = [];
    const registry = listing({ page: { logoURI: "https://cdn.example/page.svg" }, script: { logoURI: "https://cdn.example/script.png" }, gone: { logoURI: "https://cdn.example/gone.png" } });
    const api = makeApi({ registry, logoFetch: c.fn, log: (e) => logs.push(e) });
    for (const ref of ["page", "script", "gone"]) expect((await api.raw(`/v1/logos/${ref}`)).statusCode, ref).toBe(404);
    expect(logs.filter((l) => l === "logo is not an image")).toHaveLength(2);
  });

  it("refuses a logo past the size cap and one that is not served over https from a host", async () => {
    const big = new Uint8Array(LOGO_MAX_BYTES + 1).fill(1);
    big.set(PNG);
    const c = cdn({
      "https://cdn.example/big.png": { body: big },
      "https://cdn.example/lie.png": { body: big, headers: { "content-length": "10" } },
    });
    const registry = listing({ big: { logoURI: "https://cdn.example/big.png" }, http: { logoURI: "http://cdn.example/a.png" }, ip: { logoURI: "https://10.0.0.1/a.png" } });
    const api = makeApi({ registry, logoFetch: c.fn });
    // The data is at fault, not an outage: no logo, and no second try at the CDN until the copy is due.
    for (const ref of ["big", "http", "ip"]) expect((await api.raw(`/v1/logos/${ref}`)).statusCode, ref).toBe(404);
    expect(c.calls.map((x) => x.url)).toEqual(["https://cdn.example/big.png"]);
  });

  it("follows a redirect only to another https host, three hops at most", async () => {
    const c = cdn({
      "https://a.example/logo.png": { body: "", status: 302, headers: { location: "https://b.example/real.png" } },
      "https://b.example/real.png": { body: PNG },
      "https://a.example/loop.png": { body: "", status: 302, headers: { location: "https://a.example/loop.png" } },
      "https://a.example/plain.png": { body: "", status: 302, headers: { location: "http://b.example/real.png" } },
    });
    const registry = listing({ hop: { logoURI: "https://a.example/logo.png" }, loop: { logoURI: "https://a.example/loop.png" }, plain: { logoURI: "https://a.example/plain.png" } });
    const api = makeApi({ registry, logoFetch: c.fn });
    expect((await api.raw("/v1/logos/hop")).statusCode).toBe(200);
    expect((await api.raw("/v1/logos/loop")).statusCode).toBe(404);
    expect((await api.raw("/v1/logos/plain")).statusCode).toBe(404);
  });

  it("keeps the last good copy when the CDN or the registry stops answering, and says 503 when it never had one", async () => {
    const files = { [CDN_SOL]: { body: SVG } };
    const c = cdn(files);
    const registry = listing(ASSETS);
    const api = makeApi({ registry, logoFetch: c.fn });
    expect((await api.raw("/v1/logos/sol")).statusCode).toBe(200);
    api.redis.advance(601); // the copy is due again
    delete (files as Record<string, unknown>)[CDN_SOL];
    registry.state.fail = true;
    const stale = await api.raw("/v1/logos/sol");
    expect(stale.statusCode).toBe(200);
    expect(stale.headers["content-type"]).toBe("image/svg+xml");
    expect((await api.raw("/v1/logos/msol")).statusCode).toBe(503);
  });
});

describe("only the logos the API lists are served", () => {
  it("answers 404 for a ref no token or chain lists, without asking the registry or the CDN, however many refs are made up", async () => {
    const c = cdn({ [CDN_SOL]: { body: SVG } });
    // "orphan" has an asset with a logo in the registry, but no token names it: it is not listed.
    const registry = fakeRegistry({ tokens: TOKENS, assets: { ...ASSETS, orphan: { logoURI: CDN_SOL } } });
    const api = makeApi({ registry, logoFetch: c.fn, logoLimit: { max: 1000, windowMs: 60_000 } });
    await api.get("/v1/tokens");
    await api.get("/v1/chains");
    registry.state.assetCalls.length = 0;
    for (const ref of ["orphan", ...Array.from({ length: 50 }, (_, i) => `made-up-${i}`)]) {
      const res = await api.raw(`/v1/logos/${ref}`);
      expect(res.statusCode, ref).toBe(404);
      expect(res.json().error).toBe("no_logo");
    }
    expect(registry.state.assetCalls).toEqual([]);
    expect(registry.state.fileCalls).toEqual([]);
    expect(c.calls).toHaveLength(0);
    // The listed ones still work: a token's and the bridge's.
    expect((await api.raw("/v1/logos/sol")).statusCode).toBe(200);
  });

  it("serves the bridge's mark, which the chain list names", async () => {
    const api = makeApi({ registry: fakeRegistry({ tokens: TOKENS, assets: ASSETS, files: { "assets/agglayer.svg": SVG } }) });
    const res = await api.raw("/v1/logos/agglayer");
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("image/svg+xml");
  });

  it("limits each client, as the other routes do", async () => {
    const api = makeApi({ registry: listing(ASSETS), logoLimit: { max: 2, windowMs: 60_000 } });
    expect((await api.raw("/v1/logos/nothing-1")).statusCode).toBe(404);
    expect((await api.raw("/v1/logos/nothing-2")).statusCode).toBe(404);
    const limited = await api.raw("/v1/logos/nothing-3");
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error).toBe("rate_limited");
  });
});

describe("logos on the lists", () => {
  it("a logo that cannot be read leaves that token without one and never fails the list; the other logos stay", async () => {
    const registry = listing({ ...ASSETS, broken: { logoURI: "assets/broken.svg" } });
    const asset = registry.source.asset.bind(registry.source);
    registry.source.asset = async (ref) => {
      if (ref === "broken") throw new SyntaxError("Unexpected token < in JSON");
      return asset(ref);
    };
    const api = makeApi({ registry });
    const { status, body } = await api.get("/v1/tokens");
    expect(status).toBe(200);
    const by = (s: string) => body.tokens.find((t: { symbol: string }) => t.symbol === s);
    expect(by("BROKEN")).toBeDefined();
    expect(by("BROKEN").logo).toBeUndefined();
    expect(by("SOL").logo).toBe("/v1/logos/sol");
    // The chain list is not stalled by the bridge's asset failing either.
    registry.source.asset = async () => {
      throw new Error("registry asset down");
    };
    const chains = makeApi({ registry });
    const res = await chains.get("/v1/chains");
    expect(res.status).toBe(200);
    expect(res.body.chains.find((c: { kind: string }) => c.kind === "ethereum").bridge).toEqual({ name: "AggLayer", by: "Polygon" });
  });

  it("reads each distinct asset once per load, however many tokens share it", async () => {
    const shared = REGISTRY_TOKENS.map((t) => (t.kind === "spl_wrapper" ? { ...t, assetRef: "sol" } : t));
    const registry = fakeRegistry({ tokens: shared, assets: ASSETS });
    const api = makeApi({ registry });
    await api.get("/v1/tokens");
    expect(registry.state.assetCalls.filter((r) => r === "sol")).toHaveLength(1);
  });

  it("a token carries the logo path of its assetRef when the registry's asset has a logo, and none otherwise", async () => {
    const registry = fakeRegistry({ tokens: TOKENS, assets: ASSETS });
    const api = makeApi({ registry });
    const { body } = await api.get("/v1/tokens");
    const by = (s: string) => body.tokens.find((t: { symbol: string }) => t.symbol === s);
    expect(by("roSOL")).toEqual({ address: WSOL_WRAPPER, mint: WSOL, symbol: "roSOL", name: "Wrapped SOL (Rome)", decimals: 9, addedBy: "rome", logo: "/v1/logos/sol" });
    // The asset exists but has no logo.
    expect(by("roETH").logo).toBeUndefined();
  });

  it("an assetRef the registry has no asset for leaves the token without a logo, and a registry that fails fails the load (the last list stands)", async () => {
    const registry = fakeRegistry({ tokens: TOKENS, assets: {} });
    const api = makeApi({ registry });
    expect((await api.get("/v1/tokens")).body.tokens.every((t: { logo?: string }) => t.logo === undefined)).toBe(true);
    const failing = fakeRegistry({ tokens: TOKENS, assets: ASSETS });
    const second = makeApi({ registry: failing });
    await second.get("/v1/tokens");
    failing.state.fail = true;
    await expect(second.api.refresh()).rejects.toThrow();
    const { body } = await second.get("/v1/tokens");
    expect(body.stale).toBe(true);
    expect(body.tokens.find((t: { symbol: string }) => t.symbol === "roSOL").logo).toBe("/v1/logos/sol");
  });

  it("the bridge on every chain but Rome carries the AggLayer mark's path from the registry's agglayer asset, and nothing when the asset is missing", async () => {
    const withMark = makeApi({ registry: fakeRegistry({ assets: ASSETS }) });
    const chains = (await withMark.get("/v1/chains")).body.chains as { kind: string; bridge: { name: string; by: string; logo?: string } | null }[];
    expect(chains.find((c) => c.kind === "rome")!.bridge).toBeNull();
    for (const c of chains.filter((x) => x.kind !== "rome")) expect(c.bridge).toEqual({ name: "AggLayer", by: "Polygon", logo: "/v1/logos/agglayer" });
    const without = makeApi({ registry: fakeRegistry({ assets: {} }) });
    for (const c of ((await without.get("/v1/chains")).body.chains as { kind: string; bridge: object | null }[]).filter((x) => x.kind !== "rome")) expect(c.bridge).toEqual({ name: "AggLayer", by: "Polygon" });
  });
});

describe("the registry source renews an App token only where a 404 proves it bad", () => {
  /** An App-style auth that counts how many tokens it mints. */
  function app() {
    let minted = 0;
    let current = 0;
    const auth = {
      renewable: true,
      token: async () => `tok-${current || (current = ++minted)}`,
      invalidate: () => {
        current = 0;
      },
    };
    return { auth, minted: () => minted };
  }
  const notFound = (async () => new Response("404: Not Found", { status: 404 })) as unknown as typeof fetch;

  it("a 404 for an asset file or a logo file mints no new token: the asset is simply not there", async () => {
    const a = app();
    const source = createRegistrySource({ ref: "main", chainDir: "200010-hadrian", auth: a.auth, fetch: notFound });
    for (let i = 0; i < 20; i++) {
      expect(await source.asset(`made-up-${i}`)).toBeNull();
      expect(await source.file(`assets/made-up-${i}.svg`)).toBeNull();
    }
    expect(a.minted()).toBe(1);
  });

  it("a 404 for a list the load needs (tokens.json) still renews once and tries again", async () => {
    const a = app();
    const f = vi.fn(notFound);
    const source = createRegistrySource({ ref: "main", chainDir: "200010-hadrian", auth: a.auth, fetch: f });
    await expect(source.tokens()).rejects.toThrow(/404/);
    expect(f).toHaveBeenCalledTimes(2);
    expect(a.minted()).toBe(2);
  });
});

describe("the registry source reads assets and registry files", () => {
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  it("reads assets/<ref>.json and a path from the registry root, with the bearer token, and 404 is null", async () => {
    const calls: { url: string; auth: string }[] = [];
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, auth: (init?.headers as Record<string, string>)["authorization"] as string });
      return u.endsWith("/assets/sol.json") ? json({ logoURI: "assets/sol.svg" }) : u.endsWith("/assets/sol.svg") ? new Response(SVG) : json({}, 404);
    }) as unknown as typeof fetch;
    const source = createRegistrySource({ ref: "main", chainDir: "200010-hadrian", auth: patAuth("pat-for-tests"), fetch: f });
    expect(await source.asset("sol")).toEqual({ logoURI: "assets/sol.svg" });
    expect(await source.asset("nothing")).toBeNull();
    expect(Buffer.from((await source.file("assets/sol.svg"))!).equals(Buffer.from(SVG))).toBe(true);
    expect(await source.file("assets/none.svg")).toBeNull();
    expect(calls.map((c) => c.url)).toEqual([
      `${REGISTRY_RAW_BASE}/main/assets/sol.json`, `${REGISTRY_RAW_BASE}/main/assets/nothing.json`, `${REGISTRY_RAW_BASE}/main/assets/sol.svg`, `${REGISTRY_RAW_BASE}/main/assets/none.svg`,
    ]);
    expect(calls.every((c) => c.auth === "Bearer pat-for-tests")).toBe(true);
  });

  it("never reads outside the repo: a ref or path with a dot-dot, a leading slash, a query or a scheme is refused before any request", async () => {
    const f = vi.fn();
    const source = createRegistrySource({ ref: "main", chainDir: "200010-hadrian", auth: patAuth("pat-for-tests"), fetch: f as unknown as typeof fetch });
    for (const ref of ["../x", "a/b", "A", "", "x?y"]) expect(await source.asset(ref)).toBeNull();
    for (const path of ["../x.svg", "/etc/passwd", "assets/../../x", "a.svg?x=1", "https://evil.example/a.svg", "assets//a.svg", ""]) expect(await source.file(path)).toBeNull();
    expect(f).not.toHaveBeenCalled();
    expect(isAssetRef("msol")).toBe(true);
    expect(isRegistryPath("assets/msol.svg")).toBe(true);
    expect(isRegistryPath("assets/./a.svg")).toBe(false);
  });
});

describe("what counts as an image and as a logo address", () => {
  it("sniffs PNG, JPEG, GIF, WebP and SVG (after a declaration, a comment or a BOM) and nothing else", () => {
    expect(sniffImage(PNG)).toBe("image/png");
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffImage(enc("GIF89a"))).toBe("image/gif");
    expect(sniffImage(enc("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImage(enc("\uFEFF<!-- a --><svg xmlns='http://www.w3.org/2000/svg'/>"))).toBe("image/svg+xml");
    expect(sniffImage(enc("<html><body><svg></svg></body></html>"))).toBeNull();
    expect(sniffImage(enc("%PDF-1.7"))).toBeNull();
    expect(sniffImage(new Uint8Array(0))).toBeNull();
  });

  it("takes https addresses of host names only", () => {
    expect(isLogoUrl(CDN_SOL)).toBe(true);
    for (const bad of ["http://cdn.example/a.png", "https://127.0.0.1/a.png", "https://[::1]/a.png", "https://localhost/a.png", "https://user:pw@cdn.example/a.png", "https://metadata.internal/a.png", "data:image/png;base64,AAAA", "not a url", "ftp://cdn.example/a.png"]) expect(isLogoUrl(bad), bad).toBe(false);
  });
});
