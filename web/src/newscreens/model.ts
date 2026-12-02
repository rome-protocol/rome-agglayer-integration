// What the new screens (the Solgate canvas, version 16) say, as plain functions of what the API and the wallets tell. No React, no fetch.
// Every chain name, token, network label, bridge name and explorer link comes from the API's own answers; the few fixed words are the design's.
import { isForeign, type ChainView, type TokenEntry, type TransferView } from "../app/api";
import { NATIVE_SOL_MINT } from "../app/balances";
import { buttonState, recipientOf, sidesOf, type ButtonState, type FormState, type Side } from "../app/bridgeModel";
import type { Lane } from "../wallet/controller";
import type { ChainRef } from "./Marks";
import { fmtAmount, amountNote } from "../app/format";
import { formatUnits, groupDigits } from "../app/units";
import { endsOf, isTerminal, plainAmountOf, safeLink, toMove, whenOf } from "../status/model";
import { romeChainOf, romeNameOf } from "../app/rome";
import { cutUtf8 } from "../app/walletNames";

/** The network pill: the main Solana network is MAINNET, any other cluster TESTNET, both from the chain list (the chosen Rome chain's cluster). Null until the list says. */
export function networkLabel(chains: ChainView[] | null, romeId?: number | null): "MAINNET" | "TESTNET" | null {
  const cluster = romeChainOf(chains, romeId)?.solana?.cluster;
  if (!cluster) return null;
  return cluster === "mainnet-beta" || cluster === "mainnet" ? "MAINNET" : "TESTNET";
}

/** The bridge a path uses, as the Route row names it. */
export interface RouteLabel {
  name: string;
  by: string | null;
  /** The first letter of the bridge's name: its mark when the registry has no logo for it. */
  mark: string;
  /** Where the bridge's mark is served (chain.bridge.logo), or null. */
  logo: string | null;
}

/** The bridge for a path to `chain`, in the API's own words (chain.bridge). Null when the API names none: the row is then left out, never filled in. */
export function routeFor(chain: ChainView | null | undefined): RouteLabel | null {
  const name = chain?.bridge?.name?.trim();
  if (!name) return null;
  return { name, by: chain?.bridge?.by?.trim() || null, mark: name.slice(0, 1).toUpperCase(), logo: chain?.bridge?.logo ?? null };
}

/** A chain's name as a pill and a row write it: the leading "Ethereum" of a test network is left out ("Ethereum Sepolia" is "Sepolia"); Ethereum itself stays. */
export const shortChain = (name: string): string => name.replace(/^Ethereum (?=\S)/, "");

/** A wallet or token address as the design writes it: an EVM address as 0x and four (0x5667…e597), a Solana one as four and four (4Zq7…Wq3m). */
export function shortAddress(address: string): string {
  const head = /^0x/i.test(address) ? 6 : 4;
  return address.length <= head + 4 + 1 ? address : `${address.slice(0, head)}…${address.slice(-4)}`;
}

/**
 * The symbol a token wears on one side. A token born on another chain and set up as SPL is its origin's own symbol on an EVM chain's side ("DAI", "ETH") and the held wrapper's on Rome and on Solana. For a token the current factory set up that is
 * the same symbol on every side (the "ro" prefix was dropped); only a form an earlier factory made still reads "roDAI" on Rome and Solana. Any other token has one symbol, shown on every side. Wrapped SOL is the wallet's own SOL on Solana.
 */
export const symbolOn = (token: Pick<TokenEntry, "mint" | "symbol" | "originSymbol">, side: Side): string =>
  side.kind === "solana" && token.mint === NATIVE_SOL_MINT ? "SOL" : side.kind === "other" && token.originSymbol !== undefined ? token.originSymbol : token.symbol;

/** The name a token wears on one side, by the same rule as its symbol: the origin's own on an EVM chain's side ("Dai Stablecoin"), the held wrapper's on Rome and Solana ("Dai Stablecoin (Rome)"). */
export const nameOn = (token: Pick<TokenEntry, "name" | "originName">, side: Side): string => (side.kind === "other" && token.originName !== undefined ? token.originName : token.name);

/**
 * The one line on what "ro" marks, for the forms an earlier factory made a token Rome's bridge made carries the symbol "ro" + the origin's and the name "<origin name> (Rome)". Null for any
 * other token, a symbol that starts with "ro" and a name that is not Rome's included (a look-alike gets no line), and a token whose symbol is its origin's own (the current factory's forms carry no "ro", so a symbol like "roUSD" there is the origin's).
 * A Solana-born mint is the Solana token itself on Rome, never "Rome's version": wrapped SOL is Solana's own wSOL, and roSOL is that same mint seen from Rome.
 */
export function roLine(token: Pick<TokenEntry, "symbol" | "name" | "mint" | "originNetwork" | "originSymbol">, homeName: string | null, romeName = "Rome"): string | null {
  if (!token.symbol.startsWith("ro") || token.symbol.length < 3 || !token.name.endsWith(" (Rome)")) return null;
  if (token.originSymbol !== undefined && token.symbol === cutUtf8(token.originSymbol, 10)) return null;
  if (token.mint === NATIVE_SOL_MINT && token.originNetwork === undefined) return `${token.symbol} is Solana's own wSOL, on ${romeName}.`;
  // A Solana-born mint has one Rome token, the mint itself seen from Rome: the bridge made nothing, whatever an earlier factory named its wrapper. Only a token born elsewhere is a bridge-made copy.
  return token.originNetwork === undefined ? `${token.symbol} is the Solana token itself, on ${romeName}.` : `ro marks a token Rome's bridge made. ${token.symbol} is Rome's token for the one from ${homeName ?? "another chain"}.`;
}

/** A chain for its mark, by the kind the API gives it: Ethereum and Rome are theirs; every other AggLayer chain wears its own logo when the API gives one, else the AggLayer route mark (the registry's, which the API puts on the chain's bridge). */
export function chainRefOf(chain: ChainView | null | undefined, fallbackName = "?"): ChainRef {
  return { kind: chain?.kind === "rome" ? "rome" : chain?.kind === "ethereum" ? "ethereum" : "agglayer", name: chain?.kind === "rome" ? romeNameOf(chain) : chain?.name ?? fallbackName, logo: chain?.logo ?? chain?.bridge?.logo ?? null };
}

/** The small badge on a token's circle: the chain it is on. */
export function badgeOf(side: Side): ChainRef {
  if (side.kind === "solana") return { kind: "solana", name: "Solana" };
  const ref = chainRefOf(side.chain);
  return side.kind === "rome" ? { ...ref, kind: "rome", name: romeNameOf(side.chain) } : ref;
}

/** A wait of under this many seconds (after rounding to ten) is told in seconds; from here on, in minutes. */
const SECONDS_BELOW = 180;

/** A short wait in seconds, to the nearest ten and never under ten; null for a wait that is told in minutes. */
export function shortSeconds(seconds: number): number | null {
  const rounded = Math.max(10, Math.round(seconds / 10) * 10);
  return rounded < SECONDS_BELOW ? rounded : null;
}

/** "≈ 18 min", or "≈ 120 seconds" for a wait under 3 minutes (an estimate carries ≈, as the guide says); null while nothing is measured. */
export function aboutText(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined) return null;
  const short = shortSeconds(seconds);
  return short !== null ? `≈ ${short} seconds` : `≈ ${Math.round(seconds / 60)} min`;
}

/** Lamports of SOL as the canvas writes them (200000 is "0.0002 SOL"); null when the text is not a whole number. */
export const lamportsText = (lamports: string): string | null => (/^\d+$/.test(lamports) ? `${formatUnits(BigInt(lamports), 9, 9)} SOL` : null);

/**
 * What follows "Bridge fee:" on the card: the quote's own amount, "none" for a quote with no fee (the fee is off, or the wallet pays none), and "none" with the fee off
 * and no quote yet. With the fee on and no quote in, the amount is not known and nothing is said (null).
 */
export function feeShown(q: { ready: boolean; fee?: { lamports: string } | null | undefined }, feeOn: boolean): string | null {
  if (q.ready) return q.fee ? lamportsText(q.fee.lamports) : "none";
  return feeOn ? null : "none";
}

/** A cost line of the quote (wei of the chain's gas token) as "≈ 0.0012 ETH", by the guide's number rules. Null when the quote has none or the figure is not a whole number. `fallback`: the chain's own coin, for a line that names no symbol. */
export function costText(line: { cost: string; symbol: string | null } | null | undefined, decimals: number | null | undefined, fallback?: string | null): string | null {
  if (!line || !/^\d+$/.test(line.cost)) return null;
  const d = decimals ?? 18;
  const symbol = line.symbol ?? fallback ?? null;
  return `≈ ${fmtAmount(formatUnits(BigInt(line.cost), d, d))}${symbol ? ` ${symbol}` : ""}`;
}

/** The line under the button when the wallet's balance on the chain it claims on is below what the claim costs; null when it is enough or not known. */
export function claimShort(held: bigint | null, line: { cost: string } | null | undefined, chain: string, cost: string | null): string | null {
  if (held === null || !line || !/^\d+$/.test(line.cost) || held >= BigInt(line.cost)) return null;
  return `Not enough gas on ${chain} to claim${cost ? `: it needs ${cost}` : ""}.`;
}

/** The line under the card when a Rome destination other than the connected wallet (a link's address) has no contract: its owner claims there. `chain` is the Rome chain's name from the chain list. */
export const noCodeLine = (chain: string): string => `No contract at this address. Its owner claims it on ${chain}.`;
/** The note for the code size read at the destination: null when it has code or the read is not in. */
export function noCodeNote(codeSize: bigint | null, chain: string): string | null {
  return codeSize === 0n ? noCodeLine(chain) : null;
}

/** The line under the card: the bridge fee, how long it takes and, once the quote is in, that the person claims by hand afterwards (on Solana too). */
export function summaryLine(fee: string | null, eta: string | null, claimByHand: boolean, receiveByHand = false): string {
  return [fee === null ? null : `Bridge fee: ${fee}`, eta, claimByHand || receiveByHand ? "then claim" : null].filter((x): x is string => x !== null).join(" · ");
}

/** A share of the balance, written in the token's units (the 25% and 50% buttons), rounded down to `step`: one Solana unit for a token that moves in whole Solana units (the default 1 rounds nothing). */
export const portionText = (balance: bigint, decimals: number, part: bigint, of: bigint, step = 1n): string => {
  const share = (balance * part) / of;
  return formatUnits(share - (share % step), decimals, decimals);
};

/** The time of a stone: the clock time in the visitor's own zone, with the date and time as the list rows write them when it was not today. Empty when the API's time cannot be read. */
export function clockText(iso: string | null | undefined, now: number = Date.now()): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const today = new Date(now);
  const same = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return same ? time : whenOf(iso);
}

/** "Arrived in 41 min": how long a transfer took, from its first stage to its last. Null when the record has fewer than two times. */
export function tookText(t: TransferView): string | null {
  const times = (t.stages ?? []).map((s) => Date.parse(s.at)).filter((n) => !Number.isNaN(n));
  if (times.length < 2) return null;
  const min = Math.max(1, Math.round((Math.max(...times) - Math.min(...times)) / 60000));
  return min < 120 ? `Arrived in ${min} min` : `Arrived in ${Math.round(min / 60)} h`;
}

/** The title of the transfer view by where the transfer is: Arrived when it is over, Paused when the book has stopped its token, Ready to claim (receive, move) while it waits for the person's own step, Arriving otherwise. `kind` is the step the person has to take, when there is one. `byOther`: the claim is ready and only another wallet can make it. */
export function flightTitle(t: TransferView, kind: "claim" | "receive" | "move" | null, byOther = false): string {
  if (isTerminal(t)) return "Arrived.";
  if (t.recording === true) return "Arrived.";
  if (t.stopped) return "Paused.";
  if (byOther) return "Ready to claim.";
  return kind === "claim" ? "Ready to claim." : kind === "receive" ? "Ready to claim." : kind === "move" ? "Ready to move." : "Arriving.";
}

/** A token's address on the side it is shown for, and the explorer page for it, or nulls. */
export function tokenLink(token: TokenEntry, side: Side, solana: { cluster: string; explorerUrl: string } | null | undefined, explorerFor: (c: ChainView | null) => string | null, romeChain: ChainView | null): { short: string; href: string | null } {
  if (side.kind === "solana") return { short: shortAddress(token.mint), href: solana ? solanaAddressUrl(token.mint, solana) : null };
  if (side.kind === "rome") {
    const base = explorerFor(romeChain);
    return { short: shortAddress(token.address), href: base ? `${base}/address/${token.address}` : null };
  }
  return { short: "", href: null };
}

/** The explorer's page for an address on the registry's cluster. */
export function solanaAddressUrl(address: string, solana: { cluster: string; explorerUrl: string }): string {
  const main = solana.cluster === "mainnet-beta" || solana.cluster === "mainnet";
  return `${solana.explorerUrl}/address/${encodeURIComponent(address)}${main ? "" : `?cluster=${encodeURIComponent(solana.cluster)}`}`;
}

/** The explorer's page for a Solana transaction on the registry's cluster. */
export function solanaTxUrl(signature: string, solana: { cluster: string; explorerUrl: string }): string {
  const main = solana.cluster === "mainnet-beta" || solana.cluster === "mainnet";
  return `${solana.explorerUrl}/tx/${encodeURIComponent(signature)}${main ? "" : `?cluster=${encodeURIComponent(solana.cluster)}`}`;
}

/** A chain's explorer base without a trailing slash, from the chain list; null when it lists none or not an https one. */
export const explorerOf = (c: ChainView | null | undefined): string | null => {
  const u = c?.explorerUrl?.replace(/\/+$/, "") ?? null;
  return u && /^https:\/\//.test(u) ? u : null;
};

/** "from Ethereum Sepolia" for a token born on another chain, or null. */
export function bornOn(t: TokenEntry, chains: ChainView[] | null | undefined): string | null {
  if (!isForeign(t)) return null;
  const name = chains?.find((c) => c.networkId === t.originNetwork)?.name;
  return name ? `from ${name}` : null;
}

// ---- The transfer in flight ("Arriving.") ----

export type FlightState = "done" | "now" | "turn" | "attention" | "paused" | "waiting";
export interface FlightStep { mark: "I" | "II" | "III" | "IV"; label: string; state: FlightState; at: string | null; link: string | null }

const MARKS = ["I", "II", "III", "IV"] as const;

/** How many of the four steps are done. A Solana receiver's transfer waits at its Rome account until the person moves it (step IV). */
function doneCount(t: TransferView): number {
  if (t.recording === true) return 4;
  switch (t.status) {
    case "sent": case "certified": return 1;
    case "settled": return 2;
    case "ready_to_claim": case "in_rome_account": return 3;
    case "claimed": return toMove(t) ? 3 : 4;
    case "received": return 4;
  }
}

/**
 * The four steps of a transfer: sent, confirmed on Ethereum, ready for the person's wallet, in the person's wallet. The last one is the
 * person's own move (Move to my wallet, or a claim by hand), so it reads "Your move" while it waits, unless `byOther`: only another wallet can make it, so there is nothing for this wallet to do.
 */
export function flightSteps(t: TransferView, chains?: ChainView[] | null, byOther = false): FlightStep[] {
  const { source } = endsOf(t);
  // A Solana wallet's send is a Rome transaction: when the record links it, the step names the Rome chain it opens, not Solana.
  const sentOn = source?.solana === true && safeLink(t.stages?.find((x) => x.status === "sent")?.explorerUrl) !== null ? t.source?.name ?? source.name : source?.name;
  // The L1 is named as the chain list names it; until there is a list, as Ethereum.
  const labels = [`Sent on ${sentOn ?? "the source chain"}`, `Confirmed on ${chains?.find((c) => c.kind === "ethereum")?.name ?? "Ethereum"}`, "Ready for your wallet", "Arrived"];
  const toSolana = endsOf(t).destination?.solana === true;
  const stages: TransferView["status"][][] = [["sent"], ["settled", "certified"], toSolana ? ["ready_to_claim", "claimed", "in_rome_account"] : ["ready_to_claim"], toSolana ? ["received"] : ["claimed", "received"]];
  const done = doneCount(t);
  const finished = isTerminal(t);
  return MARKS.map((mark, i): FlightStep => {
    const stage = stages[i]!.map((s) => t.stages?.find((x) => x.status === s)).find((x) => x !== undefined);
    let state: FlightState = "waiting";
    if (i < done) state = "done";
    // A stopped token's deposit is held by the book: the step it waits at is Paused, never "Your move" or "In progress".
    else if (i === done && !finished) state = t.stopped ? "paused" : t.needsAttention ? "attention" : i === 3 && t.recording !== true && !byOther ? "turn" : "now";
    return { mark, label: labels[i]!, state, at: i < done ? stage?.at ?? null : null, link: i < done ? safeLink(stage?.explorerUrl) : null };
  });
}

// ---- Claim and Activity: the rows ----

/** The bridge tag of a row ("via AggLayer"): the bridge the transfer's own record names, else the chain list's bridge for the end that is not the home side. Null when neither says: the tag is then left out. */
export function viaOf(t: TransferView, chains: ChainView[] | null | undefined): string | null {
  const own = t.bridge?.name?.trim();
  if (own) return `via ${own}`;
  for (const end of [t.source, t.destination]) {
    const name = chains?.find((c) => c.networkId === end?.networkId)?.bridge?.name?.trim();
    if (name) return `via ${name}`;
  }
  return null;
}

/** The round mark of one end of a row: Solana, Ethereum or Rome by what the chain list says it is, the AggLayer route mark for any other AggLayer chain. */
export interface EndMark { chain: ChainRef; name: string }
export function endMark(end: { networkId: number; name: string; solana?: boolean }, chains: ChainView[] | null | undefined): EndMark {
  if (end.solana) return { chain: { kind: "solana", name: end.name }, name: end.name };
  const listed = chains?.find((c) => c.networkId === end.networkId);
  return { chain: { ...chainRefOf(listed, end.name), name: end.name }, name: end.name };
}

/** How the status pill of an Activity row is drawn: purple for what waits on the person or has just arrived, amber when it needs a look, green when it is over, plain while it is on its way. */
export type StatusTone = "act" | "attn" | "good" | "";
export function statusTone(t: TransferView): StatusTone {
  if (t.stopped && !isTerminal(t)) return "";
  if (t.needsAttention && !isTerminal(t)) return "attn";
  if (t.recording === true) return "good";
  if (toMove(t) || t.status === "ready_to_claim") return "act";
  return t.status === "claimed" || t.status === "received" ? "good" : "";
}

/**
 * The amount of a row as the guide writes it (app/format.ts: 25 USDT, 0.5 mSOL, 1,234,567.12 USDC), the symbol after it. A deposit that moves in whole Solana units is written in full. Plain words
 * when the API does not know the token.
 */
export function rowAmount(t: TransferView): string {
  const [num = "", ...rest] = plainAmountOf(t).split(" ");
  return [t.arrives ? groupDigits(num) : fmtAmount(num), ...rest].join(" ");
}

/** The whole amount of a row, for its tooltip, when the row's figure leaves digits out. Null when it says it all (and for a deposit in whole Solana units, which is written in full). */
export const rowAmountNote = (t: TransferView): string | null => {
  const d = t.token?.decimals ?? null;
  if (t.arrives || d === null || t.amount === undefined || !/^\d+$/.test(t.amount)) return null;
  return amountNote(formatUnits(BigInt(t.amount), d, d));
};

// ---- The big button ----

/** What the big button says when a wallet is missing: the kind of wallet, never "source" or "destination". */
export const connectText = (lane: Lane): string => (lane === "solana" ? "Connect a Solana wallet" : "Connect an EVM wallet");

/** The button of the form: the page's own states, plus a connect button for the receiving side's wallet once the sending wallet is in and the receiving side has none. */
export type CtaState = ButtonState | { kind: "destination"; lane: Lane; text: string; disabled: false };

/**
 * The states keep the order the page has always had (connect the signing wallet, bridging open, then the rest). The receiving wallet comes right after the
 * first two: it is the next thing a person does, before any network switch, amount or quote. An address typed for the receiving side counts as a destination.
 * A blocking amount (more than the balance, or too large) wins over a missing wallet and a wrong network: the button then says what is wrong with the amount.
 */
export function ctaState(s: FormState): CtaState {
  const btn = buttonState(s);
  if (btn.kind === "closed" || btn.kind === "loading" || btn.kind === "reload") return btn;
  const check = s.amountCheck;
  const blocked: ButtonState | null = check.kind === "over" ? { kind: "balance", text: `Not enough ${check.symbol}`, disabled: true } : check.kind === "large" ? { kind: "large", text: "Amount too large", disabled: true } : null;
  if (blocked && (btn.kind === "connect" || btn.kind === "switch")) return blocked;
  // With no wallet at all the button asks for one without naming a kind: the one chooser in the bar lists both.
  if (btn.kind === "connect") return s.wallets.evm === null && s.wallets.solana === null ? { ...btn, text: "Connect a wallet" } : btn;
  const to = recipientOf(sidesOf(s).receive, s.wallets, s.custom);
  return to.kind === "none" ? (blocked ?? { kind: "destination", lane: to.lane, text: connectText(to.lane), disabled: false }) : btn;
}

/** The words on the button: the state's own text. */
export const ctaText = (btn: CtaState): string => btn.text;

/** The kind of wallet the button asks for: the signing wallet's, or the receiving wallet's. Null for every other state. */
export const connectFor = (btn: CtaState): Lane | null => (btn.kind === "connect" || btn.kind === "destination" ? btn.lane : null);
