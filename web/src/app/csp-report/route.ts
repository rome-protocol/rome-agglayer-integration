// Where a browser reports a Content-Security-Policy violation (app/csp.ts names this path in report-uri and report-to). The report is reduced to what report.ts keeps and written as one line to the server's log, which
// the monitoring reads; nothing is stored here. Each client is limited, a report is capped at a few KB, and the answer is 204 with no body: a browser does not read it, and nothing about the server is told.
import { clientOf, createBuckets } from "../rpc/solana/gate";
import { violationsOf } from "./report";

/** A violation report is a few hundred bytes. */
const MAX_BODY = 8192;
/** Per client: 20 at once, then one every 3 seconds. A page that breaks the policy over and over cannot fill the log. */
const allow = createBuckets({ burst: 20, refillMs: 3000 });
const none = () => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });

export const dynamic = "force-dynamic";

export async function POST(req: Request): Promise<Response> {
  if (!/^application\/(csp-report|reports\+json|json)\b/i.test(req.headers.get("content-type") ?? "")) return new Response(null, { status: 415 });
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY) return new Response(null, { status: 413 });
  if (!allow(clientOf(req.headers))) return none();
  let body: unknown;
  try { body = JSON.parse((await req.text()).slice(0, MAX_BODY)); } catch { return none(); }
  for (const v of violationsOf(body)) console.warn(JSON.stringify({ event: "csp_violation", ...v }));
  return none();
}
