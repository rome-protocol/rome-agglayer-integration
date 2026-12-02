import { useMemo, useSyncExternalStore } from "react";
import { addRecent, clearRecents, keyOfSaved, readFavorites, readRecents, subscribe, toggleFavorite, type RecentKind, type Saved, type Where } from "./favorites";

const NONE: Saved[] = [];

/** The favorites of this browser: the list, a set of their keys, and the tap that adds or removes a token. The server render and a browser with no storage see none. */
export function useFavorites(): { list: Saved[]; keys: ReadonlySet<string>; toggle: (t: Saved) => void } {
  const list = useSyncExternalStore(subscribe, readFavorites, () => NONE);
  const keys = useMemo(() => new Set(list.map(keyOfSaved)), [list]);
  return { list, keys, toggle: toggleFavorite };
}

/** One list's recents: the tokens, newest first, a way to add one and a way to clear them (all, or one Rome chain's). */
export function useRecents(kind: RecentKind): { list: Saved[]; add: (t: Saved) => void; clear: (where?: Where) => void } {
  const list = useSyncExternalStore(subscribe, () => readRecents(kind), () => NONE);
  return { list, add: (t) => addRecent(kind, t), clear: (where) => clearRecents(kind, where) };
}
