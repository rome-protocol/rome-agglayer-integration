import type { AutoClaimDepositSettings } from "../config.js";
import { worthClaiming } from "../worker/autoclaim.js";
import type { TokenService } from "./tokens.js";

/** AGGLAYER_AUTOCLAIM_DEPOSITS: the dust floor's settings, and whether Rome's bridge maps the origin token (a first claim of an unmapped token is the sender's). */
export interface AutoClaimRule {
  settings: AutoClaimDepositSettings;
  mapped(originNetwork: number, originToken: string): Promise<boolean>;
  /** The book has stopped the token's route, as the worker reads it (worker/main.ts: whenever a book is set up, whatever AGGLAYER_CLAIM_GUARDS says). Absent: no book, nothing is stopped. A read that fails throws. */
  stopped?(originNetwork: number, originToken: string): Promise<boolean>;
}

const ETH_ORIGIN = "0x0000000000000000000000000000000000000000";

/**
 * The worker will claim this deposit by value: a mapped token whose amount passes the same valuation as the worker's (worker/autoclaim.ts worthClaiming), by the token's decimals (ETH is 18 places; any other token must be on the list, which carries the origin's decimals).
 * The one test the quote's send card and a transfer row's autoClaim both ask. Any read that fails is no.
 */
export async function workerClaims(rule: AutoClaimRule | undefined, tokens: Pick<TokenService, "byOrigin">, network: number, token: string, amount: bigint): Promise<boolean> {
  if (!rule) return false;
  try {
    if (!(await rule.mapped(network, token))) return false;
    const eth = network === 0 && token.toLowerCase() === ETH_ORIGIN;
    const decimals = eth ? 18 : (await tokens.byOrigin(network, token))?.decimals;
    return decimals !== undefined && worthClaiming(rule.settings, { network, address: token, amount, decimals }) === "ok";
  } catch {
    return false;
  }
}
