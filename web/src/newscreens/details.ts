// Token details on the new screens (the canvas boards XIV and XV): which tokens the picker lists, what its rows say, the explorer link on an AggLayer chain.
// Plain functions of what the API tells. Switch OFF is `plainTokens`: the tokens as the page read them before details, so every screen draws what it drew, bar the logo, which is always drawn.
import type { BridgeStateValue } from "../app/BridgeState";
import type { ChainView, TokenEntry } from "../app/api";
import { explorerOf, shortAddress } from "./model";
import { tokenMatches } from "./tokenSearch";

/** Whether the deployment's token details switch is on. Not known, failed or off: no. */
export const detailsOn = (bridge: BridgeStateValue): boolean => bridge.kind === "ready" && bridge.switches.tokenDetails === true;

/** Whether the deployment's picker layout switch is on (the bounded card). Not known, failed or off: no. */
export const pickerLayoutOn = (bridge: BridgeStateValue): boolean => bridge.kind === "ready" && bridge.switches.pickerLayout === true;

/** Whether the deployment's list paging switch is on (Show more on the Tokens page, the picker and My tokens, the picker's capped balance reads). Not known, failed or off: no. */
export const listPagingOn = (bridge: BridgeStateValue): boolean => bridge.kind === "ready" && bridge.switches.listPaging === true;

/** Whether the deployment's Activity filters switch is on (the bar above Activity). Not known, failed or off: no. */
export const filtersOn = (bridge: BridgeStateValue): boolean => bridge.kind === "ready" && bridge.switches.activityFilters === true;
/** Whether the deployment's arrived actions switch is on (the Arrived card's actions row). Not known, failed or off: no, and the card is as it was. */
export const arrivedActionsOn = (bridge: BridgeStateValue): boolean => bridge.kind === "ready" && bridge.switches.arrivedActions === true;

/** The list is closed: book mode with open listing off, so a token the list does not hold cannot be carried in or set up. Not known, failed, or no book mode: open (as it was). */
export const listingClosed = (bridge: BridgeStateValue): boolean => bridge.kind === "ready" && bridge.switches.assetBook === true && bridge.switches.openListing !== true;

/** Whether token setup can run (Solgate sets a token up, or relays the setup). Not known, failed or off: no. */
export const setupOn = (bridge: BridgeStateValue): boolean => bridge.kind === "ready" && bridge.switches.setup === true;

const ZERO = "0x0000000000000000000000000000000000000000";

/** The tokens without the details: no verified mark, no way it came, no EVM links. The logo stays: it is part of a token's identity, whatever the switch says. */
export function plainTokens(tokens: TokenEntry[] | null): TokenEntry[] | null {
  return tokens && tokens.map((x) => {
    const t = { ...x };
    delete t.verified; delete t.provenance; delete t.evm;
    return t;
  });
}

/**
 * The tokens a list may show (legacy rows): every token as it was, and a legacy row (a token the book now routes by its issuer, which only goes home) only for a wallet that holds some of it, so it is never offered as a token to pick.
 * `held` is each mint's balance text.
 */
export const shownTokens = (rows: TokenEntry[], held: Record<string, string>): TokenEntry[] => rows.filter((t) => t.legacy !== true || holds(held[t.mint]));

export type Group = "held" | "verified" | "found";
export interface Row { t: TokenEntry; group: Group }

export const holds = (held: string | undefined): boolean => held !== undefined && /[1-9]/.test(held);

/** A balance text as a number to order by ("1,234.5" is 1234.5); 0 when it is not a figure. */
const figure = (held: string | undefined): number => { const n = Number((held ?? "").replaceAll(",", "")); return Number.isFinite(n) ? n : 0; };

/** The tokens the wallet holds first, the largest balance first (a stable order for equal ones: the list's own). Nothing held: the list as it is. */
export const heldFirst = <T extends { mint: string }>(rows: readonly T[], held: Record<string, string>): T[] => {
  const mine = rows.filter((t) => holds(held[t.mint])).sort((a, b) => figure(held[b.mint]) - figure(held[a.mint]));
  return [...mine, ...rows.filter((t) => !holds(held[t.mint]))];
};

/**
 * The picker's rows with details on: what the wallet holds first (the largest balance first), then the verified tokens, then any other held. Any other token is found only by pasting its address,
 * so a spoof or a pile of junk setups is never offered. `held` is each mint's balance text; a search by name reaches only the listed rows.
 */
export function detailRows(tokens: TokenEntry[], query: string, held: Record<string, string>): Row[] {
  const q = query.trim();
  const lower = q.toLowerCase();
  const pasted = (t: TokenEntry) => q !== "" && (t.mint === q || [t.address, t.originToken].some((a) => a?.toLowerCase() === lower));
  const named = (t: TokenEntry) => tokenMatches(t, q);
  const rows = tokens.flatMap((t): Row[] => {
    // A legacy row is never offered to a wallet that holds none of it, and is never a verified pick (the verified list may name its mint or origin).
    if (t.legacy === true && !holds(held[t.mint])) return [];
    const group: Group | null = holds(held[t.mint]) ? "held" : t.verified === true && t.legacy !== true ? "verified" : pasted(t) ? "found" : null;
    return group && (pasted(t) || named(t)) ? [{ t, group }] : [];
  });
  const mine = heldFirst(rows.filter((r) => r.group === "held").map((r) => r.t), held).map((t): Row => ({ t, group: "held" }));
  return [...mine, ...(["verified", "found"] as const).flatMap((g) => rows.filter((r) => r.group === g))];
}

/**
 * The parts of that grey line, in order: the first is the one a phone keeps (the token's name on the side the picker draws, cut to one short line; for a token a person added, its short address), the rest are drawn only on a wide screen.
 * With `details` off the line is the one before details: the name and where it was born or its address.
 */
export function subParts(t: TokenEntry, short: string, from: string | null, details: boolean, name: string = t.name): string[] {
  const parts = details
    ? t.provenance ? (t.addedBy === "user" ? [short, t.provenance] : [name, t.provenance]) : t.addedBy === "user" ? [short] : from ? [name, from] : [name, short]
    : t.addedBy === "user" ? [short] : from ? [name, from] : [name, short];
  return parts.filter(Boolean);
}

/** A token's address on an AggLayer chain and its explorer page: its own address where it was born, its copy elsewhere, "not there yet" when that chain's bridge has none. Nothing while the API has not read the chain. */
export function chainLink(t: TokenEntry, chain: ChainView | null | undefined): { short: string; href: string | null } {
  const at = chain ? t.evm?.[String(chain.networkId)] : undefined;
  if (at === undefined || at === ZERO) return { short: "", href: null };
  if (at === null) return { short: `Not on ${chain?.name ?? "that chain"} yet: the first claim there creates it`, href: null };
  const base = explorerOf(chain);
  return { short: shortAddress(at), href: base ? `${base}/address/${at}` : null };
}
