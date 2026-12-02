// What the transfer panel and the lists say about a transfer, from the record the API gives. Pure: no fetch, no React.
import type { ChainView, TransferStatus, TransferView } from "../app/api";
import { formatUnits } from "../app/units";

/** Arrived on Rome and waiting to be moved to the person's Solana wallet. The worker leaves a Solana receiver's transfer at `claimed` until then. */
export const toMove = (t: TransferView): boolean => t.status === "in_rome_account" || (t.status === "claimed" && t.toSolanaWallet === true);

/** Polling stops here, and the badge says Done: claimed or received, with nothing left for the person to move. */
export const isTerminal = (t: TransferView): boolean => (t.status === "claimed" || t.status === "received") && !toMove(t);

/** A link from the API into an explorer: https only. */
export const safeLink = (url: string | null | undefined): string | null => (url && /^https:\/\//.test(url) ? url : null);

/** One end of a transfer as the page names it. `solana`: it is the person's Solana wallet, not the Rome chain the record lists. */
export interface End { networkId: number; name: string; solana: boolean }

const SOLANA_NAME = "Solana";

/**
 * The two ends of a transfer as the page names them. Solana is its own chain here: a transfer into a Solana wallet (direction in, toSolanaWallet)
 * ends in Solana, and one out of a Solana wallet (direction out, fromSolanaWallet) starts there. The record lists Rome's network for both; the
 * flags say which wallet. Every other record, and an older one without the flags, is named as the record lists it.
 */
export function endsOf(t: TransferView): { source: End | null; destination: End | null } {
  const end = (c: TransferView["source"], solana: boolean): End | null => (solana ? { networkId: c?.networkId ?? -1, name: SOLANA_NAME, solana } : c ? { ...c, solana } : null);
  return { source: end(t.source, t.direction === "out" && t.fromSolanaWallet === true), destination: end(t.destination, t.direction === "in" && t.toSolanaWallet === true) };
}

/** A chain the person claims on themselves: Ethereum (the worker never claims there), or an AggLayer chain the worker does not claim on. Not Rome. */
export const claimsByHand = (chain: ChainView | null | undefined): boolean => !!chain && (chain.kind === "ethereum" || (chain.kind !== "rome" && chain.autoClaim !== true));

/** What a person needs to know about claiming a transfer that is on its way to a chain they claim on, or null. */
export function claimNote(t: TransferView, chains: ChainView[] | null): string | null {
  const to = endsOf(t).destination;
  if (!to || to.solana || !claimsByHand(chains?.find((c) => c.networkId === to.networkId))) return null;
  if (t.status === "ready_to_claim") return `You claim on ${to.name}.`;
  if (t.status === "sent" || t.status === "certified" || t.status === "settled") return `Claim on ${to.name} when ready.`;
  return null;
}

export const badge = (t: TransferView | null): "Idle" | "In flight" | "Done" => (t === null ? "Idle" : isTerminal(t) ? "Done" : "In flight");

/**
 * The token as the chain the transfer lands on calls it: `receives` when the token has two sets of strings (the wrapper's into Rome or Solana: "DAI", or "roDAI" for an earlier factory's form; "DAI" or "ETH" out of Rome to an AggLayer chain), else the record's one name.
 * A row, the Arriving panel's head and the "is on Rome" line use it, because that is where the amount is claimed and held.
 */
export const landedSymbolOf = (t: TransferView): string | null => t.receives?.symbol ?? t.token?.symbol ?? null;

/** What a row says where it has no figure: a message (the API sends it with no token) is a message, anything else the tokens the API does not know. */
export const unknownAmountWords = (t: TransferView): string => (t.message ? "A message" : "Your tokens");

/** The amount in the token's own units, every digit, no separators, or plain words when the API does not know the token. The screens write it by the amount rule (app/format.ts), which cuts a held figure and never turns dust into 0. */
export function plainAmountOf(t: TransferView): string {
  const { decimals } = t.token ?? { decimals: null };
  const symbol = landedSymbolOf(t);
  if (decimals === null || t.amount === undefined || !/^\d+$/.test(t.amount)) return unknownAmountWords(t);
  return `${formatUnits(BigInt(t.amount), decimals, decimals)} ${symbol ?? "tokens"}`;
}

export function routeOf(t: TransferView): string {
  const { source, destination } = endsOf(t);
  return source && destination ? `${source.name} → ${destination.name}` : "";
}

/** The one word for a finished transfer, on every screen: whichever way it finished (a claim, a Solana claim, a delivery with no claim), it Arrived. */
export const ARRIVED = "Arrived";

// One word for one stage, on every screen: the Arriving page's steps are Sent (sent and certified), Confirmed (settled), Ready for your wallet and Arrived. A transfer to a Solana wallet
// waits for its claim (Ready to claim), and one that has arrived on the Rome chain waits for its move (Ready to move).
const WORDS: Record<TransferStatus, string> = {
  sent: "Sent", certified: "Sent", settled: "Confirmed", ready_to_claim: "Ready to claim", claimed: ARRIVED, in_rome_account: "Ready to move", received: ARRIVED,
};
export const statusWord = (t: TransferView): string => {
  if (t.stopped && !isTerminal(t)) return "Paused";
  if (t.needsAttention && !isTerminal(t)) return "Needs a look";
  // A Solana wallet's own claim on the chain put the tokens in the wallet; the record catches up in the background.
  if (t.recording === true) return ARRIVED;
  if (toMove(t)) return "Ready to move";
  if (t.toSolanaWallet === true && t.status === "ready_to_claim") return "Ready to claim";
  return WORDS[t.status];
};

/** How long ago a time was, for a row's second line: "now", "2 h ago", "yesterday", "3 d ago"; a time over a month old is its date. Empty when the API's time cannot be read. */
export function agoOf(iso: string | null | undefined, now: number): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return "";
  const hours = Math.max(0, Math.round((now - at) / 3_600_000));
  if (hours < 1) return "now";
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days === 1) return "yesterday";
  if (days <= 30) return `${days} d ago`;
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** A time for a row or a stone, in the visitor's own zone. Empty when the API's time cannot be read. */
export function whenOf(iso: string | null | undefined): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
