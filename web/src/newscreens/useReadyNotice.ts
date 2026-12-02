"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** The words of a notice: a title and one line. */
export interface Notice { title: string; body: string }

/** What a transfer's view gets to ask "Notify me when ready" with: on for this transfer or not, the click, and the call that says the proof is ready. */
export interface NotifyControl {
  on: boolean;
  toggle: () => void;
  /** The browser has the permission blocked, so a click can do nothing. */
  blocked: boolean;
  /** The proof is ready: the toast, and the browser's notice when the page is in the background. Does nothing when notifying is off. */
  ready: (n: Notice) => void;
}

const TOAST_MS = 12000;

const ask = async (): Promise<NotificationPermission> => {
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
};

/**
 * "Notify me when ready" for one transfer at a time (the browser's Notification API, nothing in the backend): asked on the click, kept while the page is open, and a toast in the page when the proof is ready.
 * `id`: the transfer being followed. Returns null where the browser has no Notification API.
 */
export function useReadyNotice(id: string | null): { control: ((forId: string) => NotifyControl) | null; watching: boolean; toast: Notice | null; dismiss: () => void } {
  const [supported, setSupported] = useState(false);
  const [on, setOn] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [toast, setToast] = useState<Notice | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopWaiting = useRef<(() => void) | null>(null);
  useEffect(() => { setSupported(typeof window !== "undefined" && "Notification" in window); }, []);
  // Another transfer's view is a new ask: the one that was on is dropped.
  useEffect(() => { setOn((cur) => (cur !== null && cur !== id ? null : cur)); }, [id]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); stopWaiting.current?.(); }, []);
  const dismiss = useCallback(() => { if (timer.current) clearTimeout(timer.current); timer.current = null; stopWaiting.current?.(); stopWaiting.current = null; setToast(null); }, []);
  const control = useCallback((forId: string): NotifyControl => ({
    on: on === forId,
    blocked,
    toggle: () => {
      if (on === forId) { setOn(null); return; }
      void (async () => {
        const permission = Notification.permission === "default" ? await ask() : Notification.permission;
        setBlocked(permission === "denied");
        if (permission === "granted") setOn(forId);
      })();
    },
    ready: (n) => {
      if (on !== forId) return;
      setOn(null);
      if (timer.current) clearTimeout(timer.current);
      setToast(n);
      const hidden = typeof document !== "undefined" && document.hidden;
      // In the background the page's own toast is not seen: the browser says it, and the toast waits to be seen (its time runs from the moment the page is back).
      if (hidden && Notification.permission === "granted") {
        try { new Notification(n.title, { body: n.body, icon: "/brand/logomark-purple.svg" }); } catch { /* a browser that wants a service worker for it shows the toast only */ }
      }
      const show = (): void => { timer.current = setTimeout(() => { setToast(null); timer.current = null; }, TOAST_MS); };
      if (!hidden) { show(); return; }
      const back = (): void => { if (document.hidden) return; document.removeEventListener("visibilitychange", back); stopWaiting.current = null; show(); };
      stopWaiting.current?.();
      document.addEventListener("visibilitychange", back);
      stopWaiting.current = () => document.removeEventListener("visibilitychange", back);
    },
  }), [on, blocked]);
  return { control: supported ? control : null, watching: on !== null && on === id, toast, dismiss };
}
