// The Claim rows, the Activity rows and the arriving view ask the API where a token's copy is on a Rome chain (GET /v1/rome/copy, by where the token was born). Rows of one token share one read, and a list of rows
// asks once for each token, not once for each row. A read that failed is not kept.
import { findRomeCopy, loadRomeCopies, type RomeCopy } from "./romeTokens";
import { copyKey } from "./useRomeCopy";

/** How long an answer is kept: long enough for a page of rows, short enough that a setup done in the meantime shows. */
const KEEP_MS = 30_000;
const held = new Map<string, { at: number; copy: Promise<RomeCopy | null> }>();

export const resetCopyCache = (): void => held.clear();

/** The copy the token born at `origin` has on the first of `networkIds` that has one still to be made bridgeable to Solana. `fresh`: ask again whatever is kept (a claim just sent: the copy may not exist yet). */
export function findRomeCopyShared(origin: { network: number; token: string }, networkIds: readonly number[], o: { read?: typeof loadRomeCopies; fresh?: boolean; now?: () => number } = {}): Promise<RomeCopy | null> {
  const now = (o.now ?? Date.now)();
  const key = copyKey(origin, networkIds);
  const kept = held.get(key);
  if (!o.fresh && kept && now - kept.at < KEEP_MS) return kept.copy;
  let failed = false;
  const read: typeof loadRomeCopies = async (q) => { try { return await (o.read ?? loadRomeCopies)(q); } catch (e) { failed = true; throw e; } };
  const copy = findRomeCopy(origin, networkIds, read).then((c) => { if (failed && held.get(key)?.copy === copy) held.delete(key); return c; });
  held.set(key, { at: now, copy });
  return copy;
}
