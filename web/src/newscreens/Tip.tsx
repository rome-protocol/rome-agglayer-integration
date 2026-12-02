"use client";
// The one tooltip of the app: it shows on hover and on keyboard focus, Escape closes it, and it is read by screen readers through
// aria-describedby (set on the control the tip belongs to: the single element inside, or the wrapper itself when the wrapper takes focus). `text` empty or missing draws no tooltip at all,
// and the children keep the same wrapper. `align` keeps the bubble on the screen: "start" for a figure on the left, "end" for one on the right; and when the bubble would still run off the screen it takes the side that fits. `below` draws the bubble under the control, for one at the top of a card that clips its edge. `cue` marks a figure that carries a note with
// a faint dotted underline; a figure without a note gets none. `focusable` makes the wrapper itself take focus, so a tap opens it on a phone.
import { cloneElement, isValidElement, useId, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";

type Align = "center" | "start" | "end";
/** The room kept between a bubble and the edge of the screen. */
const EDGE = 8;

export function Tip({ text, children, align = "center", block = false, focusable = false, cue = false, below = false }: {
  text?: string | null | undefined; children: ReactNode; align?: "center" | "start" | "end"; block?: boolean; focusable?: boolean; cue?: boolean; below?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const bubble = useRef<HTMLSpanElement>(null);
  // The side the bubble ended up on: the one asked for, or another when that one would run off the screen (a figure deep in a row on a 320 px phone).
  const [side, setSide] = useState<Align | null>(null);
  useLayoutEffect(() => {
    const el = bubble.current;
    if (!open || !el) { setSide(null); return; }
    const width = document.documentElement.clientWidth;
    for (const a of [align, ...(["end", "start", "center"] as Align[]).filter((x) => x !== align)]) {
      el.className = el.className.replace(/\btip-(start|center|end)\b/, `tip-${a}`);
      const r = el.getBoundingClientRect();
      if (r.left >= EDGE && r.right <= width - EDGE) { setSide(a); return; }
    }
    // Nothing fits (a bubble as wide as the screen): the side asked for, which the bubble's own width cap keeps as near as it can be.
    el.className = el.className.replace(/\btip-(start|center|end)\b/, `tip-${align}`);
    setSide(align);
  }, [open, align, text]);
  if (!text) return <span className={`tip${block ? " tip-block" : ""}`}>{children}</span>;
  // The trigger is the one plain element inside, unless the wrapper takes focus itself (or there is no single element to point at).
  const inner = !focusable && isValidElement(children) && typeof children.type === "string" ? (children as ReactElement<Record<string, unknown>>) : null;
  const describedBy = open ? id : undefined;
  return (
    <span className={`tip${block ? " tip-block" : ""}${cue ? " tip-cue" : ""}${below ? " tip-below" : ""}`} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
      aria-describedby={inner ? undefined : describedBy} tabIndex={focusable ? 0 : undefined}>
      {inner ? cloneElement(inner, { "aria-describedby": describedBy ?? inner.props["aria-describedby"] }) : children}
      {open && <span ref={bubble} id={id} role="tooltip" className={`tip-bubble tip-${side ?? align}`} data-testid="tooltip">{text}</span>}
    </span>
  );
}
