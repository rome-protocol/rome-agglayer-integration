// What the Bridge button and the line under it say about a step that is under way. One place, so every screen says the same.
import { walletAgain, walletFlagged, walletSlow } from "../wallet/errors";
import { walletNameOf } from "../errors/context";
import type { SigningState as Signing } from "./run";

/** The button's words for a step: getting it ready, then the wallet (from the moment it is asked), then sending what it signed. */
export function signingLabel(s: Signing): string {
  if (s.phase === "wallet") return `Confirm in your wallet (${s.index} of ${s.total})`;
  if (s.phase === "sending") return `Sending step ${s.index}…`;
  return `Getting step ${s.index} ready…`;
}

/** The plain line under the button once the wallet has been asked for a while and has not opened the request, or (first) when it is asked a second time because the first request expired or was refused in a moment; null otherwise. */
export function slowNote(s: Signing): string | null {
  if (s.phase !== "wallet") return null;
  const wallet = walletNameOf();
  if (s.again) return walletAgain(wallet);
  if (s.flagged) return walletFlagged(wallet);
  return s.slow ? walletSlow(wallet) : null;
}
