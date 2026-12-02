// A same-origin door to our own Solana endpoint. The endpoint carries a key, so it stays in the server's
// environment (SOLANA_RPC_PROXY_URL, else SOLANA_RPC_URL); the browser only talks to this path. Only the calls the wallet flow makes get through.
import { publicOrigin } from "../../linkCard";
import { clientOf, createBuckets, foreignPage, readLimits, sendLimits, upstreamOf, walletFixesOn } from "./gate";

const ALLOWED = new Set([
  "getLatestBlockhash", "getBlockHeight", "getSlot", "getSignatureStatuses", "sendTransaction", "getTransaction",
  "getAccountInfo", "getBalance", "getTokenAccountBalance",
]);
/**
 * Read-only methods of the Solana-wallet lane, allowed only while the wallet-fixes switch is on (gate.ts reads it): the compute a transaction uses (its simulation, no
 * signature, nothing written; it costs the keyed endpoint a call, so each client is limited to a few a minute) and whether a blockhash is still alive. With the switch off the list above is all there is.
 */
const WITH_FIXES = new Set(["simulateTransaction", "isBlockhashValid"]);
const simulations = createBuckets();
/** Every read counts against the client, simulations too (they take from this bucket first, then from their own). A signed transaction on its way out (sendTransaction) is not a read: it takes from the send bucket below. */
const { burst: readBurst, refillMs: readRefillMs } = readLimits();
const reads = createBuckets({ burst: readBurst, refillMs: readRefillMs });
const { burst: sendBurst, refillMs: sendRefillMs } = sendLimits();
const sends = createBuckets({ burst: sendBurst, refillMs: sendRefillMs });
/** A v1 transaction is at most 4 KB (about 5.5 KB as base64), so nothing the wallet flow sends is near this. */
const MAX_BODY = 32_768;
const USER_AGENT = "solgate (rome@romeprotocol.com)";
const json = (body: unknown, status: number) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export const dynamic = "force-dynamic";

/** The body as text, or null once it is over the cap: the declared size is checked first, and a stream is cut off at the cap. */
async function readCapped(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export async function POST(req: Request): Promise<Response> {
  const upstream = upstreamOf();
  if (!upstream) return json({ error: "not_configured" }, 503);
  // Only the app's own pages call this door, and only with JSON (a form or a plain-text post from another site is neither).
  if (!/^application\/json\b/i.test(req.headers.get("content-type") ?? "")) return json({ error: "unsupported_media_type" }, 415);
  if (foreignPage(req.headers, publicOrigin(process.env["AGGLAYER_PUBLIC_API_URL"]))) return json({ error: "forbidden_origin" }, 403);
  let body: { method?: unknown };
  try {
    const text = await readCapped(req);
    if (text === null) return json({ error: "too_large" }, 413);
    body = JSON.parse(text) as { method?: unknown };
  } catch {
    return json({ error: "bad_json" }, 400);
  }
  if (Array.isArray(body) || typeof body?.method !== "string") return json({ error: "bad_request" }, 400);
  if (!ALLOWED.has(body.method)) {
    if (!WITH_FIXES.has(body.method) || !(await walletFixesOn())) return json({ error: "method_not_allowed" }, 403);
  }
  const client = clientOf(req.headers);
  if (body.method === "sendTransaction" ? !sends(client) : !reads(client)) return json({ error: "rate_limited" }, 429);
  if (body.method === "simulateTransaction" && !simulations(client)) return json({ error: "rate_limited" }, 429);
  try {
    const res = await fetch(upstream, {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": USER_AGENT },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch {
    return json({ error: "upstream_unreachable" }, 502);
  }
}
