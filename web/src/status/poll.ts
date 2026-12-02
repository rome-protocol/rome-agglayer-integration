// Follows one transfer: read it now, then again every POLL_MS while it is on the network (sent, certified, settled). It is read no more once it waits for the person (ready to claim, or
// ready to move) or is done, and never while the page is hidden. An error backs off (doubling to a ceiling) and the next answer resets it; a transfer the API does not know is not polled again.
import { HttpError, type TransferView } from "../app/api";
import { isTerminal, toMove } from "./model";

export const POLL_MS = 10_000;
export const MAX_BACKOFF_MS = 120_000;

/** The wait before the next read after this many failures in a row. */
export const nextDelay = (failures: number): number => (failures === 0 ? POLL_MS : Math.min(POLL_MS * 2 ** failures, MAX_BACKOFF_MS));

export type PollEvent = { kind: "transfer"; transfer: TransferView } | { kind: "missing" } | { kind: "error"; failures: number };

export interface PollDeps {
  load(id: string): Promise<TransferView>;
  onEvent(e: PollEvent): void;
  /** Whether the page is in a background tab: nothing is read then. Default: the document's own answer. */
  hidden?(): boolean;
}

/** The transfer waits for the person, so no read of the network can change it: it is read again when the person acts (the page reads it then). */
const waitsForPerson = (t: TransferView): boolean => (t.status === "ready_to_claim" && t.recording !== true) || toMove(t);
const pageHidden = (): boolean => typeof document !== "undefined" && document.hidden;

/** Starts following `id`. Returns the function that stops it; an answer that arrives after that is dropped. */
export function startPolling(id: string, deps: PollDeps): () => void {
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tick = async (): Promise<void> => {
    timer = undefined;
    // A background tab reads nothing; it looks again at the next turn, and at once when it is shown.
    if ((deps.hidden ?? pageHidden)()) { timer = setTimeout(() => void tick(), POLL_MS); return; }
    let next: number | null;
    try {
      const transfer = await deps.load(id);
      if (stopped) return;
      failures = 0;
      deps.onEvent({ kind: "transfer", transfer });
      next = isTerminal(transfer) || waitsForPerson(transfer) ? null : POLL_MS;
    } catch (e) {
      if (stopped) return;
      if (e instanceof HttpError && e.status === 404) {
        deps.onEvent({ kind: "missing" });
        return;
      }
      failures += 1;
      deps.onEvent({ kind: "error", failures });
      next = nextDelay(failures);
    }
    if (next !== null) timer = setTimeout(() => void tick(), next);
  };
  const shown = (): void => { if (!pageHidden() && timer !== undefined) { clearTimeout(timer); void tick(); } };
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", shown);
  void tick();
  return () => { stopped = true; if (timer !== undefined) clearTimeout(timer); if (typeof document !== "undefined") document.removeEventListener("visibilitychange", shown); };
}
