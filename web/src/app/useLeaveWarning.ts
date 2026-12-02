"use client";

import { useEffect } from "react";

/** The browser's own "leave this page?" prompt while `on`: closing the tab while a send is being signed or recorded can lose the record of it. The browser words the prompt itself. */
export function useLeaveWarning(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [on]);
}
