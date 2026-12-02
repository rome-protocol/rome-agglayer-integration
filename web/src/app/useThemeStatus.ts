"use client";

import { useEffect, useState } from "react";
import { useWallet } from "../wallet/WalletProvider";
import { useBridgeState } from "./BridgeState";
import { hashWallet, themeStatus, type ThemeStatus } from "./themeSwitch";

/** The theme's state for the connected wallets: waits for the switches, and, for a list, for the wallets to reconnect and their hashes to be worked out. */
export function useThemeStatus(): ThemeStatus {
  const bridge = useBridgeState();
  const wallet = useWallet();
  // A failed switches request is not "off": nothing is known, so the page stays as it is.
  const served = bridge.kind === "ready" ? (bridge.switches.theme ?? "off") : null;
  const wallets = [wallet.evm, wallet.solana];
  const needsHashes = typeof served === "object" && served !== null;
  const [hashes, setHashes] = useState<Record<string, string>>({});
  const key = wallets.join("|");
  useEffect(() => {
    if (!needsHashes) return;
    let live = true;
    for (const a of wallets) {
      if (!a || hashes[a] !== undefined) continue;
      hashWallet(a).then((h) => { if (live) setHashes((prev) => ({ ...prev, [a]: h })); }, () => undefined);
    }
    return () => { live = false; };
    // The wallets are the key: a new hash arrives by setHashes and needs no new run.
  }, [needsHashes, key]);
  return themeStatus({ served, restored: wallet.restored, wallets, hashes });
}
