// Which of a run's steps one Solana transaction can carry together (AGGLAYER_SOLANA_FOLD, wallet/fold.ts). Pure: it reads the steps' shapes and nothing else. The API lists the
// same steps with the switch on or off; the page groups them, and a group the wallet cannot sign as one transaction (refused before the wallet is asked) is signed step by step.
import type { StepView } from "../app/api";

const isFundMove = (s: StepView) => s.kind === "solana-instructions" && s.params?.["op"] === "fund-move";
const isTokenAccount = (s: StepView) => s.kind === "solana-instructions" && s.params?.["op"] === "create-token-account";
const isGrant = (s: StepView) => s.kind === "rome-call-from-solana" && (s.id === "grant-token" || s.id === "grant-bridge");
const isSend = (s: StepView) => s.kind === "rome-call-from-solana" && s.id === "send";
const isMove = (s: StepView) => s.kind === "rome-call-from-solana" && s.id === "move-to-wallet";

/** The grants that follow position `from`, in the order the API lists them. */
function grantsFrom(steps: StepView[], from: number): StepView[] {
  const out: StepView[] = [];
  for (let i = from; i < steps.length && isGrant(steps[i]!); i++) out.push(steps[i]!);
  return out;
}

/**
 * The steps in groups of consecutive steps, in order. A group of one is a step signed on its own, as always. Groups of more than one:
 * - the fund move and the grants that follow it (the wallet's top-up ahead of the one-time grants, which then run on the funded Rome account, as the steps do one after the other);
 * - the fund move and the send, when no grant is between them (the top-up ahead of the send);
 * - both grants of a mint together (one transaction, two calls at nonces n and n+1), when there is no fund move before them;
 * - a Move's token account and its transfer.
 * The send is never grouped with a grant: its discovery needs the grants' effect, which the proxy shows only once they have landed.
 */
export function planFold(steps: StepView[]): StepView[][] {
  const out: StepView[][] = [];
  let i = 0;
  while (i < steps.length) {
    const s = steps[i]!;
    if (isFundMove(s)) {
      const grants = grantsFrom(steps, i + 1);
      if (grants.length > 0) { out.push([s, ...grants]); i += 1 + grants.length; continue; }
      const next = steps[i + 1];
      if (next && isSend(next)) { out.push([s, next]); i += 2; continue; }
    } else if (isTokenAccount(s)) {
      const next = steps[i + 1];
      if (next && isMove(next)) { out.push([s, next]); i += 2; continue; }
    } else if (isGrant(s)) {
      const grants = grantsFrom(steps, i);
      if (grants.length === 2) { out.push(grants); i += 2; continue; }
    }
    out.push([s]);
    i += 1;
  }
  return out;
}

/** Every step on its own: what the run does with the switch off, on the two-signature path, or after a plan that cannot be trusted. */
export const singly = (steps: StepView[]): StepView[][] => steps.map((s) => [s]);

/** True when a plan holds exactly the steps given, in order: a plan from a signer is checked before it is used. */
export function isPlanOf(plan: StepView[][], steps: StepView[]): boolean {
  const flat = plan.flat();
  return plan.every((g) => g.length > 0) && flat.length === steps.length && flat.every((s, i) => s === steps[i]);
}
