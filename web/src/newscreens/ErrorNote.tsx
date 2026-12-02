"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBridgeState } from "../app/BridgeState";
import { actionLabel, type ErrorView } from "../errors/view";
import { ReportAction } from "../report/ReportAction";
import type { Action } from "../errors/table";
import { sayRow } from "../errors/classes";
import { ChevronDown, CopyIcon } from "./icons";

/** What draws the Report button, given the failure. By default the page's own (report/ReportAction.tsx), drawn when the reports switch is on; a screen or a test may give another. */
export type RenderReport = (view: ErrorView) => ReactNode;
const pageReport: RenderReport = (view) => <ReportAction view={view} />;

export interface ErrorNoteProps {
  view: ErrorView | null | undefined;
  /** What to show when there is no view (an older state that carries only a line). */
  fallback?: string | null | undefined;
  /** The wrapper's class: the screen's own note style. */
  className?: string;
  /** Tries the thing again. Retry is drawn only for a cause where trying again can work, and only when this is given. */
  onRetry?: (() => void) | undefined;
  /** Does one of the next steps the line names (connect a wallet, switch the network, open Activity...). Only the steps listed in `handles` get a button; Reload always has one and reloads unless the screen handles it. */
  onAction?: ((a: Action, view: ErrorView) => void) | undefined;
  /** The steps `onAction` really does. A step the screen does not list is not drawn, so no button does nothing. */
  handles?: readonly Action[] | undefined;
  /** Another Report button than the page's. */
  renderReport?: RenderReport | undefined;
  /** Something after the line, on the same row (a link to the transaction). */
  children?: ReactNode;
  role?: "alert" | "status";
  /** The wrapper's element (a span inside a line of text). */
  as?: "div" | "span" | "p";
}

/** The seconds an automatic retry still waits, counting down by itself; it calls `onRetry` once at zero. */
function useCountdown(seconds: number | null, run: (() => void) | undefined, key: string): number | null {
  const [left, setLeft] = useState<number | null>(seconds);
  const fired = useRef(false);
  const go = useRef(run);
  go.current = run;
  useEffect(() => {
    fired.current = false;
    setLeft(seconds);
    if (seconds === null || !run) return undefined;
    const id = setInterval(() => {
      setLeft((n) => {
        if (n === null) return n;
        if (n <= 1) {
          if (!fired.current) { fired.current = true; go.current?.(); }
          return 0;
        }
        return n - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [key, seconds, run !== undefined]);
  return left;
}

/** Details: the codes and the other party's own words, behind one collapsed line with a copy icon. The main line never carries them. */
export function DetailsLine({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const copy = (): void => {
    try {
      void navigator.clipboard.writeText(text).then(() => setCopied(true), () => undefined);
    } catch {
      // no clipboard: the text is still on screen when opened
    }
  };
  return (
    <span className="sg-err-details">
      <button type="button" className="sg-err-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Details<ChevronDown size={10} /></button>
      <button type="button" className="sg-copy sg-err-copy" aria-label="Copy details" onClick={copy}>{copied ? "Copied" : <CopyIcon size={12} />}</button>
      {open && <code className="sg-err-code">{text}</code>}
    </span>
  );
}

/** The failure on screen: the line, then what can be done (Retry only where it can work), the Report hook and the collapsed Details. */
export function ErrorNote({ view, fallback, className = "sg-note", onRetry, onAction, handles, renderReport, children, role = "alert", as: Tag = "div" }: ErrorNoteProps) {
  const bridge = useBridgeState();
  // The switch is read from the API like every page's: until it is read, and when it is off, no Report button is drawn.
  const report: RenderReport | undefined = renderReport ?? (bridge.kind === "ready" && bridge.switches.reports === true ? pageReport : undefined);
  const left = useCountdown(view?.retry === "auto" ? view.seconds : null, onRetry, view ? `${view.row}:${view.seconds ?? ""}` : "");
  if (!view) return fallback ? <Tag className={className} role={role}>{fallback}{children}</Tag> : null;
  if (view.message === "") return null;
  // "then Report" is in the line only where the Report button is: with the reports switch off the line has no such step (the words are the table's, asked for with `reports: "on"`; a line a screen rewrote is kept).
  const line = report && view.reportable && sayRow(view.row, view.params) === view.message ? sayRow(view.row, { ...view.params, reports: "on" }) ?? view.message : view.message;
  const does = (a: Action): boolean => onAction !== undefined && (handles?.includes(a) ?? false);
  const actions = view.actions.filter((a) => a !== "report" && (a === "reload" || does(a)));
  return (
    <Tag className={className} role={role} data-row={view.row}>
      <span className="sg-err-line">{line}</span>
      {children}
      {(view.retry !== null && onRetry) || actions.length > 0 || (view.reportable && report !== undefined) ? (
        <span className="sg-err-actions">
          {view.retry === "manual" && onRetry && <button type="button" className="sg-ilink" onClick={onRetry}>Try again</button>}
          {view.retry === "auto" && onRetry && (
            <>
              <span className="sg-err-count" role="status">{left !== null && left > 0 ? `Trying again in ${left} s.` : "Trying again…"}</span>
              <button type="button" className="sg-ilink" onClick={onRetry}>Try now</button>
            </>
          )}
          {actions.map((a) => (
            <button key={a} type="button" className="sg-ilink" onClick={() => (does(a) ? onAction?.(a, view) : window.location.reload())}>{actionLabel(a, view.params)}</button>
          ))}
          {view.reportable && report ? report(view) : null}
        </span>
      ) : null}
      {view.details && <DetailsLine text={view.details} />}
    </Tag>
  );
}
