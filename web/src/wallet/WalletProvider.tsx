"use client";

import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { createWalletController, type WalletController, type WalletView } from "./controller";

const Context = createContext<WalletController | null>(null);

function safeStorage(): Storage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

/**
 * Owns the wallet sessions: one EVM wallet and one Solana wallet, each connected on its own. The wallet code itself (EVM and Solana drivers, signing, the chain libraries) is imported
 * on demand, so the first page carries none of it.
 */
export function WalletProvider({ children }: { children: ReactNode }) {
  const [controller] = useState(() =>
    createWalletController({
      drivers: { evm: async () => (await import("./evm")).evmDriver, solana: async () => (await import("./solana")).solanaDriver },
      storage: safeStorage(),
    }),
  );
  // A returning visitor's wallets reconnect silently: only the code of a kind that was connected is loaded.
  useEffect(() => { void controller.restore(); }, [controller]);
  return <Context.Provider value={controller}>{children}</Context.Provider>;
}

export function useWalletController(): WalletController {
  const c = useContext(Context);
  if (!c) throw new Error("useWalletController needs a WalletProvider above it.");
  return c;
}

export function useWallet(): WalletView {
  const c = useWalletController();
  return useSyncExternalStore(c.subscribe, c.getState, c.getState);
}
