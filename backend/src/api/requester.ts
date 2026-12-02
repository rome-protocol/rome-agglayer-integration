import type { Pool } from "pg";
import { keccak256, zeroAddress, type Hex } from "viem";
import type { Cache } from "../db/cache.js";
import type { Begun } from "../routes/begun.js";
import { splAdapterAbi, splFactoryAbi, wrapperAbi } from "../routes/abis.js";
import { tokenKeyOf } from "../routes/foreign.js";
import { CallReverted } from "../routes/reader.js";
import { programOf } from "../routes/steps.js";
import { ApiError, viaUpstream } from "./errors.js";
import { imageRefusal } from "./imagesize.js";
import { LOGO_MAX_BYTES, sniffImage } from "./logos.js";
import { evmSigner, solanaSigner, type LogoClaim } from "./logosig.js";
import type { Presentation } from "./presentation.js";
import { clientKey, createRateLimiter } from "./ratelimit.js";

// The requester's logo.

/**
 * The logos Rome has removed live in the app's internal registry record, apps/agglayer/<chain>.json, as the field `removedLogos`: a list of entries, one per removal.
 * Until a record has the field, the list is empty and nothing is removed. An entry names the token whose requester logo is removed, one of two ways:
 *
 * { "adapter": "0x<address>" } one adapter (what the token JSON's address names): that setup's logo only
 * { "originNetwork": 0, "originToken": "0x<address>" } a token by where it was born: the logo of every setup of it, a later one too
 *
 * A removed logo is never served (not in the token JSON, not at /v1/logos/requester/<adapter>) and the token takes no new one. Replacing a logo is curation with a registry logo, not an entry here.
 */
export interface RemovedLogo {
  /** Lowercase. */
  adapter?: string;
  originNetwork?: number;
  /** Lowercase. */
  originToken?: string;
}

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** The entries of a record's `removedLogos`: an empty list when the field is missing or not a list, and each malformed entry skipped (an entry names exactly one of an adapter or a home chain and address). */
export function parseRemovedLogos(field: unknown): RemovedLogo[] {
  if (!Array.isArray(field)) return [];
  const out: RemovedLogo[] = [];
  for (const raw of field as unknown[]) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const e = raw as Record<string, unknown>;
    const byAdapter = typeof e["adapter"] === "string" && EVM_ADDRESS.test(e["adapter"]);
    const byOrigin = typeof e["originNetwork"] === "number" && Number.isInteger(e["originNetwork"]) && e["originNetwork"] >= 0 && typeof e["originToken"] === "string" && EVM_ADDRESS.test(e["originToken"]);
    if (byAdapter === byOrigin) continue;
    out.push(byAdapter ? { adapter: (e["adapter"] as string).toLowerCase() } : { originNetwork: e["originNetwork"] as number, originToken: (e["originToken"] as string).toLowerCase() });
  }
  return out;
}

/** Whether the list removes this adapter's logo: an entry for the adapter, or for its token when the token's origin is known. */
export function removedLogoOf(list: RemovedLogo[], t: { adapter: string; network?: number; token?: Hex }): boolean {
  return list.some((e) => (e.adapter !== undefined && e.adapter === t.adapter.toLowerCase()) || (e.originNetwork !== undefined && e.originNetwork === t.network && e.originToken === t.token?.toLowerCase()));
}

export interface RequesterLogoStore {
  /** The adapters that have a stored logo (the token list offers a requester's logo only for these). */
  adapters(): Promise<string[]>;
  /** The origin (home chain and address) the adapter's logo was stored for; null when it has no logo. The removal and the curation of a stored logo go by it, not by a copy of the events. */
  originOf(adapter: string): Promise<{ network: number; token: Hex } | null>;
  /** The image type of the adapter's logo (the token JSON names it), read without the image; undefined when it has no logo. */
  typeOf(adapter: string): Promise<string | undefined>;
  get(adapter: string): Promise<{ type: string; body: Buffer } | null>;
  /** Stores the logo and uses up the nonce in one step: "nonce_used" when the signer already used it, "exists" when the adapter already has a logo (the nonce stays unused then). */
  put(o: { adapter: string; signer: string; nonce: string; expiresAt: Date; origin: { network: number; token: Hex }; logo: { type: string; body: Buffer } }): Promise<"stored" | "nonce_used" | "exists">;
}

export function createRequesterLogoStore(pool: Pool): RequesterLogoStore {
  return {
    async adapters() {
      return (await pool.query<{ adapter: string }>("SELECT adapter FROM requester_logos")).rows.map((r) => r.adapter);
    },
    async originOf(adapter) {
      const { rows } = await pool.query<{ origin_network: string; origin_token: Hex }>("SELECT origin_network, origin_token FROM requester_logos WHERE adapter = $1", [adapter]);
      return rows[0] ? { network: Number(rows[0].origin_network), token: rows[0].origin_token } : null;
    },
    async typeOf(adapter) {
      return (await pool.query<{ content_type: string }>("SELECT content_type FROM requester_logos WHERE adapter = $1", [adapter])).rows[0]?.content_type;
    },
    async get(adapter) {
      const { rows } = await pool.query<{ content_type: string; image: Buffer }>("SELECT content_type, image FROM requester_logos WHERE adapter = $1", [adapter]);
      return rows[0] ? { type: rows[0].content_type, body: rows[0].image } : null;
    },
    async put(o) {
      const db = await pool.connect();
      try {
        await db.query("BEGIN");
        // A nonce is kept only until its signature has expired: after that the expiry refuses the signature itself.
        await db.query("DELETE FROM logo_nonces WHERE expires_at < now()");
        const nonce = await db.query("INSERT INTO logo_nonces (signer, nonce, expires_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [o.signer, o.nonce, o.expiresAt]);
        const logo = nonce.rowCount === 1 ? await db.query("INSERT INTO requester_logos (adapter, signer, origin_network, origin_token, content_type, image) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (adapter) DO NOTHING", [o.adapter, o.signer, o.origin.network, o.origin.token, o.logo.type, o.logo.body]) : null;
        if (!logo || logo.rowCount !== 1) {
          await db.query("ROLLBACK");
          return nonce.rowCount === 1 ? "exists" : "nonce_used";
        }
        await db.query("COMMIT");
        return "stored";
      } catch (e) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw e;
      } finally {
        db.release();
      }
    },
  };
}

/** What an adapter says about itself never changes, so the JSON's facts are kept for an hour. */
const FACTS_TTL_SECONDS = 3600;
/** How long an address that is no adapter is remembered as one: a miss costs an isAdapter read per factory and the route answers any origin. */
export const TOKEN_JSON_MISS_TTL_SECONDS = 60;
/** How long a browser or Phantom may keep a token's JSON: the image behind it can change (Rome removes or replaces it). */
export const TOKEN_JSON_TTL_SECONDS = 300;
/**
 * How long a browser may keep a requester's logo: as long as the token JSON that names it, so a logo Rome removes through the registry is gone about as fast as the JSON updates
 * (a registry logo and a mint's logo keep the hour of LOGO_BROWSER_TTL_SECONDS).
 */
export const REQUESTER_LOGO_BROWSER_TTL_SECONDS = TOKEN_JSON_TTL_SECONDS;
/** Wallets read the token JSON for every token they show, so it has a limit of its own, above the logo limit (300): 1,200 a minute per client (an IPv6 client counts by its /64, like the other limits). */
export const TOKEN_JSON_LIMIT = { max: 1200, windowMs: 60_000 };
/** Uploads are rare and each one reads the chain: ten a minute per client (an IPv6 client counts by its /64, like the other limits). */
const UPLOAD_LIMIT = { max: 10, windowMs: 60_000 };
/** How long an upload waits for a fresh read of the Begun events when the saved copy does not know its setup yet. */
const BEGUN_WAIT_MS = 10_000;
/** A signature may expire this far ahead at most, so a used-up nonce is kept only that long. */
const MAX_EXPIRY_AHEAD_SECONDS = 600;
/** The four image types a requester may give. An SVG can carry script and is never taken. */
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export const requesterLogoPath = (adapter: string): string => `/v1/logos/requester/${adapter}`;

/** The metadata JSON a token's `uri` points at (Metaplex's shape): the name and symbol as the factory wrote them on chain (the adapter's own strings are the origin's: the factory builds the Rome ones from them), and an image when there is one. */
export interface TokenJson {
  name: string;
  symbol: string;
  description: string;
  image?: string;
  external_url?: string;
  properties?: { files: { uri: string; type: string }[] };
}

/** `s` cut to at most `max` bytes of UTF-8, on a character boundary, as the factory cuts (MplMetadata.cut). */
function cut(s: string, max: number): string {
  const b = Buffer.from(s);
  if (b.length <= max) return s;
  let end = max;
  while (end > 0 && ((b[end] as number) & 0xc0) === 0x80) end--;
  return b.subarray(0, end).toString("utf8");
}

/** `symbol`: what the chain holds for the adapter's token (an earlier factory's adapter: its wrapper's own symbol, "roDAI" or "DAI"; any other: the origin's symbol). */
interface Facts { name: string; symbol: string; mint: string }

/**
 * The requester's side of a token's presentation: the token JSON at the factory's `uri`, the requester's signed logo and where it is served. The image of the JSON is the registry logo of a
 * curated token with an asset entry, else the requester's logo when one is stored and Rome has not removed it, else none.
 */
export function createRequester(deps: {
  factory: Hex; romeChainId: number; romeNetworkId: number;
  /** The API's public address, https and no trailing slash: an image is named by an address on it, as a wallet needs a full one. Without it the JSON names no image. */
  publicUrl: string | undefined;
  /** Where logos are kept; without it nothing can be uploaded and no requester logo is served. */
  store: RequesterLogoStore | undefined;
  begun: Begun; presentation: Presentation; cache: Cache;
  /** The image type of a registry logo (its `/v1/logos/<ref>` path), as the logo route sends it; undefined when not known. */
  logoType?: (ref: string) => Promise<string | undefined>;
  /** The name of an AggLayer chain by its network id, for the description; undefined when not known. */
  chainName?: (network: number) => Promise<string | undefined>;
  read: <T>(networkId: number, to: string, abi: typeof splFactoryAbi | typeof splAdapterAbi | typeof wrapperAbi, functionName: string, args: readonly unknown[]) => Promise<T>;
  now?: () => number;
  /** The largest image taken, in bytes (AGGLAYER_LOGO_MAX_BYTES). Absent: LOGO_MAX_BYTES, the database's ceiling. */
  logoMaxBytes?: number;
  /** Book mode: the registry's earlier factory versions. A token named through one of them (its `uri` names an adapter that factory made) keeps its JSON after the configured factory moves on. */
  legacyFactories?: () => Promise<Hex[]>;
  /** How long an upload for a setup the Begun copy does not know waits for a fresh read of the events, in ms. Absent: BEGUN_WAIT_MS. */
  begunWaitMs?: number;
  /** How long "this address is no adapter" is kept (AGGLAYER_TOKEN_JSON_MISS_SECONDS), in seconds; 0 keeps none. Absent: TOKEN_JSON_MISS_TTL_SECONDS. */
  missSeconds?: number;
}) {
  const now = deps.now ?? Date.now;
  const maxBytes = Math.min(deps.logoMaxBytes ?? LOGO_MAX_BYTES, LOGO_MAX_BYTES);
  const tooLarge = `The image is larger than ${Math.floor(maxBytes / 1024)} KB.`;
  const upload = createRateLimiter({ ...UPLOAD_LIMIT, now });
  const jsonLimit = createRateLimiter({ ...TOKEN_JSON_LIMIT, now });
  const view = <T>(to: string, abi: typeof splFactoryAbi | typeof splAdapterAbi | typeof wrapperAbi, fn: string, args: readonly unknown[] = []) => deps.read<T>(deps.romeNetworkId, to, abi, fn, args);
  const addressOf = (v: string): Hex | null => (EVM_ADDRESS.test(v) ? (v.toLowerCase() as Hex) : null);
  /** The Begun copy brought up to date for one adapter (a run in flight is shared), waiting `begunWaitMs` at most; undefined when it still does not know the adapter. */
  async function readNow(adapter: Hex) {
    let timer: NodeJS.Timeout | undefined;
    const waited = new Promise<void>((resolve) => { timer = setTimeout(resolve, deps.begunWaitMs ?? BEGUN_WAIT_MS); });
    try {
      await Promise.race([deps.begun.refresh().catch(() => undefined), waited]);
    } finally {
      clearTimeout(timer);
    }
    return viaUpstream(deps.begun.find(adapter));
  }

  /** True when an earlier factory version (the registry's legacy list) bound this adapter; a factory that does not know the call counts as no. */
  async function madeByEarlierFactory(adapter: Hex): Promise<boolean> {
    for (const f of (await deps.legacyFactories?.()) ?? []) {
      if (f.toLowerCase() === deps.factory.toLowerCase()) continue;
      if (await view<boolean>(f, splFactoryAbi, "isAdapter", [adapter]).catch((e: unknown) => (e instanceof CallReverted ? false : Promise.reject(e)))) return true;
    }
    return false;
  }

  /**
 * The facts of an adapter of this factory or of an earlier one; null (not kept) for an address that is none. The symbol of an adapter an EARLIER factory made is read from its wrapper: factory v2 and v3 wrote "ro" + the origin's symbol
 * (cut to 8), factory v1 and every later one the origin's own (cut to 10), and the wrapper holds what was written, so no "ro" is ever guessed from "an earlier factory". An adapter of the configured factory has the origin's symbol cut to 10 bytes
 * (only the symbol prefix is dropped; the name stays "<origin name> (Rome)"). The key names the configured factory: what is kept depends on which factory is configured.
 */
  async function factsOf(adapter: Hex): Promise<Facts | null> {
    const missSeconds = deps.missSeconds ?? TOKEN_JSON_MISS_TTL_SECONDS;
    const missKey = `token-json-miss:${deps.romeChainId}:${deps.factory.toLowerCase()}:${adapter}`;
    return deps.cache.getOrLoad<Facts>(`token-json:v2:${deps.romeChainId}:${deps.factory.toLowerCase()}:${adapter}`, FACTS_TTL_SECONDS, async () => {
      // The factory marks an adapter when it is bound (`finish`), so a pending or a cancelled one is known by the Begun copy instead (it reads only this factory's events).
      let earlier = false;
      const begun = await deps.begun.find(adapter);
      // An address that was found to be no adapter is not read again for a minute (a null is never kept by the cache itself); an address the Begun copy knows is never a miss.
      if (!begun && missSeconds > 0 && (await deps.cache.getOrLoad(missKey, missSeconds, async () => null))) return null;
      if (!begun && !(await view<boolean>(deps.factory, splFactoryAbi, "isAdapter", [adapter]))) {
        if (!(await madeByEarlierFactory(adapter))) {
          if (missSeconds > 0) await deps.cache.getOrLoad(missKey, missSeconds, async () => true).catch(() => undefined);
          return null;
        }
        earlier = true;
      }
      const [name, symbol, mint, wrapper] = await Promise.all([view<string>(adapter, splAdapterAbi, "name"), view<string>(adapter, splAdapterAbi, "symbol"), view<Hex>(adapter, splAdapterAbi, "mintId"), earlier ? view<Hex>(adapter, splAdapterAbi, "wrapper") : Promise.resolve(zeroAddress)]);
      const held = earlier && wrapper !== zeroAddress ? await view<string>(wrapper, wrapperAbi, "symbol") : null;
      return { name, symbol: held ?? cut(symbol, 10), mint: programOf(mint) };
    });
  }
  return {
    allowJson: (ip: string): boolean => jsonLimit(clientKey(ip)),
    allowUpload: (ip: string): boolean => upload(clientKey(ip)),
    canUpload: deps.store !== undefined,

    /** The token JSON of an adapter, or null when the address is no adapter of the factory. A pending setup has one too: the metadata step comes before `finish`. */
    async json(adapterText: string): Promise<TokenJson | null> {
      const adapter = addressOf(adapterText);
      const facts = adapter && (await viaUpstream(factsOf(adapter)));
      if (!adapter || !facts) return null;
      // The token's origin: the one stored with the logo, else the Begun copy's, else the token list's. A removal or a curation by origin must not depend on one copy of the events.
      const stored = deps.store ? await deps.store.originOf(adapter).catch(() => null) : null;
      const origin = stored ?? (await deps.begun.find(adapter).then((e) => e && { network: e.network, token: e.token })) ?? (await deps.presentation.originOf(adapter).catch(() => undefined));
      const verified = await deps.presentation.verifiedOf({ mint: facts.mint, ...(origin && { originNetwork: origin.network, originToken: origin.token }) });
      const mine = stored && !verified?.logo && !(await deps.presentation.removed({ adapter, network: stored.network, token: stored.token }));
      const path = verified?.logo ?? (mine ? requesterLogoPath(adapter) : undefined);
      const image = deps.publicUrl && path ? `${deps.publicUrl}${path}` : undefined;
      // The image's content type, as the logo route sends it; a type that cannot be read leaves `files` out.
      const typeOf = async (): Promise<string | undefined> => (verified?.logo ? deps.logoType?.(verified.logo.slice("/v1/logos/".length)) : deps.store?.typeOf(adapter));
      const type = image ? await typeOf().catch(() => undefined) : undefined;
      const from = origin && (await deps.chainName?.(origin.network).catch(() => undefined));
      return {
        name: `${cut(facts.name, 25)} (Rome)`, symbol: facts.symbol,
        description: `${facts.name} on Solana, bridged by Solgate${from ? ` from ${from}` : ""}.`,
        ...(image && { image }),
        ...(deps.publicUrl && { external_url: deps.publicUrl }),
        ...(image && type && { properties: { files: [{ uri: image, type }] } }),
      };
    },

    /** The requester's logo of an adapter, unless Rome has removed it (by the adapter, or by the origin stored with the logo). Null when there is none. */
    async logo(adapterText: string): Promise<{ type: string; body: Buffer } | null> {
      const adapter = addressOf(adapterText);
      const origin = adapter && deps.store ? await deps.store.originOf(adapter) : null;
      if (!adapter || !deps.store || !origin || (await deps.presentation.removed({ adapter, network: origin.network, token: origin.token }))) return null;
      return deps.store.get(adapter);
    },

    /**
 * Takes a logo from the wallet that called `begin` for the adapter: the image (base64), a nonce, an expiry and a signature over them (api/logosig.ts), from an EVM wallet (the signature is
 * EIP-712, hex) or a Solana wallet (`solanaWallet`, the signature an ed25519 one in base64). The adapter must be the one its token is mapped to or has pending. One logo per adapter.
 */
    async upload(adapterText: string, body: unknown): Promise<{ logo: string }> {
      const store = deps.store;
      const adapter = addressOf(adapterText);
      if (!store) throw new ApiError(404, "not_found", "Logos cannot be uploaded here.");
      if (!adapter) throw new ApiError(400, "bad_adapter", "adapter must be the token's address on Rome.");
      const r = (typeof body === "object" && body !== null && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
      const wallet = r["solanaWallet"];
      const text = (v: unknown, pattern: RegExp, what: string): string => {
        if (typeof v !== "string" || !pattern.test(v)) throw new ApiError(400, "bad_request", `${what} is missing or malformed.`);
        return v;
      };
      const b64 = text(r["image"], /^[A-Za-z0-9+/]+={0,2}$/, "image");
      const nonce = text(r["nonce"], /^0x[0-9a-fA-F]{64}$/, "nonce").toLowerCase() as Hex;
      const signature = text(r["signature"], wallet === undefined ? /^0x[0-9a-fA-F]{130}$/ : /^[A-Za-z0-9+/]{86}==$/, "signature");
      if (wallet !== undefined && typeof wallet !== "string") throw new ApiError(400, "bad_request", "solanaWallet is malformed.");
      const expiry = r["expiry"];
      if (typeof expiry !== "number" || !Number.isSafeInteger(expiry)) throw new ApiError(400, "bad_request", "expiry is missing or malformed.");
      // The type is read from the bytes, never from what the request says.
      if (b64.length > Math.ceil(maxBytes / 3) * 4) throw new ApiError(400, "logo_too_large", tooLarge);
      const bytes = Buffer.from(b64, "base64");
      if (bytes.length > maxBytes) throw new ApiError(400, "logo_too_large", tooLarge);
      const type = sniffImage(bytes);
      if (!type || !IMAGE_TYPES.has(type)) throw new ApiError(400, "bad_image", "The image must be a PNG, JPEG, WebP or GIF.");
      const tooBig = imageRefusal(bytes, type);
      if (tooBig) throw new ApiError(400, "bad_image", tooBig);
      const nowSeconds = Math.floor(now() / 1000);
      if (expiry <= nowSeconds) throw new ApiError(400, "expired", "The signature has expired. Sign again.");
      if (expiry > nowSeconds + MAX_EXPIRY_AHEAD_SECONDS) throw new ApiError(400, "bad_expiry", "The signature may expire ten minutes ahead at most.");

      const claim: LogoClaim = { chainId: deps.romeChainId, factory: deps.factory, adapter, imageHash: keccak256(bytes), nonce, expiry };
      const signer = typeof wallet === "string" ? solanaSigner(claim, wallet, signature) : await evmSigner(claim, signature);
      if (!signer) throw new ApiError(401, "bad_signature", "The signature is not a good one for this image and token.");
      // The request is well formed, so a setup begun since the last refresh (every 150 s) is read now, once, for at most `begunWaitMs`: the requester need not wait for the timer. A read that fails or runs long leaves it unknown, as before (the run goes on in the background).
      const begun = (await viaUpstream(deps.begun.find(adapter))) ?? (await readNow(adapter));
      if (!begun) throw new ApiError(404, "unknown_setup", "No setup of that token is known yet. Try again in a few minutes.");
      // The wallet that called `begin`: an EVM wallet is its address, a Solana wallet its Rome address (both are the signer here).
      if (signer !== begun.caller) throw new ApiError(403, "not_the_requester", "Only the wallet that began this setup can give it a logo.");
      const key = tokenKeyOf(begun.network, begun.token);
      const [mapped, pending] = await viaUpstream(Promise.all([view<Hex>(deps.factory, splFactoryAbi, "adapterOf", [key]), view<Hex>(deps.factory, splFactoryAbi, "pending", [key])]));
      if (![mapped, pending].some((a) => a.toLowerCase() === adapter)) throw new ApiError(409, "not_current", "That setup is no longer the token's: it was cancelled or replaced.");
      if (await deps.presentation.removed({ adapter, network: begun.network, token: begun.token })) throw new ApiError(403, "logo_removed", "Rome has removed this token's logo.");
      const done = await viaUpstream(store.put({ adapter, signer, nonce, expiresAt: new Date(expiry * 1000), origin: { network: begun.network, token: begun.token }, logo: { type, body: bytes } }));
      if (done === "nonce_used") throw new ApiError(409, "nonce_used", "That signature was used already. Sign again with a new nonce.");
      if (done === "exists") throw new ApiError(409, "logo_exists", "This token has a logo already. Rome replaces one through curation.");
      return { logo: requesterLogoPath(adapter) };
    },
  };
}

export type Requester = ReturnType<typeof createRequester>;
