// The numbers on the Claim and Activity tabs, from the two lists the page keeps. Pure: no fetch, no React.
import type { TransferView } from "../app/api";
import { isTerminal, toMove } from "../status/model";
import { HISTORY_LIMIT, mergeNewest, type HistoryState } from "./list";

export { HISTORY_LIMIT };

export interface TabCounts {
  /** Transfers waiting for the person: ready to claim on an EVM chain, or arrived and ready to receive on Solana. */
  claim: number;
  /** Transfers not finished: sent, settling, ready, or claimed and not yet in the wallet. A ready one counts here and in `claim`. */
  activity: number;
  /** The list was read at its cap, so more than `claim` may wait. */
  claimMore: boolean;
  activityMore: boolean;
}

const rows = (h: HistoryState): TransferView[] => (h.kind === "ready" ? h.transfers : []);
/** A deposit whose token the book stopped has no claim to make, so it never counts as waiting: the Claim tab lists it as Paused. */
export const waiting = (t: TransferView): boolean => !t.stopped && ((t.status === "ready_to_claim" && t.recording !== true) || toMove(t));
/** A Solana wallet's claim already on the chain (`recording`) reads "Arrived": not unfinished. */
const unfinished = (t: TransferView): boolean => !isTerminal(t) && t.recording !== true;
/** Whether the list goes on past its rows: the API's next cursor says so; the row count (a full page) only stands in when the list carries no word from the API either way. */
const full = (h: HistoryState): boolean => {
  if (h.kind !== "ready") return false;
  if (h.next !== undefined && Object.keys(h.next).length > 0) return true;
  if (h.ended === true) return false;
  return h.transfers.length >= HISTORY_LIMIT;
};

/**
 * The Claim list with the messages the connected wallets sent (messagesScreens): the rows of the messages read that the list does not hold, newest first, each once (the list's own copy of a row wins, so an outbound message that is in both reads shows and counts once).
 * A list that is not read stays as it is, and so does one given no rows.
 */
export function withMessages(list: HistoryState, rows: readonly TransferView[]): HistoryState {
  if (list.kind !== "ready" || rows.length === 0) return list;
  return { ...list, transfers: mergeNewest([list.transfers, [...rows]], Infinity) };
}

/** The counts for the two tabs. A list that is not read (no wallet, loading, failed) counts nothing. */
export function pendingCounts(claim: HistoryState, activity: HistoryState, updates = 0, held: (t: TransferView) => boolean = () => false, messagesMore = false): TabCounts {
  // `held`: a row the record says is `recording` but the page knows is still to move (a split Receive's move failed here): it reads "Ready to claim" on both tabs, so both numbers count it.
  const claimed = (t: TransferView): boolean => waiting(t) || held(t);
  const open = (t: TransferView): boolean => unfinished(t) || held(t);
  return {
    // The Claim page lists a token's Update rows with the claims (one action each): the number counts every action the page lists.
    claim: rows(claim).filter(claimed).length + updates,
    activity: rows(activity).filter(open).length,
    // `messagesMore`: the read of the messages the wallet sent went on past its page (messagesScreens), so more than `claim` may wait.
    claimMore: (full(claim) && rows(claim).every(claimed)) || messagesMore,
    // A full newest list hides older rows; only when every row of it is unfinished can more unfinished ones lie past it.
    activityMore: full(activity) && rows(activity).every(open),
  };
}

/** What follows the tab's name: the number, "20+" when the list was read at its cap, nothing for 0. */
export const countLabel = (n: number, more: boolean): string | null => (n <= 0 ? null : more ? `${n}+` : String(n));

/**
 * Whether anything is on the network (sent, certified or settled): only then can a read of the lists show something new. A transfer that waits for the person (ready to claim, or ready to
 * move) or is done changes only when the person acts, and the page reads again then. The lists are read again every few seconds while so.
 */
export const inFlight = (activity: HistoryState): boolean => rows(activity).some((t) => t.status === "sent" || t.status === "certified" || t.status === "settled" || t.recording === true);
