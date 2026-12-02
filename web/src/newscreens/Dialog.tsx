"use client";
// The one dialog frame: the serif title on the left, a square Close button on the right, Escape and a click on the dimmed ground close it (only the top one when two are open), Tab stays
// inside, the page's scroll is locked, and the focus goes in and comes back to what opened it. Every dialog of the page (the token picker, the wallet chooser, About this token) is this component and only fills
// the body. It draws through a portal into document.body, because a blurred card (backdrop-filter) becomes the containing block of a fixed overlay and traps it. On a server render (and in the markup tests)
// it draws in place, which is the same dialog: none is ever open on the first paint.
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CloseIcon } from "./icons";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// The dialogs open now, the last one on top. Only the top one answers Tab and Escape: a wallet chooser opened over the token picker keeps its Tab inside itself, and Escape closes it alone.
const open: symbol[] = [];
// The page's scroll setting from before the first dialog opened: given back when the last one closes, whichever order they close in.
let savedOverflow = "";

export function Dialog({ title, label, onClose, children, dismissOnGround = true, className }: {
  title: string;
  /** What the window is called to a screen reader, when that is not its title. */
  label?: string;
  onClose: () => void;
  children: ReactNode;
  /** A click on the dimmed ground closes it. Off for a window that asks for a decision (a review): then only Escape and its buttons close it. */
  dismissOnGround?: boolean;
  className?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  // A server render has no document to draw into (and a portal cannot be server rendered): it draws in place. The browser always draws into the body.
  const inBrowser = useSyncExternalStore(() => () => {}, () => true, () => false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    // The control marked data-autofocus takes the focus; without one the window does, so the page behind keeps its place.
    const first = panel.current?.querySelector<HTMLElement>("[data-autofocus]");
    (first ?? panel.current)?.focus({ preventScroll: true });
    const me = Symbol("dialog");
    open.push(me);
    const onKey = (e: KeyboardEvent) => {
      if (open[open.length - 1] !== me) return;
      if (e.key === "Escape") { e.stopPropagation(); onCloseRef.current(); return; }
      if (e.key !== "Tab" || !panel.current) return;
      // Tab stays inside the window: from the last control it goes to the first, from the first (or the window itself) with Shift to the last.
      const items = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.getClientRects().length > 0);
      if (!items.length) { e.preventDefault(); panel.current.focus(); return; }
      const head = items[0]!, last = items[items.length - 1]!, at = document.activeElement;
      if (e.shiftKey && (at === head || at === panel.current || !panel.current.contains(at))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (at === last || !panel.current.contains(at))) { e.preventDefault(); head.focus(); }
    };
    document.addEventListener("keydown", onKey);
    if (open.length === 1) savedOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      const at = open.indexOf(me);
      if (at >= 0) open.splice(at, 1);
      if (open.length === 0) document.body.style.overflow = savedOverflow;
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, []);

  const frame = (
    <div className="sg-veil" onMouseDown={(e) => { if (dismissOnGround && e.target === e.currentTarget) onClose(); }}>
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label ?? title} className={`sg-dialog${className ? ` ${className}` : ""}`}>
        <div className="sg-dialog-head">
          <h2>{title}</h2>
          <button type="button" className="sg-close" aria-label="Close" onClick={onClose}><CloseIcon /></button>
        </div>
        {children}
      </div>
    </div>
  );
  // The page's own class carries the look's variables to what is drawn outside the page; it takes no room of its own.
  return !inBrowser ? frame : createPortal(<div className="sg sg-portal">{frame}</div>, document.body);
}
