// "Update": tokens that arrived at an EVM wallet before their token was set up. The API's update route lists the steps (none when there is nothing to update);
// this file finds which tokens are worth asking about and says what the button does. Pure apart from `findUpdates`' two reads, which come in.
import { isForeign, type StepView, type TokenEntry, type TransferView } from "../app/api";

/** What each Update row says of its token, and what Update does (the line under the Updates heading). */
export const UPDATE_SUB = "Solana wallet version";
export const UPDATE_ALL_LINE = "Turns each token into its Solana wallet version. One signature each.";
export const UPDATED_LINE = "Updated.";
/** When the API lists no steps: nothing was sent, so nothing waits for confirmation. */
export const NOTHING_TO_UPDATE_LINE = "Already up to date.";

/** The key of an update row in the claim buttons' state, apart from every transfer id. */
export const updateId = (t: Pick<TokenEntry, "address">): string => `update:${t.address}`;

/**
 * The listed tokens born elsewhere that this wallet received on Rome (an EVM wallet's inbound transfers), each once. Only those can hold a token's earlier form.
 * With no such token on the list (the switch is off) there is nothing to ask.
 */
export function updateCandidates(transfers: TransferView[], tokens: TokenEntry[], romeNetworkId: number | null): TokenEntry[] {
  const foreign = tokens.filter(isForeign);
  if (foreign.length === 0 || romeNetworkId === null) return [];
  const out = new Map<string, TokenEntry>();
  for (const t of transfers) {
    if (t.direction !== "in" || t.destination?.networkId !== romeNetworkId || t.toSolanaWallet === true || (t.status !== "claimed" && t.status !== "received")) continue;
    const from = t.token;
    const hit = foreign.find((e) => e.originNetwork === from?.originNetwork && e.originToken?.toLowerCase() === from?.address?.toLowerCase());
    if (hit) out.set(hit.address, hit);
  }
  return [...out.values()];
}

/** The tokens this EVM wallet has something to update for: the API's update route answers steps for each candidate. A token it cannot be asked about is left out. */
export async function findUpdates(
  evm: string, tokens: TokenEntry[], romeNetworkId: number | null,
  d: { transfers(wallet: string): Promise<TransferView[]>; steps(account: string, token: string): Promise<StepView[]> },
): Promise<TokenEntry[]> {
  if (!tokens.some(isForeign) || romeNetworkId === null) return [];
  const candidates = updateCandidates(await d.transfers(evm), tokens, romeNetworkId);
  const answers = await Promise.all(candidates.map((t) => d.steps(evm, t.address).then((s) => s.length > 0, () => false)));
  return candidates.filter((_, i) => answers[i]);
}
