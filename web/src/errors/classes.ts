// The error classes of the wallet and the API paths. Kept apart from the words (table.ts) and from the reading of an error (explain.ts), so each can import them with no cycle.
import type { RowId } from "./rows";
import { fill } from "./fill";
import { TABLE, type Params } from "./table";

/** The line of a row, filled; null for a row that says nothing. */
export function sayRow(id: RowId, p: Params = {}): string | null {
  const s = TABLE[id].say;
  const text = typeof s === "function" ? s(p) : s;
  return text === null ? null : fill(text, p);
}

/** An error whose words are already written for the screen. */
export class UserFacingError extends Error {}

/**
 * An error that IS a row of the table: the cause, what the page knows of it (`params`) and, for Details only, the codes or the other party's own words. Its message is the row's line
 * as the page can fill it where it was thrown; the screen fills the rest (the wallet's name) when it explains it (explain.ts).
 */
export class RowError extends UserFacingError {
  constructor(readonly row: RowId, readonly params: Params = {}, readonly details: string | null = null, options?: { cause?: unknown }) {
    super(sayRow(row, params) ?? "", options);
  }
}

/** The send was signed and may have landed (no receipt in time, or Solana could not confirm it), so the page must not invite a second send. `hash` is null when the wire went out but no EVM hash is known. */
export class PossiblySent extends RowError {
  constructor(readonly hash: string | null, row: RowId = "A13", params: Params = {}, details: string | null = null) { super(row, params, details); }
}

/**
 * A step the wallet signed whose outcome the page cannot yet show. The bridge send is recorded by its hash and said as on its way; every other step says where to look.
 * `params` for A14: `{ variant: "seen" }` when Solana confirmed the transaction and only the Rome receipt is missing, `{ chain: "Solana" }` when Solana's own answer was lost.
 */
export function maybeLanded(hash: string | null, send: boolean, params: Params = {}): PossiblySent {
  return send ? new PossiblySent(hash) : new PossiblySent(hash, "A14", params);
}

/** The real message of a one-transaction call is past what a v1 transaction holds (bytes or accounts). Nothing has been signed. */
export class TooBigForOne extends Error {
  constructor(readonly bytes: number, readonly accounts: number, message = `${bytes} bytes and ${accounts} accounts do not fit one transaction`) { super(message); }
}

/** The one-signature message could not be built (the proxy did not answer, or refused). Nothing has been signed. */
export class NotPrepared extends Error {
  constructor(cause: unknown) { super("The one-signature call could not be built", { cause }); }
}

/**
 * The one-signature way cannot make THIS call: the proxy refused to find its accounts, or the call lists more than one transaction holds. Nothing has been
 * signed and the wallet has not been asked, so the call may go the two-signature way, the one case that way is kept for. Any other failure on the
 * one-signature path is that phase's own error and is shown as it is.
 */
export class OneSignatureUnavailable extends Error {
  constructor(cause: unknown) { super("This call cannot be made with one signature", { cause }); }
}

/**
 * The wallet signed something other than what the page handed it and the page refused to send it. `check` names the failed check, `detail` is the decoded difference (what
 * the wallet changed: config fields, addresses, instructions). Nothing has been sent. Both go to Details; the screen's line is A40.
 */
export class WalletRewriteRefused extends Error {
  constructor(readonly check: string, readonly detail: string) { super(`The wallet altered the transaction message while signing; refusing to send it (${check}). ${detail}`); }
}

/** The wallet failed to sign (not a refusal by the visitor, though its reason may say so): `reason` is the wallet's own message, which goes to Details only. */
export class WalletFailed extends Error {
  readonly reason: string;
  /** The wallet's own error code, when it gave one (EIP-1193 4001 for a refusal). */
  readonly code?: unknown;
  constructor(reason: string, cause?: unknown) {
    super(reason, cause === undefined ? undefined : { cause });
    this.reason = reason;
    const code = (cause as { code?: unknown } | null | undefined)?.code;
    if (code !== undefined) this.code = code;
  }
}

/** The wallet's own words say the visitor refused (reject, denied, declined) or it gave the refusal code 4001: a final answer, never asked again. */
export function isDeliberateReject(reason: string, code?: unknown): boolean {
  return code === 4001 || code === "ACTION_REJECTED" || /reject|denied|declin/i.test(reason);
}

/**
 * A wallet's refusal as the wallet-fixes switch reports it (signer.ts): the wallet's own reason, kept as it said it. `deliberate`: the words are the visitor's own "no", which is a cancel;
 * every other refusal, such as a false flag the wallet raised, is A34 with the wallet's reason in Details.
 */
export class WalletRefused extends WalletFailed {
  readonly deliberate: boolean;
  constructor(reason: string, cause?: unknown) {
    super(reason, cause);
    this.deliberate = isDeliberateReject(reason, this.code);
  }
}

/**
 * The API answered with an error: its status, its stable code, the fields beside the code (sym, chain, min, max, reason,...) and its own words. The words go to Details only; the page's line comes from the
 * code (apiRow.ts). `retryAfter`: seconds, from the Retry-After header of a 429.
 */
export class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: string | null, readonly apiMessage: string, readonly fields: Record<string, unknown> = {}, readonly retryAfter?: number) {
    super(apiMessage);
  }
}

/** The body of an error answer: its code, its fields (everything but the code and the words) and its words. */
export function readApiBody(body: unknown): { code: string | null; message: string; fields: Record<string, unknown> } {
  if (body === null || typeof body !== "object") return { code: null, message: "", fields: {} };
  const { error, message, ...fields } = body as Record<string, unknown>;
  return { code: typeof error === "string" && /^[a-z0-9_]+$/.test(error) ? error : null, message: typeof message === "string" ? message : "", fields };
}

/** The Retry-After of an answer in seconds, when it gave a plain number. */
export function retryAfterOf(res: { headers?: { get(name: string): string | null } | undefined }): number | undefined {
  const n = Number(res.headers?.get("retry-after"));
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : undefined;
}

/** A phase of a Solana call that did not answer: the blockhash read, the Rome proxy, the earlier step's effect, the preparation of the call. The cause goes to Details. */
export function phaseError(kind: "solana" | "rome" | "earlier" | "build", cause: unknown): RowError {
  const row = kind === "solana" ? "C26" : kind === "rome" ? "C27b" : kind === "earlier" ? "C29" : "C27a";
  return new RowError(row, {}, null, { cause });
}

/** The JSON of an answer, or null when it has none or is not JSON: reading it never throws. */
export async function bodyOf(res: { json?: () => Promise<unknown> }): Promise<unknown> {
  try {
    return typeof res.json === "function" ? await res.json() : null;
  } catch {
    return null;
  }
}
