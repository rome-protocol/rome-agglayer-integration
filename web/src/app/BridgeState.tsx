"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { withRetries } from "../steps/retries";
import { loadSwitches, type Switches } from "./api";

export type BridgeStateValue = { kind: "loading" } | { kind: "failed" } | { kind: "ready"; switches: Switches };

const Context = createContext<BridgeStateValue>({ kind: "loading" });
const RetryContext = createContext<() => void>(() => {});

/** Waits before each new try of a failed read, in ms: a brief fault passes without the page ever saying "failed". */
export const SWITCHES_RETRY_MS: readonly number[] = [800, 2000, 4000];

/** Reads the switches, trying again after each wait before the last failure is thrown. */
export const loadSwitchesWithRetry = (read: typeof loadSwitches = loadSwitches, live: () => boolean = () => true): Promise<Switches> => withRetries(() => read(), SWITCHES_RETRY_MS, live);

/** Reads whether bridging is open from the API on every page load, never cached, and shares the answer with the page. A failed read is tried again a few times; only then is it "failed", and `useBridgeRetry` reads it again. */
export function BridgeStateProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<BridgeStateValue>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const first = useRef(true);
  useEffect(() => {
    let live = true;
    if (!first.current) setState({ kind: "loading" });
    first.current = false;
    void loadSwitchesWithRetry(loadSwitches, () => live).then(
      (switches) => { if (live) setState({ kind: "ready", switches }); },
      () => { if (live) setState({ kind: "failed" }); },
    );
    return () => { live = false; };
  }, [attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return <RetryContext.Provider value={retry}><Context.Provider value={state}>{children}</Context.Provider></RetryContext.Provider>;
}

export function useBridgeState(): BridgeStateValue {
  return useContext(Context);
}

/** Reads the switches again, after they could not be reached. */
export function useBridgeRetry(): () => void {
  return useContext(RetryContext);
}
