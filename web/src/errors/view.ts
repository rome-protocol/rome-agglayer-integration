// What a screen draws for a failure: the line, the Details behind it, and what can be done next. Built from a row of the table and what the page knows (explain.ts).
import { fill } from "./fill";
import type { RowId } from "./rows";
import { ACTION_LABEL, TABLE, type Action, type Params, type Retry } from "./table";

export interface ErrorView {
  row: RowId;
  /** The main line. Empty for a cause that says nothing. */
  message: string;
  /** Codes, and the wallet's or the chain's own words: collapsed behind "Details" with a copy icon. Never in the main line. */
  details: string | null;
  /** "manual": a Retry button. "auto": the page asks again by itself and counts down. null: trying again would not help. */
  retry: Retry | null;
  /** The wait of an automatic retry, in seconds. */
  seconds: number | null;
  actions: Action[];
  /** The Report button is drawn where this is true (and the reports switch is on). */
  reportable: boolean;
  /** A short id of the cause for a report: the API's error code, a contract error's name, a wallet's own code. Absent when the page has none. */
  causeId?: string;
  /** The transaction the failure is about (an EVM hash or a Solana signature), when the screen knows it. Sent with a report only when it has the right shape. */
  tx?: string;
  params: Params;
}

const DETAILS_MAX = 400;

/** The pieces of Details as one line: empty and repeated pieces dropped, the whole cut at a sane length. */
export function joinDetails(parts: ReadonlyArray<string | null | undefined>): string | null {
  const seen: string[] = [];
  for (const p of parts) {
    const t = (p ?? "").replace(/\s+/g, " ").trim();
    if (t !== "" && !seen.includes(t)) seen.push(t);
  }
  if (seen.length === 0) return null;
  const all = seen.join(" · ");
  return all.length > DETAILS_MAX ? `${all.slice(0, DETAILS_MAX).trimEnd()}…` : all;
}

export function buildView(row: RowId, params: Params, details: ReadonlyArray<string | null | undefined> = [], o: { seconds?: number | null } = {}): ErrorView {
  const entry = TABLE[row];
  const say = typeof entry.say === "function" ? entry.say(params) : entry.say;
  const retry = entry.retry && (!entry.retryWhen || entry.retryWhen(params)) ? entry.retry : null;
  return {
    row,
    message: say === null ? "" : fill(say, params),
    details: joinDetails(details),
    retry,
    seconds: retry === "auto" ? o.seconds ?? 60 : null,
    actions: [...(entry.actions ?? [])],
    reportable: (entry.actions ?? []).includes("report"),
    params,
  };
}

/** The label of an action's button. */
export function actionLabel(a: Action, p: Params): string {
  const l = ACTION_LABEL[a];
  return typeof l === "function" ? l(p) : l;
}
