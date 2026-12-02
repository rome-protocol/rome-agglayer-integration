// Waits that end. A read from the network that never answers must not hold the page on a label for ever, so each one is given a bound here and
// ends with an error the caller can name.

/** A read from the Rome proxy (gas, fees, accounts, nonce, a receipt). */
export const PROXY_READ_MS = 15_000;

/** A read from Solana through our endpoint (blockhash, a send, a status). */
export const SOLANA_READ_MS = 20_000;

/** What `within` rejects with when the bound passes. */
export class TimedOut extends Error {
  constructor(message: string, readonly ms?: number) { super(message); }
}

/** `work` as it is, or a TimedOut once `ms` have passed. The work is not stopped (a promise cannot be), only no longer waited for. */
export function within<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimedOut(`timed out: no answer in ${ms} ms`, ms)), ms);
    work.then((v) => { clearTimeout(timer); resolve(v); }, (e: unknown) => { clearTimeout(timer); reject(e); });
  });
}

/** A fetch that gives up after `ms`, the body included: a read from the proxy never waits longer than that. */
export function boundedFetch(f: typeof fetch, ms = PROXY_READ_MS): typeof fetch {
  return async (input, init) => {
    const stop = new AbortController();
    try {
      return await within((async () => {
        const res = await f(input, { ...init, signal: stop.signal });
        const text = await res.text();
        return new Response([101, 204, 205, 304].includes(res.status) ? null : text, { status: res.status, statusText: res.statusText });
      })(), ms);
    } catch (e) {
      stop.abort();
      throw e;
    }
  };
}
