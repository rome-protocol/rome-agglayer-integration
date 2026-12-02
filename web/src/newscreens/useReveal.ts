"use client";

import { useState } from "react";

/** How many rows a list draws at first, and how many more each "Show more" adds (a technical limit: paging hides no row, the search runs over the whole list). */
export const REVEAL_PAGE = 50;

/**
 * A list drawn a page at a time. `on` off: the whole list, as it was. A new `key` (a new search, a filter) starts again at the first page; `floor` keeps at least that many rows drawn
 * (the picker's own token must be in the window when it opens). `more` is the number of rows not drawn yet.
 */
export function useReveal<T>(items: readonly T[], on: boolean, key: string, floor = 0): { shown: readonly T[]; more: number; showMore: () => void } {
  const [state, setState] = useState({ key, pages: 1 });
  // A new key forgets the pages shown for the old one, so coming back to an earlier key starts at the first page too.
  if (state.key !== key && state.pages !== 1) setState({ key, pages: 1 });
  const pages = state.key === key ? state.pages : 1;
  if (!on) return { shown: items, more: 0, showMore: () => {} };
  const count = Math.min(items.length, Math.max(pages * REVEAL_PAGE, floor));
  return { shown: count >= items.length ? items : items.slice(0, count), more: items.length - count, showMore: () => setState({ key, pages: pages + 1 }) };
}
