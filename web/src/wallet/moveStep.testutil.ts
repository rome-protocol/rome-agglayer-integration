import { NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { runSolanaStep, type LaneCtx } from "./solanaLane";

interface Move { mint: string; amount: bigint; tokenProgram?: string }

/** The fund-move step as the quote hands it to the page: what steps/signers.ts passes to runSolanaStep. */
export function fundMoveStep(c: LaneCtx, t: Move): Record<string, string | number | boolean> {
  const step: Record<string, string | number | boolean> = {
    op: "fund-move",
    wallet: c.signer.payer.toBase58(),
    programId: c.programId,
    chainId: c.chainId,
    mint: t.mint,
    amount: t.amount.toString(),
    wrapSol: t.mint === NATIVE_MINT.toBase58(),
  };
  step["tokenProgram"] = t.tokenProgram ?? TOKEN_PROGRAM_ID.toBase58();
  return step;
}

/** A fund move sent on its own, the way the page sends it: through runSolanaStep, with the quote's mint and amount as the limits. For wrapped SOL the step wraps whatever the account is short of. */
export function moveTokens(c: LaneCtx, t: Move & { wrapSol?: boolean }): Promise<void> {
  return runSolanaStep(c, fundMoveStep(c, t), { mint: t.mint, amount: t.amount.toString() });
}
