import { EventEmitter } from "node:events";
import { createServer, type Server } from "node:net";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchCapped } from "../src/api/logos.js";
import { createSafeFetch, isPublicAddress, pinnedLookup, UnsafeAddress } from "../src/api/safefetch.js";

describe("isPublicAddress: only a public unicast address may be connected to", () => {
  it("refuses this-network, loopback, private, link-local (the cloud metadata address), shared, reserved and multicast IPv4", () => {
    for (const ip of ["0.0.0.0", "0.1.2.3", "127.0.0.1", "127.255.255.254", "10.0.0.1", "10.255.1.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "100.64.0.1", "100.127.1.1", "192.0.0.8", "192.0.2.1", "198.18.0.1", "198.51.100.1", "203.0.113.9", "224.0.0.1", "239.1.1.1", "240.0.0.1", "255.255.255.255"]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });

  it("refuses unspecified, loopback, unique-local, link-local, multicast, documentation, 6to4, NAT64 and IPv4-mapped IPv6 of those ranges", () => {
    for (const ip of ["::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1", "2001:db8::1", "2002:7f00:1::", "64:ff9b::7f00:1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:0.0.0.0", "::127.0.0.1", "not an address", ""]) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });

  it("allows public addresses, IPv4-mapped IPv6 of a public address included", () => {
    for (const ip of ["8.8.8.8", "93.184.216.34", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "2a00:1450:4001::200e", "::ffff:8.8.8.8"]) {
      expect(isPublicAddress(ip), ip).toBe(true);
    }
  });
});

const lookupOf = (answers: string[][]) => {
  let calls = 0;
  return { resolve: async () => answers[Math.min(calls++, answers.length - 1)]!, calls: () => calls };
};
const ask = (lookup: ReturnType<typeof pinnedLookup>, all = false) => new Promise<{ err: Error | null; address?: unknown }>((done) => lookup("img.example.com", { all }, (err: Error | null, address?: unknown) => done({ err, address })));

describe("pinnedLookup: the address that is checked is the address the socket connects to", () => {
  it("answers one resolution per connection, so an answer that changes later is a new connection that is checked again", async () => {
    const dns = lookupOf([["93.184.216.34"], ["127.0.0.1"]]);
    const lookup = pinnedLookup(dns.resolve);
    expect((await ask(lookup)).address).toBe("93.184.216.34");
    const second = await ask(lookup);
    expect(second.err).toBeInstanceOf(UnsafeAddress);
    expect(dns.calls()).toBe(2);
  });

  it("refuses an answer with any non-public address in it, and answers the list when the socket asks for all of them", async () => {
    expect((await ask(pinnedLookup(lookupOf([["93.184.216.34", "10.0.0.5"]]).resolve))).err).toBeInstanceOf(UnsafeAddress);
    expect((await ask(pinnedLookup(lookupOf([[]]).resolve))).err).toBeInstanceOf(UnsafeAddress);
    expect((await ask(pinnedLookup(lookupOf([["93.184.216.34", "2606:4700:4700::1111"]]).resolve), true)).address).toEqual([{ address: "93.184.216.34", family: 4 }, { address: "2606:4700:4700::1111", family: 6 }]);
  });
});

/** A stand-in for https.request that records what the connection would be pinned to. */
function fakeRequest(body = "ok", status = 200) {
  const seen: { host: string; pinned: unknown; error: Error | null }[] = [];
  const request = ((url: URL, options: { lookup: ReturnType<typeof pinnedLookup> }, cb: (res: Readable) => void) => {
    const req = new EventEmitter() as EventEmitter & { end(): void; destroy(): void };
    req.destroy = () => undefined;
    req.end = () => {
      options.lookup(url.hostname, {}, (error: Error | null, address?: unknown) => {
        seen.push({ host: url.hostname, pinned: address, error });
        if (error) return req.emit("error", error);
        const res = Readable.from([Buffer.from(body)]) as Readable & { statusCode: number; headers: Record<string, string> };
        res.statusCode = status;
        res.headers = { "content-type": "text/plain" };
        cb(res);
      });
    };
    return req;
  }) as never;
  return { request, seen };
}

const PUBLIC = "93.184.216.34";

describe("createSafeFetch", () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
  });

  it("connects to the one address it checked, whatever DNS answers next, and reads the body", async () => {
    const dns = lookupOf([["93.184.216.34"], ["127.0.0.1"]]);
    const req = fakeRequest("hello");
    const safe = createSafeFetch({ resolve: dns.resolve, request: req.request });
    const res = await safe("https://img.example.com/a.json");
    expect(await res.text()).toBe("hello");
    expect(req.seen).toEqual([{ host: "img.example.com", pinned: "93.184.216.34", error: null }]);
    expect(dns.calls()).toBe(1);
  });

  it("checks the address of the connection actually made: a socket that landed on a private address is cut off before a byte is sent", async () => {
    let sent = false;
    const request = (() => {
      const req = new EventEmitter() as EventEmitter & { end(): void; destroy(e: Error): void };
      req.destroy = (e) => req.emit("error", e);
      req.end = () => {
        const socket = Object.assign(new EventEmitter(), { remoteAddress: "127.0.0.1" });
        req.emit("socket", socket);
        socket.emit("connect");
        sent = !req.listenerCount("error");
      };
      return req;
    }) as never;
    await expect(createSafeFetch({ resolve: async () => [PUBLIC], request })("https://img.example.com/a.png")).rejects.toBeInstanceOf(UnsafeAddress);
    expect(sent).toBe(false);
  });

  it("refuses a name that resolves to a private address, and never opens a connection to it", async () => {
    let connections = 0;
    const server = createServer((s) => {
      connections += 1;
      s.destroy();
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const port = (server.address() as { port: number }).port;
    const safe = createSafeFetch({ resolve: async () => ["127.0.0.1"] });
    await expect(safe(`https://img.example.com:${port}/a.png`)).rejects.toBeInstanceOf(UnsafeAddress);
    await new Promise((done) => setTimeout(done, 50));
    expect(connections).toBe(0);
  });

  it("refuses an address typed as the host, and any scheme but https, before any lookup", async () => {
    const dns = lookupOf([["93.184.216.34"]]);
    const safe = createSafeFetch({ resolve: dns.resolve, request: fakeRequest().request });
    for (const url of ["https://127.0.0.1/a.png", "https://[::1]/a.png", "https://[::ffff:127.0.0.1]/a.png", "https://169.254.169.254/latest", "http://img.example.com/a.png"]) {
      await expect(safe(url), url).rejects.toBeInstanceOf(UnsafeAddress);
    }
    expect(dns.calls()).toBe(0);
  });
});

describe("an answer that is not read is closed at once", () => {
  it("cancels the body of a redirect, a 404 and an error answer instead of holding the connection to the timer", async () => {
    for (const [status, headers] of [[302, { location: "https://b.example.com/x" }], [404, {}], [500, {}]] as const) {
      let cancelled = false;
      const body = new ReadableStream({ start: (c) => c.enqueue(new Uint8Array(1)), cancel: () => { cancelled = true; } });
      const doFetch = (async (url: string) => (String(url).startsWith("https://a.") ? new Response(body, { status, headers }) : new Response(null, { status: 404 }))) as unknown as typeof fetch;
      await fetchCapped("https://a.example.com/x", doFetch, { accept: "*/*", max: 1000 }).catch(() => undefined);
      expect(cancelled, String(status)).toBe(true);
    }
  });
});

describe("a status a Response cannot carry", () => {
  it("is refused as an answer, never thrown past the callback where it would stop the process", async () => {
    const crash = vi.fn();
    process.once("uncaughtException", crash);
    try {
      for (const status of [999, 600, 99, 0]) {
        const safe = createSafeFetch({ resolve: async () => [PUBLIC], request: fakeRequest("x", status).request });
        await expect(safe("https://img.example.com/a.json"), String(status)).rejects.toThrow(/status/);
      }
      await new Promise((r) => setTimeout(r, 10));
      expect(crash).not.toHaveBeenCalled();
    } finally {
      process.removeListener("uncaughtException", crash);
    }
  });
});
