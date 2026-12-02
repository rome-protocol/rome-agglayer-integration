import type { Hex } from "viem";
import type { Cache } from "./cache.js";

/** The origins a requester's page waits for Solgate to verify, kept in Redis for the worker's attester: one list per Rome chain. */
export const attestAsksKey = (romeNetworkId: number): string => `origin-attest-asks:${romeNetworkId}`;
/** An ask older than this is dropped; the page asks again while it waits, so a live ask never lapses. */
export const ASK_LIFE_MS = 60 * 60_000;
/** The most asks kept at once. */
export const ASKS_MAX = 100;

/** One ask: the origin chain's network id, the token's address there, and when it was made. */
export interface OriginAsk { network: number; asset: Hex; at: number }

export interface AttestAsks {
  /** The API's: this origin waits for its values to be verified. A repeat refreshes the ask. A write that fails is no failure of the answer. */
  ask(network: number, token: string): Promise<void>;
  /** The worker's: the asks still alive, oldest first. A read that fails says none. */
  list(): Promise<OriginAsk[]>;
  /** The worker's: this origin is verified, declined or set up; it is no longer waited for. */
  done(network: number, token: string): Promise<void>;
}

/** The asks over the shared cache. Two writers can overwrite each other's change; that costs at most one ask, which the waiting page makes again on its next read. */
export function attestAsksOver(cache: Pick<Cache, "peek" | "refresh">, romeNetworkId: number, now: () => number = Date.now): AttestAsks {
  const key = attestAsksKey(romeNetworkId);
  const live = async (): Promise<OriginAsk[]> => {
    const kept = (await cache.peek<OriginAsk[]>(key).catch(() => null))?.value;
    return Array.isArray(kept) ? kept.filter((a) => now() - a.at < ASK_LIFE_MS) : [];
  };
  const other = (network: number, token: string) => (a: OriginAsk): boolean => !(a.network === network && a.asset === token.toLowerCase());
  const keep = (asks: OriginAsk[]): Promise<void> => cache.refresh(key, async () => asks).then(() => undefined, () => undefined);
  return {
    ask: async (network, token) => keep([...(await live()).filter(other(network, token)), { network, asset: token.toLowerCase() as Hex, at: now() }].slice(-ASKS_MAX)),
    list: live,
    done: async (network, token) => keep((await live()).filter(other(network, token))),
  };
}
