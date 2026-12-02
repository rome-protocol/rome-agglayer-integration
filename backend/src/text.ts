/** An error's text for a log or a "needs attention" reason: no URL (they can carry provider keys), short. The one copy the API and the worker both use. */
export const scrub = (e: unknown): string => (e instanceof Error ? e.message : String(e)).replace(/https?:\/\/\S+/g, "[url]").slice(0, 200);

/** What a token says of itself is shown on a page: no control characters, and no more than this many characters of a name or symbol. */
export const MAX_TEXT = 128;
export const cleanText = (s: string): string => s.replace(/\p{C}/gu, "").trim().slice(0, MAX_TEXT);
