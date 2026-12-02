import { createPrivateKey, createSign, type KeyObject } from "node:crypto";
import { USER_AGENT } from "../aggkit/client.js";

// How this service proves itself to the registry repository, the way Rome's other backends do: a GitHub App
// installation token (REGISTRY_GITHUB_APP_ID + REGISTRY_GITHUB_APP_PRIVATE_KEY) or, for a local run, a personal access token
// (REGISTRY_AUTH_TOKEN). The App wins when both are set. A token is never logged, never put in an error, never stored in a file.

const GITHUB_API = "https://api.github.com";
/** The organisation the App is installed on; the installation id is looked up from it. */
export const GITHUB_ORG = "rome-protocol";
/** A minted token lasts an hour; one is renewed this long before it ends, so a read never goes out with a token about to expire. */
const RENEW_BEFORE_MS = 5 * 60_000;
const MINT_TIMEOUT_MS = 10_000;

export interface RegistryAuth {
  /** The bearer token to read the registry with. For an App, minted on first use and renewed before it expires. */
  token(): Promise<string>;
  /** True when a refused token can be replaced by minting a new one (the App); a personal token cannot, so a refusal of it is final. */
  readonly renewable: boolean;
  /** Forget the current token, after the registry refused it: the next call mints a fresh one. A personal token has nothing to renew. */
  invalidate(): void;
}

/** GitHub refused the credentials (a wrong App id, a key that does not match, an App not installed on the organisation, a token without access): a deploy mistake, never retried. */
export class RegistryAuthError extends Error {}

export interface AuthOptions {
  fetch?: typeof fetch;
  now?: () => number;
  userAgent?: string;
}

/** The App's private key as the deploy hands it over: the PEM, with real or escaped newlines, or the PEM base64 encoded (one line, as an env file needs). */
function readPrivateKey(raw: string): KeyObject {
  const refuse = () => new Error("REGISTRY_GITHUB_APP_PRIVATE_KEY is not an RSA private key (give the PEM, or the PEM base64 encoded)");
  let pem = raw.trim();
  if (!pem.startsWith("-----BEGIN")) {
    try {
      pem = Buffer.from(pem, "base64").toString("utf8");
    } catch {
      throw refuse();
    }
  }
  try {
    const key = createPrivateKey(pem.replace(/\\n/g, "\n"));
    if (key.asymmetricKeyType !== "rsa") throw refuse();
    return key;
  } catch {
    // Node's message for a bad key is not repeated: it is not worth the chance of echoing key material.
    throw refuse();
  }
}

const b64url = (b: Buffer | string): string => Buffer.from(b).toString("base64url");

/** The App's own short-lived JWT (RS256, 10 minutes at most), which asks GitHub for the installation and its tokens. */
function appJwt(appId: string, key: KeyObject, nowMs: number): string {
  const now = Math.floor(nowMs / 1000);
  const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: appId }))}`;
  return `${unsigned}.${b64url(createSign("RSA-SHA256").update(unsigned).sign(key))}`;
}

/** A personal access token. */
export function patAuth(token: string): RegistryAuth {
  return { token: async () => token, renewable: false, invalidate: () => {} };
}

/** A GitHub App installation token, minted from the App's id and private key and renewed before it expires. A key that cannot be read is refused here, not on the first read. */
export function appAuth(appId: string, privateKeyRaw: string, opts: AuthOptions = {}): RegistryAuth {
  const key = readPrivateKey(privateKeyRaw);
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const userAgent = opts.userAgent ?? USER_AGENT;
  let installationId: number | undefined;
  let current: { token: string; expiresAt: number } | undefined;
  let minting: Promise<string> | undefined;

  async function call(method: "GET" | "POST", path: string, step: string, jwt: string): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await doFetch(`${GITHUB_API}${path}`, {
        method,
        headers: { authorization: `Bearer ${jwt}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": userAgent },
        signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
      });
    } catch (e) {
      throw new Error(`registry token: ${step} did not answer (${e instanceof Error ? e.name : "error"})`, { cause: e });
    }
    // A 403 that is GitHub's rate limit (no calls left, or a retry-after) says nothing about the credentials: it is tried again later, like a 5xx.
    const rateLimited = res.status === 403 && (res.headers.get("x-ratelimit-remaining") === "0" || res.headers.get("retry-after") !== null);
    if (rateLimited) throw new Error(`registry token: ${step} answered HTTP 403 (rate limited)`);
    // Only the status goes into a message: a body is never copied.
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      throw new RegistryAuthError(`registry token: GitHub refused the App credentials at ${step} (HTTP ${res.status}); check REGISTRY_GITHUB_APP_ID, the private key, and that the App is installed on ${GITHUB_ORG}`);
    }
    if (res.status !== 200 && res.status !== 201) throw new Error(`registry token: ${step} answered HTTP ${res.status}`);
    const body = (await res.json()) as unknown;
    if (typeof body !== "object" || body === null) throw new Error(`registry token: ${step} answered something that is not JSON`);
    return body as Record<string, unknown>;
  }

  async function mint(): Promise<string> {
    const jwt = appJwt(appId, key, now());
    if (installationId === undefined) {
      const inst = await call("GET", `/orgs/${GITHUB_ORG}/installation`, "the installation lookup", jwt);
      if (typeof inst["id"] !== "number") throw new Error("registry token: the installation lookup carried no id");
      installationId = inst["id"];
    }
    let body: Record<string, unknown>;
    try {
      body = await call("POST", `/app/installations/${installationId}/access_tokens`, "the token request", jwt);
    } catch (e) {
      // The installation may have been replaced: look it up again next time.
      installationId = undefined;
      throw e;
    }
    const token = body["token"];
    if (typeof token !== "string" || token === "") throw new Error("registry token: the token request carried no token");
    const expires = typeof body["expires_at"] === "string" ? Date.parse(body["expires_at"]) : NaN;
    current = { token, expiresAt: Number.isFinite(expires) ? expires : now() + 30 * 60_000 };
    return token;
  }

  return {
    renewable: true,
    async token() {
      if (current && now() < current.expiresAt - RENEW_BEFORE_MS) return current.token;
      // One mint at a time: the reads that find the token expired together share the new one.
      minting ??= mint().finally(() => {
        minting = undefined;
      });
      return minting;
    },
    invalidate() {
      current = undefined;
    },
  };
}

/**
 * The registry credentials a deploy names: the App (id and private key together) or a personal token. With neither the service stops at
 * start: the internal registry cannot be read without one.
 */
export function registryAuthFromEnv(env: Record<string, string | undefined>, opts: AuthOptions = {}): RegistryAuth {
  const appId = env["REGISTRY_GITHUB_APP_ID"]?.trim();
  const privateKey = env["REGISTRY_GITHUB_APP_PRIVATE_KEY"]?.trim();
  if (appId || privateKey) {
    if (!appId) throw new Error("REGISTRY_GITHUB_APP_ID is required when REGISTRY_GITHUB_APP_PRIVATE_KEY is set");
    if (!privateKey) throw new Error("REGISTRY_GITHUB_APP_PRIVATE_KEY is required when REGISTRY_GITHUB_APP_ID is set");
    return appAuth(appId, privateKey, opts);
  }
  const pat = env["REGISTRY_AUTH_TOKEN"]?.trim();
  if (pat) return patAuth(pat);
  throw new Error(
    "the registry credentials are required: REGISTRY_GITHUB_APP_ID and REGISTRY_GITHUB_APP_PRIVATE_KEY (a GitHub App installed on rome-protocol), or REGISTRY_AUTH_TOKEN (a personal token, for a local run)",
  );
}
