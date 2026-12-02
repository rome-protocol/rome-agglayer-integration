// The quote for the bridge form: the request built from the form, the wait and the cancel around it, and the plain lines
// for what can go wrong. GET /v1/quote is backend/src/api/quote.ts.
import type { QuoteView, StepView, TokenEntry, TokenOrigin } from "../app/api";
import { config } from "../app/config";
import { checkAddress } from "../app/address";
import type { Direction, Recipient, Wallets } from "../app/bridgeModel";
import { parseUnits } from "../app/units";
import { roundToStep, stepOf, unitLimit } from "./precision";
import type { Lane } from "../wallet/controller";
import { ApiFailure, readApiBody, retryAfterOf, RowError } from "../errors/classes";
import { explain, wordsOf, type Ctx } from "../errors/explain";
import type { ErrorView } from "../errors/view";

/** What the form shows about its quote. `amount` and `symbol` are the typed amount and the token as the page writes them. */
export type QuoteState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "ready"; quote: QuoteView; amount: string; symbol: string }
  | { kind: "error"; code: string; /** The page's line for it (the table's). */ message: string; view: ErrorView };

/** How long the form waits after the last change before it asks (5g performance rules). */
export const QUOTE_WAIT_MS = 400;

export interface QuoteInput {
  direction: Direction;
  token: TokenEntry | null;
  /** The amount as typed. */
  amount: string;
  /** The network id of the AggLayer chain on the other side. */
  otherId: number | null;
  romeNetworkId: number | null;
  /** The kind of wallet that signs: it decides account or solanaWallet. */
  signer: Lane;
  wallets: Wallets;
  recipient: Recipient;
  /** What the signing wallet can spend, as `balanceToCheck` gives it; null when not known: then there is no balance check. */
  balance: bigint | null;
  /**
 * The token is one pasted from the other chain that Rome has not seen: its address is the one on that chain, so the quote names it by that address
 * (the API's explicit-origin form, backend/src/api/quote.ts) and Rome's own token for it is not asked for. The API asks the chain's bridge where it was truly born.
 */
  fresh?: boolean;
  /** Where the picker found a pasted token was born (the pasted chain itself, or another chain when the address is the bridge's copy). Without it the pasted chain is named. */
  origin?: TokenOrigin | null | undefined;
}

export type QuoteQuery = Record<string, string>;

/** What the typed amount is, before any quote: nothing yet, fine, past what the token can carry, or past the signing wallet's balance. */
export type AmountCheck = { kind: "empty" } | { kind: "ok" } | { kind: "large" } | { kind: "over"; symbol: string };

/** `balance` is what the signing wallet holds, or null when it is not known: then there is no balance check. */
export function checkAmount(amount: string, token: TokenEntry | null, balance: bigint | null): AmountCheck {
  if (!token) return { kind: "empty" };
  const units = parseUnits(amount, token.decimals);
  if (units === null || units === 0n) return { kind: "empty" };
  // Between Solana and an EVM chain amounts move in whole Solana units: one with more places than the step is not an amount (the box does not take it), and the limit is what a Solana token account holds in those units.
  if (stepOf(token) && roundToStep(units, token) !== units) return { kind: "empty" };
  if (units > unitLimit(token)) return { kind: "large" };
  if (balance !== null && units > balance) return { kind: "over", symbol: token.symbol };
  return { kind: "ok" };
}

/**
 * The balance the amount is checked against: what the signing wallet holds of the token on the sending chain, as GET /v1/balances
 * answered (holder "evm" for an EVM wallet; for a Solana wallet the larger of holder "solana-rome", its Rome address, and holder "solana", its
 * own token account, which for wrapped SOL also counts the wallet's own SOL less a reserve, as the send wraps it). Null when it is not known: then nothing is checked.
 */
export const balanceToCheck = (_signer: Lane, balance: bigint | null): bigint | null => balance;

/**
 * The request for the form as it stands, or null when there is nothing to price yet.
 * The signing wallet and the recipient go along both ways, so the quote carries the steps that wallet still needs. Into Rome the
 * signer is the EVM wallet on the source chain, and the backend finds the token on that chain itself.
 */
export function buildQuoteQuery(i: QuoteInput): QuoteQuery | null {
  if (!i.token || i.otherId === null) return null;
  // Nothing is priced unless the amount is fine: not empty, not past the token's limit, not past the balance.
  if (checkAmount(i.amount, i.token, i.balance).kind !== "ok") return null;
  const units = parseUnits(i.amount, i.token.decimals);
  if (units === null) return null;
  const q: QuoteQuery = { direction: i.direction === "fromRome" ? "out" : "in", amount: units.toString(), token: i.token.address };
  if (i.direction === "fromRome") q["destination"] = String(i.otherId);
  else {
    if (i.romeNetworkId === null) return null;
    q["source"] = String(i.otherId);
    // A token Rome lists is named by Rome's address for it (the API finds the source chain's token); a pasted one is the source chain's own address, with the origin the picker read.
    q["originNetwork"] = String(i.fresh ? i.origin?.network ?? i.otherId : i.romeNetworkId);
    q["originToken"] = i.fresh && i.origin ? i.origin.token : i.token.address;
  }
  const wallet = i.wallets[i.signer];
  if (wallet) q[i.signer === "solana" ? "solanaWallet" : "account"] = wallet;
  if (i.recipient.kind !== "none" && checkAddress(i.recipient.lane, i.recipient.address)) q["recipient"] = i.recipient.address;
  return q;
}

/** What the app asks for: nothing while the switch is closed; otherwise the form's request, with the balance rule applied for the signer. */
export function formQuery(i: Omit<QuoteInput, "balance"> & { open: boolean; balance: bigint | null }): QuoteQuery | null {
  const { open, balance, ...rest } = i;
  const q = open ? buildQuoteQuery({ ...rest, balance: balanceToCheck(rest.signer, balance) }) : null;
  // The Rome chain the form is on goes along both ways, so the API prices and builds the send for that chain, and refuses one it does not serve.
  if (q && rest.romeNetworkId !== null) q[rest.direction === "fromRome" ? "source" : "destination"] = String(rest.romeNetworkId);
  return q;
}

export const quoteUrl = (q: QuoteQuery): string => `${config.apiBase}/v1/quote?${new URLSearchParams(q).toString()}`;

/** The amount box: digits and one dot (a lone comma reads as the dot), no leading zeros, and no more decimals than `decimals`: the token's places, or for a token that moves in whole Solana units its Solana places (`placesOf`). */
export function cleanAmount(text: string, decimals: number): string {
  // A lone comma is the decimal point ("0,05" is 0.05, not 5); with a dot too, or more than one comma, commas are thousands marks. A single "1,000" (one to three digits, three after the comma) stays a thousand, as pasted English figures write it.
  const lone = !text.includes(".") && text.split(",").length === 2 ? /^\s*(\d*),(\d*)\s*$/.exec(text) : null;
  const thousand = lone !== null && /^[1-9]\d{0,2}$/.test(lone[1]!) && lone[2]!.length === 3;
  const point = lone !== null && !thousand ? text.replace(",", ".") : text;
  const digits = point.replace(/[^0-9.]/g, "");
  const dot = digits.indexOf(".");
  const whole = (dot < 0 ? digits : digits.slice(0, dot)).replace(/^0+(?=\d)/, "");
  const out = dot < 0 ? whole : `${whole}.${digits.slice(dot + 1).replace(/\./g, "").slice(0, decimals)}`;
  const trimmed = decimals === 0 ? out.replace(/\..*$/, "") : out;
  return trimmed.startsWith(".") ? `0${trimmed}` : trimmed;
}

/** The failure of a quote as a state: the table's line for the code the API gave (or for a read that did not answer), its own words only in Details. */
export function quoteError(code: string, failure: Error, ctx: Ctx = {}): Extract<QuoteState, { kind: "error" }> {
  const view = explain(failure, { ...ctx, where: "quote" });
  return { kind: "error", code, message: view.message, view };
}

/** How many of the steps are done once per token. */
export const oneTimeCount = (steps: StepView[] | null): number => (steps ?? []).filter((s) => s.oneTime).length;

/**
 * One request for the quote now, with no wait: what the Bridge click asks for to get fresh steps. The API marks a quote cacheable
 * for 30 seconds, so the browser must not answer this one from its cache.
 */
export const quoteNow = (q: QuoteQuery, f: typeof fetch = fetch): Promise<QuoteState> => ask(q, f, new AbortController().signal, { cache: "no-store" });

const isQuote = (b: unknown): b is QuoteView => typeof b === "object" && b !== null && typeof (b as QuoteView).amount === "string" && "steps" in b;

async function ask(q: QuoteQuery, f: typeof fetch, signal: AbortSignal, init: RequestInit = {}, ctx: Ctx = {}): Promise<QuoteState> {
  try {
    const res = await f(quoteUrl(q), { ...init, signal });
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const said = readApiBody(body);
      // A server fault that is not one of ours (Fastify's own 500) has no code: it is Solgate being unavailable, not a mistake in the form.
      const code = said.code ?? (res.status >= 500 ? "upstream" : "bad_request");
      return quoteError(code, new ApiFailure(res.status, said.code, said.message || `quote answered ${res.status}`, said.fields, retryAfterOf(res)), ctx);
    }
    if (!isQuote(body)) return quoteError("upstream", new RowError("D1b", {}, "the quote answer is not a quote"), ctx);
    return { kind: "ready", quote: body, amount: "", symbol: "" };
  } catch (e) {
    if (signal.aborted) throw e;
    // The read did not answer: offline, or Solgate did not.
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    return quoteError("upstream", new RowError(offline ? "D1a" : "D1b", {}, wordsOf(e)), ctx);
  }
}

/**
 * Ask for a quote after the wait, and report each state. The returned function cancels: the wait, or the request on its way,
 * and whatever it answers is dropped. A new input cancels the old one first, so a burst of keystrokes sends one request.
 */
export function scheduleQuote(
  query: QuoteQuery | null,
  display: { amount: string; symbol: string },
  onState: (s: QuoteState) => void,
  opts: { ms?: number; fetch?: typeof fetch } = {},
): () => void {
  if (!query) { onState({ kind: "idle" }); return () => {}; }
  const ctrl = new AbortController();
  onState({ kind: "loading" });
  const timer = setTimeout(() => {
    ask(query, opts.fetch ?? fetch, ctrl.signal, {}, display.symbol ? { sym: display.symbol } : {}).then(
      (s) => { if (!ctrl.signal.aborted) onState(s.kind === "ready" ? { ...s, ...display } : s); },
      () => {},
    );
  }, opts.ms ?? QUOTE_WAIT_MS);
  return () => { clearTimeout(timer); ctrl.abort(); };
}
