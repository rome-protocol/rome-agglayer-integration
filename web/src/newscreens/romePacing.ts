/** How the page asks the API about many saved Rome tokens: at most `max` asks in any `windowMs` (the API allows 60 a minute, and the page keeps some for its own reads), and a refused ask (the API's "too many requests") is asked again after the API's wait, or `waitMs` when it names none. */
export const romePacing = { max: 50, windowMs: 60_000, waitMs: 60_000 };

/** When the asks already made or booked started; every ask books its place here, so three workers share one budget. */
let booked: number[] = [];

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Waits for a place within the pacing, then books it. */
async function takePlace(): Promise<void> {
  const now = Date.now();
  const { max, windowMs } = romePacing;
  booked = booked.filter((t) => t > now - windowMs);
  const at = Math.max(now, booked.length >= max ? booked[booked.length - max]! + windowMs : now, booked[booked.length - 1] ?? 0);
  booked.push(at);
  if (at > now) await sleep(at - now);
}

/** True for the API's "too many requests"; `waitMs` is its own wait when it said one. */
export const isTooMany = (e: unknown): e is { tooMany: true; waitMs?: number } => typeof e === "object" && e !== null && (e as { tooMany?: unknown }).tooMany === true;

/** Runs `ask` within the pacing, and again after the wait each time the API says too many requests (up to `tries` times; then the last refusal is thrown, as an ask that did not answer, never as "no"). */
export async function paced<T>(ask: () => Promise<T>, tries = 6): Promise<T> {
  for (let i = 1; ; i++) {
    await takePlace();
    try { return await ask(); } catch (e) {
      if (!isTooMany(e) || i >= tries) throw e;
      await sleep(e.waitMs ?? romePacing.waitMs);
    }
  }
}
