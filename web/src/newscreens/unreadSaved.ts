import type { RomeListState } from "../addtoken/romeTokens";
import type { RomeListToken } from "../addtoken/romeModel";
import { keyOf, keyOfSaved, type Saved } from "./favorites";

/** A token of the list, or one shown from what was saved (its page is not read yet): it has no home chain to name. */
export type ListRow = RomeListToken & { fromSaved?: true };
/** The saved tokens of this Rome chain that the pages read so far do not hold, while pages remain; with every page read, a token that is not on the list is no longer offered and is left out. */
export function unreadSaved(list: Extract<RomeListState, { kind: "ready" }>, saved: readonly Saved[], networkId: number): ListRow[] {
  if (!list.next) return [];
  const have = new Set(list.tokens.map((t) => keyOf(networkId, t.address)));
  const out = new Map<string, ListRow>();
  for (const s of saved) {
    const k = keyOfSaved(s);
    if (s.where !== networkId || !s.symbol || have.has(k) || out.has(k)) continue;
    out.set(k, { romeNetworkId: networkId, originNetwork: -1, originToken: "", address: s.address, name: s.name ?? s.symbol, symbol: s.symbol, decimals: 0, state: "eligible", fromSaved: true });
  }
  return [...out.values()];
}

