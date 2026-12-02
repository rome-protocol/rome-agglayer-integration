import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ThemeRow } from "../app/Theme";
import { ChevronDown } from "./icons";

/** One line of the More menu: a page of the app, as a link (the guide's bar) or a button (the app's bar). */
export interface MoreItem { key: string; label: string; icon: ReactNode; href?: string; onSelect?: () => void }

/**
 * The bar's last tab, More: a menu of the pages that are not in the bar (Tokens, Add a token) and the Theme choice. It opens under its own button, which is the current tab while one of its pages is shown.
 * Escape, a press outside it or a move of focus out of it closes it; the arrow keys move between its lines.
 */
export function MoreMenu({ items, current }: { items: MoreItem[]; current: string | null }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const lines = () => Array.from(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); root.current?.querySelector<HTMLElement>("button")?.focus(); return; }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "Home" && e.key !== "End") return;
    const all = lines();
    if (!open) { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); requestAnimationFrame(() => lines()[0]?.focus()); } return; }
    e.preventDefault();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : e.key === "ArrowDown" ? (at + 1) % all.length : (at <= 0 ? all.length : at) - 1;
    all[next]?.focus();
  };
  const here = items.some((i) => i.key === current);
  return (
    <div className="sg-moretab" ref={root} onKeyDown={onKey} onBlur={(e) => { if (open && !e.currentTarget.contains(e.relatedTarget as Node | null) && e.relatedTarget) setOpen(false); }}>
      <button type="button" className="sg-tab" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} aria-current={here ? "page" : undefined} onClick={() => setOpen((o) => !o)}>More<ChevronDown /></button>
      {open && (
        <div className="sg-menu sg-moretab-menu" id={id} role="menu" aria-label="More">
          {items.map((i) => i.href !== undefined
            ? <a key={i.key} className="sg-mi" role="menuitem" href={i.href} aria-current={i.key === current ? "page" : undefined}>{i.label}{i.icon}</a>
            : <button key={i.key} type="button" className="sg-mi" role="menuitem" aria-current={i.key === current ? "page" : undefined} onClick={() => { setOpen(false); i.onSelect?.(); }}>{i.label}{i.icon}</button>)}
          <ThemeRow />
        </div>
      )}
    </div>
  );
}
