import { fetchCapped, isLogoUrl } from "./logos.js";

// Jupiter's verified token list, by mint: the second step of the logo order: the icon of the entry whose id is the mint and that Jupiter
// marks verified. Read by the API through the logo fetch (https only, a host name, three redirects at most, a size cap, the project's User-Agent), and the image it names is stored here and served from this origin, so
// the page never loads a third-party image. Null for a miss, a refusal or no answer: it never fails the caller.
export const JUPITER_SEARCH_URL = "https://lite-api.jup.ag/tokens/v2/search";
/** The search answer for one mint is a few hundred bytes; anything past this is not one. */
const JUPITER_MAX_BYTES = 256 * 1024;

export async function jupiterIcon(mint: string, doFetch: typeof fetch, signal?: AbortSignal): Promise<string | null> {
  try {
    const bytes = await fetchCapped(`${JUPITER_SEARCH_URL}?query=${encodeURIComponent(mint)}`, doFetch, { accept: "application/json", max: JUPITER_MAX_BYTES, ...(signal && { signal }) });
    const list: unknown = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;
    const hit = Array.isArray(list) ? (list as { id?: unknown; isVerified?: unknown; icon?: unknown }[]).find((t) => t?.id === mint && t.isVerified === true) : undefined;
    return typeof hit?.icon === "string" && isLogoUrl(hit.icon) ? hit.icon : null;
  } catch {
    return null;
  }
}
