// What guards the forwarder (route.ts): the origin check (a page of another site is refused), the per-client read limits (a signed transaction on its way out is not a read), and the table of clients
// held in memory with its full-table rule. Its one costly method: simulateTransaction runs on our keyed Solana endpoint for whoever asks, so it is allowed only while the wallet-fixes switch is on
// (AGGLAYER_SOLANA_WALLET_FIXES, served as `solanaWalletFixes` in GET /v1/switches, active only with the guards on too) and each client may make a few per minute. With the switch off, the
// forwarder's list is exactly what it was before. The switch is read by the web server from the API (API_INTERNAL_URL, the same way as themeServer.ts), kept a few seconds; any failure is off.

/** How long the server keeps the switch: a few seconds, so a flip takes effect within moments and a busy forwarder does not ask the API for every call. */
export const SWITCH_CACHE_MS = 3000;
/** How long the server waits for the API; a switch that does not answer is off. */
export const SWITCH_TIMEOUT_MS = 1500;
const USER_AGENT = "solgate (rome@romeprotocol.com)";

export interface FixesOnDeps {
  /** Where the server reaches the API (API_INTERNAL_URL). Unset: off. */
  base: string | undefined;
  fetch?: typeof fetch;
  now?: () => number;
}

/** A reader of "are the wallet fixes on": true only when the API serves `solanaWalletFixes: true` and `solanaWalletGuards: true`. Anything else, and any failure, is false. */
export function createFixesOn(d: FixesOnDeps): () => Promise<boolean> {
  let kept: { at: number; value: Promise<boolean> } | null = null;
  const now = d.now ?? (() => Date.now());
  return () => {
    const base = d.base?.trim().replace(/\/+$/, "");
    if (!base) return Promise.resolve(false);
    const at = now();
    if (kept && at - kept.at < SWITCH_CACHE_MS) return kept.value;
    const value = (async () => {
      try {
        const res = await (d.fetch ?? fetch)(`${base}/v1/switches`, { cache: "no-store", headers: { "user-agent": USER_AGENT, accept: "application/json" }, signal: AbortSignal.timeout(SWITCH_TIMEOUT_MS) });
        if (!res.ok) return false;
        const body = (await res.json()) as { solanaWalletFixes?: unknown; solanaWalletGuards?: unknown } | null;
        return body?.solanaWalletFixes === true && body?.solanaWalletGuards === true;
      } catch { return false; }
    })();
    kept = { at, value };
    return value;
  };
}

let reader: { base: string | undefined; read: () => Promise<boolean> } | null = null;
/** The server's one reader, kept across requests so its cache holds. The address is read at each ask (the server's environment at run); a changed address starts a new reader. */
export function walletFixesOn(): Promise<boolean> {
  const base = process.env["API_INTERNAL_URL"];
  if (!reader || reader.base !== base) reader = { base, read: createFixesOn({ base }) };
  return reader.read();
}

/** The most simulations one client can make at once, and how often one more is given back: 8 at once, then one every 6 seconds (10 a minute). A send makes one; a Receive a few. */
export const SIMULATE_BURST = 8;
export const SIMULATE_REFILL_MS = 6000;
/** Every other method, per client: 60 at once, then two a second (120 a minute). A send or a Receive polls a few times a second at most. These are the defaults; the deploy sets them (SOLANA_RPC_READ_BURST, SOLANA_RPC_READ_REFILL_MS). */
export const READ_BURST = 60;
export const READ_REFILL_MS = 500;

/** A setting that is a positive whole number; anything else (unset, empty, zero, negative, a fraction, text) is the default. */
function positiveInt(raw: string | undefined, fallback: number): number {
  const v = raw?.trim();
  if (!v || !/^\d+$/.test(v)) return fallback;
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

/** The read limits from the deploy's environment, the defaults above where a value is missing or bad. */
export function readLimits(env: Record<string, string | undefined> = process.env): { burst: number; refillMs: number } {
  return { burst: positiveInt(env["SOLANA_RPC_READ_BURST"], READ_BURST), refillMs: positiveInt(env["SOLANA_RPC_READ_REFILL_MS"], READ_REFILL_MS) };
}
/** A signed transaction on its way out (sendTransaction), per client, in a bucket of its own: 10 at once, then one every 6 seconds (10 a minute). A send or a Receive makes one or two; a client past this is a loop or a script. These are the defaults; the deploy sets them (SOLANA_RPC_SEND_BURST, SOLANA_RPC_SEND_REFILL_MS). */
export const SEND_BURST = 10;
export const SEND_REFILL_MS = 6000;
/** The send limits from the deploy's environment, the defaults above where a value is missing or bad. */
export function sendLimits(env: Record<string, string | undefined> = process.env): { burst: number; refillMs: number } {
  return { burst: positiveInt(env["SOLANA_RPC_SEND_BURST"], SEND_BURST), refillMs: positiveInt(env["SOLANA_RPC_SEND_REFILL_MS"], SEND_REFILL_MS) };
}

/**
 * The endpoint the forwarder talks to: its own (SOLANA_RPC_PROXY_URL), so that public traffic on /rpc/solana spends a key of its own and not the one the API and the worker use; with none set, the shared one (SOLANA_RPC_URL), as before.
 * Undefined when neither is set (the forwarder then answers 503).
 */
export function upstreamOf(env: Record<string, string | undefined> = process.env): string | undefined {
  return env["SOLANA_RPC_PROXY_URL"]?.trim() || env["SOLANA_RPC_URL"]?.trim() || undefined;
}
/** The most clients held at once. A table that is full drops the clients idle long enough to be back at full credit; if none is, the new client is refused. */
export const MAX_CLIENTS = 10_000;

/** A token bucket per client, in memory: `take(key)` is false when the client has none left (or the table is full of clients that do). */
export function createBuckets(o: { burst?: number; refillMs?: number; now?: () => number; maxKeys?: number } = {}): (key: string) => boolean {
  const burst = o.burst ?? SIMULATE_BURST;
  const refillMs = o.refillMs ?? SIMULATE_REFILL_MS;
  const now = o.now ?? (() => Date.now());
  const maxKeys = o.maxKeys ?? MAX_CLIENTS;
  const table = new Map<string, { credit: number; at: number }>();
  let swept = Number.NEGATIVE_INFINITY;
  /** Drops the clients whose credit has refilled to the burst: a new client starts with no more. At most once a second, so a flood cannot make every call walk the table. */
  const sweep = (t: number) => {
    if (t - swept < 1000) return;
    swept = t;
    for (const [k, c] of table) if (c.credit + (t - c.at) / refillMs >= burst) table.delete(k);
  };
  return (key) => {
    const t = now();
    let b = table.get(key);
    if (!b) {
      if (table.size >= maxKeys) {
        sweep(t);
        if (table.size >= maxKeys) return false;
      }
      b = { credit: burst, at: t };
      table.set(key, b);
    } else {
      b.credit = Math.min(burst, b.credit + (t - b.at) / refillMs);
      b.at = t;
    }
    if (b.credit < 1) return false;
    b.credit -= 1;
    return true;
  };
}

/** An IPv6 address as its /64 (one customer holds a whole /64, so changing the low bits does not make a new client); an IPv4 address, and anything that is not an address, as it is. */
export function addressKey(ip: string): string {
  const s = ip.split("%")[0]!.trim().toLowerCase();
  if (!s.includes(":")) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (mapped) return mapped[1]!;
  const halves = s.split("::");
  if (halves.length > 2) return ip;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves[1] ? halves[1].split(":") : [];
  const groups = halves.length === 2 ? [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return ip;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/**
 * The client's address as the reverse proxy saw it. nginx sets X-Real-IP to the connecting address (rewritten from the CDN's header for its ranges) and puts it last in X-Forwarded-For;
 * the web server listens on loopback only, so nothing but that proxy reaches it and both are the proxy's own. An IPv6 address counts as its /64. No address (a direct call): one shared key.
 */
export function clientOf(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return addressKey(real);
  const last = headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return last ? addressKey(last) : "unknown";
}

/**
 * Whether a call came from a page that is not ours. A browser sets Sec-Fetch-Site itself and a page cannot change it: `same-origin` is ours; `cross-site` and `same-site` (another site, or another host of the same domain) are not.
 * A browser that sends none still sends Origin on a POST: it must be the app's own address (AGGLAYER_PUBLIC_API_URL) or the host the request was made to. A call with neither header is not from a page (a script or a tool): the limits hold it.
 */
export function foreignPage(headers: Headers, own: string | undefined): boolean {
  const site = headers.get("sec-fetch-site");
  if (site === "same-origin") return false;
  if (site === "cross-site" || site === "same-site") return true;
  const origin = headers.get("origin");
  if (origin === null) return false;
  let url: URL;
  try { url = new URL(origin); } catch { return true; }
  if (own && url.origin === own) return false;
  const asked = headers.get("x-forwarded-host")?.split(",")[0]?.trim() || headers.get("host");
  return !(asked && url.host === asked);
}
