import { Readable } from "node:stream";
import { createSafeFetch } from "../src/api/safefetch.js";
import type { AddedToken, AddedTokenStore } from "../src/api/added.js";
import type { MintLogoStore } from "../src/api/mintlogos.js";

// Small real headers (8 px square), so the size caps can read them: the bytes after the header are not an image.
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 8, 0, 0, 0, 8, 8, 6, 0, 0, 0, 0, 0, 0, 0]);
export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 8, 0, 8, 1, 1, 0x11, 0, 0xff, 0xd9]);
export const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 8, 0, 8, 0, 0, 0, 0, 0x2c, 0, 0, 0, 0, 8, 0, 8, 0, 0, 2, 1, 0x44, 0, 0x3b]);
export const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 22, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0, 0, 0, 0, 7, 0, 0, 7, 0, 0]);
/** A PNG header that claims a size, and a GIF of that size with that many frames (for the logo size caps). */
export const pngOf = (w: number, h: number) => { const p = new Uint8Array(PNG); new DataView(p.buffer).setUint32(16, w); new DataView(p.buffer).setUint32(20, h); return p; };
export const gifOf = (w: number, h: number, frames: number) => {
  const frame = [0x2c, 0, 0, 0, 0, w & 255, w >> 8, h & 255, h >> 8, 0, 2, 1, 0x44, 0];
  return new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, w & 255, w >> 8, h & 255, h >> 8, 0, 0, 0, ...Array.from({ length: frames }, () => frame).flat(), 0x3b]);
};
export const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/></svg>');
export const PUBLIC_IP = "93.184.216.34";

export interface Page { status?: number; body?: Uint8Array | string; headers?: Record<string, string> }

/**
 * The internet as a table: names resolve as `hosts` says (a public address when a name is not listed), pages answer by URL (404 when not listed). It goes through the real
 * safe fetch, so every connection passes the checks a real one does; `connected` lists the URLs a connection was made for, and `resolved` every name that was resolved.
 */
export function fakeInternet(pages: Record<string, Page>, hosts: Record<string, string[]> = {}) {
  const connected: string[] = [];
  const resolved: string[] = [];
  const sent: Record<string, string>[] = [];
  const request = ((url: URL, options: { headers?: Record<string, string>; lookup: (h: string, o: object, cb: (e: Error | null, a?: unknown) => void) => void }, cb: (res: Readable) => void) => {
    const handlers: Record<string, (arg?: unknown) => void> = {};
    const req = { on: (event: string, fn: (arg?: unknown) => void) => ((handlers[event] = fn), req), destroy: () => undefined, end: () => {
      options.lookup(url.hostname, {}, (error) => {
        if (error) return handlers["error"]?.(error);
        connected.push(url.href);
        sent.push(options.headers ?? {});
        const page = pages[url.href] ?? { status: 404, body: "not found" };
        const res = Readable.from([Buffer.from(page.body ?? "")]) as Readable & { statusCode: number; headers: Record<string, string> };
        res.statusCode = page.status ?? 200;
        res.headers = page.headers ?? {};
        cb(res);
      });
    } };
    return req;
  }) as never;
  const resolve = async (host: string): Promise<string[]> => {
    resolved.push(host);
    return hosts[host] ?? [PUBLIC_IP];
  };
  return { fetch: createSafeFetch({ resolve, request }), connected, resolved, sent };
}

/** An in-memory stand-in for the added-tokens table. */
export function memoryAdded() {
  const rows = new Map<string, AddedToken>();
  const store: AddedTokenStore = {
    async list() { return [...rows.values()]; },
    async add(t) {
      if (rows.has(t.mint)) return false;
      rows.set(t.mint, t);
      return true;
    },
  };
  return { rows, store };
}

/** An in-memory stand-in for the mint logos table. */
export function memoryLogos() {
  const rows = new Map<string, { type: string; body: Buffer }>();
  const store: MintLogoStore = {
    async has(mint) { return rows.has(mint); },
    async get(mint) { return rows.get(mint) ?? null; },
    async mints() { return [...rows.keys()]; },
    async put(mint, logo) {
      if (rows.has(mint)) return false;
      rows.set(mint, logo);
      return true;
    },
  };
  return { rows, store };
}
