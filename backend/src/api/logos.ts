import { isIP } from "node:net";
import { USER_AGENT } from "../aggkit/client.js";
import type { Cache } from "../db/cache.js";
import { viaUpstream } from "./errors.js";
import { clientKey, createRateLimiter } from "./ratelimit.js";
import { isAssetRef, isRegistryPath, type RegistrySource } from "./registry.js";

// Logos of the assets the registry catalogs (assets/<ref>.json, "logoURI"), served from this API so the page never loads an image from
// a third party. The registry names a logo one of two ways: an absolute https URL (a CDN), or a path from the registry root for a logo the
// registry stores itself ("assets/msol.svg"). Nothing is drawn or made up here: an asset with no logo has none.

/** How long a copy of a logo (or of "this asset has none") stands before the registry is read again. A copy of a day is kept for when it does not answer. */
export const LOGO_TTL_SECONDS = 600;
/** How long a browser may keep a logo. */
export const LOGO_BROWSER_TTL_SECONDS = 3600;
/** A logo larger than this is not one: marks are a few kilobytes. */
export const LOGO_MAX_BYTES = 256 * 1024;
const FETCH_TIMEOUT_MS = 3000;
const MAX_REDIRECTS = 3;

/** Logos are read by every page, a dozen or more at a time, and kept by the browser for an hour: a client that asks far more than that is not a page. */
export const LOGO_LIMIT = { max: 300, windowMs: 60_000 };

/** The path a token's or chain's logo is served at, as the API lists it. The page adds the API's own address in front. */
export const logoPath = (ref: string): string => `/v1/logos/${ref}`;

/**
 * The logo path of an asset when the registry has an asset with a logoURI under this ref; undefined otherwise. A logo is an extra: an asset file that cannot be read
 * (not answering, not valid JSON) leaves the asset without a logo for now and never fails the list it decorates; the next refresh asks again.
 */
export async function logoOf(registry: RegistrySource, ref: string | undefined): Promise<string | undefined> {
  if (!ref || !isAssetRef(ref)) return undefined;
  try {
    const asset = await registry.asset(ref);
    return typeof asset?.logoURI === "string" && asset.logoURI.trim() !== "" ? logoPath(ref) : undefined;
  } catch {
    return undefined;
  }
}

/** The image type the bytes themselves show, or null when they are not an image this service serves. The upstream's own content type is never trusted: raw.githubusercontent.com serves an SVG as text/plain. */
export function sniffImage(bytes: Uint8Array): string | null {
  const at = (i: number, ...v: number[]) => v.every((b, k) => bytes[i + k] === b);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  // An SVG is XML text with an <svg> element near the top (after an XML declaration, a doctype or comments).
  const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 2048)).replace(/^\uFEFF/, "");
  if (/^\s*(<\?xml[^>]*>\s*|<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<svg[\s>]/i.test(head)) return "image/svg+xml";
  return null;
}

/** Whether a URL is one this service may fetch for a logo: https, a host name (not an address or localhost), no credentials. */
export function isLogoUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return u.protocol === "https:" && u.username === "" && u.password === "" && host.includes(".") && isIP(host) === 0 && host !== "localhost" && !host.endsWith(".localhost") && !host.endsWith(".internal") && !host.endsWith(".local");
}

/** The registry names a logo this service will not serve (not https, too large, a loop of redirects): a fault of the data, so it is not retried as an outage. */
export class LogoRefused extends Error {}

/** Reads an absolute https logo: redirects are followed only to other https hosts (three at most) and the body is cut off past LOGO_MAX_BYTES. Null on a 404. */
async function fetchLogo(url: string, doFetch: typeof fetch): Promise<Uint8Array | null> {
  return fetchCapped(url, doFetch, { accept: "image/*", max: LOGO_MAX_BYTES });
}

/**
 * One https read under the logo rules: a host name, at most three redirects (each one checked again), a 3 s timeout, the project's User-Agent, a body of at most `max` bytes. Null on a 404.
 * `doFetch` makes the connection: the global fetch for the registry's own URLs, a fetch held to public addresses for a URL that is anyone's (safefetch.ts). `signal` is a deadline for the whole read.
 */
export async function fetchCapped(url: string, doFetch: typeof fetch, o: { accept: string; max: number; signal?: AbortSignal; /** Called with the address the body came from, after redirects. */ landed?: (url: string) => void }): Promise<Uint8Array | null> {
  let at = url;
  for (let hop = 0; ; hop++) {
    if (!isLogoUrl(at)) throw new LogoRefused("the logo URL is not an https address of a host");
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    const res = await doFetch(at, { headers: { accept: o.accept, "user-agent": USER_AGENT }, redirect: "manual", signal: o.signal ? AbortSignal.any([timeout, o.signal]) : timeout });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      // An answer that is not read is closed at once, not held open until the timer.
      await res.body?.cancel().catch(() => undefined);
      if (!next || hop >= MAX_REDIRECTS) throw new LogoRefused("the logo URL redirects too far");
      at = new URL(next, at).toString();
      continue;
    }
    if (res.status === 404 || !res.ok) {
      await res.body?.cancel().catch(() => undefined);
      if (res.status === 404) return null;
      throw new Error(`the logo URL answered ${res.status}`);
    }
    o.landed?.(at);
    return readCapped(res, o.max);
  }
}

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const length = Number(res.headers.get("content-length") ?? 0);
  if (length > max) throw new LogoRefused("the logo is too large");
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new LogoRefused("the logo is too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

export interface Logo { type: string; body: Buffer }
type Stored = { type: string; b64: string } | { none: true };

export function createLogoService(deps: {
  registry: RegistrySource; cache: Cache;
  /** Whether the API itself lists a logo under this ref (a token's or the bridge's). Only those are served: a ref anyone can make up never reaches the registry. */
  listed: (ref: string) => Promise<boolean>;
  rateLimit?: { max: number; windowMs: number; now?: () => number };
  fetch?: typeof fetch; log?: (event: string, fields?: Record<string, unknown>) => void;
}) {
  const limit = createRateLimiter(deps.rateLimit ?? LOGO_LIMIT);
  const doFetch = deps.fetch ?? fetch;
  const log = deps.log ?? (() => undefined);

  async function load(ref: string): Promise<Stored> {
    const asset = await deps.registry.asset(ref);
    const uri = typeof asset?.logoURI === "string" ? asset.logoURI.trim() : "";
    if (!uri) return { none: true };
    let bytes: Uint8Array | null;
    try {
      bytes = /^[a-z][a-z0-9+.-]*:/i.test(uri) ? await fetchLogo(uri, doFetch) : isRegistryPath(uri) ? await deps.registry.file(uri) : null;
    } catch (e) {
      if (!(e instanceof LogoRefused)) throw e;
      log("logo refused", { ref, reason: e.message });
      return { none: true };
    }
    if (!bytes || bytes.byteLength === 0 || bytes.byteLength > LOGO_MAX_BYTES) return { none: true };
    const type = sniffImage(bytes);
    if (!type) {
      // Refused: whatever the registry points at is not an image.
      log("logo is not an image", { ref });
      return { none: true };
    }
    return { type, b64: Buffer.from(bytes).toString("base64") };
  }

  return {
    allow: (ip: string): boolean => limit(clientKey(ip)),
    /** The logo of an asset, from the last good copy when the registry or the CDN does not answer; null when the asset has none or it is not an image. A source that fails with no copy at all is a 503. */
    async get(ref: string): Promise<Logo | null> {
      // Refs the API does not list get no answer from the registry at all (each such read could cost an installation token).
      if (!isAssetRef(ref) || !(await deps.listed(ref))) return null;
      const { value } = await viaUpstream(deps.cache.getOrLoadStale<Stored>(`logo:${ref}`, LOGO_TTL_SECONDS, () => load(ref)));
      return "none" in value ? null : { type: value.type, body: Buffer.from(value.b64, "base64") };
    },
  };
}

export type LogoService = ReturnType<typeof createLogoService>;
