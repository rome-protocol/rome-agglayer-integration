"use client";
// The Report button of an error note, and the sheet it opens: what will be sent, shown as it will go, an optional note, and the answer. Drawn only where the table gives the row Report and the reports switch is on.
import { useState } from "react";
import { chosenRomeId } from "../app/rome";
import type { ErrorView } from "../errors/view";
import { Dialog } from "../newscreens/Dialog";
import { pageVersion, sendReport, type ReportResult } from "./api";
import { NOTE_MAX, reportBody, reportRows } from "./model";

const ANSWER: Record<ReportResult, string> = {
  sent: "Report sent. Thank you.",
  saved: "Report saved. Thank you.",
  limited: "Too many reports from this device. Try again later.",
  failed: "The report could not be sent. Try again in a minute.",
};

export function ReportAction({ view }: { view: ErrorView }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ReportResult | null>(null);
  const done = result === "sent" || result === "saved";
  const body = reportBody(view, { chain: chosenRomeId(), page: pageVersion() }, note);
  const send = (): void => {
    if (busy) return;
    setBusy(true);
    void sendReport(body).then((r) => { setResult(r); setBusy(false); });
  };
  return (
    <>
      <button type="button" className="sg-ilink" disabled={done} onClick={() => setOpen(true)}>{done ? "Reported" : "Report"}</button>
      {open && (
        <Dialog title="Report this problem." label="Report this problem" onClose={() => setOpen(false)}>
          <div className="sg-report">
            <p className="sg-hint">This is exactly what will be sent to the Solgate team.</p>
            <dl className="sg-frows" aria-label="What will be sent">
              {reportRows(body).map((r) => <div key={r.label}><dt>{r.label}</dt><dd className="mono">{r.value}</dd></div>)}
              {body.note && <div><dt>Note</dt><dd className="txt">{body.note}</dd></div>}
            </dl>
            {!done && (
              <>
                <label className="sg-report-note">
                  <span>Add a note (optional)</span>
                  <textarea className="sg-report-input" value={note} maxLength={NOTE_MAX} rows={3} data-autofocus onChange={(e) => setNote(e.target.value)} aria-describedby="sg-report-hint" />
                  <small id="sg-report-count">{Array.from(note).length} / {NOTE_MAX}</small>
                </label>
                <p className="sg-hint" id="sg-report-hint">The note is shown to the team as unverified text. Never put a key or a recovery phrase in it. Nothing else is sent: no address, no wallet and no browser details.</p>
              </>
            )}
            {result && <p className="sg-report-answer" role="status">{ANSWER[result]}</p>}
            <div className="sg-report-actions">
              {done ? <button type="button" className="sg-cta" onClick={() => setOpen(false)}>Close</button> : (
                <>
                  <button type="button" className="sg-cta" disabled={busy} onClick={send}>{busy ? "Sending…" : result ? "Try again" : "Send report"}</button>
                  <button type="button" className="sg-ghost" onClick={() => setOpen(false)}>Cancel</button>
                </>
              )}
            </div>
          </div>
        </Dialog>
      )}
    </>
  );
}
