"use client";

import { useEffect, useState } from "react";
import { loadTransfer, type TransferView } from "../app/api";
import { startPolling } from "./poll";

/** What the panel shows for the transfer it follows: the latest record, and why it could not get a newer one. */
export interface PanelState {
  id: string;
  transfer: TransferView | null;
  /** missing: the API has no such transfer. slow: the last read failed and another is on its way. */
  problem: "missing" | "slow" | null;
}

/**
 * Follows `id` while the page is open (see poll.ts): read while it is on the network, no more once it waits for the person. `seed` is the record the page already holds for it, shown until the first read.
 * `again` goes up when the person acted (a claim or move landed): the transfer is then read again.
 */
export function usePanel(id: string | null, seed: TransferView | null, again = 0): PanelState | null {
  const [state, setState] = useState<PanelState | null>(null);
  useEffect(() => {
    if (!id) { setState(null); return; }
    // The same transfer read again (`again`) keeps what is shown until the new answer is in.
    setState((cur) => (cur?.id === id ? cur : { id, transfer: seed?.id === id ? seed : null, problem: null }));
    return startPolling(id, {
      load: (i) => loadTransfer(i),
      onEvent: (e) => setState((cur) => {
        const base: PanelState = cur?.id === id ? cur : { id, transfer: null, problem: null };
        return e.kind === "transfer" ? { id, transfer: e.transfer, problem: null } : e.kind === "missing" ? { ...base, problem: "missing" } : { ...base, problem: "slow" };
      }),
    });
    // The seed only starts the panel; a new seed for the same id must not restart the polling.
  }, [id, again]);
  // Between a new id and its effect, the old state must not show under the new id.
  return id && state?.id === id ? state : id ? { id, transfer: seed?.id === id ? seed : null, problem: null } : null;
}
