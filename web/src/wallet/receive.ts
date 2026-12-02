// Receive on the page: the claim, the move and the flat fee as ONE v1 transaction the wallet signs once. The API lists the parts;
// the page builds the real message and measures its bytes against Solana's limit before it asks the wallet, because the API's `wireBytesAtMost` is only a bound
// worked out from the measured worst case. Loaded only after a Solana wallet connects, like solanaLane.ts.
import { PublicKey, type AccountMeta, type TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { buildDoTxUnsigned, buildUnsignedEip1559Rlp, emulateCallAccounts, sizeSolanaLaneFee, syntheticAddress, treasureWallet } from "@rome-protocol/sdk";
import type { Hex } from "viem";
import type { ReceivePart, StepView } from "../app/api";
import { NotPrepared, PossiblySent, RowError, TooBigForOne, UserFacingError } from "./errors";
import { WALLET_GUARDS_PRIORITY_FEE_LAMPORTS } from "./guards";

const shortAddr = (a: string): string => (a.length > 14 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);
import { base58, compileV1, feeInstruction, fitted, nextNonce, signAndBroadcast, sizeComputeLimit, withTreasure } from "./oneSignature";
import { TOKEN_PROGRAMS, type LaneCtx } from "./solanaLane";


/** What the wire message is, ready for the wallet, and its real size with the signature. `computeNeed`: the limit the message carries when it was sized from a simulation (wallet guards on); a wallet may not lower it below that. */
export interface ReceiveBuilt { message: Uint8Array; bytes: number; computeNeed?: number }

/** The accounts of a part: the ones the API gave, or the proxy's emulation of the call. */
const metas = (list: { pubkey: string; isSigner: boolean; isWritable: boolean }[]): AccountMeta[] => list.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable }));

/**
 * Everything before the wallet is asked: each part as an instruction (the Rome calls at stacked nonces, each listing its own accounts and the treasure wallet), the fee
 * transfer last, then the one message, measured. Throws TooBigForOne when it is over Solana's bytes or account limit, NotPrepared when the proxy cannot give what it needs,
 * and a plain UserFacingError for a part that is not the wallet's own. Nothing has been signed in any of these cases.
 */
export async function prepareReceive(c: LaneCtx, step: StepView): Promise<ReceiveBuilt> {
  const parts = step.receive?.parts;
  if (!parts || parts.length === 0) throw new RowError("E6b");
  const wallet = c.signer.payer;
  const from = syntheticAddress(wallet);
  const treasure = treasureWallet(c.programId, c.chainId, 0);
  const programId = new PublicKey(c.programId);
  try {
    const instructions: TransactionInstruction[] = [];
    let nonce: bigint | null = null;
    for (const part of parts as ReceivePart[]) {
      if (part.op === "create-token-account") {
        if (part.wallet !== wallet.toBase58()) throw new RowError("A32", { short: shortAddr(part.wallet) });
        if (!TOKEN_PROGRAMS.includes(part.tokenProgram)) throw new RowError("A46");
        const mint = new PublicKey(part.mint);
        const program = new PublicKey(part.tokenProgram);
        instructions.push(createAssociatedTokenAccountIdempotentInstruction(wallet, getAssociatedTokenAddressSync(mint, wallet, true, program), wallet, mint, program));
        continue;
      }
      // The step says no value, and the payload carries none: a part that asks for one is not signed.
      if (part.value !== "0") throw new RowError("A46");
      const sized = { from, to: part.to, data: part.data } as const;
      const fee = part.feeFields === "proxy" ? await sizeSolanaLaneFee(c.proxyUrl, sized, c.fetchImpl ? { fetchImpl: c.fetchImpl } : {}) : { maxFeePerGas: BigInt(part.feeFields.maxFeePerGas), maxPriorityFeePerGas: BigInt(part.feeFields.maxPriorityFeePerGas), gasLimit: BigInt(part.feeFields.gasLimit) };
      const accounts = part.accounts === "emulate" ? await emulateCallAccounts(c.proxyUrl, sized, wallet.toBase58(), c.fetchImpl) : metas(part.accounts);
      nonce = nonce === null ? await nextNonce(c, from as Hex) : nonce + 1n;
      const rlp = buildUnsignedEip1559Rlp({ chainId: c.chainId, nonce, maxPriorityFeePerGas: fee.maxPriorityFeePerGas, maxFeePerGas: fee.maxFeePerGas, gasLimit: fee.gasLimit, to: part.to, data: part.data });
      instructions.push(buildDoTxUnsigned({ programId, unsignedRlp: rlp as Hex, accounts: withTreasure(accounts, treasure) }));
    }
    if (step.fee) instructions.push(feeInstruction(wallet, step.fee));
    const { blockhash } = await c.connection.getLatestBlockhash();
    const compile = (computeUnits?: number) => fitted(compileV1({ payer: wallet, instructions, recentBlockhash: blockhash, ...(c.walletGuards ? { priorityFeeLamports: WALLET_GUARDS_PRIORITY_FEE_LAMPORTS } : {}), ...(computeUnits === undefined ? {} : { computeUnits }) }), c.walletGuards === true);
    // Guards on: the limit is sized from the simulation of the whole message (the size does not depend on it, so the measure above holds); off: the flat limit, as before.
    const { message, computeNeed } = await sizeComputeLimit(c, compile);
    return { message, bytes: message.length + 64, ...(computeNeed === undefined ? {} : { computeNeed }) };
  } catch (e) {
    if (e instanceof TooBigForOne || e instanceof UserFacingError) throw e;
    throw new NotPrepared(e);
  }
}

/** The wallet signs the one transaction (a single prompt) and Solana confirms it. A call that reverts fails the whole transaction, so a confirmed one ran: the claim, the move and the fee together. Gives the transaction's signature (base58). */
export async function sendReceive(c: LaneCtx, built: ReceiveBuilt): Promise<string> {
  try {
    return base58(await signAndBroadcast(c, { message: built.message, ...(built.computeNeed === undefined ? {} : { computeNeed: built.computeNeed }) }, { send: true }));
  } catch (e) {
    // Signed, and Solana's answer was lost or did not come in time: it may have landed, so it is not offered again as a plain failure.
    if (e instanceof PossiblySent) throw new RowError("C25");
    throw e;
  }
}
