// What making a token bridgeable to Solana costs, for the guide's table: the live quote the card itself shows (GET /v1/setup/steps), never a figure written into the page. The quote needs a token, so it is
// asked for the first token of the Rome chain that waits to be made bridgeable (GET /v1/rome/tokens), once for each wallet kind (a kind with no steps is left out of the table). Read once and kept for a short while; when there is nothing to quote (no
// token waits, the setup is not open, the API cannot be asked) there are no figures and the page leaves the table out.
import type { ChainView } from "../app/api";
import { loadRomeTokens, type RomeListToken } from "../addtoken/romeTokens";
import { loadRomeSetupSteps, type SetupAnswer } from "../setup/api";
import { approxSol, approxUsdc, costOf, signaturesOf } from "../setup/model";

/** One wallet kind's figures, as numbers without the coin (the table adds it): the setup fee, the network fees and the total, and how many times the wallet signs without a logo. */
export interface CostFigures { fee: string; network: string; total: string; signatures: number }
/** `solana` is null when the API gives a Solana wallet no steps (the setup by Solgate and the Solana relay are off): the table then has the EVM column alone. */
export interface GuideCosts { evm: CostFigures; solana: CostFigures | null }

/** How long the figures are kept: the fees move with gas, but a guide page does not need them to the second. */
export const GUIDE_COSTS_TTL_MS = 60_000;

type Open = Extract<SetupAnswer, { open: true }>;
const addressOf = (t: RomeListToken): string => t.address;
const isEligible = (a: SetupAnswer): a is Open => a.open && a.state === "eligible" && a.steps.length > 0;

/** The figures of one answer, written as the card writes them (the fee as it is, the rest to the eye). */
export function costFigures(a: Open): CostFigures {
  const c = costOf(a);
  const approx = c.coin === "USDC" ? approxUsdc : approxSol;
  // A step the API could not price yet has no figure: the table says so rather than adding a number the proxy has not given.
  if (c.unpriced) return { fee: String(c.fee), network: "at each step", total: c.fee > 0 ? `≈ ${approx(c.fee)} + network fee` : "at each step", signatures: signaturesOf(a, false) };
  return { fee: String(c.fee), network: `≈ ${approx(c.network)}`, total: `≈ ${approx(c.total)}`, signatures: signaturesOf(a, false) };
}

export interface CostDeps { f?: typeof fetch }

async function read(rome: ChainView, f: typeof fetch): Promise<GuideCosts | null> {
  try {
    const page = await loadRomeTokens({ network: rome.networkId, limit: 50 }, f);
    const waiting = page.tokens.find((t) => t.state === "eligible");
    if (!waiting) return null;
    const [evm, solana] = await Promise.all((["evm", "solana"] as const).map((wallet) => loadRomeSetupSteps({ network: rome.networkId, token: addressOf(waiting), wallet }, f)));
    return evm && isEligible(evm) ? { evm: costFigures(evm), solana: solana && isEligible(solana) ? costFigures(solana) : null } : null;
  } catch {
    return null;
  }
}

const kept = new Map<number, { at: number; costs: Promise<GuideCosts | null> }>();

/** The figures for a Rome chain, from the live quote; null when there is none. The same answer is shared by readers who ask together and kept for GUIDE_COSTS_TTL_MS. */
export function loadGuideCosts(rome: ChainView | null, d: CostDeps = {}): Promise<GuideCosts | null> {
  if (!rome) return Promise.resolve(null);
  const now = Date.now();
  const have = kept.get(rome.networkId);
  if (have && now - have.at < GUIDE_COSTS_TTL_MS) return have.costs;
  const costs = read(rome, d.f ?? fetch);
  kept.set(rome.networkId, { at: now, costs });
  return costs;
}

/** Forgets what was kept (tests). */
export const resetGuideCosts = (): void => kept.clear();
