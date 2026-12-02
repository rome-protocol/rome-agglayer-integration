// The flat bridge fee is the API's deploy setting with no cap in code, so what keeps a wrong or compromised answer from naming another amount or another recipient is the page's own memory of
// what it SHOWED: before anything is signed, every step's fee must equal the fee the page displayed. Pure.
import type { StepView } from "../app/api";
import { formatUnits } from "../app/units";
import { RowError } from "../wallet/errors";

/** The fee the page displayed: the quote's, or the one under a Receive. */
export interface ShownFee { lamports: string; recipient: string }

/** The fee as the line says it: SOL, to the places it has. */
const solOf = (lamports: string): string | undefined => (/^\d+$/.test(lamports) ? `${formatUnits(BigInt(lamports), 9, 9)} SOL` : undefined);
export const feeChanged = (fee?: ShownFee): RowError => new RowError("C33", fee && solOf(fee.lamports) ? { fee: solOf(fee.lamports)! } : {}, fee ? `fee ${fee.lamports} lamports to ${fee.recipient}` : null);
export const FEE_CHANGED = feeChanged().message;

const whole = (s: string): bigint | null => (/^\d+$/.test(s) ? BigInt(s) : null);

/** True when the step's fee is the displayed one: the same amount (as a whole number) and the same recipient. */
export function sameFee(a: ShownFee, b: ShownFee): boolean {
  const x = whole(a.lamports);
  const y = whole(b.lamports);
  return x !== null && y !== null && x === y && a.recipient === b.recipient;
}

/**
 * Throws, with nothing signed, when more than one step carries a fee, or a step carries a fee the page did not display: no fee was displayed (null or not known yet), or its amount or recipient differs. A step with no fee is not checked
 * (a fee the page showed that a step then leaves out only spares the wallet).
 */
export function requireShownFee(steps: StepView[], shown: ShownFee | null | undefined): void {
  // The backend puts the fee on one step only: an answer with a fee on more than one is refused, even when each equals the displayed fee.
  if (steps.filter((s) => s.fee).length > 1) throw feeChanged(shown ?? undefined);
  for (const s of steps) {
    if (!s.fee) continue;
    if (!shown || !sameFee(s.fee, shown)) throw feeChanged(s.fee);
  }
}
