import { useEffect, useState } from "react";
import { loadMintFacts } from "../addtoken/api";
import { loadRomeSetupSteps } from "../setup/api";
import { paced } from "./romePacing";

const NONE: ReadonlySet<string> = new Set();

/**
 * Asks `ask` about each id (three at a time, every id, and no more once the ids have changed) and gives the ids it said yes to. Asked again when the ids or the `scope` (the Rome chain) change: while an
 * id is asked again, and when asking it again fails, it keeps its last answer, so a token on show never drops out for a refused or failed ask. An id never answered is not in the set; a new scope starts with none.
 */
function useAsked(scope: string, ids: readonly string[], ask: (id: string) => Promise<boolean>): ReadonlySet<string> {
  const key = `${scope}|${ids.join(",")}`;
  const [got, setGot] = useState<{ scope: string; yes: ReadonlySet<string> }>({ scope, yes: NONE });
  useEffect(() => {
    if (ids.length === 0) return;
    let live = true;
    const queue = [...ids];
    const work = async () => {
      for (let id = queue.shift(); id !== undefined && live; id = queue.shift()) {
        const good = await ask(id).catch(() => null);
        if (!live || good === null) continue;
        setGot((g) => {
          const yes = new Set(g.scope === scope ? g.yes : NONE);
          if (good) yes.add(id); else yes.delete(id);
          return { scope, yes };
        });
      }
    };
    void Promise.all([work(), work(), work()]);
    return () => { live = false; };
  }, [key]);
  return got.scope === scope ? got.yes : NONE;
}

/** Which of the saved Solana mints Solgate does not list are still a token it can take (the API does not refuse them now). */
export const useTakenMints = (mints: readonly string[]): ReadonlySet<string> => useAsked("solana", mints, async (m) => (await loadMintFacts(m)).status !== "refused");

/** Which of the saved tokens on a Rome chain (addresses in lower case) are still waiting to be made bridgeable, as the API's steps say. The asks are paced under the API's limit, and one the API refuses for too many requests is asked again after its wait. */
export const useOfferedOnRome = (network: number | null, addresses: readonly string[], wallet: "evm" | "solana"): ReadonlySet<string> =>
  useAsked(String(network), network === null ? [] : addresses, async (a) => { const r = await paced(() => loadRomeSetupSteps({ network: network!, token: a, wallet })); return r.open && (r.state === "eligible" || r.state === "pending"); });
