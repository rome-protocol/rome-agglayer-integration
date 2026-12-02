// The probe's little web server, it serves the page and forwards READS only. The Solana endpoint and the API address are
// server settings, so no key and no address is in the page or in git. A JSON-RPC request is forwarded only when every method is a read on the probe's list (net.ts); a send of
// any kind, a verb other than GET and POST, and any other path are refused here and never reach the upstream.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { guardedFetch, ProbeRefused, ROME_READ_METHODS, SOLANA_READ_METHODS, type Fetch } from "./net";

export interface Asset { type: string; body: string | Uint8Array }
export interface ServerOptions {
  /** The files served, by path. */
  assets: Record<string, Asset>;
  /** The Solana RPC the page's blockhash read goes to (a keyed URL: a server setting). */
  solanaUrl: string;
  /** The Solgate API the page's chain, token and quote reads go to. */
  apiUrl: string;
  /** Optional: a Rome proxy to read through the server instead of the chain's public URL (when the browser cannot read it). */
  romeUrl?: string | undefined;
  fetchImpl?: Fetch;
  userAgent?: string;
}

/** Outside requests name the project, never a person. */
export const PROBE_USER_AGENT = "solgate sign-probe (rome@romeprotocol.com)";
const MAX_BODY = 1_000_000;

const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https:; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => { size += c.length; if (size > MAX_BODY) { reject(new ProbeRefused("a request body over 1 MB")); req.destroy(); } else parts.push(c); });
    req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
    req.on("error", reject);
  });
}

export function createProbeServer(o: ServerOptions): Server {
  const inner = o.fetchImpl ?? fetch;
  const headers = { "user-agent": o.userAgent ?? PROBE_USER_AGENT };
  const solana = guardedFetch(inner, { methods: SOLANA_READ_METHODS, where: "the Solana endpoint" });
  const rome = guardedFetch(inner, { methods: ROME_READ_METHODS, where: "the Rome proxy" });
  const api = guardedFetch(inner, { methods: [], allowGet: ["/v1/"], where: "the Solgate API" });

  const send = (res: ServerResponse, status: number, type: string, body: string | Uint8Array): void => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": CSP, "referrer-policy": "no-referrer" });
    res.end(body);
  };
  const reply = async (res: ServerResponse, upstream: Promise<Response>): Promise<void> => {
    const r = await upstream;
    send(res, r.status, r.headers.get("content-type") ?? "application/json", await r.text());
  };

  return createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? "/", "http://probe.invalid");
        const path = url.pathname;
        if (req.method === "GET" && path === "/probe/config") return send(res, 200, "application/json", JSON.stringify({ rome: o.romeUrl !== undefined }));
        if (req.method === "GET" && path.startsWith("/v1/")) return await reply(res, api(new URL(`${path}${url.search}`, o.apiUrl).href, { method: "GET", headers }));
        if (req.method === "POST" && (path === "/rpc/solana" || (path === "/rpc/rome" && o.romeUrl !== undefined))) {
          const body = await readBody(req);
          const target = path === "/rpc/solana" ? o.solanaUrl : o.romeUrl!;
          return await reply(res, (path === "/rpc/solana" ? solana : rome)(target, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body }));
        }
        if (req.method === "GET") {
          const asset = o.assets[path === "/" ? "/index.html" : path];
          if (asset) return send(res, 200, asset.type, asset.body);
          return send(res, 404, "text/plain", "not found");
        }
        return send(res, 405, "text/plain", "the sign-only probe serves reads only");
      } catch (e) {
        if (e instanceof ProbeRefused) return send(res, 403, "application/json", JSON.stringify({ error: e.message }));
        return send(res, 502, "application/json", JSON.stringify({ error: "the upstream did not answer" }));
      }
    })();
  });
}
