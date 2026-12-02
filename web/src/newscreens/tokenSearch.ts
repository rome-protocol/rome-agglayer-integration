// The token picker's search: a typed word matches a token's symbol or name anywhere in it, any case; an address matches in full or by its first 4 or more
// characters, any case, never by a piece from its middle. Text of 32 or more characters with no spaces was meant as an address: the page reads it once the person pauses.
import type { TokenEntry } from "../app/api";

/** The shortest start of an address that finds a token. */
export const ADDRESS_PREFIX_MIN = 4;
/** How long the box rests before a pasted address is read (a typed one is read once, not per key). */
export const TYPING_PAUSE_MS = 300;

/** Whether the token is one the typed text finds: by symbol or name (a word anywhere in it), or by one of its addresses (in full, or the start of it from 4 characters). An empty box finds every token. */
export function tokenMatches(t: Pick<TokenEntry, "symbol" | "name" | "mint" | "address" | "originToken" | "originSymbol" | "originName">, text: string): boolean {
  const q = text.trim().toLowerCase();
  if (q === "") return true;
  // Either side's strings find it: DAI finds roDAI (a word anywhere in it), and the origin's own strings are searched too.
  if ([t.symbol, t.name, t.originSymbol, t.originName].some((x) => (x ?? "").toLowerCase().includes(q))) return true;
  return [t.mint, t.address, t.originToken].some((a) => {
    const lower = a?.toLowerCase();
    return !!lower && (lower === q || (q.length >= ADDRESS_PREFIX_MIN && lower.startsWith(q)));
  });
}
