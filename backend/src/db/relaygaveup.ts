import type { Cache } from "./cache.js";

/** The setups the Solana setup relay gave up on, kept in Redis so a restart does not forget them and the API can stop saying Solgate will finish them. One key per Rome chain and adapter (a new begin makes a new adapter). */
export const relayGaveUpKey = (romeNetworkId: number, adapter: string): string => `setup-relay-gave-up:${romeNetworkId}:${adapter.toLowerCase()}`;

export interface RelayGaveUp {
  has(adapter: string): Promise<boolean>;
  mark(adapter: string): Promise<void>;
}

/** The marks, over the shared cache. A read that fails says no mark. A write that fails is not thrown with the real cache: `refresh` sends it to the cache's `onError` (the worker's "redis error" log), and the hourly re-mark tries again. */
export function relayGaveUpMarks(cache: Pick<Cache, "peek" | "refresh">, romeNetworkId: number): RelayGaveUp {
  return {
    has: async (adapter) => (await cache.peek<boolean>(relayGaveUpKey(romeNetworkId, adapter)))?.value === true,
    mark: async (adapter) => void (await cache.refresh(relayGaveUpKey(romeNetworkId, adapter), async () => true)),
  };
}
