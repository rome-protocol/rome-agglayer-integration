// The account-level checks, with AGGLAYER_TOKEN2022_OUT on: before the steps of a send, a Move and a Receive are built, the token accounts at their
// two ends are read, and a step that cannot work stops with a plain line instead of failing after it is signed.
// frozen a frozen account at either end stops the step, and the answer names the issuer (the mint's freeze authority) to link. The ends are the wallet's account, the Rome account and the wrapper's escrow: a send moves into the
// escrow, a release (a claim of a token coming home) moves out of it, and a frozen escrow stops both.
// memo required the account the tokens move INTO needs a memo before each transfer. The design has the step add one; it cannot: every move of tokens on Rome is the Rome program's own call, Token-2022 reads a memo only at the
// same call depth as the transfer, and a memo in the wallet's transaction is not at that depth. So the step stops, until the memo case shows a way.
// CPI guard the account the tokens move OUT OF has its CPI guard on, which blocks a transfer made by a call; Rome's program moves them by one. The step stops.
import { getCpiGuard, getMemoTransfer, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, unpackAccount } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import type { SolanaAccount } from "./reader.js";

/**
 * The steps that are checked: the fund move (wallet into its Rome account), the Move (Rome account out to the wallet, and a Receive's move), a send (the Rome account's tokens into the wrapper's escrow) and a release (the escrow's tokens out to the
 * recipient's Rome account: a claim of a token coming home, and a Receive's claim).
 */
export type G10Step = "fund-move" | "move" | "send" | "release";
export interface AccountState { frozen: boolean; memoRequired: boolean; cpiGuard: boolean }
export const G10_CODES = ["account_frozen", "memo_required", "cpi_guard_on"] as const;
export type G10Code = (typeof G10_CODES)[number];
/** The three places a token account can be: the wallet's own, the Rome account's, and the wrapper's escrow (the token account of the wrapper's own Rome account: where the bridged tokens of a Solana-born token are held). */
export type End = "wallet" | "rome" | "escrow";
export interface G10Stop { code: G10Code; where: End }
/** The ends of a step: the wallet's own token account, the Rome account's and the wrapper's escrow. A missing account (null or absent) is checked for nothing. */
export interface Ends { wallet?: AccountState | null | undefined; rome?: AccountState | null | undefined; escrow?: AccountState | null | undefined }

/** A token account's state, from its bytes: frozen, memo transfers required, CPI guard locked. Null when there is no account (or it is no token account). */
export function accountStateOf(account: SolanaAccount | null): AccountState | null {
  if (!account) return null;
  const program = account.owner === TOKEN_PROGRAM_ID.toBase58() ? TOKEN_PROGRAM_ID : account.owner === TOKEN_2022_PROGRAM_ID.toBase58() ? TOKEN_2022_PROGRAM_ID : null;
  if (!program) return null;
  try {
    const a = unpackAccount(PublicKey.default, { data: account.data, owner: program, executable: false, lamports: 0 }, program);
    return { frozen: a.isFrozen, memoRequired: getMemoTransfer(a)?.requireIncomingTransferMemos === true, cpiGuard: getCpiGuard(a)?.lockCpi === true };
  } catch {
    return null;
  }
}

/** Where tokens come from and go to in each step. */
const ROLES: Record<G10Step, { source: End; destination: End }> = {
  "fund-move": { source: "wallet", destination: "rome" },
  move: { source: "rome", destination: "wallet" },
  send: { source: "rome", destination: "escrow" },
  release: { source: "escrow", destination: "rome" },
};

/** The first thing that stops a step, or null: frozen at the source, frozen at the destination, a memo the destination needs, the CPI guard of the source. */
export function g10Stop(step: G10Step, ends: Ends): G10Stop | null {
  const { source, destination } = ROLES[step];
  const at = (end: End): AccountState | null | undefined => ends[end];
  if (at(source)?.frozen) return { code: "account_frozen", where: source };
  if (at(destination)?.frozen) return { code: "account_frozen", where: destination };
  if (at(destination)?.memoRequired) return { code: "memo_required", where: destination };
  if (at(source)?.cpiGuard) return { code: "cpi_guard_on", where: source };
  return null;
}

/** What each stop says, plainly: a fact and the way on, never a Rome mechanism. */
export function stopWords(stop: G10Stop): string {
  const whose = stop.where === "wallet" ? "Your wallet's" : stop.where === "rome" ? "Your Rome" : "The token's own";
  switch (stop.code) {
    case "account_frozen": return stop.where === "escrow" ? "This token's account on Rome is frozen by its issuer, so it cannot move." : `${whose} token account for this token is frozen by its issuer, so it cannot move.`;
    case "memo_required": return `${whose} token account for this token needs a memo on every transfer in, which a transfer made here cannot carry.`;
    case "cpi_guard_on": return stop.where === "escrow" ? `${whose} token account for this token has its CPI guard on, which blocks the move.` : `${whose} token account for this token has its CPI guard on, which blocks the move. Turn it off in your wallet to move it.`;
  }
}
