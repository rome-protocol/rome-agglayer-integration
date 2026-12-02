import { useEffect, useState } from "react";
import { loadRomeSetupSteps, type SetupAnswer } from "./api";

/** What the page has of a token's steps: on their way, the API could not be asked, or the answer. */
export type AnswerState = { kind: "idle" } | { kind: "loading" } | { kind: "failed" } | { kind: "answer"; answer: SetupAnswer };

/**
 * The steps for the token at `q.token` on the Rome chain `q.network` (or, with `q.origin`, for the token born there, which may have no copy on the Rome chain yet), for the wallet's kind: read when `q` names a token, again when `again` goes up (after a setup), cleared when `q` goes.
 * Idle while no token is named; loading until the first answer.
 */
export function useSetupAnswer(q: { network: number; token: string; wallet: "evm" | "solana"; from?: string | null | undefined; origin?: { network: number; token: string } | undefined } | null, again = 0, read: typeof loadRomeSetupSteps = loadRomeSetupSteps): AnswerState {
  const [state, setState] = useState<AnswerState>(q ? { kind: "loading" } : { kind: "idle" });
  const key = q && `${q.network}:${q.token.toLowerCase()}:${q.origin ? `${q.origin.network}:${q.origin.token.toLowerCase()}` : ""}:${q.wallet}:${q.wallet === "evm" ? (q.from ?? "").toLowerCase() : ""}:${again}`;
  useEffect(() => {
    setState(q ? { kind: "loading" } : { kind: "idle" });
    if (!q) return;
    let live = true;
    void read(q).then((answer) => { if (live) setState({ kind: "answer", answer }); }, () => { if (live) setState({ kind: "failed" }); });
    return () => { live = false; };
  }, [key]);
  return state;
}
