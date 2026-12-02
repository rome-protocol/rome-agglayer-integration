// Amounts between Solana and an EVM chain move in whole Solana units. A token born on another chain keeps its own places (d) on the EVM side; its Solana mint has fewer (m, at most min(d, 9)),
// so one Solana unit is 10^(d-m) of the origin's units. The box stops at m places, Max and the shares round down to a whole unit, the limit is counted in Solana units, and a deposit sent
// from elsewhere that is not whole units gets only the whole units: the rest stays with the bridge. Pure: no fetch, no React. The adapter's own rule is contracts/src/SplAdapter.sol.
import type { TokenEntry } from "../app/api";
import { formatUnits, groupDigits } from "../app/units";

const MAX_U64 = 2n ** 64n - 1n;
const MAX_U256 = 2n ** 256n - 1n;

/** One Solana unit, in the origin's units (`scale`), and how many places the Solana mint has (`places`). */
export interface SolanaStep { places: number; scale: bigint }

/**
 * The step a token moves in, or null when it moves in the origin's units as they are: a token with no Solana mint (a pasted one, a plain ERC-20), one born on Solana, and one whose
 * mint has the origin's places (6 of 6). Only a token set up from another chain (the API sends its Solana places as `splDecimals`) has one.
 */
export function stepOf(token: Pick<TokenEntry, "mint" | "decimals" | "splDecimals"> | null | undefined): SolanaStep | null {
  if (!token || !token.mint || token.splDecimals === undefined || token.splDecimals >= token.decimals) return null;
  return { places: token.splDecimals, scale: 10n ** BigInt(token.decimals - token.splDecimals) };
}

/** How many places the amount box takes: the Solana mint's for a token with a step, the token's own for every other. */
export const placesOf = (token: Pick<TokenEntry, "mint" | "decimals" | "splDecimals">): number => stepOf(token)?.places ?? token.decimals;

/** `units` (the origin's) rounded down to a whole Solana unit; unchanged for a token with no step. */
export function roundToStep(units: bigint, token: Pick<TokenEntry, "mint" | "decimals" | "splDecimals"> | null | undefined): bigint {
  const step = stepOf(token);
  return step ? units - (units % step.scale) : units;
}

/**
 * The most a token can carry, in the origin's units: a token with a Solana mint is bound by what a Solana token account holds (a u64 of Solana units, so u64 x the step), and every
 * token by what the EVM side holds (a uint256).
 */
export function unitLimit(token: Pick<TokenEntry, "mint" | "decimals" | "splDecimals">): bigint {
  if (!token.mint) return MAX_U256;
  const limit = MAX_U64 * (stepOf(token)?.scale ?? 1n);
  return limit < MAX_U256 ? limit : MAX_U256;
}

/** The step written as a number: 0.000000001 for 9 places, 1 for none. Null for a token with no step. */
export function stepText(token: Pick<TokenEntry, "mint" | "decimals" | "splDecimals">): string | null {
  const step = stepOf(token);
  if (!step) return null;
  return step.places === 0 ? "1" : `0.${"0".repeat(step.places - 1)}1`;
}

/** The one short line the box says after a longer amount was pasted and cut to the step. Null for a token with no step. */
export function stepLine(token: Pick<TokenEntry, "mint" | "decimals" | "splDecimals">): string | null {
  const step = stepOf(token);
  if (!step) return null;
  return step.places === 0 ? "Whole numbers only on Solana." : `Up to ${step.places} decimal${step.places === 1 ? "" : "s"} on Solana.`;
}

/** The refusal of a deposit below one Solana unit: before any signature, naming where it would have arrived. */
export const tooSmallLine = (where = "Solana"): string => `Too small to arrive on ${where}.`;
/** Receive refuses a deposit below one Solana unit before any signature, and the API says the same when asked. */
export const TOO_SMALL_LINE = tooSmallLine();

/** Where a deposit's tokens land, as the lines name it: Solana for a Solana wallet, else the Rome chain by the name the record gives it. */
export const landsOn = (t: { toSolanaWallet?: boolean | undefined; destination?: { name?: string | null | undefined } | null | undefined }): string =>
  t.toSolanaWallet === true ? "Solana" : t.destination?.name?.trim() || "Rome";

/**
 * What a deposit sent from elsewhere gets, and what stays with the bridge: one plain line. `received` and `remainder` are already written in the token's places. What arrives is named as Rome or
 * Solana calls it (`receivedSymbol`: "DAI", or "roDAI" for an earlier factory's form), what stays with the bridge as the chain it came from calls it (`symbol`, "DAI").
 */
export const dustLine = (symbol: string, received: string, remainder: string, where = "Solana", receivedSymbol: string = symbol): string =>
  `You get ${received} ${receivedSymbol} on ${where}. ${remainder} ${symbol} is below one Solana unit and stays with the bridge.`;

/** What the API says arrives of a transfer or a quote: both figures in the origin's units, as decimal strings. */
export interface Arrives { amount: string; remainder: string }

export type ArrivesLine = { kind: "none" } | { kind: "dust"; line: string } | { kind: "tooSmall"; line: string };

/**
 * The line a record's figures call for: nothing when the whole deposit arrives (or the API said nothing), the dust line when a part stays with the bridge, and the refusal when
 * less than one Solana unit would arrive.
 */
export function arrivesLine(token: { symbol: string | null; decimals: number | null }, arrives: Arrives | null | undefined, where = "Solana", receivedSymbol?: string | null): ArrivesLine {
  if (!arrives || !/^\d+$/.test(arrives.amount) || !/^\d+$/.test(arrives.remainder)) return { kind: "none" };
  const received = BigInt(arrives.amount);
  const remainder = BigInt(arrives.remainder);
  if (remainder === 0n) return { kind: "none" };
  if (received === 0n) return { kind: "tooSmall", line: tooSmallLine(where) };
  if (!token.symbol || token.decimals === null) return { kind: "none" };
  return { kind: "dust", line: dustLine(token.symbol, groupDigits(formatUnits(received, token.decimals, token.decimals)), groupDigits(formatUnits(remainder, token.decimals, token.decimals)), where, receivedSymbol || token.symbol) };
}

/** What to say about an inbound deposit that is not whole Solana units, whoever receives it (a Solana wallet, or an EVM address on a Rome chain): the same line wherever the deposit is listed, naming where it lands. Nothing for any other transfer. */
export function depositArrival(t: { direction?: string; toSolanaWallet?: boolean; destination?: { name?: string | null | undefined } | null; token?: { symbol: string | null; decimals: number | null } | null; arrives?: Arrives | null | undefined; receives?: { symbol: string } | null | undefined }): ArrivesLine {
  if (t.direction !== "in") return { kind: "none" };
  return arrivesLine({ symbol: t.token?.symbol ?? null, decimals: t.token?.decimals ?? null }, t.arrives, landsOn(t), t.receives?.symbol);
}

/** The exact amount a quote says arrives, written in the token's places; null when the quote says nothing about it. */
export function arrivesText(arrives: Arrives | null | undefined, decimals: number): string | null {
  return arrives && /^\d+$/.test(arrives.amount) ? formatUnits(BigInt(arrives.amount), decimals, decimals) : null;
}
