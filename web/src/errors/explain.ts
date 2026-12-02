// Reads whatever a wallet, the SDK, the network or the API threw into a row of the table (table.ts) and the Details behind it. Classifies by CODE and by class first, by words only
// where nothing else is left. A cancel is read from the wallet's refusal code or class first; its own phrase for it (as a wallet words it) counts only for an error with no status and no other code. The raw error goes to the console, where a developer reads it.
import { SOLANA_READ_MS, TimedOut } from "../wallet/bounded";
import { apiRow, type Where } from "./apiRow";
import { ApiFailure, isDeliberateReject, PossiblySent, RowError, UserFacingError, WalletFailed, WalletRefused, WalletRewriteRefused } from "./classes";
import { walletNameOf } from "./context";
import { BRIDGE_REVERTS, REVERTS } from "./reverts";
import type { RowId } from "./rows";
import type { Params } from "./table";
import { afterMove, type MovedIn } from "./afterMove";
import { buildView, type ErrorView } from "./view";

/** What the page knows about where the failure happened. `lane`: which wallet kind was asked. `side`: whose network a read was on. `afterSend`: a send may have landed already. */
export interface Ctx extends Params {
  lane?: "evm" | "solana";
  side?: "rome" | "solana";
  /** A send may have landed already (the wrapper factory then says to check the wallet). */
  afterSend?: boolean;
  where?: Where;
  /** The run stopped after a step that already moved the funds into the wallet's Rome account (afterMove.ts): the line says where they are, not "nothing was sent". Ignored when a send may have landed. */
  movedIn?: MovedIn;
}

const REASON_MAX = 200;

/** What the other party said, on one line, with no URL (a provider's URL can carry a key): for Details only. */
export function wordsOf(e: unknown): string {
  const raw = e instanceof WalletFailed ? e.reason : e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const one = raw.replace(/https?:\/\/\S+/g, "[url]").replace(/\s+/g, " ").replace(/^(?:\w+Error:\s*)+/, "").trim();
  return one.length > REASON_MAX ? `${one.slice(0, REASON_MAX).trimEnd()}…` : one;
}

/** The EIP-1193 or JSON-RPC code an error carries, wherever the stack put it (the error, its cause, the cause of that). */
export function codeOf(e: unknown, depth = 0): number | string | undefined {
  if (depth > 3 || e === null || typeof e !== "object") return undefined;
  const c = (e as { code?: unknown }).code;
  if (typeof c === "number" || (typeof c === "string" && c !== "")) return c;
  return codeOf((e as { cause?: unknown }).cause, depth + 1);
}

const HEX = /^0x[0-9a-fA-F]*$/;
/** The revert data an error carries: EIP-1193 `data` (a string, or `data.data`), viem's `cause.data` (down the cause chain), and a "data: 0x..." tail in the message. */
function revertDataOf(e: unknown, depth = 0): string[] {
  if (depth > 3 || e === null || typeof e !== "object") return [];
  const o = e as { data?: unknown; cause?: unknown; message?: unknown };
  const out: string[] = [];
  const take = (v: unknown): void => { if (typeof v === "string" && HEX.test(v)) out.push(v.toLowerCase()); };
  take(o.data);
  if (o.data !== null && typeof o.data === "object") take((o.data as { data?: unknown }).data);
  if (typeof o.message === "string") for (const m of o.message.matchAll(/\bdata:?\s*(0x[0-9a-fA-F]+)/g)) take(m[1]);
  return [...out, ...revertDataOf(o.cause, depth + 1)];
}

/** The name of a contract error a revert carries: from its name in the message, or its selector in the revert data. */
export function revertOf(e: unknown, text: string): { name: string; row: RowId } | undefined {
  for (const r of REVERTS) if (new RegExp(`\\b${r.name}\\b`).test(text)) return { name: r.name, row: r.row };
  for (const r of BRIDGE_REVERTS) if (new RegExp(`\\b${r.name}\\b`).test(text)) return { name: r.name, row: r.row };
  const data = revertDataOf(e);
  const hit = REVERTS.find((r) => data.some((d) => d.startsWith(r.selector)));
  return hit ? { name: hit.name, row: hit.row } : undefined;
}

/** The person said no in their wallet: the EIP-1193 refusal code, or a wallet's own refusal. Words alone never count, except a wallet's own phrase for it when the error is a wallet's (no HTTP status, no other code). */
export function isRejected(e: unknown): boolean {
  if (e instanceof RowError) return e.row === "A1" || e.row === "A33";
  if (e instanceof ApiFailure) return false;
  if (e instanceof WalletRefused) return e.deliberate;
  if (e instanceof WalletFailed) return isDeliberateReject(e.reason, e.code);
  const code = codeOf(e);
  if (code === 4001 || code === "ACTION_REJECTED") return true;
  if (code !== undefined) return false;
  const text = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  return /user (rejected|denied|declined|cancel)|(rejected|denied|declined|cancelled|canceled) the request|request (was )?(rejected|declined)|closed the request/i.test(text);
}

const online = (): boolean => !(typeof navigator !== "undefined" && navigator.onLine === false);

const SOLANA_ERR = /custom program error|InstructionError|\bProgramFailed|TransactionError|AccountInUse|ComputationalBudgetExceeded|exceeded CUs/i;

/** A Solana transaction's own error (status.err or a simulation's), as a row and its Details. */
export function solanaErrorRow(err: unknown, logs?: readonly string[] | null): { row: RowId; params: Params; details: string[] } {
  const text = typeof err === "string" ? err : JSON.stringify(err ?? null);
  const program = (logs ?? []).map((l) => /Program (\w+) failed/.exec(l)?.[1]).find((x) => x !== undefined);
  const custom = /"Custom":\s*(\d+)|custom program error: (0x[0-9a-f]+)/i.exec(text);
  const detail = [program ? `program ${program}` : "", custom ? `error ${custom[1] ?? custom[2]}` : text.length <= 200 ? text : ""];
  if (/AccountInUse/i.test(text)) return { row: "C23b", params: {}, details: detail };
  if (/InsufficientFundsForRent|insufficient lamports.*\brent\b|\brent\b/i.test(text)) return { row: "C23c", params: { variant: "rent" }, details: detail };
  if (/InsufficientFunds|insufficient lamports|insufficient funds for fee/i.test(text)) return { row: "C23c", params: { variant: "fee" }, details: detail };
  if (/ComputationalBudgetExceeded|exceeded CUs|computational budget/i.test(text)) return { row: "C23d", params: {}, details: detail };
  return { row: "C23e", params: {}, details: detail };
}

/** The wallet's name for a line: what the page was told, else the connected wallet of that kind. */
const withWallet = (p: Params, lane?: "evm" | "solana"): Params => {
  if (p.wallet) return p;
  const name = walletNameOf(lane);
  return name ? { ...p, wallet: name } : p;
};

/** The table's parameters out of a context: the call site's flags (lane, side, afterSend, where) are not words. */
const pick = (c: Ctx): Params => {
  const rest: Params = { ...c };
  for (const k of ["lane", "side", "afterSend", "where", "movedIn"]) delete (rest as Record<string, unknown>)[k];
  return rest;
};

/** The call site's facts under what the row itself carries. The gas estimate a call site knows is the sending chain's coin: a Solana fee line never reads it. */
const SOLANA_FEE_ROWS: ReadonlySet<RowId> = new Set<RowId>(["C19b", "C19c", "C23c"]);
function forRow(row: RowId, base: Params, own: Params): Params {
  const merged: Params = { ...base, ...own };
  if (SOLANA_FEE_ROWS.has(row) && own.est === undefined) delete merged.est;
  return merged;
}

const CAUSE_ID_MAX = 40;

/** A short id of what went wrong, for a report: the API's code, the contract error's name, or the wallet's own code. Only letters, digits and _.: - are kept. */
export function causeIdOf(e: unknown): string | undefined {
  const raw = e instanceof ApiFailure ? e.code ?? undefined
    : e instanceof RowError || e instanceof UserFacingError ? undefined
    : revertOf(e, e instanceof Error ? e.message : typeof e === "string" ? e : "")?.name ?? (codeOf(e) === undefined ? undefined : `code_${String(codeOf(e))}`);
  const id = raw?.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, CAUSE_ID_MAX);
  return id ? id : undefined;
}

/** The row for any thrown thing, and the id of its cause when it has one. */
export function explain(e: unknown, ctx: Ctx = {}): ErrorView {
  const view = explainRow(e, ctx);
  const causeId = causeIdOf(e);
  return causeId === undefined ? view : { ...view, causeId };
}

/**
 * The row for any thrown thing. `ctx` is what the call site knows (the token, the chain, which wallet kind was asked); a row thrown with its own parameters keeps them.
 */
function explainRow(e: unknown, ctx: Ctx = {}): ErrorView {
  const base = pick(ctx);
  const lane = ctx.lane;
  const out = (row: RowId, p: Params = {}, details: ReadonlyArray<string | null | undefined> = [], o: { seconds?: number | null } = {}): ErrorView => {
    const view = buildView(row, withWallet(forRow(row, base, p), lane), details, o);
    return ctx.movedIn && !ctx.afterSend ? { ...view, message: afterMove(view.message, ctx.movedIn, view.params) } : view;
  };

  if (e instanceof RowError) {
    const cause = e.cause !== undefined && e.cause !== null ? wordsOf(e.cause) : null;
    return out(e.row, e.params, [e.details, cause]);
  }
  if (e instanceof WalletRewriteRefused) return out("A40", {}, [e.check, e.detail], {});
  // A line written for the screen by code that has no row of its own: shown as written (every cause the page knows has a row; this is only the last-resort carrier).
  if (e instanceof UserFacingError) return { ...out("E1", {}, [e.cause === undefined ? null : wordsOf(e.cause)]), message: e.message, actions: [], reportable: false };
  if (e instanceof WalletFailed) {
    if (isDeliberateReject(e.reason, e.code)) return out("A33", {}, []);
    const reason = e.reason;
    if (/\bv1\b|transaction version|version 0x81|legacy only|unsupported transaction/i.test(reason)) return out("A37", {}, ["v1 transaction", wordsOf(e)]);
    if (/cannot sign|does not support|not support|no signTransaction|wallet standard/i.test(reason)) return out("A36", {}, [wordsOf(e)]);
    if (e instanceof WalletRefused) return out("A34", {}, [wordsOf(e)]);
    return out("A35", {}, [wordsOf(e)]);
  }
  if (e instanceof ApiFailure) {
    const r = apiRow(e, ctx.where ?? "read");
    return out(r.row, r.params, [e.code ?? "", e.status ? `status ${e.status}` : "", e.apiMessage], { seconds: r.seconds ?? null });
  }
  if (e instanceof TimedOut) return out(ctx.side === "solana" || e.ms === SOLANA_READ_MS ? "D17b" : "D17a", {}, [wordsOf(e)]);

  const text = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  const words = wordsOf(e);

  if (isRejected(e)) return out("A1", {}, []);

  const code = codeOf(e);
  if (code === 4100) return out("A3", {}, [`code ${code}`, words]);
  if (code === 4200) return out("A4", {}, [`code ${code}`, words]);
  if (code === 4900) return out("A5", {}, [`code ${code}`, words]);
  if (code === 4901) return out("A6", {}, [`code ${code}`, words]);
  if (code === -32002) return out("A7", {}, [`code ${code}`, words]);

  const reverted = revertOf(e, text);
  if (reverted) return out(reverted.row, {}, [reverted.name, words]);

  if (/insufficient funds for gas|gas \* price|intrinsic gas too low|insufficient funds for transfer/i.test(text)) return out("C19a", {}, [words]);
  if (/insufficient lamports.*\brent\b|\brent\b/i.test(text) && /insufficient/i.test(text)) return out("C19c", {}, [words]);
  if (/insufficient lamports|insufficient funds for fee|attempt to debit an account/i.test(text)) return out("C19b", {}, [words]);
  if (/exceeds balance|insufficient (token )?balance|transfer amount exceeds/i.test(text)) return out("C19d", {}, [words]);
  if (/insufficient funds/i.test(text)) return out("C19a", {}, [words]);

  if (SOLANA_ERR.test(text)) {
    const s = solanaErrorRow(text);
    return out(s.row, s.params, s.details);
  }
  if (/blockhash not found/i.test(text)) return out("C24a", {}, [words]);
  if (/^Solana transaction \S+ not confirmed within/.test(text)) return out("C25", {}, [words]);
  if (/^Solana transaction \S+ may not have been sent/.test(text)) return out("C24b", {}, [words]);
  if (/altered the transaction|signed a different transaction/i.test(text)) return out("A40", {}, [words]);
  if (/unexpected length|64-byte/i.test(text)) return out(/64-byte/i.test(text) ? "A39" : "A38", {}, [words]);
  if (/active account/i.test(text)) return out("A32", {}, [words]);
  if (/wallet standard|v1 transaction|cannot sign/i.test(text)) return out("A36", {}, [words]);
  if (/No EVM wallet is connected/i.test(text)) return out("A20", {}, [words]);
  if (/No Solana wallet is connected/i.test(text)) return out("A21", {}, [words]);
  if (/multiple of/i.test(text)) return out("B30b", {}, [words]);
  if (/must be a positive|amount .*zero/i.test(text)) return out("B30a", {}, [words]);

  if (code === -32603) return out("A8", {}, [`code ${code}`, words]);

  // The Rome proxy answered: with nothing (not responding) or with a refusal (it would not prepare this step). A refusal is not an outage.
  if (/\brome_\w+/.test(text)) return out(/empty result|timed? ?out|unreachable/i.test(text) ? "C27b" : "C27a", {}, [words]);
  const bound = /no answer in (\d+) ms/.exec(text)?.[1];
  if (bound !== undefined) return out(Number(bound) === SOLANA_READ_MS ? "D17b" : "D17a", {}, [words]);
  if (/\b429\b|too many requests|rate.?limit/i.test(text)) return out(ctx.side === "rome" ? "D18c" : "B39a", {}, [words], { seconds: 60 });
  if (!online()) return out("D1a", {}, [words]);
  if (/failed to fetch|networkerror|load failed|fetch failed|ECONNREFUSED|ENOTFOUND|\b50[234]\b|timeout|timed out|unreachable/i.test(text) || (e instanceof TypeError && /fetch/i.test(text))) {
    if (ctx.side === "solana") return out("D17b", {}, [words]);
    if (ctx.side === "rome") return out("D17a", {}, [words]);
    return out("D19", {}, [words]);
  }
  return out("E1", { sent: ctx.afterSend ? "yes" : "no" }, [words]);
}

/** The line for any thrown thing, with the raw error logged: what `friendlyError` always was. */
export function friendlyError(e: unknown, log: (e: unknown) => void = (x) => console.error(x), ctx: Ctx = {}): string {
  if (!(e instanceof RowError)) log(e);
  return explain(e, ctx).message;
}

export { PossiblySent };
