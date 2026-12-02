import { useEffect, useState } from "react";
import { findRomeCopy, type RomeCopy } from "./romeTokens";

/** The key a lookup is for: where the token was born and the Rome chains asked. */
export const copyKey = (origin: { network: number; token: string }, networkIds: readonly number[]): string => `${origin.network}:${origin.token.toLowerCase()}:${networkIds.join(",")}`;

/**
 * The copy a token has on a Rome chain, read once when `on` goes true for this token (by where it was born); null while it is read, when there is none, and when nothing is asked. A copy found for another token
 * is never returned: it is kept with the key it was found for, and only a matching key shows it.
 */
export function useRomeCopy(on: boolean, origin: { network: number; token: string }, networkIds: readonly number[], find: typeof findRomeCopy = findRomeCopy): RomeCopy | null {
  const [found, setFound] = useState<{ key: string; copy: RomeCopy | null }>({ key: "", copy: null });
  const key = on ? copyKey(origin, networkIds) : "";
  useEffect(() => {
    if (!on) return;
    let live = true;
    void find(origin, networkIds, undefined, { stop: () => !live }).then((copy) => { if (live) setFound({ key, copy }); }, () => undefined);
    return () => { live = false; };
  }, [key]);
  return on && found.key === key ? found.copy : null;
}
