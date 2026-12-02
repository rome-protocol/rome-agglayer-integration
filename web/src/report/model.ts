// What a report holds, and what the sheet shows before it goes. The same function builds both, so the sheet can never show less than is sent.
import type { ErrorView } from "../errors/view";

/** The most characters of a note (the server keeps the same). */
export const NOTE_MAX = 280;

/** The fields of a report as POST /v1/reports takes them. Nothing about the visitor, the wallet or the browser. */
export interface ReportBody { code: string; cause?: string; chain?: string; page?: string; tx?: string; note?: string }

const CAUSE = /^[A-Za-z0-9_.:-]{1,40}$/;
const EVM_HASH = /^0x[0-9a-fA-F]{64}$/;
const SOLANA_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

/** What the page knows beyond the failure: the Rome chain in use and the build. */
export interface ReportContext { chain: number | null; page: string }

/** The report for a failure: the row's code, the cause id and the transaction when they have the right shape, the chain, the page and the note (cut to its limit). */
export function reportBody(view: ErrorView, ctx: ReportContext, note: string): ReportBody {
  const body: ReportBody = { code: view.row };
  if (view.causeId && CAUSE.test(view.causeId)) body.cause = view.causeId;
  if (ctx.chain !== null && Number.isInteger(ctx.chain) && ctx.chain >= 0) body.chain = String(ctx.chain);
  if (ctx.page && /^[A-Za-z0-9._-]{1,40}$/.test(ctx.page)) body.page = ctx.page;
  if (view.tx && (EVM_HASH.test(view.tx) || SOLANA_SIGNATURE.test(view.tx))) body.tx = view.tx;
  const text = Array.from(note.replace(/\s+/g, " ").trim()).slice(0, NOTE_MAX).join("");
  if (text !== "") body.note = text;
  return body;
}

/** The rows of the sheet: each field of the body in words, and the one thing the server adds. */
export function reportRows(body: ReportBody): { label: string; value: string }[] {
  return [
    { label: "Problem", value: body.code },
    ...(body.cause ? [{ label: "Cause", value: body.cause }] : []),
    ...(body.chain ? [{ label: "Chain", value: body.chain }] : []),
    ...(body.page ? [{ label: "Page", value: body.page }] : []),
    ...(body.tx ? [{ label: "Transaction", value: body.tx }] : []),
    { label: "Time", value: "Added when it arrives" },
  ];
}
