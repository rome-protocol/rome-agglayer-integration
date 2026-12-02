// The Solana fold (AGGLAYER_SOLANA_FOLD): steps that one Solana transaction can carry go in one v1 transaction on the
// one-signature path (DoTxUnsigned), so the wallet is asked once for them:
// - the wallet's top-up (the fund move: token accounts, ActivateAta, a SOL wrap) ahead of the send, or ahead of the grants;
// - the one-time grants of a mint (approve_spl and approve) together, as two calls at nonces n and n+1;
// - a Move's token account (idempotent create) ahead of its transfer.
// Discovery sees the instructions ahead of a call through the proxy's rome_emulateCallAccounts opts.preInstructions (switch emulate_pre_instructions).
//
// Everything that can refuse is settled BEFORE the wallet is asked: a fold that the proxy does not list, that does not simulate in the emulator, or that does not fit one
// transaction (4,096 bytes, 64 addresses, and with the wallet guards on the room for Lighthouse) is FoldRefused with nothing signed, and the caller signs the steps one by
// one as it always did. A size refusal goes the same way (plain C, the same call minus the top-up, is the very call the fallback then makes after the top-up on its own).
// Every transaction here carries the 1-lamport priority fee (one lamport), whatever the wallet-guards switch says: it is a new transaction, so no
// earlier bytes are kept, and a wallet that adds its own fee when there is none would otherwise rewrite it.
// Loaded only after a Solana wallet connects, like oneSignature.ts.
import { PublicKey, type AccountMeta, type TransactionInstruction } from "@solana/web3.js";
import { buildDoTxUnsigned, buildUnsignedEip1559Rlp, syntheticAddress, treasureWallet } from "@rome-protocol/sdk";
import { toHex, type Hex } from "viem";
import type { StepView } from "../app/api";
import { boundedFetch } from "./bounded";
import { phaseError, RowError, TooBigForOne, UserFacingError } from "./errors";
import { WALLET_GUARDS_PRIORITY_FEE_LAMPORTS } from "./guards";
import { compileV1, feeInstruction, fitted, latestBlockhash, nextNonce, romeDidNotAnswer, sendOneSignature, sizeFees, withTreasure, type CallInput, type OneSignatureCall } from "./oneSignature";
import { solanaStepInstructions, type LaneCtx, type StepLimits } from "./solanaLane";

/**
 * The gas limit written into the body of a call that runs behind the wallet's top-up in the same transaction: the estimate cannot be made (the Rome account holds nothing when
 * the proxy is asked, so the call reverts). No EVM gas is charged on the one-signature path and the figure bounds nothing the wallet pays.
 */
export const FOLD_GAS_LIMIT = 10_000_000n;

/** The proxy was asked and answered with an error (a JSON-RPC error answer), as opposed to not answering at all. */
export class ProxyAnswered extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}

/**
 * The steps cannot ride in one transaction: the proxy does not list the accounts (-32602 because the switch is off or a program is not on its list, a pre-instruction that
 * fails, a call that reverts after them, which is the answer for a call that does not simulate), or the transaction does not fit. `size`: it is the size (accounts, bytes). Thrown
 * with the wallet not asked and nothing sent: the caller signs the steps one by one.
 */
export class FoldRefused extends Error {
  constructor(readonly reason: string, readonly size: boolean, cause?: unknown) { super(`The steps cannot be folded into one transaction: ${reason}`, cause === undefined ? undefined : { cause }); }
}

interface PreInstructionWire { programId: string; keys: { pubkey: string; isSigner: boolean; isWritable: boolean }[]; data: string }

/** One Solana instruction as the proxy's opts.preInstructions takes it: base58 keys, base64 data. */
export function preInstructionWire(ix: TransactionInstruction): PreInstructionWire {
  return {
    programId: ix.programId.toBase58(),
    keys: ix.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), isSigner: k.isSigner, isWritable: k.isWritable })),
    data: Buffer.from(ix.data).toString("base64"),
  };
}

/**
 * The Solana accounts a call from the synthetic would touch, with the instructions that run before it in the same transaction (rome_emulateCallAccounts with opts.preInstructions: the
 * call is emulated over the state they leave). With none, the request is the two-parameter one the SDK sends. The SDK's emulateCallAccounts takes no opts, so the request is made here.
 * A JSON-RPC error answer is a ProxyAnswered; a read that does not answer, or answers something else, is thrown as it is.
 */
export async function emulateAccountsAfter(url: string, call: { from: Hex; to: Hex; data: Hex; value?: Hex }, payer: string, pre: readonly TransactionInstruction[], f: typeof fetch): Promise<AccountMeta[]> {
  const body = { from: call.from, to: call.to, data: call.data, ...(call.value ? { value: call.value } : {}) };
  const params: unknown[] = pre.length > 0 ? [body, payer, { preInstructions: pre.map(preInstructionWire) }] : [body, payer];
  const res = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "rome_emulateCallAccounts", params }) });
  const json = (await res.json()) as { result?: { pubkey: string; is_signer: boolean; is_writable: boolean }[]; error?: { code: number; message: string } };
  if (json.error) throw new ProxyAnswered(json.error.code, `rome_emulateCallAccounts: ${json.error.message} (code ${json.error.code})`);
  if (!Array.isArray(json.result)) throw new Error("rome_emulateCallAccounts: no account list in the answer");
  return json.result.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.is_signer, isWritable: a.is_writable }));
}

/** What a fold carries: the native instructions that run first, then the Rome calls in order (each at the next nonce), then the flat fee. */
export interface FoldParts {
  /** Native instructions ahead of the calls (the fund-in, the wallet's token account). Discovery of every call is told about all of them. At most 8 (the proxy's bound). */
  pre: TransactionInstruction[];
  calls: CallInput[];
  /** The flat bridge fee, after the calls so a failed call takes none. */
  fee?: { lamports: string; recipient: string };
  /** Runs first: waits for the effect of earlier steps that the first discovery reads. */
  before?: () => Promise<void>;
}

/** The proxy's bound on instructions ahead of a call. */
export const MAX_PRE_INSTRUCTIONS = 8;

/**
 * A fold built and ready for the wallet: nothing has been signed. `callIndex` is the last Rome call's index among the top-level instructions (the number of instructions ahead of
 * it), never taken as 0: it is what its EVM hash carries (oneSignature.ts unsignedCallHash). `callIndexes` lists every call's.
 */
export interface FoldedCall extends OneSignatureCall {
  callIndex: number;
  callIndexes: number[];
}

/**
 * Everything before the wallet is asked, for a fold: the calls' gas and fees, their accounts (each asked over the state the instructions ahead of it leave), the nonce and a
 * blockhash, then the one message, measured. Throws FoldRefused (nothing signed) when it cannot ride in one transaction, a UserFacingError for a read that did not answer or a part
 * that is not the wallet's own.
 */
export async function prepareFold(c: LaneCtx, p: FoldParts): Promise<FoldedCall> {
  if (p.calls.length === 0) throw new Error("A fold carries at least one Rome call.");
  if (p.pre.length > MAX_PRE_INSTRUCTIONS) throw new FoldRefused(`${p.pre.length} instructions ahead of the call, over the proxy's ${MAX_PRE_INSTRUCTIONS}`, false);
  if (p.before) {
    try {
      await p.before();
    } catch (e) {
      throw e instanceof UserFacingError ? e : phaseError("earlier", e);
    }
  }
  const payer = c.signer.payer;
  const from = syntheticAddress(payer);
  const read = boundedFetch(c.fetchImpl ?? fetch);
  const sized = p.calls.map((call) => {
    const value = BigInt(call.value);
    return { call, value, body: { from, to: call.to as Hex, data: call.data as Hex, ...(value > 0n ? { value: toHex(value) } : {}) } };
  });
  const [fees, lists, nonce, blockhash] = await Promise.all([
    Promise.all(sized.map((s) => sizeFees(c.proxyUrl, s.body, read, p.pre.length > 0 ? FOLD_GAS_LIMIT : undefined))).catch(romeDidNotAnswer),
    Promise.all(sized.map((s) => emulateAccountsAfter(c.proxyUrl, s.body, payer.toBase58(), p.pre, read))).catch((e: unknown) => {
      // The proxy answered and said no (it does not list the accounts, the instructions ahead of the call fail, the call reverts): this fold cannot be made. Not answering is a different failure.
      if (e instanceof ProxyAnswered) throw new FoldRefused(e.message, false, e);
      return romeDidNotAnswer(e);
    }),
    nextNonce(c, from).catch(romeDidNotAnswer),
    latestBlockhash(c),
  ]);
  try {
    const programId = new PublicKey(c.programId);
    const treasure = treasureWallet(c.programId, c.chainId, 0);
    const calls = sized.map((s, i) => buildDoTxUnsigned({
      programId,
      unsignedRlp: buildUnsignedEip1559Rlp({
        chainId: c.chainId, nonce: nonce + BigInt(i), maxPriorityFeePerGas: fees[i]!.maxPriorityFeePerGas, maxFeePerGas: fees[i]!.maxFeePerGas, gasLimit: fees[i]!.gasLimit,
        to: s.call.to as Hex, data: s.call.data as Hex, ...(s.value > 0n ? { value: s.value } : {}),
      }),
      accounts: withTreasure(lists[i]!, treasure),
    }));
    const instructions = [...p.pre, ...calls, ...(p.fee ? [feeInstruction(payer, p.fee)] : [])];
    const message = fitted(compileV1({ payer, instructions, recentBlockhash: blockhash, priorityFeeLamports: WALLET_GUARDS_PRIORITY_FEE_LAMPORTS }), c.walletGuards === true);
    const callIndexes = calls.map((_, i) => p.pre.length + i);
    return { message, callIndex: callIndexes.at(-1)!, callIndexes };
  } catch (e) {
    if (e instanceof TooBigForOne) throw new FoldRefused(e.message, true, e);
    throw e instanceof UserFacingError ? e : phaseError("build", e);
  }
}

const isRomeCall = (s: StepView) => s.kind === "rome-call-from-solana";
const isNative = (s: StepView) => s.kind === "solana-instructions";

/** What a signed fold gives back: the EVM hash of its last Rome call. */
export type FoldResult = { folded: false } | { folded: true; hash: string };

/**
 * Signs a group of steps (native steps first, then Rome calls) as one transaction: the one prompt. `{ folded: false }` when the fold was refused before the wallet was asked (nothing
 * signed, nothing sent): the caller signs the steps one by one. A failure after the wallet is asked is thrown as one call's would be (PossiblySent for a send that may have landed).
 * `before` waits (before discovery) for the effect of the steps ahead of the group.
 */
export async function sendFoldedGroup(c: LaneCtx, group: StepView[], limits: StepLimits, before?: () => Promise<void>): Promise<FoldResult> {
  const natives = group.filter(isNative);
  const romes = group.filter(isRomeCall);
  // The group's own order is the transaction's: native steps first, then the calls. A group that is not in that shape is not folded.
  const shaped = group.length > 1 && natives.length + romes.length === group.length && romes.length > 0 && group.slice(0, natives.length).every(isNative);
  if (!shaped) throw new RowError("E6b");
  const pre: TransactionInstruction[] = [];
  for (const step of natives) {
    if (!step.params) throw new RowError("E6b");
    pre.push(...(await solanaStepInstructions(c, step.params, limits)));
  }
  const calls = romes.map((s): CallInput => {
    if (!s.to || !s.data) throw new RowError("E6b");
    return { to: s.to, data: s.data, value: s.value };
  });
  // The flat fee rides with the send only.
  const send = romes.find((s) => s.id === "send");
  let built: FoldedCall;
  try {
    built = await prepareFold(c, { pre, calls, ...(send?.fee ? { fee: send.fee } : {}), ...(before ? { before } : {}) });
  } catch (e) {
    if (e instanceof FoldRefused) {
      console.warn("These steps cannot be signed together; signing them one by one.", e);
      return { folded: false };
    }
    throw e;
  }
  return { folded: true, hash: await sendOneSignature(c, built, { send: send !== undefined }) };
}
