"use client";

import { useEffect, useState } from "react";
import { ClaimError, loadClaim } from "./api";

/** How long to wait before asking again whether a claim's proof is ready, in ms. */
export const PROOF_PROBE_MS = 5000;

/** The transfers the API has answered with steps: their proof is there, so they are never asked again (on a remount, or by another view of the same transfer). */
const proven = new Set<string>();
/** The reads in flight, one for each transfer: the Arriving view and the row of the same transfer share it. */
const inflight = new Map<string, Promise<unknown>>();

/** For the tests: forget what was read. */
export const forgetClaimProofs = (): void => { proven.clear(); inflight.clear(); };

function shared(read: typeof loadClaim, id: string): Promise<unknown> {
  let p = inflight.get(id);
  if (!p) {
    p = read(id).then(
      (a) => { inflight.delete(id); proven.add(id); return a; },
      (e: unknown) => { inflight.delete(id); throw e; },
    );
    inflight.set(id, p);
  }
  return p;
}

/** What the API said of a claim's proof: "wait" (409 proof_not_ready), "open" (it answered with the steps), "failed" (any other answer, which a click shows in its own words), "unknown" (not asked yet, or not asked at all). */
export type ProofState = "wait" | "open" | "failed" | "unknown";

/**
 * A claim the record shows as ready may still have no proof at the API (it answers 409 proof_not_ready for the steps). While `enabled`, asks for the claim's steps
 * and says what the answer was, asking again every 5 s until the steps come (or any other answer, which a click then shows in its own words). Signs nothing.
 * `clicked`: a click was just answered "proof not ready": that counts at once, and the ask is made again.
 * A transfer that already answered with steps is not asked again; a 429 (the API's limit) keeps the current state and asks again in 5 s.
 */
export function useClaimProofState(id: string, enabled: boolean, clicked = false, read: typeof loadClaim = loadClaim): ProofState {
  const [got, setGot] = useState<{ id: string; state: ProofState } | null>(null);
  useEffect(() => {
    if (!enabled || !id) return;
    if (proven.has(id) && !clicked) { setGot({ id, state: "open" }); return; }
    let live = true;
    if (clicked) setGot({ id, state: "wait" });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = (): void => {
      shared(read, id).then(
        () => { if (live) setGot({ id, state: "open" }); },
        (e: unknown) => {
          if (!live) return;
          if (e instanceof ClaimError && e.code === "proof_not_ready") {
            setGot({ id, state: "wait" });
            timer = setTimeout(ask, PROOF_PROBE_MS);
          } else if (e instanceof ClaimError && e.status === 429) timer = setTimeout(ask, PROOF_PROBE_MS);
          else setGot({ id, state: "failed" });
        },
      );
    };
    ask();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [id, enabled, clicked]);
  if (!enabled) return "unknown";
  if (proven.has(id) && !clicked) return "open";
  return got?.id === id ? got.state : "unknown";
}

/** Whether the API answered that the claim's proof is not ready (see useClaimProofState). */
export const useClaimProofNotReady = (id: string, enabled: boolean, clicked = false, read: typeof loadClaim = loadClaim): boolean => useClaimProofState(id, enabled, clicked, read) === "wait";
