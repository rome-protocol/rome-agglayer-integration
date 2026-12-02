import type { Pool } from "pg";
import type { Cache } from "../db/cache.js";
import { imageRefusal } from "./imagesize.js";
import { LOGO_MAX_BYTES, LogoRefused, fetchCapped, isLogoUrl, sniffImage } from "./logos.js";
import { UnsafeAddress } from "./safefetch.js";

// The logo a mint declares for itself: the mint's metadata names a JSON, the JSON names an image, and the image is kept once in Postgres
// for a mint that has been added (or is listed), then served at /v1/logos/mint/<mint>. A mint's uri is anyone's, so every read goes through a fetch held to public addresses (safefetch.ts).

/** The JSON a mint's uri names is a few hundred bytes; anything past this is not one. */
export const MINT_JSON_MAX_BYTES = 64 * 1024;
/** Both reads together (the JSON, then the image) get this long, redirects included. */
const INGEST_DEADLINE_MS = 8000;
/** A mint's logo is one of these. An SVG can carry script and is never taken from outside the registry. */
const MINT_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
/** The most mints the stored-logo list reads. */
const MAX_STORED = 5000;
const STORED_TTL_SECONDS = 30;
/** A mint whose logo could not be read is not read again for this long. */
const MISS_TTL_SECONDS = 3600;

/** The defaults of the queue of outside logo reads; the deploy sets them (AGGLAYER_LOGO_FETCH_AT_ONCE, AGGLAYER_LOGO_FETCH_QUEUE_MAX). */
export const LOGO_FETCH_AT_ONCE = 4;
export const LOGO_FETCH_QUEUE_MAX = 32;

export const mintLogoPath = (mint: string): string => `/v1/logos/mint/${mint}`;

export interface MintLogoStore {
  has(mint: string): Promise<boolean>;
  get(mint: string): Promise<{ type: string; body: Buffer } | null>;
  /** The mints that have a stored logo (up to the cap). */
  mints(): Promise<string[]>;
  /** Stores a logo once per mint; false when the mint already had one. */
  put(mint: string, logo: { type: string; body: Buffer }): Promise<boolean>;
}

export function createMintLogoStore(pool: Pool): MintLogoStore {
  return {
    async has(mint) {
      return ((await pool.query("SELECT 1 FROM mint_logos WHERE mint = $1", [mint])).rowCount ?? 0) > 0;
    },
    async get(mint) {
      const { rows } = await pool.query<{ content_type: string; image: Buffer }>("SELECT content_type, image FROM mint_logos WHERE mint = $1", [mint]);
      return rows[0] ? { type: rows[0].content_type, body: rows[0].image } : null;
    },
    async mints() {
      return (await pool.query<{ mint: string }>("SELECT mint FROM mint_logos ORDER BY created_at DESC, mint DESC LIMIT $1", [MAX_STORED])).rows.map((r) => r.mint);
    },
    async put(mint, logo) {
      const { rowCount } = await pool.query("INSERT INTO mint_logos (mint, content_type, image) VALUES ($1, $2, $3) ON CONFLICT (mint) DO NOTHING", [mint, logo.type, logo.body]);
      return rowCount === 1;
    },
  };
}

/** The `image` field of a token JSON, and nothing else of it: the text is parsed as JSON only. Null when it is not an object with a text `image`. */
function imageOf(bytes: Uint8Array): string | null {
  try {
    const doc: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const image = typeof doc === "object" && doc !== null && !Array.isArray(doc) ? (doc as { image?: unknown }).image : undefined;
    return typeof image === "string" && image.trim() !== "" ? image.trim() : null;
  } catch {
    return null;
  }
}

export function createMintLogos(deps: {
  store: MintLogoStore;
  /** The address of the JSON in the mint's own metadata (routes/mint.ts), read from Solana. */
  uriOf: (mint: string) => Promise<string | null>;
  /** A fetch that connects only to public addresses. */
  fetch: typeof fetch;
  /** Jupiter's verified icon for a mint (jupiter.ts), tried before the mint's own metadata. Absent: the mint's metadata alone, as before. */
  jupiter?: ((mint: string, signal: AbortSignal) => Promise<string | null>) | undefined;
  cache: Cache;
  romeChainId: number;
  /** How many outside reads run at once and how many wait for a turn; a read that finds the queue full is not made. Absent: LOGO_FETCH_AT_ONCE and LOGO_FETCH_QUEUE_MAX. */
  queue?: { atOnce: number; queueMax: number };
  log?: (event: string, fields?: Record<string, unknown>) => void;
}) {
  const log = deps.log ?? (() => undefined);
  const storedKey = `mint-logos:${deps.romeChainId}`;
  const missKey = (mint: string) => `mint-logo-miss:${deps.romeChainId}:${mint}`;
  const atOnce = deps.queue?.atOnce ?? LOGO_FETCH_AT_ONCE;
  const queueMax = deps.queue?.queueMax ?? LOGO_FETCH_QUEUE_MAX;
  let running = 0;
  const waiting: (() => void)[] = [];
  /**
 * Takes a place at once (before any await), so a caller that asks again straight away sees it taken: a place to run now, a turn in the queue (the promise ends when the place is handed over),
 * or undefined when `atOnce` are running and `queueMax` are waiting. The caller gives the place back with `release`.
 */
  function take(): Promise<void> | undefined {
    if (running < atOnce) {
      running += 1;
      return Promise.resolve();
    }
    if (waiting.length >= queueMax) return undefined;
    return new Promise<void>((resolve) => waiting.push(resolve));
  }
  function release(): void {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
  return {
    /** True while the queue of outside reads is full: a read asked now is not made. */
    full: (): boolean => running >= atOnce && waiting.length >= queueMax,
    get: (mint: string) => deps.store.get(mint),
    /** The mints whose logo is stored, kept 30 s; a failed read gives none (the list then shows letters, as it did). */
    async stored(): Promise<Set<string>> {
      try {
        return new Set((await deps.cache.getOrLoadStale(storedKey, STORED_TTL_SECONDS, () => deps.store.mints())).value);
      } catch {
        return new Set();
      }
    },
    /**
 * Reads and stores the logo of a mint that has been added or is listed (never called for a free mint read). Never throws: no uri, a refused image or no answer is no logo.
 * Returns whether a logo is stored for the mint afterwards.
 */
    async ingest(mint: string): Promise<boolean> {
      // The place is taken here, before the first await: the checks of the store and the cache below are bounded by the queue too, and full counts a read as soon as it is asked.
      const place = take();
      if (!place) return false;
      await place;
      try {
        try {
          if (await deps.store.has(mint)) return true;
          // A mint that gave no logo is not read again for an hour: every add of a listed token would otherwise start the reads over.
          if (await deps.cache.getOrLoad(missKey(mint), MISS_TTL_SECONDS, async () => null)) return false;
          if (await read(mint)) return true;
        } catch (e) {
          log("mint logo not stored", { mint, reason: e instanceof LogoRefused || e instanceof UnsafeAddress ? e.message : "no answer" });
        }
        await deps.cache.getOrLoad(missKey(mint), MISS_TTL_SECONDS, async () => true).catch(() => undefined);
        return false;
      } finally {
        release();
      }
    },
  };

  /** One read of a logo for the mint: Jupiter's verified icon first, then the image its own metadata names; true once an image is stored. Throws when a read is refused or gets no answer. */
  async function read(mint: string): Promise<boolean> {
    const signal = AbortSignal.timeout(INGEST_DEADLINE_MS);
    const icon = await deps.jupiter?.(mint, signal);
    if (icon && (await keep(mint, icon, signal))) return true;
    const uri = await deps.uriOf(mint);
    if (!uri || !isLogoUrl(uri)) return false;
    // A relative image address is read against the address the JSON came from, after any redirect.
    let jsonAt = uri;
    const doc = await fetchCapped(uri, deps.fetch, { accept: "application/json", max: MINT_JSON_MAX_BYTES, signal, landed: (url) => { jsonAt = url; } });
    const image = doc && imageOf(doc);
    if (!image) return false;
    return keep(mint, new URL(image, jsonAt).toString(), signal);
  }

  /** Reads the image at `imageUrl` and stores it for the mint when it is one of the accepted types; true once it is stored. */
  async function keep(mint: string, imageUrl: string, signal: AbortSignal): Promise<boolean> {
    const bytes = await fetchCapped(imageUrl, deps.fetch, { accept: "image/png,image/jpeg,image/webp,image/gif", max: LOGO_MAX_BYTES, signal });
    const type = bytes && bytes.byteLength > 0 ? sniffImage(bytes) : null;
    if (!type || !MINT_IMAGE_TYPES.has(type)) {
      log("mint logo is not an accepted image", { mint });
      return false;
    }
    const refused = imageRefusal(bytes!, type);
    if (refused) {
      log("mint logo refused", { mint, reason: refused });
      return false;
    }
    await deps.store.put(mint, { type, body: Buffer.from(bytes!) });
    await deps.cache.del(storedKey);
    return true;
  }
}

export type MintLogos = ReturnType<typeof createMintLogos>;
