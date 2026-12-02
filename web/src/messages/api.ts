// GET /v1/messages (backend/src/api/messages.ts, docs/openapi/messages.yaml): the messages sent from a wallet or contract, or to one. The shape is copied, not imported. Only what the page reads is listed.
import { config } from "../app/config";
import { HttpError } from "../app/api";
import { bodyOf, readApiBody, retryAfterOf } from "../errors/classes";
import type { TransferStatus } from "../app/api";

export interface MessageView {
  id: string;
  status: TransferStatus;
  needsAttention: boolean;
  source: { networkId: number; name: string };
  destination: { networkId: number; name: string };
  /** The origin the receiver sees: the account that called the bridge. */
  sender: { networkId: number; address: string; solanaWallet: boolean };
  /** The contract on the destination whose message handler runs. */
  receiver: string;
  /** The coin the message carries, in wei. */
  value: string;
  dataHash: string;
  /** The data, as 0x hex; null until the bridge service has indexed it, and left out of a list above 8,192 bytes (`dataTooLarge`). */
  data?: string | null;
  dataTooLarge?: boolean;
  claimAfter: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface MessagePage { items: MessageView[]; next: string | null }

/** Which end of a message the address is: the origin that sent it, or the contract it is for. */
export type MessageEnd = "sender" | "receiver";

/** One page, newest first. `status`: "claimable" asks for the ready ones only. `address` is a 0x address or a Solana public key (the API maps it to its Rome address). */
export async function loadMessages(end: MessageEnd, address: string, cursor: string | null = null, f: typeof fetch = fetch, status?: "claimable"): Promise<MessagePage> {
  const q = new URLSearchParams({ [end]: address, limit: "20" });
  if (cursor) q.set("cursor", cursor);
  // `claimable`: only the messages that wait for a claim, however old, so the newest-first page never cuts one off.
  if (status) q.set("status", status);
  const path = `/v1/messages?${q.toString()}`;
  const res = await f(`${config.apiBase}${path}`, { cache: "no-store" });
  if (!res.ok) {
    const said = readApiBody(await bodyOf(res));
    throw new HttpError("/v1/messages", res.status, said.code, said.fields, retryAfterOf(res));
  }
  const body = (await res.json()) as Partial<MessagePage>;
  if (!Array.isArray(body.items)) throw new Error("The messages answer is not a list.");
  return { items: body.items, next: typeof body.next === "string" ? body.next : null };
}

/** What the chain's own code says about an address (GET /v1/messages/code, answered only while the redesign's switch is on). `null`: not known. */
export interface CodeFacts { hasCode: boolean | null; hasHandler: boolean | null }

/** The code answer for an address on one network. Throws when the API does not answer it (the card then says nothing for that chain). */
export async function loadCodeFacts(networkId: number, address: string, f: typeof fetch = fetch): Promise<CodeFacts> {
  const q = new URLSearchParams({ network: String(networkId), address });
  const res = await f(`${config.apiBase}/v1/messages/code?${q.toString()}`, { cache: "no-store" });
  if (!res.ok) throw new HttpError("/v1/messages/code", res.status);
  const body = (await res.json()) as Partial<CodeFacts>;
  const known = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
  return { hasCode: known(body.hasCode), hasHandler: known(body.hasHandler) };
}
