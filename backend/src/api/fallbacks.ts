import type { Pool } from "pg";
import { ApiError, viaUpstream } from "./errors.js";
import { clientKey, createRateLimiter } from "./ratelimit.js";

// Receive is one approval in the wallet, and the web page falls back to two when the real message does not fit one transaction ("two-approvals"), or when the one-signature
// preparation fails and each call is signed on its own ("two-signature"). The API cannot see either, so the page tells it (Receive). What is kept is a count
// per day and kind: no wallet, no address, no transfer, and not the client the report came from (its address is used for the rate limit, in memory, and the route writes no request log line).

export const FALLBACK_KINDS = ["two-approvals", "two-signature"] as const;
export type FallbackKind = (typeof FALLBACK_KINDS)[number];

/** A person's wallet reports a handful of times a day at most. */
export const FALLBACK_LIMIT = { max: 30, windowMs: 60_000 };

export interface FallbackStore {
  /** Adds one to the count of this UTC day (YYYY-MM-DD) and kind. */
  add(day: string, kind: FallbackKind): Promise<void>;
}

export function createFallbackStore(pool: Pool): FallbackStore {
  return {
    async add(day, kind) {
      await pool.query(
        "INSERT INTO receive_fallbacks (day, kind, count) VALUES ($1, $2, 1) ON CONFLICT (day, kind) DO UPDATE SET count = receive_fallbacks.count + 1",
        [day, kind]);
    },
  };
}

export interface FallbackDeps {
  store: FallbackStore;
  /** The clock (ms) the day is read from. */
  now?: () => number;
  rateLimit?: { max: number; windowMs: number; now?: () => number };
}

export function createFallbackService(deps: FallbackDeps) {
  const now = deps.now ?? Date.now;
  const limit = createRateLimiter(deps.rateLimit ?? FALLBACK_LIMIT);
  return {
    /** Whether this client may report again now. */
    allow: (ip: string): boolean => limit(clientKey(ip)),
    /** Counts one fallback of this kind under today's UTC day. Everything else in the body is ignored. */
    async record(body: unknown): Promise<void> {
      const kind = body && typeof body === "object" ? (body as { kind?: unknown }).kind : undefined;
      if (!FALLBACK_KINDS.some((k) => k === kind)) throw new ApiError(400, "bad_request", `kind must be one of ${FALLBACK_KINDS.join(", ")}.`);
      await viaUpstream(deps.store.add(new Date(now()).toISOString().slice(0, 10), kind as FallbackKind));
    },
  };
}

export type FallbackService = ReturnType<typeof createFallbackService>;
