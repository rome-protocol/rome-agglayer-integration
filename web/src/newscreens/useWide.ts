import { useSyncExternalStore } from "react";

/** A desktop screen: 1024 px and wider. Add a token is two columns here, and one column below. The stylesheet's query is the same one. */
export const WIDE_QUERY = "(min-width: 1024px)";

const query = (): MediaQueryList | null => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(WIDE_QUERY) : null);
const subscribe = (onChange: () => void): (() => void) => {
  const q = query();
  q?.addEventListener("change", onChange);
  return () => q?.removeEventListener("change", onChange);
};

/** Whether the window is wide now, followed as it changes. Narrow on the server and where the browser cannot say. */
export const useWide = (): boolean => useSyncExternalStore(subscribe, () => query()?.matches === true, () => false);
