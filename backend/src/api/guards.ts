// The claim guard (AGGLAYER_CLAIM_GUARDS): what the book says of an origin token's route. A live read kept for a few seconds, never part of a list.
import type { Cache } from "../db/cache.js";
import type { BookService } from "./book.js";
import { ApiError, viaUpstream } from "./errors.js";

/** A guard's answer is a snapshot like a quote: thirty seconds. */
export const GUARD_TTL_SECONDS = 30;

/** Why a token is stopped: the book's own words and the link it gave. */
export interface Stop {
  reason: string;
  url: string | null;
}

export function createGuards(deps: {
  romeNetworkId: number;
  cache: Cache;
  /** Book mode: the route of an origin token. Absent (v1 mode): no token is ever stopped. */
  book?: Pick<BookService, "routeOf">;
  /** Whether the bridge maps the origin to an SplAdapter (the book's route binds only there: an origin with no adapter claims into the bridge's default ERC-20). */
  mapsToAdapter(originNetwork: number, originToken: string): Promise<boolean>;
}) {
  /** The book's route of an origin token, or null when it is open, when no adapter is mapped for it, or when it is born on the Rome chain (a release of a Solana-born token is not a new mint). */
  async function originStop(originNetwork: number, originToken: string): Promise<Stop | null> {
    const book = deps.book;
    if (!book || originNetwork === deps.romeNetworkId) return null;
    const lower = originToken.toLowerCase();
    const got = await deps.cache.getOrLoad<{ stop: Stop | null }>(`guard:route:${originNetwork}:${lower}`, GUARD_TTL_SECONDS, async () => {
      const route = await book.routeOf(originNetwork, lower);
      if (!route || !(await deps.mapsToAdapter(originNetwork, lower))) return { stop: null };
      return { stop: { reason: route.reason, url: route.url } };
    });
    return got?.stop ?? null;
  }

  return {
    originStop,
    /** 409 for a token the book has stopped. */
    async assertOriginOpen(originNetwork: number, originToken: string): Promise<void> {
      const stop = await viaUpstream(originStop(originNetwork, originToken));
      if (stop) throw stoppedError(stop);
    },
  };
}

export type Guards = ReturnType<typeof createGuards>;

/** The stop as the claim route and the quote say it: a code, the book's reason and its link. */
export function stoppedError(stop: Stop): ApiError {
  return new ApiError(409, "token_stopped", `This token is stopped${stop.reason ? `: ${stop.reason}` : ""}`, { code: "token_stopped", reason: stop.reason, url: stop.url });
}
