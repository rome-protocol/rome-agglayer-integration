// A token that has landed on a Rome chain and may have no path into Solana yet. Pure: no fetch, no React.
import type { ChainView, TransferView } from "../app/api";
import { landedSymbolOf } from "../status/model";

/** What the Claim row, the Activity row and the arriving view need to ask the API where the token is on the Rome chain. */
export interface Landed {
  /** The Rome chain the transfer went to, as the chain list has it. */
  chain: ChainView;
  /** Where the record says the token was born (the API's copy lookup is by origin). */
  origin: { network: number; token: string };
  /** The symbol the record gives, or null. */
  symbol: string | null;
}

/**
 * The Rome chain a token has landed on, or null when the transfer has not (it is still on its way, goes out, goes to another kind of chain or to a Solana wallet) or the record does not say where the token was born.
 * `justClaimed`: the person's claim was sent from this page; the record is a step behind it, and the token is on the Rome chain in a moment. A token born on that Rome chain has no copy to make.
 */
export function landedOnRome(t: TransferView, chains: readonly ChainView[] | null | undefined, justClaimed = false): Landed | null {
  if (t.direction === "out" || t.toSolanaWallet === true) return null;
  if (!justClaimed && t.status !== "claimed" && t.status !== "received") return null;
  const chain = chains?.find((c) => c.networkId === t.destination?.networkId && c.kind === "rome");
  const network = t.token?.originNetwork;
  const token = t.token?.address;
  if (!chain || network === undefined || !token || network === chain.networkId) return null;
  return { chain, origin: { network, token }, symbol: landedSymbolOf(t) };
}
