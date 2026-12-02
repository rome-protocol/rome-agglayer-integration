// What a setup is started with, and what is done with the token once it is set up, as plain functions.
import type { ChainView, TokenOrigin } from "../app/api";
import type { Wallets } from "../app/bridgeModel";
import { romeChainsOf, romeChosen, romeNameOf } from "../app/rome";
import type { OriginToken } from "../newscreens/origin";
import type { SetupAnswer } from "../setup/api";
import type { SetupCtx } from "../setup/run";
import { evmNetworkOf } from "../app/networks";
import { originName } from "./romeModel";

type Lane = "evm" | "solana";
type Open = Extract<SetupAnswer, { open: true }>;

/** What the steps under way are started with: the Rome copy as the token, the Rome chain as its chain, where it was born as the origin. */
export interface RomeRun {
  found: OriginToken;
  chain: ChainView;
  origin: TokenOrigin;
  /** The home chain's name for "comes from". */
  comesFrom: string;
  answer: Open;
  lane: Lane;
  /** The token has no copy on the Rome chain yet (factory v8): its steps are asked for again by the origin. */
  byOrigin?: boolean;
}

/**
 * The run for an answer, or null when there is nothing to run: a token with no steps left, an answer for the other payer's kind or another Rome chain, no wallet connected to pay, or an answer that
 * carries no values or no origin (the calls need both).
 */
export function runOf(answer: SetupAnswer, o: { rome: ChainView; chains: ChainView[] | null; lane: Lane; wallets: Wallets; byOrigin?: boolean }): RomeRun | null {
  if (!answer.open || (answer.state !== "eligible" && answer.state !== "pending" && answer.state !== "set_up") || answer.steps.length === 0) return null;
  if (answer.wallet !== o.lane || !o.wallets[o.lane] || answer.romeNetwork !== o.rome.networkId || !answer.meta || !answer.origin) return null;
  const { name, symbol, decimals } = answer.meta;
  return { found: { address: answer.romeToken, name, symbol, decimals, balance: null }, chain: o.rome, origin: answer.origin, comesFrom: originName(o.chains, answer.origin.network), answer, lane: o.lane, ...(o.byOrigin && { byOrigin: true }) };
}

/** The Rome chain a run signs on and asks again about: the run's own, by its network id and chain id, named as the list names it (Rome when it gives no name). */
export const runRome = (run: RomeRun): SetupCtx["rome"] => ({ networkId: run.chain.networkId, name: romeNameOf(run.chain), chainId: run.chain.chainId ?? 0, evmNetwork: evmNetworkOf([run.chain], run.chain.chainId ?? null) });

/** A token set up in this visit, by its Rome chain and its address there: the same address on another Rome chain is another token. */
export const madeKey = (networkId: number, address: string): string => `${networkId}:${address.toLowerCase()}`;
/** The list without the tokens set up in this visit on this Rome chain (the index catches up with them later). */
export const withoutMade = <T extends { address: string }>(tokens: readonly T[], made: readonly string[], networkId: number): T[] => tokens.filter((t) => !made.includes(madeKey(networkId, t.address)));

/** What the bridge does with the token just set up: its Solana token on the form, sent from where it was born (when that is an AggLayer chain on the list), through the Rome chain the setup was on. */
export function sendHandoff(t: { mint: string; originNetwork?: number | undefined }, romeNetworkId: number, chains: ChainView[] | null): { mint: string; romeId: number; otherId: number | null } {
  const other = t.originNetwork !== undefined && chains?.some((c) => c.networkId === t.originNetwork && c.kind !== "rome") ? t.originNetwork : null;
  return { mint: t.mint, romeId: romeNetworkId, otherId: other };
}

/** The Rome chains the bridge card looks for a token's copy on: the chain the card names when one is chosen (the action is tied to it), else every Rome chain on the list. */
export const copyChains = (chains: ChainView[] | null | undefined, romeId: number | null | undefined): number[] =>
  romeChosen(chains, romeId) ? [romeId as number] : romeChainsOf(chains).map((c) => c.networkId);
