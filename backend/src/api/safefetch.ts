import { promises as dns } from "node:dns";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";

// A fetch for an address that is anyone's (a mint's `uri`, and the image it names). The registry's own logo URLs are ours to trust; these are not, so
// the connection itself is held to a public unicast address: the name is resolved once, by the socket's own lookup, every answer is checked, and the socket connects to what was checked.
// There is no separate lookup that a changed DNS answer could get round, and each redirect is a new request with its own check.

/** The address is not a public unicast one (or the name has no address): the request is refused and nothing is connected. */
export class UnsafeAddress extends Error {}

const v4 = (ip: string): number[] => ip.split(".").map(Number);

function publicV4([a, b, c]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127 || a! >= 224) return false; // this network, private, loopback, multicast and reserved (and the broadcast address)
  if (a === 100 && b! >= 64 && b! <= 127) return false; // shared address space
  if (a === 169 && b === 254) return false; // link-local, the cloud metadata address included
  if (a === 172 && b! >= 16 && b! <= 31) return false;
  if (a === 192 && ((b === 0 && (c === 0 || c === 2)) || b === 168 || (b === 88 && c === 99))) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  return !(a === 203 && b === 0 && c === 113);
}

function v6ToBigInt(ip: string): bigint {
  let s = ip.split("%")[0]!;
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number];
    s = `${s.slice(0, dotted.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = s.split("::") as [string, string | undefined];
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const groups = tail === undefined ? h : [...h, ...Array<string>(8 - h.length - t.length).fill("0"), ...t];
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(parseInt(g, 16)), 0n);
}

const inRange = (n: bigint, base: bigint, bits: number): boolean => n >> BigInt(128 - bits) === base >> BigInt(128 - bits);

/** Whether an address is a public unicast one. IPv6 is an allow-list (global unicast 2000::/3 less what is not routed to the public internet); an IPv4-mapped address is judged as the IPv4 address it carries. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return publicV4(v4(ip));
  if (family !== 6) return false;
  const n = v6ToBigInt(ip);
  if (inRange(n, 0xffffn << 32n, 96)) return publicV4(v4(`${(n >> 24n) & 255n}.${(n >> 16n) & 255n}.${(n >> 8n) & 255n}.${n & 255n}`));
  if (!inRange(n, 0x2000n << 112n, 3)) return false;
  // Not public: IETF protocol assignments (2001::/23, Teredo included), documentation (2001:db8::/32, 3fff::/20) and 6to4 (2002::/16, which carries an IPv4 address).
  return ![[0x2001n << 112n, 23], [0x20010db8n << 96n, 32], [0x3fffn << 112n, 20], [0x2002n << 112n, 16]].some(([base, bits]) => inRange(n, base as bigint, bits as number));
}

/** Resolves a name to every address it has. */
export type Resolver = (host: string) => Promise<string[]>;
const systemResolver: Resolver = async (host) => (await dns.lookup(host, { all: true, verbatim: true })).map((a) => a.address);

type LookupCallback = (err: Error | null, address?: string | { address: string; family: number }[], family?: number) => void;

/**
 * The `lookup` a socket connects through: the answer is checked here and the socket connects to exactly what is returned. One resolution per connection; an answer with any
 * non-public address in it is refused whole (a hostile name can mix them).
 */
export function pinnedLookup(resolve: Resolver = systemResolver) {
  return (host: string, options: { all?: boolean }, cb: LookupCallback): void => {
    resolve(host).then(
      (addrs) => {
        const bad = addrs.find((a) => !isPublicAddress(a));
        if (addrs.length === 0 || bad !== undefined) return cb(new UnsafeAddress("the name does not resolve to a public address"));
        if (options.all) return cb(null, addrs.map((address) => ({ address, family: isIP(address) })));
        cb(null, addrs[0]!, isIP(addrs[0]!));
      },
      (e: unknown) => cb(e instanceof Error ? e : new Error("lookup failed")),
    );
  };
}

/** The Response of an answer, with its body as a stream. */
function toResponse(res: import("node:http").IncomingMessage): Response {
  const headers = new Headers();
  for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
  const status = res.statusCode ?? 0;
  const empty = status === 204 || status === 205 || status === 304;
  return new Response(empty ? null : (Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>), { status, headers });
}

/**
 * A GET-only fetch that connects only to a public unicast address. It does not follow redirects (the caller does, one request per hop, so each hop is checked).
 * `request` and `resolve` are for tests.
 */
export function createSafeFetch(opts: { resolve?: Resolver; request?: typeof httpsRequest } = {}): typeof fetch {
  const request = opts.request ?? httpsRequest;
  const lookup = pinnedLookup(opts.resolve);
  return ((input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const host = url.hostname.replace(/^\[|\]$/g, "");
    // An address typed as the host skips the lookup, so it is judged here.
    if (url.protocol !== "https:" || (isIP(host) !== 0 && !isPublicAddress(host))) return Promise.reject(new UnsafeAddress("only https to a public address is allowed"));
    return new Promise<Response>((resolve, reject) => {
      const req = request(url, { method: "GET", headers: Object.fromEntries(new Headers(init?.headers).entries()), lookup, agent: false, ...(init?.signal && { signal: init.signal }) } as never, (res) => {
        // A status a Response cannot carry (outside 200 to 599) is an answer from a host that is anyone's: refused here, never thrown past this callback.
        const status = res.statusCode ?? 0;
        if (status < 200 || status > 599) {
          res.destroy();
          return reject(new Error(`the address answered status ${status}`));
        }
        try {
          resolve(toResponse(res));
        } catch (e) {
          res.destroy();
          reject(e instanceof Error ? e : new Error("the answer could not be read"));
        }
      });
      // The check again on the connection actually made, before any byte of the request is sent.
      req.on("socket", (socket) => socket.once("connect", () => isPublicAddress(socket.remoteAddress ?? "") || req.destroy(new UnsafeAddress("connected to a non-public address"))));
      req.on("error", reject);
      req.end();
    });
  }) as typeof fetch;
}
