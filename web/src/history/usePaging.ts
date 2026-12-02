"use client";

import { useRef, useState } from "react";
import type { TransferView } from "../app/api";
import { asked, filterKey, type ActivityFilter } from "../app/filterUrl";
import { loadMore, mergeNewest, type HistoryState } from "./list";
import type { Lists } from "./useHistory";

export type Which = "claim" | "activity" | "filtered";
export type MoreState = "idle" | "loading" | "failed";

/** What "Show more" has added to one list, and where the list goes on from there. */
interface Extra { items: TransferView[]; next: Record<string, string>; fkey?: string }

export interface Paged {
  claim: HistoryState;
  activity: HistoryState;
  /** The Activity list under the filter set (see Lists.filtered), paged like Activity, the filter sent with each Show more. */
  filtered: HistoryState;
  /** Whether the list goes on past the rows shown, the state of its last "Show more", and the button's action. */
  more: Record<Which, { has: boolean; state: MoreState; onMore: () => void }>;
}

/** The first page with what Show more added after it: all rows, newest first; the cursors are the last ones read. */
function layered(h: HistoryState, e: Extra | undefined): HistoryState {
  if (h.kind !== "ready" || !e) return h;
  const out: HistoryState = { kind: "ready", transfers: mergeNewest([h.transfers, e.items], Infinity), partial: h.partial };
  return Object.keys(e.next).length > 0 ? { ...out, next: e.next } : { ...out, ended: true };
}

/**
 * Show more on the Claim and Activity lists: the page after the last one, for each wallet whose list goes on (GET /v1/transfers?cursor=). The rows it adds stay on screen across the page's own re-reads of the first page
 * (the newest copy of a row wins); they are dropped when the wallets or the filter change or `reload` goes up (a send, claim or move), since the first page is then read afresh and an old row may have changed.
 */
export function usePaging(wallets: { evm: string | null; solana: string | null }, lists: Lists, reload = 0, filter?: ActivityFilter): Paged {
  const key = `${wallets.evm ?? ""}|${wallets.solana ?? ""}|${reload}`;
  const fkey = filterKey(filter);
  const [held, setHeld] = useState<{ key: string; claim?: Extra; activity?: Extra; filtered?: Extra }>({ key });
  const [states, setStates] = useState<{ key: string; fkey?: string } & Partial<Record<Which, MoreState>>>({ key });
  // A page load in flight belongs to the list key it was asked under: a reload or a wallet change makes it stale, so it neither blocks Show more on the fresh list nor writes into it.
  const busy = useRef<{ key: string } & Record<Which, boolean>>({ key, claim: false, activity: false, filtered: false });
  // The filtered list's load in flight belongs to its filter too: a changed filter makes it stale.
  const busyFiltered = useRef({ fkey, on: false });
  if (busyFiltered.current.fkey !== fkey) busyFiltered.current = { fkey, on: false };
  const live = useRef({ key, fkey });
  live.current = { key, fkey };
  if (busy.current.key !== key) busy.current = { key, claim: false, activity: false, filtered: false };
  const cur = held.key === key ? held : { key };
  const claim = layered(lists.claim, cur.claim);
  const activity = layered(lists.activity, cur.activity);
  // What Show more added to the filtered list belongs to the filter it was read under; Activity and Claim keep theirs across a change of filter.
  const filtered = layered(lists.filtered, cur.filtered?.fkey === fkey ? cur.filtered : undefined);
  const view: Record<Which, HistoryState> = { claim, activity, filtered };

  const onMore = (which: Which) => () => {
    const state = view[which];
    const flag = which === "filtered" ? busyFiltered.current : null;
    if (state.kind !== "ready" || !state.next || (flag ? flag.on : busy.current[which])) return;
    const mine = busy.current;
    if (flag) flag.on = true; else mine[which] = true;
    setStates((s) => ({ ...(s.key === key ? s : { key }), ...(which === "filtered" ? { fkey } : {}), [which]: "loading" }));
    void loadMore(state.next, undefined, which === "claim" ? "claimable" : undefined, which === "filtered" ? asked(filter) : undefined).then((page) => {
      if (flag) flag.on = false; else mine[which] = false;
      if (live.current.key !== key || (which === "filtered" && live.current.fkey !== fkey)) return;
      setHeld((h) => {
        const base = h.key === key ? h : { key };
        const before = which === "filtered" && base.filtered?.fkey !== fkey ? undefined : base[which];
        return { ...base, [which]: { items: [...(before?.items ?? []), ...page.items], next: page.next, ...(which === "filtered" ? { fkey } : {}) } };
      });
      setStates((s) => ({ ...(s.key === key ? s : { key }), ...(which === "filtered" ? { fkey } : {}), [which]: page.failed ? "failed" : "idle" }));
    });
  };

  const stateOf = (which: Which): MoreState => (states.key === key && (which !== "filtered" || states.fkey === fkey) ? states[which] ?? "idle" : "idle");
  const has = (h: HistoryState): boolean => h.kind === "ready" && h.next !== undefined;
  return {
    claim,
    activity,
    filtered,
    more: {
      claim: { has: has(claim), state: stateOf("claim"), onMore: onMore("claim") },
      activity: { has: has(activity), state: stateOf("activity"), onMore: onMore("activity") },
      filtered: { has: has(filtered), state: stateOf("filtered"), onMore: onMore("filtered") },
    },
  };
}
