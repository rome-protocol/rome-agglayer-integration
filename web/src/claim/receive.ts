// The pieces of a Receive step, apart from the wallet: what the first approval is when the one transaction does not fit, and the fee the step carries. Pure.
import type { StepView } from "../app/api";

/**
 * The two approvals a Receive becomes when the real message does not fit one transaction: the claim alone (a call from the Solana wallet), then the token account,
 * the move and the fee, which are small. Null for a Receive that has no claim in it (it is already the second approval).
 */
export function splitReceive(step: StepView): [StepView, StepView] | null {
  const parts = step.receive?.parts ?? [];
  const claim = parts.find((p) => p.op === "rome-call" && p.role === "claim");
  if (!claim || claim.op !== "rome-call") return null;
  return [
    { id: "claim", kind: "rome-call-from-solana", chain: step.chain, networkId: null, to: claim.to, data: claim.data, value: claim.value, label: step.label.replace(/ on Solana$/, ""), oneTime: false, skipIf: null, relayOnRefusal: false },
    { ...step, receive: { parts: parts.filter((p) => p !== claim) } },
  ];
}

/** The fee a Receive carries, in lamports: a string, null when the Receive carries none (the fee is off), undefined when the steps hold no Receive. */
export function feeLamportsOf(steps: StepView[]): string | null | undefined {
  const receive = steps.find((s) => s.kind === "solana-receive");
  return receive === undefined ? undefined : receive.fee?.lamports ?? null;
}
