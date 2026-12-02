// What the Tokens tab says of a pasted address that is not in Solgate's list: the same checks the Add a token page makes (the steps of each Rome chain, the token on its home chain, the mint's facts), in one line,
// and whether Add a token can take it from there. A token from another bridge, and any token that cannot be made bridgeable, has no way in: no double bridging.
import { loadMintFacts } from "./api";
import { lookupAddress, type LookupDeps } from "./lookup";
import { refusalText, routeLine, safeLink } from "./model";
import { answerLine } from "./romeModel";
import type { Typed } from "./boxModel";
import { loadRomeSetupSteps, type SetupAnswer } from "../setup/api";

type Open = Extract<SetupAnswer, { open: true }>;

/** What the page shows for the address: the token's name and symbol with "is not on Solgate" (when known), the Add page's reason line and its link, and whether Add a token can take it. */
export type Unlisted =
  | { kind: "none" }
  | { kind: "known"; head: string | null; line: string | null; href: string | null; canCheck: boolean };

export interface UnlistedDeps extends LookupDeps {
  /** The Rome chain's name, for the line of a token that is on another chain only. */
  where: string;
  facts?: typeof loadMintFacts;
}

const NOT_LISTED = "is not on Solgate.";
const labelOf = (name: string | null | undefined, symbol: string | null | undefined): string | null => {
  const n = name?.trim() ?? "";
  const s = symbol?.trim() ?? "";
  return n && s && n !== s ? `${n} (${s})` : n || s || null;
};
const headOf = (label: string | null, line: string | null): string | null => (label ? `${label} ${NOT_LISTED}` : line ? null : `That token ${NOT_LISTED}`);

/** Whether Add a token can carry the token on: a setup that is to do or under way (the card with its steps), or one that waits for an EVM wallet. Never a token from another bridge or one that is not bridgeable. */
const takes = (a: Open, line: string | null): boolean => line === null || a.reason === "evm_wallet";

/** Throws when Solgate cannot be asked, so the page can say so. */
export async function checkUnlisted(typed: Extract<Typed, { kind: "evm" | "mint" }>, d: UnlistedDeps): Promise<Unlisted> {
  if (typed.kind === "mint") {
    const f = await (d.facts ?? loadMintFacts)(typed.mint);
    const label = labelOf(f.token?.name ?? f.name, f.token?.symbol ?? f.symbol);
    if (f.status === "listed" || f.status === "added") return { kind: "known", head: `${label ?? "That token"} is on Solgate.`, line: null, href: null, canCheck: false };
    if (f.status === "refused") {
      const line = f.reason === "not_a_mint" ? null : refusalText(f);
      return { kind: "known", head: label ? `${label} ${NOT_LISTED}` : line ? null : refusalText(f), line, href: f.reason === "moves_by_issuer" ? safeLink(f.issuer?.url) : null, canCheck: false };
    }
    return { kind: "known", head: headOf(label, null), line: null, href: null, canCheck: true };
  }
  // The steps the lookup reads are kept, so a token on a Rome chain is not asked about twice.
  const steps = d.steps ?? loadRomeSetupSteps;
  const seen = new Map<string, Open>();
  const lower = (a: string): string => a.toLowerCase();
  const keyOf = (network: number, token: string) => `${network}:${token.toLowerCase()}`;
  const keep: typeof loadRomeSetupSteps = async (q) => {
    const a = await steps(q);
    if (a.open) seen.set(keyOf(q.network, q.token), a);
    return a;
  };
  const r = await lookupAddress(typed.address, { ...d, steps: keep });
  if (r.kind === "failed") throw new Error("The address could not be checked.");
  if (r.kind === "none") return { kind: "none" };
  const cards = await Promise.all(r.rome.map(async (h) => {
    const a = seen.get(keyOf(h.networkId, h.address)) ?? await steps({ network: h.networkId, token: lower(h.address), wallet: d.lane, from: d.lane === "evm" ? d.from : null });
    if (!a.open) return null;
    const rome = d.romes.find((c) => c.networkId === h.networkId)?.name.trim() || "Rome";
    const line = answerLine(a, rome);
    const href = a.state === "not_eligible" && a.reason === "route" ? safeLink(a.route?.url) : null;
    return { head: headOf(labelOf(a.meta?.name ?? h.name, a.meta?.symbol ?? h.symbol), line), line, href, canCheck: takes(a, line) };
  }));
  const asked = cards.filter((c) => c !== null);
  const best = asked.find((c) => c.canCheck) ?? asked[0];
  if (best) return { kind: "known", ...best };
  // A token on its home chain that no Rome chain has: its own line, and no way into Add a token.
  const home = r.notYet[0];
  if (home) {
    const route = home.found.notes?.route;
    const line = route ? routeLine(route) : `Not on ${d.where} yet.`;
    return { kind: "known", head: headOf(labelOf(home.found.name, home.found.symbol), line), line, href: route ? safeLink(route.url) : null, canCheck: false };
  }
  return { kind: "none" };
}
