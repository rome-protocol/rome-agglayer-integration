import { useEffect, useState } from "react";
import { RowError } from "../errors/classes";
import { explain, wordsOf } from "../errors/explain";
import type { ErrorView } from "../errors/view";
import { AddError, loadMintFacts, type MintFacts } from "./api";

/** What the About card and the Add page know of a mint. `failed`: the read did not work, and why, in the table's words (a rate limit, a Solana read that passes, Solgate unavailable, offline). */
export type FactsState = { kind: "idle" } | { kind: "loading" } | { kind: "failed"; message?: string; view?: ErrorView } | { kind: "ready"; facts: MintFacts };

/** The failure of a read of a mint's facts: an API code is that code's row; a read that did not answer is the offline row or a generic one. */
export function factsFailure(e: unknown): ErrorView {
  if (e instanceof AddError && e.code !== null) return explain(e, { where: "mint" });
  const offline = typeof navigator !== "undefined" && navigator.onLine === false;
  return explain(new RowError(offline ? "D1a" : "D13", {}, wordsOf(e)));
}

/** The facts of one mint: one request per mint (kept for the page), none for null, never polled. `again` goes up after an add, so they are read afresh. */
export function useMintFacts(mint: string | null, again = 0): FactsState {
  const [got, setGot] = useState<{ key: string; state: FactsState } | null>(null);
  const key = `${mint ?? ""}|${again}`;
  useEffect(() => {
    if (!mint) return;
    let live = true;
    void loadMintFacts(mint).then((facts) => live && setGot({ key, state: { kind: "ready", facts } }), (e: unknown) => { if (live) { const view = factsFailure(e); setGot({ key, state: { kind: "failed", message: view.message, view } }); } });
    return () => { live = false; };
  }, [key]);
  if (!mint) return { kind: "idle" };
  return got && got.key === key ? got.state : { kind: "loading" };
}
