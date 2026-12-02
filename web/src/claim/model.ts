// What the claim and move buttons say and when they show. Pure: no fetch, no React.
import type { ChainView, TransferView } from "../app/api";
import { NATIVE_SOL_MINT } from "../app/balances";
import { ARRIVED, claimsByHand, isTerminal, safeLink, toMove } from "../status/model";

/** claim: ready to claim on a chain the person claims on themselves (with Receive on, Rome too, for an EVM wallet). move: arrived for a Solana wallet, to be moved into it. receive: arrived for a Solana wallet that claims it itself (the Receive switch): the claim, the move and the fee in one approval. */
export type ClaimKind = "claim" | "move" | "receive";

/** Whether this EVM wallet is the recipient the record names (any letter case). */
export const sentTo = (t: TransferView, evm: string | null | undefined): boolean => !!evm && !!t.recipient && evm.toLowerCase() === t.recipient.toLowerCase();

/** `receive`: the API's Receive switch. Off, an arrived transfer into Rome offers nothing until the worker has claimed it, as it always did. On, a Solana wallet receives and an EVM wallet claims with the same button an Ethereum claim has. */
export function claimKind(t: TransferView, chains: ChainView[] | null | undefined, receive = false, evm?: string | null): ClaimKind | null {
  // A token the book has stopped has no claim to offer (AGGLAYER_CLAIM_GUARDS): the row says why instead.
  if (t.stopped) return null;
  // A Receive already on the chain (the API's `recording`) is never offered again, nor as a Move: the worker's record catches up and changes nothing the person can do.
  if (t.recording === true) return null;
  if (toMove(t)) return "move";
  // A message is claimed by anyone: the bridge lets any wallet send the claim, its receiver is a contract (never the connected wallet) and the worker never claims one. So a ready message to Rome is offered to whoever sees it, Receive on or off.
  if (t.message && t.status === "ready_to_claim" && chains?.find((c) => c.networkId === t.destination?.networkId)?.kind === "rome") return "claim";
  if (receive && t.status === "ready_to_claim" && t.toSolanaWallet === true) return "receive";
  const to = t.destination;
  // The worker no longer claims on Rome with Receive on, so an EVM wallet's arrived transfer is claimed from its own wallet, paid in Rome gas: offered to the connected wallet the transfer was sent to.
  if (receive && t.status === "ready_to_claim" && sentTo(t, evm) && to && chains?.find((c) => c.networkId === to.networkId)?.kind === "rome") return "claim";
  return t.status === "ready_to_claim" && to && claimsByHand(chains?.find((c) => c.networkId === to.networkId)) ? "claim" : null;
}

/** A deposit ready to claim into a Rome chain that only the recipient's own EVM wallet can claim (Receive on), and the connected wallet (or none) is not it: the worker does not claim it and this wallet has no button. */
export function claimOfOtherWallet(t: TransferView, chains: ChainView[] | null | undefined, receive: boolean, evm: string | null | undefined): boolean {
  if (!receive || t.status !== "ready_to_claim" || t.stopped || t.recording === true || t.message || t.toSolanaWallet === true || !t.recipient || sentTo(t, evm)) return false;
  return chains?.find((c) => c.networkId === t.destination?.networkId)?.kind === "rome";
}

/** Whether the record shows this claim, move or Receive as landed: a claim once it is no longer ready to claim, a move once nothing is left to move, a Receive once the tokens are in the wallet. The worker records it by watching the chain, so the page reads the record, as Activity does. */
export const landed = (kind: ClaimKind, t: TransferView): boolean => (kind === "claim" ? t.status !== "ready_to_claim" : kind === "move" ? !toMove(t) : isTerminal(t));

/** What a click's `done` line is about. `waiting`: signed, the record does not show it yet. `slow`: still not shown after the page gave up following it. `landed`: the record shows it. */
export type Track = "waiting" | "slow" | "landed";

/** A signed claim or move the record does not show yet: the person has nothing more to do here and can leave. */
export const leaveable = (ui: { kind: string; track?: Track }): boolean => ui.kind === "done" && (ui.track === "waiting" || ui.track === "slow");

/** A signed claim or move whose state the page follows: the way to Activity is offered. */
export const followed = (ui: { kind: string; track?: Track }): boolean => ui.kind === "done" && ui.track !== undefined;

/** The status word Activity shows for a transfer whose claim or move was signed here while the record still shows it waiting, or null: the same story the Claim row tells. */
export function sentWord(t: TransferView, ui: { kind: string; track?: Track }): string | null {
  if (!leaveable(ui)) return null;
  return t.status === "ready_to_claim" ? ARRIVED : null;
}

export const claimLabel = (t: TransferView, kind: ClaimKind): string => (kind === "receive" ? "Claim on Solana" : kind === "move" ? "Move to my wallet" : `Claim on ${t.destination?.name ?? "the destination"}`);

/** The line for a claim the API says was made already: a finished transfer Arrived on its chain, and a Solana wallet's transfer is Ready to move (its tokens still wait for their move, so it is not Arrived; the word is the status word of that state). */
export const alreadyLine = (t: TransferView): string => (t.toSolanaWallet === true ? SAY.readyToMove : SAY.alreadyArrivedOn(t.destination?.name ?? "the destination"));

/**
 * A Solana wallet's SOL that comes back from another chain arrives as wrapped SOL, the SPL token, by design: a transfer into a Solana wallet whose token is the wrapped SOL mint (`mint`, the listed token's, found by the same lookup the rows use).
 *
 */
export const arrivesAsWrappedSol = (t: Pick<TransferView, "toSolanaWallet" | "direction">, mint: string | null | undefined): boolean => t.toSolanaWallet === true && t.direction !== "out" && mint === NATIVE_SOL_MINT;

/** What a click shows once it has nothing to sign or has finished. */
export const SAY = {
  /** The line under the Arrived card and a done Claim row of wrapped SOL (no wallet is named). */
  wrappedSol: "Arrived as wrapped SOL. To get SOL, unwrap it in your Solana wallet.",
  checking: "Checking your wallet and the fee.",
  moved: "Arrived.",
  claimedOn: (chain: string) => `Arrived on ${chain}.`,
  leave: "You can leave. Follow it in Activity.",
  openActivity: "Open Activity",
  received: "Arrived.",
  /** A transfer the chain already records as complete, or as claimed: the API's state, in the page's words. */
  complete: "Arrived.",
  /** Claimed and not delivered yet (the tokens of a Solana wallet's transfer still wait for their move): the status word of that state, never a place and never a finished state. */
  readyToMove: "Ready to move.",
  alreadyArrivedOn: (chain: string) => `Already arrived on ${chain}.`,
  /** The Solana wallet's own claim is on the chain (from this page or another): its one signature put the tokens in the wallet, so it reads as done; the record catches up in the background. */
  recording: "Arrived.",
} as const;

/** A done state that came from the API's `recording` answer: the page did not sign it, so a later read that shows the tokens still to move (`claimed`, no `recording`) takes it back and Move is offered again. */
export const recordedOnly = (ui: { kind: string; recorded?: true; inWallet?: true }): boolean => ui.kind === "done" && ui.recorded === true;

/** Whether a read of the transfer takes back a state the page held from a `recording` answer: it now shows a move still to do. */
export const takesBack = (t: TransferView, ui: { kind: string; recorded?: true; inWallet?: true }): boolean => recordedOnly(ui) && t.recording !== true && toMove(t);

/** The transfer without the record's `recording` mark (the page knows better). */
export const withoutRecording = (t: TransferView): TransferView => { const rest: TransferView = { ...t }; delete rest.recording; return rest; };

/** The page's own error from a split Receive whose claim landed in the Rome account and whose move failed: the one page state that outranks the record's `recording` mark. */
export const inRome = (ui: { kind: string; inRome?: true }): boolean => ui.kind === "error" && ui.inRome === true;

/** A Receive or a Move the page signed and saw confirmed: the tokens are in the person's wallet, whatever the record still shows (it catches up in the background). */
export const inWallet = (ui: { kind: string; inWallet?: true }): boolean => ui.kind === "done" && ui.inWallet === true;

/**
 * The transfer as the page shows it once its own Receive or Move is confirmed: received, with that transaction as its last stage (the signed Solana transaction's link, when the page has it). The record's own stages are kept; one
 * the worker wrote for `received` keeps its time and any link it has. Any other state of the click leaves the record as it is.
 */
export function arrivedHere(t: TransferView, ui: { kind: string; inWallet?: true; link?: string; signature?: string }, now: number = Date.now()): TransferView {
  if (!inWallet(ui)) return t;
  const stages = t.stages ?? [];
  const had = stages.find((s) => s.status === "received");
  // The page knows this transfer is received: the record's `recording` mark (it has not caught up) no longer says anything.
  const rest: TransferView = { ...t };
  delete rest.recording;
  const stage = { status: "received" as const, txHash: ui.signature ?? had?.txHash ?? null, at: had?.at ?? new Date(now).toISOString(), explorerUrl: safeLink(ui.link) ?? had?.explorerUrl ?? null };
  return { ...rest, status: "received", needsAttention: false, stages: [...stages.filter((s) => s.status !== "received"), stage] };
}
