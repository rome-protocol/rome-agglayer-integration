"use client";

import { useEffect, useRef, useState } from "react";
import { loadUpdateSteps, loadWalletTransfers, type TokenEntry } from "../app/api";
import { findUpdates } from "./update";

/**
 * The tokens the connected EVM wallet can update, read for the wallet and token list (the Claim tab's number counts them, so they are read on every tab) and read again each time the Claim tab is opened,
 * so an update that became due during the visit shows. Nothing is asked unless the list holds a token born elsewhere, so with the API's foreign-token switch off no request is made.
 * The last list read stays on screen while the new one is read. Never read again after a click: the row then says it is done.
 */
export function useUpdates(evm: string | null, listed: TokenEntry[] | null, romeNetworkId: number | null, claimTab: boolean): TokenEntry[] {
  const [got, setGot] = useState<{ key: string; list: TokenEntry[] } | null>(null);
  const [opens, setOpens] = useState(0);
  const was = useRef(claimTab);
  useEffect(() => {
    if (claimTab && !was.current) setOpens((n) => n + 1);
    was.current = claimTab;
  }, [claimTab]);
  const key = `${evm ?? ""}|${listed?.length ?? -1}|${romeNetworkId ?? ""}`;
  useEffect(() => {
    if (!evm || !listed) return;
    let live = true;
    void findUpdates(evm, listed, romeNetworkId, { transfers: (w) => loadWalletTransfers(w), steps: (a, t) => loadUpdateSteps(a, t) }).then((found) => { if (live) setGot({ key, list: found }); }, () => {});
    return () => { live = false; };
  }, [key, opens]);
  // What was read stays for the tab's number while another read is under way and once the Claim tab is left.
  return got && got.key === key ? got.list : [];
}
