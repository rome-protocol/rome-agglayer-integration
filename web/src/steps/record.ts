// Tells the API about a send that landed, so it can follow the transfer. POST /v1/transfers reads the transaction itself:
// what we send only names it. A transaction the API cannot see yet answers 404, so the call is repeated for about a minute.
// A send is written to this browser before the first call and dropped once the API has it. One the API never got (the page closed, the API down for
// longer than a minute) is posted again when the page loads and when Activity or Claim opens: the route takes a repeat of the same send.
import type { TransferView } from "../app/api";
import { config } from "../app/config";
import { RowError, UserFacingError } from "../wallet/errors";

export interface RecordInput {
  /** The network id of the chain the send was on: Rome's for a send from Rome by either wallet, the AggLayer chain's for an inbound send. */
  networkId: number;
  /** The EVM hash of the send step. */
  txHash: string;
  /** Labels the row for history only; the API never trusts it for amounts or destinations. */
  wallets: { evm: string | null; solana: string | null };
}

/** Waits between tries, in ms; the last one repeats until the budget is spent. */
export const RETRY_DELAYS_MS = [1000, 2000, 3000, 5000];
export const RETRY_BUDGET_MS = 60_000;

// Recording only runs after the send landed, so a 400 is never "this is not a bridge send" to the person whose tokens left.

const isTransfer = (b: unknown): b is { transfer: TransferView } => {
  const t = (b as { transfer?: { id?: unknown; status?: unknown } } | null)?.transfer;
  return typeof t?.id === "string" && typeof t.status === "string";
};

const PENDING_KEY = "solgate.pending-sends";
/** A send nobody has recorded for this long is dropped from the list: the API would have found it by now, or never will. */
const PENDING_MAX_AGE_MS = 7 * 24 * 3600 * 1000;

/** A send written down before it is posted: what the route needs to read it again, and the labels. */
export interface PendingSend extends RecordInput { at: number }

const isPending = (p: unknown): p is PendingSend => {
  const r = p as Partial<PendingSend> | null;
  return typeof r?.networkId === "number" && typeof r.txHash === "string" && typeof r.at === "number" && typeof r.wallets === "object" && r.wallets !== null;
};

/** The sends written down and not yet recorded. A browser with no storage, or a list that is not ours, gives none. */
export function pendingSends(now = Date.now()): PendingSend[] {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(PENDING_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter(isPending).filter((p) => now - p.at < PENDING_MAX_AGE_MS) : [];
  } catch { return []; }
}

const same = (a: RecordInput, b: RecordInput): boolean => a.networkId === b.networkId && a.txHash.toLowerCase() === b.txHash.toLowerCase();

function savePending(list: PendingSend[]): void {
  try { window.localStorage.setItem(PENDING_KEY, JSON.stringify(list)); } catch { /* a browser with no storage still records the send now */ }
}

/** Writes the send down before the API is told. */
export function rememberSend(i: RecordInput, now = Date.now()): void {
  if (pendingSends(now).some((p) => same(p, i))) return;
  savePending([...pendingSends(now), { networkId: i.networkId, txHash: i.txHash, wallets: i.wallets, at: now }]);
}

/** Takes the send off the list: the API has it, or it is not a bridge send. */
export function forgetSend(i: RecordInput): void {
  savePending(pendingSends().filter((p) => !same(p, i)));
}

const bodyOf = (i: RecordInput): string => {
  const wallets = { ...(i.wallets.evm ? { evm: i.wallets.evm } : {}), ...(i.wallets.solana ? { solana: i.wallets.solana } : {}) };
  return JSON.stringify({ networkId: i.networkId, txHash: i.txHash, ...(Object.keys(wallets).length ? { wallets } : {}) });
};

/** The sends being recorded by a click right now: the page does not post these again. */
const recording = new Set<string>();
const keyOf = (i: RecordInput): string => `${i.networkId}:${i.txHash.toLowerCase()}`;

/**
 * Posts each send on the list once. A 200 or 201 (the route takes a repeat) or a 400 (not a bridge send, never will be) takes it off the list; anything else keeps it for the next
 * time. Gives how many the API now has, so the page can read its lists again.
 */
export async function resendPending(o: { fetch?: typeof fetch; now?: number } = {}): Promise<number> {
  const f = o.fetch ?? fetch;
  let added = 0;
  for (const p of pendingSends(o.now)) {
    if (recording.has(keyOf(p))) continue;
    try {
      const res = await f(`${config.apiBase}/v1/transfers`, { method: "POST", headers: { "content-type": "application/json" }, body: bodyOf(p) });
      const answer: unknown = await res.json().catch(() => null);
      if ((res.status === 200 || res.status === 201) && isTransfer(answer)) { forgetSend(p); added += 1; }
      else if (res.status === 400) forgetSend(p);
    } catch { /* the API did not answer: the send stays on the list */ }
  }
  return added;
}

export async function recordTransfer(
  i: RecordInput,
  o: { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> } = {},
): Promise<TransferView> {
  const f = o.fetch ?? fetch;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const body = bodyOf(i);
  rememberSend(i);
  recording.add(keyOf(i));
  try {
    return await postUntilRecorded(i, body, f, sleep);
  } finally {
    recording.delete(keyOf(i));
  }
}

async function postUntilRecorded(i: RecordInput, body: string, f: typeof fetch, sleep: (ms: number) => Promise<void>): Promise<TransferView> {
  let waited = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await f(`${config.apiBase}/v1/transfers`, { method: "POST", headers: { "content-type": "application/json" }, body });
      const answer: unknown = await res.json().catch(() => null);
      if ((res.status === 200 || res.status === 201) && isTransfer(answer)) { forgetSend(i); return answer.transfer; }
      // Not mined where the API looks yet, a rate limit or a server fault: try again. A transaction that is not a bridge send never will be.
      if (res.status === 400) { forgetSend(i); throw new RowError("B34", {}, "bad_tx"); }
    } catch (e) {
      if (e instanceof UserFacingError) throw e;
    }
    const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]!;
    if (waited + delay > RETRY_BUDGET_MS) throw new RowError("D25");
    waited += delay;
    await sleep(delay);
  }
}

/** Puts ?transfer=<id> in the address bar, so a reload or a shared link names the transfer. */
export function showTransferInAddressBar(id: string): void {
  try {
    const url = new URL(window.location.href);
    url.searchParams.set("transfer", id);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  } catch { /* an address bar that cannot be changed is not a failure of the transfer */ }
}

/** Takes ?transfer= out of the address bar again (the transfer is put away). */
export function clearTransferInAddressBar(): void {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete("transfer");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  } catch { /* an address bar that cannot be changed is not a failure */ }
}

/** The transfer a link or a reload names in the address bar (?transfer=<id>), or null. Only a plain id is taken. */
export function transferInAddressBar(): string | null {
  try {
    const id = new URL(window.location.href).searchParams.get("transfer");
    return id && /^[\w-]{1,80}$/.test(id) ? id : null;
  } catch { return null; }
}
