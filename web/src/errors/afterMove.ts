// Where the funds are when a run stops after a step that already moved them. A line that says "Nothing was sent" or "did not move" is false then: the whole amount left the wallet for
// the wallet's Rome account (the fund-move step of a Solana wallet's send), or a split Receive claimed it into that account. The line says where the funds are and what to do next.
import type { Params } from "./table";

/** What already moved before the failure: "fund" (a send's fund-move step landed; the send did not), "claim" (a split Receive's claim landed; the move to the wallet did not). */
export type MovedIn = "fund" | "claim";

const SENTENCES = /\s*(?:Nothing was sent\.|Nothing moved\.|Your (?:tokens|\S+) did not move; only the network fee was spent\.|Sign a new one\.)/g;

/** A clause that ends its sentence with ", so nothing was sent." (the wallet-guard refusal, A40): the sentence then ends at the comma. */
const CLAUSE = /,\s*so nothing was sent\./g;

/** The sentence that says where the funds are. */
export function whereTheyAre(moved: MovedIn, p: Params): string {
  const what = p.amt && p.sym ? `${p.amt} ${p.sym}` : p.sym ? `Your ${p.sym}` : "Your tokens";
  return moved === "fund"
    ? `${what} is in your Rome account, not sent. Bridge again to send it.`
    : `${what} is claimed to your Rome account, not yet in your wallet. Move it from this transfer.`;
}

/** The line with its "nothing moved" sentences replaced by where the funds are; a line without one gets the sentence added. */
export function afterMove(message: string, moved: MovedIn, p: Params): string {
  if (message === "") return message;
  const where = whereTheyAre(moved, p);
  const text = message.replace(CLAUSE, ".");
  const hit = text !== message || message.match(SENTENCES) !== null;
  const kept = text.replace(SENTENCES, "").trim();
  return hit ? `${kept} ${where}`.trim() : `${message} ${where}`;
}
