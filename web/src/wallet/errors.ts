// What a wallet, the SDK or the network threw, as the page's plain words. The words are the table's (errors/table.ts), the classes are errors/classes.ts, the reading is errors/explain.ts. This file keeps the names the wallet code
// has always imported. The raw error goes to the console, where a developer can read it. Pure and tiny: the first page uses it too.
import { sayRow } from "../errors/classes";
import type { Params } from "../errors/table";

export {
  ApiFailure, isDeliberateReject, NotPrepared, maybeLanded, OneSignatureUnavailable, PossiblySent, RowError, TooBigForOne, UserFacingError, WalletFailed, WalletRefused, WalletRewriteRefused,
} from "../errors/classes";
export { explain, friendlyError, isRejected, solanaErrorRow, type Ctx } from "../errors/explain";
export { phaseError } from "../errors/classes";

/** The lines of the wallet's own wait states, as the table says them, for a screen that has no wallet's name to give. */
const line = (id: "A41" | "A42" | "A43", p: Params = {}): string => sayRow(id, p) ?? "";
export const walletSlow = (wallet?: string): string => line("A41", wallet ? { wallet } : {});
export const walletFlagged = (wallet?: string): string => line("A42", wallet ? { wallet } : {});
export const walletAgain = (wallet?: string): string => line("A43", wallet ? { wallet } : {});
export const WALLET_SLOW = walletSlow();
export const WALLET_FLAGGED = walletFlagged();
export const WALLET_AGAIN = walletAgain();
