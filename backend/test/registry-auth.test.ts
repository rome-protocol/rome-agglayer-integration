import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { REGISTRY_RAW_BASE, checkRegistryEntry, createRegistrySource } from "../src/api/registry.js";
import { RegistryAuthError, appAuth, patAuth, registryAuthFromEnv } from "../src/api/registry-auth.js";
import { testConfig } from "./net-env.js";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const PEM_PKCS1 = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const APP_ID = "424242";
const INSTALLATION = 9001;
const MINTED = "ghs_minted_for_tests";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
}
/** A GitHub stand-in: the installation lookup and the token request, then registry files. `tokens` are handed out in order. */
function github(over: { tokens?: string[]; expiresInMs?: number; clock?: () => number; installStatus?: number; tokenStatus?: number; files?: (url: string, headers: Record<string, string>) => Response } = {}) {
  const calls: Call[] = [];
  const tokens = [...(over.tokens ?? [MINTED])];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    const headers = { ...((init?.headers ?? {}) as Record<string, string>) };
    calls.push({ url: u, method: init?.method ?? "GET", headers });
    if (u === "https://api.github.com/orgs/rome-protocol/installation") return over.installStatus ? json({ message: "Not Found" }, over.installStatus) : json({ id: INSTALLATION });
    if (u === `https://api.github.com/app/installations/${INSTALLATION}/access_tokens`) {
      if (over.tokenStatus) return json({ message: "Bad credentials" }, over.tokenStatus);
      const now = over.clock?.() ?? Date.now();
      return json({ token: tokens.shift() ?? MINTED, expires_at: new Date(now + (over.expiresInMs ?? 3_600_000)).toISOString() }, 201);
    }
    return over.files ? over.files(u, headers) : json({});
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

const down = (async () => {
  throw new TypeError("fetch failed");
}) as unknown as typeof fetch;

describe("the registry is read from the internal repo, at the ref, with a bearer token", () => {
  it("builds the raw URL from REGISTRY_REF and the Authorization header from the token", async () => {
    const f = github();
    const source = createRegistrySource({ ref: "main", chainDir: "200010-hadrian", auth: patAuth("pat-for-tests"), fetch: f.fn });
    await source.chain();
    await source.tokens().catch(() => {});
    await source.contracts().catch(() => {});
    await source.agglayer();
    expect(f.calls.map((c) => c.url)).toEqual([
      "https://raw.githubusercontent.com/rome-protocol/registry/main/chains/200010-hadrian/chain.json",
      "https://raw.githubusercontent.com/rome-protocol/registry/main/chains/200010-hadrian/tokens.json",
      "https://raw.githubusercontent.com/rome-protocol/registry/main/chains/200010-hadrian/contracts.json",
      "https://raw.githubusercontent.com/rome-protocol/registry/main/apps/agglayer/200010-hadrian.json",
    ]);
    expect(f.calls.every((c) => c.headers["authorization"] === "Bearer pat-for-tests")).toBe(true);
  });

  it("reads the Solana programs of a cluster from solana/programs/<file>.json, and a file that is not there is null, not an error", async () => {
    const f = github({ files: (u) => (u.endsWith("/devnet.json") ? json({ wormholeTokenBridge: "x" }) : u.endsWith("/bad.json") ? json([1]) : json({}, u.endsWith("/boom.json") ? 500 : 404)) });
    const source = createRegistrySource({ ref: "main", chainDir: "200010-hadrian", auth: patAuth("pat-for-tests"), fetch: f.fn });
    expect(await source.solanaPrograms("devnet")).toEqual({ wormholeTokenBridge: "x" });
    expect(await source.solanaPrograms("testnet")).toBeNull();
    await expect(source.solanaPrograms("boom")).rejects.toThrow(/500/);
    await expect(source.solanaPrograms("bad")).rejects.toThrow(/not an object/);
    expect(f.calls[0]!.url).toBe("https://raw.githubusercontent.com/rome-protocol/registry/main/solana/programs/devnet.json");
  });

  it("reads the chain's oracle record from chains/<dir>/oracle.json, and a chain with none is null, not an error", async () => {
    const f = github({ files: (u) => (u.endsWith("/chains/200010-hadrian/oracle.json") ? json({ feeds: { "SOL/USD": { address: "0xfeed" } } }) : json({}, 404)) });
    expect(await createRegistrySource({ ref: "main", chainDir: "200010-hadrian", auth: patAuth("pat-for-tests"), fetch: f.fn }).oracle()).toEqual({ feeds: { "SOL/USD": { address: "0xfeed" } } });
    expect(await createRegistrySource({ ref: "main", chainDir: "7-none", auth: patAuth("pat-for-tests"), fetch: f.fn }).oracle()).toBeNull();
    expect(f.calls[0]!.url).toBe("https://raw.githubusercontent.com/rome-protocol/registry/main/chains/200010-hadrian/oracle.json");
  });

  it("reads another ref the same way, and never a public CDN", async () => {
    const f = github();
    await createRegistrySource({ ref: "c2fc3d2bf5d383872eb0554efeb063482b3ada2f", chainDir: "7531-rubicon", auth: patAuth("pat-for-tests"), fetch: f.fn }).chain();
    expect(f.calls[0]!.url).toBe(`${REGISTRY_RAW_BASE}/c2fc3d2bf5d383872eb0554efeb063482b3ada2f/chains/7531-rubicon/chain.json`);
    expect(f.calls[0]!.url).not.toMatch(/jsdelivr|rome-registry/);
  });

  it.each([404, 401])("renews an App token the registry refuses (%i; raw.githubusercontent.com answers 404 to a bad or ended token) once and reads again", async (status) => {
    const f = github({ tokens: ["ghs_first", "ghs_second"], files: (_u, h) => (h["authorization"] === "Bearer ghs_second" ? json({ chainId: 1 }) : json({}, status)) });
    const source = createRegistrySource({ ref: "main", chainDir: "x", auth: appAuth(APP_ID, PEM, { fetch: f.fn }), fetch: f.fn });
    expect(await source.chain()).toEqual({ chainId: 1 });
    expect(f.calls.filter((c) => c.url.endsWith("/chain.json")).map((c) => c.headers["authorization"])).toEqual(["Bearer ghs_first", "Bearer ghs_second"]);
  });

  it("a second refusal is an error that carries no token, and an entry that is not there is read twice, no more", async () => {
    const stuck = github({ files: () => json({}, 404) });
    const err = await createRegistrySource({ ref: "main", chainDir: "x", auth: appAuth(APP_ID, PEM, { fetch: stuck.fn }), fetch: stuck.fn })
      .chain()
      .catch((e: Error) => e);
    expect((err as Error).message).toBe("registry answered 404 for chain.json");
    expect(stuck.calls.filter((c) => c.url.endsWith("/chain.json"))).toHaveLength(2);
  });

  it("a personal token has nothing to renew: its 404 is final, read once", async () => {
    const f = github({ files: () => json({}, 404) });
    const err = await createRegistrySource({ ref: "main", chainDir: "x", auth: patAuth("pat-for-tests"), fetch: f.fn })
      .chain()
      .catch((e: Error) => e);
    expect((err as Error).message).toBe("registry answered 404 for chain.json");
    expect(f.calls).toHaveLength(1);
  });
});

describe("the GitHub App token", () => {
  it("signs the App's JWT (RS256, iss = the App id, under 10 minutes), looks the installation up, and mints a token", async () => {
    const f = github();
    const auth = appAuth(APP_ID, PEM, { fetch: f.fn, now: () => 1_800_000_000_000 });
    expect(await auth.token()).toBe(MINTED);
    expect(f.calls.map((c) => `${c.method} ${c.url}`)).toEqual(["GET https://api.github.com/orgs/rome-protocol/installation", `POST https://api.github.com/app/installations/${INSTALLATION}/access_tokens`]);
    const jwt = f.calls[0]!.headers["authorization"]!.replace("Bearer ", "");
    const [h, p, sig] = jwt.split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    expect(JSON.parse(Buffer.from(p, "base64url").toString())).toEqual({ iss: APP_ID, iat: 1_800_000_000 - 60, exp: 1_800_000_000 + 540 });
    expect(createVerify("RSA-SHA256").update(`${h}.${p}`).verify(publicKey, Buffer.from(sig, "base64url"))).toBe(true);
  });

  it("reuses the token until five minutes before it ends, then mints a fresh one (the installation is looked up once)", async () => {
    let now = Date.now();
    const f = github({ tokens: ["ghs_one", "ghs_two"], expiresInMs: 3_600_000, clock: () => now });
    const auth = appAuth(APP_ID, PEM, { fetch: f.fn, now: () => now });
    expect(await auth.token()).toBe("ghs_one");
    now += 54 * 60_000;
    expect(await auth.token()).toBe("ghs_one");
    now += 2 * 60_000;
    expect(await auth.token()).toBe("ghs_two");
    expect(f.calls.filter((c) => c.url.endsWith("/installation"))).toHaveLength(1);
  });

  it("shares one mint between reads that ask at once, and mints again after invalidate()", async () => {
    const f = github({ tokens: ["ghs_a", "ghs_b"] });
    const auth = appAuth(APP_ID, PEM, { fetch: f.fn });
    expect(await Promise.all([auth.token(), auth.token(), auth.token()])).toEqual(["ghs_a", "ghs_a", "ghs_a"]);
    auth.invalidate();
    expect(await auth.token()).toBe("ghs_b");
  });

  it("takes the key as PKCS#1 or PKCS#8 PEM, with escaped newlines, or base64 encoded", async () => {
    for (const raw of [PEM, PEM_PKCS1, PEM.replace(/\n/g, "\\n"), Buffer.from(PEM).toString("base64")]) {
      expect(await appAuth(APP_ID, raw, { fetch: github().fn }).token()).toBe(MINTED);
    }
  });

  it("refuses a key that is not an RSA private key at start, without echoing it", () => {
    const secret = "this is not a private key";
    let message = "";
    try {
      appAuth(APP_ID, secret);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/REGISTRY_GITHUB_APP_PRIVATE_KEY is not an RSA private key/);
    expect(message).not.toContain(secret);
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    expect(() => appAuth(APP_ID, ec)).toThrow(/not an RSA private key/);
  });

  it("treats a refused credential as a deploy mistake, and an unanswered or failing GitHub as something to retry", async () => {
    await expect(appAuth(APP_ID, PEM, { fetch: github({ installStatus: 404 }).fn }).token()).rejects.toBeInstanceOf(RegistryAuthError);
    await expect(appAuth(APP_ID, PEM, { fetch: github({ tokenStatus: 401 }).fn }).token()).rejects.toThrow(/refused the App credentials at the token request \(HTTP 401\)/);
    const err = await appAuth(APP_ID, PEM, { fetch: down }).token().catch((e: Error) => e);
    expect(err).not.toBeInstanceOf(RegistryAuthError);
    expect((err as Error).message).toMatch(/did not answer/);
    const flaky = await appAuth(APP_ID, PEM, { fetch: github({ tokenStatus: 502 }).fn }).token().catch((e: Error) => e);
    expect(flaky).not.toBeInstanceOf(RegistryAuthError);
  });

  it("treats a 403 that is GitHub's rate limit as something to retry, not as refused credentials", async () => {
    const limited = (headers: Record<string, string>) =>
      (async () => new Response(JSON.stringify({ message: "API rate limit exceeded" }), { status: 403, headers })) as unknown as typeof fetch;
    for (const headers of [{ "x-ratelimit-remaining": "0" }, { "retry-after": "60" }]) {
      const err = await appAuth(APP_ID, PEM, { fetch: limited(headers) }).token().catch((e: Error) => e);
      expect(err).not.toBeInstanceOf(RegistryAuthError);
      expect((err as Error).message).toMatch(/HTTP 403 \(rate limited\)/);
      expect((err as Error).message).not.toContain("rate limit exceeded");
    }
    await expect(appAuth(APP_ID, PEM, { fetch: github({ tokenStatus: 403 }).fn }).token()).rejects.toBeInstanceOf(RegistryAuthError);
  });

  it("puts no token, key or JWT in a message, and copies no response body", async () => {
    const f = github({ tokenStatus: 401 });
    const err = (await appAuth(APP_ID, PEM, { fetch: f.fn }).token().catch((e: Error) => e)) as Error;
    const jwt = f.calls[0]!.headers["authorization"]!.replace("Bearer ", "");
    for (const secret of [jwt, PEM.split("\n")[1]!, "Bad credentials"]) expect(`${err.message} ${err.stack}`).not.toContain(secret);
  });
});

describe("start: the credentials a deploy names", () => {
  const env = (over: Record<string, string | undefined>) => ({ ROME_CHAIN_ID: "200010", REGISTRY_CHAIN_DIR: "200010-hadrian", REGISTRY_REF: "main", ...over });

  it("takes a personal token, or the App in the usual names", async () => {
    expect(await testConfig({}).registry.auth.token()).toBe("pat-for-tests");
    expect(loadConfig(env({ REGISTRY_GITHUB_APP_ID: APP_ID, REGISTRY_GITHUB_APP_PRIVATE_KEY: PEM })).registry.auth.token).toBeTypeOf("function");
  });

  it("lets the App win when both are set", async () => {
    const f = github();
    const auth = registryAuthFromEnv({ REGISTRY_GITHUB_APP_ID: APP_ID, REGISTRY_GITHUB_APP_PRIVATE_KEY: PEM, REGISTRY_AUTH_TOKEN: "pat-for-tests" }, { fetch: f.fn });
    expect(await auth.token()).toBe(MINTED);
  });

  it("stops with a message that names the setting when the credentials are missing or half given", () => {
    expect(() => loadConfig(env({}))).toThrow(/the registry credentials are required: REGISTRY_GITHUB_APP_ID and REGISTRY_GITHUB_APP_PRIVATE_KEY.*REGISTRY_AUTH_TOKEN/);
    expect(() => loadConfig(env({ REGISTRY_AUTH_TOKEN: "  " }))).toThrow(/credentials are required/);
    expect(() => loadConfig(env({ REGISTRY_GITHUB_APP_ID: APP_ID }))).toThrow(/REGISTRY_GITHUB_APP_PRIVATE_KEY is required/);
    expect(() => loadConfig(env({ REGISTRY_GITHUB_APP_PRIVATE_KEY: PEM }))).toThrow(/REGISTRY_GITHUB_APP_ID is required/);
    expect(() => loadConfig(env({ REGISTRY_GITHUB_APP_ID: APP_ID, REGISTRY_GITHUB_APP_PRIVATE_KEY: "nope" }))).toThrow(/not an RSA private key/);
  });

  it("keeps no token or key where the config is printed", () => {
    const c = loadConfig(env({ REGISTRY_GITHUB_APP_ID: APP_ID, REGISTRY_GITHUB_APP_PRIVATE_KEY: PEM, REGISTRY_AUTH_TOKEN: "pat-for-tests" }));
    expect(JSON.stringify(c)).not.toContain("PRIVATE KEY");
    expect(JSON.stringify(testConfig({}))).not.toContain("pat-for-tests");
  });

  it("stops on refused credentials, and carries on when GitHub does not answer", async () => {
    const refused = createRegistrySource({ ref: "main", chainDir: "x", auth: appAuth(APP_ID, PEM, { fetch: github({ installStatus: 404 }).fn }), fetch: github().fn });
    await expect(checkRegistryEntry(refused, 1)).rejects.toBeInstanceOf(RegistryAuthError);
    const skipped = vi.fn();
    await expect(checkRegistryEntry(createRegistrySource({ ref: "main", chainDir: "x", auth: appAuth(APP_ID, PEM, { fetch: down }), fetch: github().fn }), 1, skipped)).resolves.toBeUndefined();
    expect(skipped).toHaveBeenCalledWith(expect.stringMatching(/did not answer/));
  });
});
