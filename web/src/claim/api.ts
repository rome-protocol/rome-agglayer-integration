// GET /v1/transfers/:id/claim (backend/src/api/claim.ts): the steps that finish a transfer. The page asks once per click, and once per transfer, status and wallet while a Move is shown (the number of signatures, useMoveStepCount).
import { config } from "../app/config";
import type { StepView, TransferView } from "../app/api";
import { ApiFailure, readApiBody, retryAfterOf } from "../errors/classes";

export interface ClaimAnswer {
  transfer: TransferView;
  /** What the person signs, in order. Empty when there is nothing to sign: `message` says why. */
  steps: StepView[];
  /** Why there is nothing to sign: the transfer is already `claimed` or `complete` (the page words it, errors/table.ts B5b), or its claim is on the chain and the record has not caught up (`recording`: no Move is offered until it has). */
  state?: "claimed" | "complete" | "recording";
  message?: string;
  /** Receive: the same work as each call in its own approval, with no fee, for a wallet whose one-signature preparation fails. */
  fallback?: StepView[];
}

/** The API answered with an error: its status and stable code (proof_not_ready, bad_wallet, not_claimable, rate_limited,...) and its own plain words. */
export class ClaimError extends ApiFailure {}

/** `solanaWallet`: only for a transfer to be moved to a Solana wallet, which must be its receiver. */
export async function loadClaim(id: string, solanaWallet?: string, f: typeof fetch = fetch): Promise<ClaimAnswer> {
  const query = solanaWallet ? `?solanaWallet=${encodeURIComponent(solanaWallet)}` : "";
  const res = await f(`${config.apiBase}/v1/transfers/${encodeURIComponent(id)}/claim${query}`, { cache: "no-store" });
  const body = (await res.json().catch(() => null)) as { error?: unknown; message?: unknown; steps?: unknown } | null;
  if (!res.ok) {
    const said = readApiBody(body);
    throw new ClaimError(res.status, said.code, said.message, said.fields, retryAfterOf(res));
  }
  if (!body || !Array.isArray(body.steps)) throw new Error("The claim answer has no steps.");
  return body as unknown as ClaimAnswer;
}

/**
 * Tells the API a Receive needed two approvals (backend/src/api/fallbacks.ts): the kind only, no wallet and no transfer. Fire and forget: whatever happens, the person sees nothing and waits for nothing.
 * `keepalive` lets the report leave even if the page is closed right after.
 */
export async function reportFallback(how: "two-approvals" | "two-signature", f: typeof fetch = fetch): Promise<void> {
  try {
    await f(`${config.apiBase}/v1/receive/fallback`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: how }), keepalive: true });
  } catch {
    // A report that does not arrive changes nothing for the person.
  }
}
