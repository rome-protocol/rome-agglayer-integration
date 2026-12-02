/** Twice inside the shortest HTTP cache life of registry data (the token list, 300 s), so a copy is never older than half of it. */
export const REFRESH_EVERY_MS = 150_000;

/** Runs `refresh` now and then every `everyMs`. A failure is reported and the next tick tries again. Returns a stop function. */
export function startRefresher(refresh: () => Promise<void>, everyMs: number, onError: (e: unknown) => void): () => void {
  const run = () => void refresh().catch(onError);
  run();
  const timer = setInterval(run, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
