import type { Redis } from "ioredis";

/** How long the last good copy of a value is kept, to serve when its upstream is down. */
export const LAST_GOOD_TTL_SECONDS = 24 * 60 * 60;
/** After a failed load, the last good copy is served for this long before the upstream is tried again. */
export const RETRY_AFTER_FAILURE_SECONDS = 5;

export interface Cache {
  /** The cached value, or the loaded one (cached for ttlSeconds). A null from `load` is never cached. */
  getOrLoad<T>(key: string, ttlSeconds: number, load: () => Promise<T | null>): Promise<T | null>;
  /**
 * Like getOrLoad for an upstream that can fail: the value is cached for ttlSeconds and a copy is kept for a day.
 * When the load fails, that last good copy is returned with stale: true; with no copy, the failure is thrown.
 * Concurrent misses for one key share one load.
 */
  getOrLoadStale<T>(key: string, ttlSeconds: number, load: () => Promise<T>, lastGoodSeconds?: number): Promise<{ value: T; stale: boolean }>;
  /**
 * For data a background job keeps fresh (see `refresh`): the stored copy, with no upstream call. Only when there is
 * no copy at all (a cold start) does it wait on `load`, shared between callers.
 */
  copy<T>(key: string, load: () => Promise<T>): Promise<{ value: T; stale: boolean }>;
  /** The stored copy of a value a background job keeps, or null when there is none. Never loads, never waits on a refresh in flight. */
  peek<T>(key: string): Promise<{ value: T; stale: boolean } | null>;
  /** Loads and stores the copy `copy` reads. When the load fails the old copy is kept, marked stale, and the failure is thrown for the caller to report. */
  refresh<T>(key: string, load: () => Promise<T>): Promise<T>;
  del(key: string): Promise<void>;
}

/**
 * Redis as a read-through cache. A Redis failure is never a request failure: reads fall through to
 * the loader and a failed delete is bounded by the key's TTL.
 */
export function createCache(redis: Pick<Redis, "get" | "set" | "del">, prefix = "agglayer:", onError: (e: unknown) => void = () => undefined): Cache {
  const inflight = new Map<string, Promise<{ value: unknown; stale: boolean }>>();
  const refreshing = new Map<string, Promise<unknown>>();
  const read = async (key: string): Promise<{ value: never; stale: boolean } | null> => {
    try {
      const hit = await redis.get(prefix + key);
      return hit === null ? null : JSON.parse(hit);
    } catch (e) {
      onError(e);
      return null;
    }
  };
  const write = (key: string, entry: { value: unknown; stale: boolean }, ttl: number) =>
    redis.set(prefix + key, JSON.stringify(entry), "EX", ttl).catch(onError);

  const refresh = <T>(key: string, load: () => Promise<T>): Promise<T> => {
    const running = refreshing.get(key);
    if (running) return running as Promise<T>;
    const job = (async () => {
      try {
        const value = await load();
        await write(key, { value, stale: false }, LAST_GOOD_TTL_SECONDS);
        return value;
      } catch (e) {
        const old = await read(key);
        if (old) await write(key, { value: old.value, stale: true }, LAST_GOOD_TTL_SECONDS);
        throw e;
      }
    })().finally(() => refreshing.delete(key));
    refreshing.set(key, job);
    return job;
  };

  return {
    async getOrLoad(key, ttlSeconds, load) {
      try {
        const hit = await redis.get(prefix + key);
        if (hit !== null) return JSON.parse(hit);
      } catch (e) {
        onError(e);
      }
      const value = await load();
      if (value !== null) await redis.set(prefix + key, JSON.stringify(value), "EX", ttlSeconds).catch(onError);
      return value;
    },

    getOrLoadStale<T>(key: string, ttlSeconds: number, load: () => Promise<T>, lastGoodSeconds = LAST_GOOD_TTL_SECONDS) {
      // The read is part of the shared job, so concurrent callers cannot each miss and then each load.
      const running = inflight.get(key);
      if (running) return running as Promise<{ value: T; stale: boolean }>;
      const job = (async () => {
        const hit = await read(key);
        if (hit) return hit as { value: T; stale: boolean };
        try {
          const value = await load();
          await Promise.all([write(key, { value, stale: false }, ttlSeconds), write(`${key}:last`, { value, stale: false }, lastGoodSeconds)]);
          return { value, stale: false };
        } catch (e) {
          const last = await read(`${key}:last`);
          if (!last) throw e;
          onError(e);
          await write(key, { value: last.value, stale: true }, RETRY_AFTER_FAILURE_SECONDS);
          return { value: last.value, stale: true };
        }
      })().finally(() => inflight.delete(key));
      inflight.set(key, job);
      return job;
    },

    async copy<T>(key: string, load: () => Promise<T>) {
      const hit = (await read(key)) as { value: T; stale: boolean } | null;
      return hit ?? { value: await refresh(key, load), stale: false };
    },

    refresh,

    async peek<T>(key: string) {
      return (await read(key)) as { value: T; stale: boolean } | null;
    },

    async del(key) {
      await redis.del(prefix + key).catch(onError);
    },
  };
}
