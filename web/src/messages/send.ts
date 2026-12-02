// POST /v1/messages/send (builds the send), POST /v1/messages (records the sent transaction) and GET /v1/messages/:id/claim (the claim step for a Solana wallet): backend/src/api/messages.ts, docs/openapi/messages.yaml.
// The shapes are copied, not imported. The API never signs: the steps go to the connected wallet.
import type { StepView } from "../app/api";
import { config } from "../app/config";
import { ClaimError } from "../claim/api";
import { ApiFailure, bodyOf, readApiBody, retryAfterOf } from "../errors/classes";
import { RETRY_BUDGET_MS, RETRY_DELAYS_MS } from "../steps/record";
import type { MessageView } from "./api";

/** What POST /v1/messages/send takes: both ends of a message (one is the Rome chain), the contract that reads it on `to`, its data and the wallet that sends. Zero value only: the form has no value field. */
export interface SendBody { from: number; to: number; receiver: string; data: string; wallet: string }

/** What it answers: the steps to sign, the Rome address the receiver sees as the origin, and facts to say (`receiver_has_no_code`). */
export interface SendAnswer { steps: StepView[]; origin: string; warnings?: string[] }

async function fail(res: Response): Promise<never> {
  const said = readApiBody(await bodyOf(res));
  throw new ApiFailure(res.status, said.code, said.message, said.fields, retryAfterOf(res));
}

const post = (path: string, body: unknown, f: typeof fetch): Promise<Response> =>
  f(`${config.apiBase}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });

export async function loadSend(body: SendBody, f: typeof fetch = fetch): Promise<SendAnswer> {
  const res = await post("/v1/messages/send", body, f);
  if (!res.ok) return fail(res);
  const answer = (await res.json().catch(() => null)) as Partial<SendAnswer> | null;
  if (!answer || !Array.isArray(answer.steps) || answer.steps.length === 0) throw new Error("The send answer has no steps.");
  return { steps: answer.steps, origin: String(answer.origin ?? ""), ...(Array.isArray(answer.warnings) ? { warnings: answer.warnings } : {}) };
}

/** The send's transaction, told to the API so it follows the message. The chain may not show the transaction yet, so a miss is asked again for about a minute. Gives the rows, or null when the API has none by then. */
export async function recordMessage(i: { networkId: number; txHash: string; solanaWallet?: string | null }, o: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {}): Promise<MessageView[] | null> {
  const f = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const body = { networkId: i.networkId, txHash: i.txHash, ...(i.solanaWallet ? { solanaWallet: i.solanaWallet } : {}) };
  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await post("/v1/messages", body, f);
      const answer = (await res.json().catch(() => null)) as { messages?: unknown } | null;
      if ((res.status === 200 || res.status === 201) && Array.isArray(answer?.messages)) return answer.messages as MessageView[];
      // A refusal that asking again cannot change (not a message, or the direction is off).
      if (res.status === 400 || res.status === 403) return null;
    } catch { /* the API did not answer: ask again */ }
    const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]!;
    if (waited + delay > RETRY_BUDGET_MS) return null;
    waited += delay;
    await sleep(delay);
  }
}

/** The steps of one message's claim for a Solana wallet (it may send the claim on Rome: anyone may claim). Empty steps: `message` says why. */
export async function loadMessageClaim(id: string, solanaWallet: string, f: typeof fetch = fetch): Promise<{ steps: StepView[]; message?: string }> {
  const res = await f(`${config.apiBase}/v1/messages/${encodeURIComponent(id)}/claim?solanaWallet=${encodeURIComponent(solanaWallet)}`, { cache: "no-store" });
  const body = (await bodyOf(res)) as { steps?: unknown; message?: unknown } | null;
  if (!res.ok) {
    const said = readApiBody(body);
    throw new ClaimError(res.status, said.code, said.message, said.fields, retryAfterOf(res));
  }
  if (!body || !Array.isArray(body.steps)) throw new Error("The claim answer has no steps.");
  return { steps: body.steps as StepView[], ...(typeof body.message === "string" ? { message: body.message } : {}) };
}
