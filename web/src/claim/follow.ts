// After a claim or move was signed: reads the record again until it shows it as landed. The worker records a claim by watching the chain,
// a few seconds after it lands, so one read right after the wallet's receipt can come first. Pure of React: the read and the wait come in.
import { HttpError, type TransferView } from "../app/api";
import { landed, type ClaimKind } from "./model";

/** The wait between reads, and how long the page follows before it says the claim can take a few minutes. */
export const FOLLOW_MS = 10_000;
export const FOLLOW_CAP_MS = 180_000;

export interface FollowDeps {
  load(id: string): Promise<TransferView>;
  sleep(ms: number): Promise<void>;
  every?: number;
  cap?: number;
}

/** What the page reads again once a claim landed: the balances always (the tokens moved), the lists unless the Claim tab still shows the row, which keeps saying Claimed until the next visit. */
export const readsAfterLanded = (tab: string): { balances: true; list: boolean } => ({ balances: true, list: tab !== "claim" });

/** The record once it shows the claim or move as landed, or null when it did not within the cap or the API does not know it. A read that fails is tried again. */
export async function followRecord(id: string, kind: ClaimKind, deps: FollowDeps): Promise<TransferView | null> {
  const every = deps.every ?? FOLLOW_MS;
  const cap = deps.cap ?? FOLLOW_CAP_MS;
  for (let waited = 0; waited <= cap; waited += every) {
    try {
      const t = await deps.load(id);
      if (landed(kind, t)) return t;
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return null;
    }
    if (waited + every <= cap) await deps.sleep(every);
  }
  return null;
}

export interface SettleDeps extends FollowDeps {
  /** A read whose state differs from the one before it (the first read counts): the page reads the record again to show it. */
  changed(t: TransferView): void;
}

/**
 * After a split Receive's move failed (its claim is in the Rome account): reads the record until it leaves `ready_to_claim` (the worker wrote `claimed`), so Move shows on the same view with no tab switch or reload.
 * Each read whose state differs from the last (`recording` appearing, or the worker's `claimed`) is passed to `changed`. Bounded by the follow cap; the API's own 10 s cache can answer `ready_to_claim` once more, so the reads go on.
 */
export async function followSettled(id: string, deps: SettleDeps): Promise<TransferView | null> {
  const every = deps.every ?? FOLLOW_MS;
  const cap = deps.cap ?? FOLLOW_CAP_MS;
  let last: string | null = null;
  for (let waited = 0; waited <= cap; waited += every) {
    try {
      const t = await deps.load(id);
      const state = `${t.status}:${t.recording === true}`;
      if (state !== last) { last = state; deps.changed(t); }
      if (t.status !== "ready_to_claim") return t;
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) return null;
    }
    if (waited + every <= cap) await deps.sleep(every);
  }
  return null;
}
