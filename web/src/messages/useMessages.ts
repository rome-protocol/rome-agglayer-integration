"use client";

import { useEffect, useRef, useState } from "react";
import { loadMessages, type MessageEnd, type MessageView } from "./api";
import { merged } from "./model";

/** `idle`: nothing is asked for yet (no address). `more`: Show more reads the page after, when the list goes on; `paging` while it does. */
export type MessageList =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "failed"; retry: () => void }
  | { kind: "ready"; items: MessageView[]; more: (() => void) | null; paging: boolean; pageFailed: boolean };

interface Read { base: string; kind: "loading" | "failed" | "ready"; lists: Record<string, MessageView[]>; next: Record<string, string | null>; paging: boolean; pageFailed: boolean }

/**
 * The messages sent from (or to) each address, newest first, as one list. A change of `reload` reads the first pages again (a claim landed) and keeps what is drawn meanwhile.
 * Each address keeps its own cursor, so Show more goes on for the ones that have more.
 */
export function useMessageList(end: MessageEnd, addresses: readonly string[], reload = 0): MessageList {
  const base = `${end}:${addresses.join(",")}`;
  const [tries, setTries] = useState(0);
  const [read, setRead] = useState<Read>({ base: "", kind: "loading", lists: {}, next: {}, paging: false, pageFailed: false });
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    if (addresses.length === 0) return undefined;
    let live = true;
    setRead((r) => (r.base === base && r.kind === "ready" ? r : { base, kind: "loading", lists: {}, next: {}, paging: false, pageFailed: false }));
    Promise.all(addresses.map((a) => loadMessages(end, a))).then(
      (pages) => { if (live) setRead({ base, kind: "ready", lists: Object.fromEntries(addresses.map((a, i) => [a, pages[i]!.items])), next: Object.fromEntries(addresses.map((a, i) => [a, pages[i]!.next])), paging: false, pageFailed: false }); },
      () => { if (live) setRead((r) => ({ ...r, base, kind: "failed" })); },
    );
    return () => { live = false; };
  }, [base, reload, tries]);
  const more = (): void => {
    const asked = addresses.filter((a) => latest.current.next[a]);
    setRead((r) => ({ ...r, paging: true, pageFailed: false }));
    Promise.all(asked.map((a) => loadMessages(end, a, latest.current.next[a]!))).then(
      (pages) => setRead((r) => (r.base !== base ? r : { ...r, paging: false, lists: { ...r.lists, ...Object.fromEntries(asked.map((a, i) => [a, [...(r.lists[a] ?? []), ...pages[i]!.items]])) }, next: { ...r.next, ...Object.fromEntries(asked.map((a, i) => [a, pages[i]!.next])) } })),
      () => setRead((r) => ({ ...r, paging: false, pageFailed: true })),
    );
  };
  if (addresses.length === 0) return { kind: "idle" };
  if (read.base !== base || read.kind === "loading") return { kind: "loading" };
  if (read.kind === "failed") return { kind: "failed", retry: () => setTries((n) => n + 1) };
  return { kind: "ready", items: merged(addresses.map((a) => read.lists[a] ?? [])), more: addresses.some((a) => read.next[a]) ? more : null, paging: read.paging, pageFailed: read.pageFailed };
}
