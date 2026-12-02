"use client";

import { useEffect, useRef, useState } from "react";
import { asked, filterKey, type ActivityFilter } from "../app/filterUrl";
import { inFlight } from "./counts";
import { loadHistory, type HistoryState } from "./list";

/** The wait between reads while a transfer is in flight (the same wait as the page's follow of a signed claim). */
export const POLL_MS = 10_000;

/** `filtered`: the Activity list under the filter now set (the Activity filters switch on); "none" while no filter is set, since it is then not read. */
export interface Lists { claim: HistoryState; activity: HistoryState; filtered: HistoryState }
const NONE: Lists = { claim: { kind: "none" }, activity: { kind: "none" }, filtered: { kind: "none" } };

/**
 * The connected wallets' two lists, the claimable transfers and the newest ones, read as soon as a wallet comes (on any tab, for the numbers on the Claim and Activity tabs), when a wallet
 * goes, when `reload` goes up (a send, claim or move) and each time the tab changes; then every POLL_MS while something is in flight (not while the page is hidden, and not while every transfer waits for the person or is done). A failed read keeps
 * the list that was on screen. Each tab has its own list: one is never shown under the other. With an Activity `filter` set a third list is read beside them (the same triggers, the same wait while a row of its own is in flight);
 * it belongs to that filter, so a changed filter shows Loading until its own read is in, never the rows of the one before.
 */
export function useLists(wallets: { evm: string | null; solana: string | null }, reload = 0, tab: string | null = null, filter?: ActivityFilter): Lists {
  const { evm, solana } = wallets;
  const key = `${evm ?? ""}|${solana ?? ""}`;
  const fkey = filterKey(filter);
  const [held, setHeld] = useState<{ key: string; fkey: string; lists: Lists } | null>(null);
  const latest = useRef<{ key: string; fkey: string; lists: Lists } | null>(null);
  useEffect(() => {
    if (!evm && !solana) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const keep = (next: HistoryState, cur: HistoryState | undefined): HistoryState => (next.kind === "failed" && cur?.kind === "ready" ? cur : next);
    const read = async (): Promise<void> => {
      timer = undefined;
      const [claim, activity, filtered] = await Promise.all([
        loadHistory({ evm, solana }, undefined, "claimable"),
        loadHistory({ evm, solana }),
        fkey === "" ? Promise.resolve<HistoryState>({ kind: "none" }) : loadHistory({ evm, solana }, undefined, undefined, asked(filter)),
      ]);
      if (!live) return;
      const before = latest.current?.key === key ? latest.current : null;
      const now: Lists = { claim: keep(claim, before?.lists.claim), activity: keep(activity, before?.lists.activity), filtered: keep(filtered, before?.fkey === fkey ? before.lists.filtered : undefined) };
      latest.current = { key, fkey, lists: now };
      setHeld(latest.current);
      if (inFlight(now.activity) || inFlight(now.filtered)) timer = setTimeout(() => void again(), POLL_MS);
    };
    const again = async (): Promise<void> => {
      if (typeof document !== "undefined" && document.hidden) { timer = setTimeout(() => void again(), POLL_MS); return; }
      await read();
    };
    // What was read before for these wallets stays on screen while the new read runs.
    setHeld((cur) => (cur?.key === key ? cur : { key, fkey, lists: { claim: { kind: "loading" }, activity: { kind: "loading" }, filtered: { kind: "loading" } } }));
    void read();
    const shown = () => { if (!document.hidden && timer !== undefined) { clearTimeout(timer); void read(); } };
    document.addEventListener("visibilitychange", shown);
    return () => { live = false; clearTimeout(timer); document.removeEventListener("visibilitychange", shown); };
  }, [key, reload, tab, fkey]);
  if (!evm && !solana) return NONE;
  if (held?.key !== key) return { claim: { kind: "loading" }, activity: { kind: "loading" }, filtered: { kind: "loading" } };
  return held.fkey === fkey ? held.lists : { ...held.lists, filtered: fkey === "" ? { kind: "none" } : { kind: "loading" } };
}
