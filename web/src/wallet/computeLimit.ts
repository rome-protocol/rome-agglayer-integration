// The compute-unit limit of an app-built Rome-call transaction, sized from the call's own simulation (with the wallet-guards switch on):
// the units the simulation used plus a margin, never above Solana's per-transaction maximum. A flat full budget costs the person more than the call needs (some wallets
// price their priority fee by the limit), so with the guards on the limit is the call's need; where no simulation can be made the flat limit stays (a safe value).
/** Solana's per-transaction compute-unit maximum. */
export const MAX_COMPUTE_UNIT_LIMIT = 1_400_000;
/** The margin over the simulated units: 5 percent and at least this many. */
export const COMPUTE_MARGIN_MIN = 10_000;
export const COMPUTE_MARGIN_PERCENT = 5;

/**
 * What a wallet's two appended Lighthouse assertions use inside our limit. A mainnet wallet that keeps our limit when our 1-lamport fee is present appends AssertAccountInfoMulti and
 * AssertTokenAccountMulti, which the guard accepts and which run in the same limit; the simulation of our message does not include them. Sampled on mainnet they used 666 to 7,698 units
 * each, so this fixed allowance (about 2,000 lamports at 0.1 lamport per unit for a wallet that prices its fee by the limit, nothing for one that does not) keeps the margin for state drift whole on a small call.
 */
export const LIGHTHOUSE_COMPUTE_ALLOWANCE = 20_000;

/** What the transaction needs to run: the simulated units plus the Lighthouse allowance plus the margin, at most 1,400,000. This is the limit the page signs and the floor below which a wallet may not lower it. */
export function sizedComputeLimit(simulatedUnits: number): number {
  const units = Math.ceil(simulatedUnits);
  return Math.min(MAX_COMPUTE_UNIT_LIMIT, units + LIGHTHOUSE_COMPUTE_ALLOWANCE + Math.max(COMPUTE_MARGIN_MIN, Math.ceil((units * COMPUTE_MARGIN_PERCENT) / 100)));
}
