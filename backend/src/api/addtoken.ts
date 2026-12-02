import type { BookService } from "./book.js";
import type { Cache } from "../db/cache.js";
import type { MintFactsService } from "../routes/mint.js";
import type { Hex } from "viem";
import type { AddedTokenStore } from "./added.js";
import { createRateLimiter, clientKey } from "./ratelimit.js";
import { ApiError, viaUpstream } from "./errors.js";
import { isSolanaAddress, USDC_MINTS } from "./solana.js";
import { clean } from "../routes/mint.js";
import type { TokenEntry, TokenService } from "./tokens.js";

/** Like the balances read: a page reads the facts a few times per token it shows. */
export const ADD_TOKEN_LIMIT = { max: 120, windowMs: 60_000 };
/** What a wrapper says about itself is stored as it is, cut to a size a list can show. */
const MAX_NAME = 64;
const MAX_SYMBOL = 32;
/** The refusals the page has its own line for; any other refusal after the wrapper exists is the "no longer supported" line. */
const REFUSAL_LINES: ReadonlySet<string> = new Set(["moves_by_issuer", "wormhole_origin", "token_2022_not_carried", "armed_hook"]);

export interface AddTokenDeps {
  mints: MintFactsService;
  /** The factory's wrapper for a mint, live; and what a wrapper says about itself. */
  wrapperOf(mint: string): Promise<Hex | null>;
  wrapperInfo(wrapper: Hex): Promise<{ mint: string; name: string; symbol: string; decimals: number } | null>;
  tokens: TokenService;
  /** Absent without the data layer: the facts still answer, and there is nothing to record into. */
  store?: AddedTokenStore;
  cache: Cache;
  /** Reads the mint's own logo (a logo is part of a token's identity, so whatever the token details switch says) once the mint is added or listed. Never throws, and never runs for the free facts read. It waits for a place in the queue of outside logo reads, so behind a busy queue an add answers after (queueMax / atOnce + 1) x 8 s at most (about 72 s by default); the web call has no timeout, so the add still completes. */
  ingestLogo?: (mint: string) => Promise<unknown>;
  /** Adds the logo, and with token details on the verified mark and the other details, to the token an answer carries. */
  present?: (token: TokenEntry) => Promise<TokenEntry>;
  /** Token details on: refuses a name or symbol that copies a listed token's. */
  assertNameFree?: (given: { name: string; symbol: string }) => Promise<void>;
  rateLimit?: { max: number; windowMs: number; now?: () => number };
  /** Book mode: with the list closed a token the registry does not verify is not recorded (403 listing_closed), and a token is recorded only when the book records its wrapper (409 not_recorded). */
  book?: Pick<BookService, "openListing" | "verifiedMint" | "recorded">;
}

/** The mint facts read (GET /v1/tokens/mint) and the record of an add (POST /v1/tokens/added). */
export function createAddTokenService(deps: AddTokenDeps) {
  const limit = createRateLimiter(deps.rateLimit ?? ADD_TOKEN_LIMIT);
  const { store } = deps;
  return {
    allow: (ip: string): boolean => limit(clientKey(ip)),
    facts: async (mint: string) => {
      const facts = await deps.mints.get(mint);
      return deps.present && facts.token ? { ...facts, token: await deps.present(facts.token) } : facts;
    },

    /**
 * Records a token someone added, after the factory shows a wrapper for the mint and that wrapper says it wraps it. Nothing else reaches the list.
 * Idempotent: a mint already on the list (Rome's or a person's) is answered, not stored twice.
 */
    record: store && (async (body: unknown): Promise<{ created: boolean; token: TokenEntry }> => {
      const mint = typeof body === "object" && body !== null ? (body as { mint?: unknown }).mint : undefined;
      if (typeof mint !== "string" || !isSolanaAddress(mint)) throw new ApiError(400, "invalid_mint", "That is not a Solana mint address.");
      if (USDC_MINTS.has(mint)) throw new ApiError(400, "usdc_not_supported", "USDC is carried by Circle's own bridge.");
      const known = (await deps.tokens.list()).tokens.find((t) => t.mint === mint);
      if (known) {
        // A token set up in the factory names Solgate's own JSON, whose image Rome can replace or remove: it is not copied here.
        if (!known.logo && !known.adapter) await deps.ingestLogo?.(mint);
        return { created: false, token: deps.present ? await deps.present(known) : known };
      }
      if (deps.book && !deps.book.openListing && !(await viaUpstream(deps.book.verifiedMint(mint)))) throw new ApiError(403, "listing_closed", "Adding is not open to this token yet.");
      const wrapper = await viaUpstream(deps.wrapperOf(mint));
      if (!wrapper) throw new ApiError(409, "no_wrapper", "That token has not been added yet.");
      // Book mode: the book carries the token, or it is not listed: the list is the book's.
      if (deps.book && !(await viaUpstream(deps.book.recorded(mint, wrapper)))) throw new ApiError(409, "not_recorded", "That token is not recorded in the book yet.");
      const info = await viaUpstream(deps.wrapperInfo(wrapper));
      if (!info || info.mint !== mint) throw new ApiError(409, "no_wrapper", "That token has not been added yet.");
      // A Metaplex name and symbol come through the wrapper padded with NUL, which the database refuses: store them as a person reads them.
      const symbol = clean(info.symbol).slice(0, MAX_SYMBOL);
      const name = clean(info.name).slice(0, MAX_NAME);
      // The factory makes a wrapper for any mint; a token that cannot be sent never reaches the list.
      const facts = await deps.mints.get(mint);
      if (facts.status === "refused") throw new ApiError(409, "token_not_supported", "This token cannot be sent from the page.", { reason: REFUSAL_LINES.has(facts.reason ?? "") ? facts.reason : "recorded", ...(symbol ? { sym: symbol } : {}) });
      // A mint with no metadata of its own was named by whoever made its wrapper, maybe straight through the factory rather than the page's steps: the same check.
      if (deps.assertNameFree && (!facts.name || !facts.symbol)) await deps.assertNameFree({ name, symbol });
      const token: TokenEntry = { address: wrapper, mint, symbol, name, decimals: info.decimals, addedBy: "user" };
      const created = await viaUpstream(store.add({ mint, wrapper, name: token.name, symbol: token.symbol, decimals: token.decimals }));
      // The list and the mint's facts change with the add: the next read starts from the database.
      await Promise.all([deps.tokens.forgetAdded(), deps.mints.invalidate(mint)]);
      await deps.ingestLogo?.(mint);
      return { created, token: deps.present ? await deps.present(token) : token };
    }),
  };
}

export type AddTokenService = ReturnType<typeof createAddTokenService>;
