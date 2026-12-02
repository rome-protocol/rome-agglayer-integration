"use client";

import { useEffect, useState } from "react";
import type { ProofWait } from "./flightFacts";
import { BellIcon, ClockIcon } from "./icons";
import type { NotifyControl } from "./useReadyNotice";

/** The clock of a wait: the time now, again every second while `on`. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return undefined;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

/** Why a button is off: the proof it waits for, a bar of the usual time, and the time so far ("5 min of ≈ 6", or "60 seconds of ≈ 120"). `id`: what the button points to as its description. */
export function ProofWaitNote({ wait, id = "sg-proof-wait" }: { wait: ProofWait; id?: string }) {
  const pct = wait.progress === null ? null : Math.round(wait.progress * 100);
  const m = wait.minutes;
  return (
    <div id={id} className="sg-wait" role="status">
      <div className="sg-su-progress">
        <span className="sg-spinner" aria-hidden="true" />
        {m ? (
          <span className="sg-eta" aria-live="off"><b>{m.so < 1 ? `Under ${m.unit === "s" ? "10 seconds" : "1 min"}` : m.unit === "s" ? `${m.so} seconds` : `${m.so} min`}</b> of ≈ {m.of}</span>
        ) : (
          <><span className="msg">{wait.line}</span>{wait.elapsed && <span className="sg-su-elapsed" aria-hidden="true">{wait.elapsed}</span>}</>
        )}
      </div>
      <div className={`sg-bar${pct === null ? " moving" : ""}`} role="progressbar" aria-label="Waiting for the proof" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}><i style={pct === null ? undefined : { width: `${pct}%` }} /></div>
      {m ? <p className="sg-flight-after">{wait.line}</p> : wait.usual ? <p className="sg-flight-after">{wait.usual}</p> : null}
    </div>
  );
}

/** A button that cannot be pressed yet, and why; with `notify`, the Notify me button under the bar. */
export function ProofWaiting({ wait, notify }: { wait: ProofWait; notify?: NotifyControl | null | undefined }) {
  return (
    <>
      <button type="button" className="sg-cta" disabled aria-describedby="sg-proof-wait"><ClockIcon size={16} /> {wait.opens}</button>
      <ProofWaitNote wait={wait} />
      {notify && (
        <>
          <button type="button" className={`sg-notify${notify.on ? " on" : ""}`} aria-pressed={notify.on} onClick={notify.toggle}><BellIcon size={16} />{notify.on ? "Notifying · keep Solgate open in a tab" : "Notify me when ready"}</button>
          {notify.blocked && <p className="sg-flight-after" role="status">Notifications are blocked for this site in your browser.</p>}
        </>
      )}
    </>
  );
}
