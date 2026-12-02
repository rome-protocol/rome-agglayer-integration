"use client";

import { useEffect, useState } from "react";
import { loadMessages, type MessageView } from "./api";
import { merged } from "./model";

/**
 * The messages the connected wallets sent that are ready to claim (GET /v1/messages?sender=&status=claimable), one page of 20 for each wallet: the Sent tab's Ready to claim group and the rows the Claim tab adds to its own list (messagesScreens).
 * `more`: a wallet's read goes on past its page, so the number says "20+". `idle`: off, or no wallet.
 */
export type ClaimableMessages = { kind: "idle" } | { kind: "loading" } | { kind: "failed" } | { kind: "ready"; items: MessageView[]; more: boolean };

/**
 * Read for `addresses` while `on`; read again when `reload` changes (a claim landed, a tab opened: the app puts the tab in it, as the lists do). A failed read keeps the rows that were on screen for the same wallets, as the Claim list does.
 */
export function useClaimableMessages(addresses: readonly string[], reload: number | string, on: boolean): ClaimableMessages {
  const key = on ? addresses.join(",") : "";
  const [held, setHeld] = useState<{ key: string; state: ClaimableMessages }>({ key: "", state: { kind: "idle" } });
  useEffect(() => {
    if (key === "") return undefined;
    let live = true;
    setHeld((h) => (h.key === key ? h : { key, state: { kind: "loading" } }));
    Promise.all(addresses.map((a) => loadMessages("sender", a, null, fetch, "claimable"))).then(
      (pages) => { if (live) setHeld({ key, state: { kind: "ready", items: merged(pages.map((p) => p.items)), more: pages.some((p) => p.next !== null) } }); },
      () => { if (live) setHeld((h) => (h.key === key && h.state.kind === "ready" ? h : { key, state: { kind: "failed" } })); },
    );
    return () => { live = false; };
  }, [key, reload]);
  if (key === "") return { kind: "idle" };
  return held.key === key ? held.state : { kind: "loading" };
}
