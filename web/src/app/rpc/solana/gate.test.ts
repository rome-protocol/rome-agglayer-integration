import { describe, expect, it, vi } from "vitest";
import { READ_BURST, READ_REFILL_MS, SEND_BURST, SEND_REFILL_MS, SWITCH_CACHE_MS, addressKey, clientOf, createBuckets, createFixesOn, foreignPage, readLimits, sendLimits, upstreamOf } from "./gate";

describe("the read limits as the deploy sets them", () => {
  it("are the defaults when nothing is set", () => {
    expect(readLimits({})).toEqual({ burst: READ_BURST, refillMs: READ_REFILL_MS });
  });
  it("take SOLANA_RPC_READ_BURST and SOLANA_RPC_READ_REFILL_MS", () => {
    expect(readLimits({ SOLANA_RPC_READ_BURST: "200", SOLANA_RPC_READ_REFILL_MS: " 250 " })).toEqual({ burst: 200, refillMs: 250 });
  });
  it("fall back on a bad value, each on its own", () => {
    for (const bad of ["", "0", "-5", "1.5", "abc", "1e3", "99999999999999999999"]) {
      expect(readLimits({ SOLANA_RPC_READ_BURST: bad, SOLANA_RPC_READ_REFILL_MS: bad })).toEqual({ burst: READ_BURST, refillMs: READ_REFILL_MS });
    }
    expect(readLimits({ SOLANA_RPC_READ_BURST: "x", SOLANA_RPC_READ_REFILL_MS: "100" })).toEqual({ burst: READ_BURST, refillMs: 100 });
  });
});

describe("the send limits and the endpoint as the deploy sets them", () => {
  it("are 10 at once and one every 6 seconds when nothing is set, take SOLANA_RPC_SEND_BURST and SOLANA_RPC_SEND_REFILL_MS, and fall back on a bad value", () => {
    expect(sendLimits({})).toEqual({ burst: SEND_BURST, refillMs: SEND_REFILL_MS });
    expect(sendLimits({ SOLANA_RPC_SEND_BURST: "3", SOLANA_RPC_SEND_REFILL_MS: " 1000 " })).toEqual({ burst: 3, refillMs: 1000 });
    for (const bad of ["", "0", "-5", "1.5", "abc"]) expect(sendLimits({ SOLANA_RPC_SEND_BURST: bad, SOLANA_RPC_SEND_REFILL_MS: bad })).toEqual({ burst: SEND_BURST, refillMs: SEND_REFILL_MS });
  });
  it("name SOLANA_RPC_PROXY_URL as the forwarder's endpoint, SOLANA_RPC_URL when it is unset or blank, and none when neither is", () => {
    expect(upstreamOf({ SOLANA_RPC_PROXY_URL: "https://a.invalid/1", SOLANA_RPC_URL: "https://b.invalid/2" })).toBe("https://a.invalid/1");
    expect(upstreamOf({ SOLANA_RPC_PROXY_URL: "  ", SOLANA_RPC_URL: "https://b.invalid/2" })).toBe("https://b.invalid/2");
    expect(upstreamOf({ SOLANA_RPC_URL: "https://b.invalid/2" })).toBe("https://b.invalid/2");
    expect(upstreamOf({})).toBeUndefined();
  });
});

const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

describe("the wallet-fixes switch as the forwarder reads it", () => {
  it("is on only for solanaWalletFixes true with the guards true, and keeps the answer for a few seconds", async () => {
    let t = 0;
    const f = answer({ solanaWalletGuards: true, solanaWalletFixes: true });
    const on = createFixesOn({ base: "http://api.example.test:8080/", fetch: f as never, now: () => t });
    expect(await on()).toBe(true);
    expect(await on()).toBe(true);
    expect(f).toHaveBeenCalledTimes(1);
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe("http://api.example.test:8080/v1/switches");
    t += SWITCH_CACHE_MS;
    await on();
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("is off for anything else: a flag off, a string, no guards, an error status, a failure, no address", async () => {
    for (const body of [{ solanaWalletGuards: true, solanaWalletFixes: false }, { solanaWalletGuards: true, solanaWalletFixes: "true" }, { solanaWalletFixes: true }, null]) {
      expect(await createFixesOn({ base: "http://api", fetch: answer(body) as never })()).toBe(false);
    }
    expect(await createFixesOn({ base: "http://api", fetch: answer({ solanaWalletGuards: true, solanaWalletFixes: true }, 500) as never })()).toBe(false);
    expect(await createFixesOn({ base: "http://api", fetch: vi.fn(async () => { throw new Error("down"); }) as never })()).toBe(false);
    const never = vi.fn();
    expect(await createFixesOn({ base: undefined, fetch: never as never })()).toBe(false);
    expect(never).not.toHaveBeenCalled();
  });
});

describe("the per-client bucket", () => {
  it("gives the burst, then one more every refill period, per client", () => {
    let t = 0;
    const take = createBuckets({ burst: 3, refillMs: 1000, now: () => t });
    expect([take("a"), take("a"), take("a"), take("a")]).toEqual([true, true, true, false]);
    expect(take("b")).toBe(true);
    t += 1000;
    expect([take("a"), take("a")]).toEqual([true, false]);
    t += 100_000;
    expect([take("a"), take("a"), take("a"), take("a")]).toEqual([true, true, true, false]);
  });
  it("when the table is full, drops the clients back at full credit and takes the new one; with none of them idle it refuses the new client and keeps the others' counts", () => {
    let t = 0;
    const take = createBuckets({ burst: 2, refillMs: 1000, maxKeys: 2, now: () => t });
    take("a"); take("a"); take("b");
    // Nothing is idle yet: "c" is refused, and "a" is still empty (its count was not wiped).
    expect(take("c")).toBe(false);
    expect(take("a")).toBe(false);
    // Two seconds on, both are back at full credit and the table makes room.
    t += 2000;
    expect(take("c")).toBe(true);
    expect(take("d")).toBe(true);
  });
  it("walks the full table at most once a second", () => {
    let t = 0;
    const take = createBuckets({ burst: 1, refillMs: 100, maxKeys: 1, now: () => t });
    take("a");
    // "a" is empty, so nothing is dropped and "b" is refused (the table was walked now).
    expect(take("b")).toBe(false);
    // "a" has refilled a moment later, but the table was walked a moment ago, so it is not walked again yet.
    t += 150;
    expect(take("c")).toBe(false);
    t += 1000;
    expect(take("c")).toBe(true);
  });
});

describe("the address key", () => {
  it("is an IPv6 address as its /64, so the low bits make no new client; an IPv4 address as it is", () => {
    expect(addressKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2::/64");
    expect(addressKey("2001:0db8:0001:0002::1")).toBe("2001:db8:1:2::/64");
    expect(addressKey("2001:DB8:1:2:3::")).toBe("2001:db8:1:2::/64");
    expect(addressKey("fe80::1%en0")).toBe("fe80:0:0:0::/64");
    expect(addressKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
    expect(addressKey("203.0.113.9")).toBe("203.0.113.9");
    expect(addressKey("not an address")).toBe("not an address");
    expect(addressKey("1::2::3")).toBe("1::2::3");
  });
});

describe("a page of another site", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  const own = "https://solgate.example";
  it("is told by Sec-Fetch-Site first: same-origin is ours, cross-site and same-site are not", () => {
    expect(foreignPage(h({ "sec-fetch-site": "same-origin", origin: "https://other.example" }), own)).toBe(false);
    expect(foreignPage(h({ "sec-fetch-site": "cross-site" }), own)).toBe(true);
    expect(foreignPage(h({ "sec-fetch-site": "same-site" }), own)).toBe(true);
  });
  it("is told by Origin when there is no Sec-Fetch-Site: the app's address, or the host asked, is ours", () => {
    expect(foreignPage(h({ origin: own }), own)).toBe(false);
    expect(foreignPage(h({ origin: "https://evil.example" }), own)).toBe(true);
    expect(foreignPage(h({ origin: "https://evil.example" }), undefined)).toBe(true);
    expect(foreignPage(h({ origin: "https://solgate.example", host: "solgate.example" }), undefined)).toBe(false);
    expect(foreignPage(h({ origin: "https://solgate.example", "x-forwarded-host": "solgate.example, other" }), undefined)).toBe(false);
    expect(foreignPage(h({ origin: "null" }), own)).toBe(true);
    expect(foreignPage(h({ origin: "evil.example" }), own)).toBe(true);
  });
  it("is not a page when neither header is there (a script or a tool)", () => {
    expect(foreignPage(h({}), own)).toBe(false);
  });
});

describe("the client address", () => {
  it("is X-Real-IP, else the last address of X-Forwarded-For (the proxy's own), else one shared key", () => {
    expect(clientOf(new Headers({ "x-real-ip": "203.0.113.9", "x-forwarded-for": "1.1.1.1, 203.0.113.9" }))).toBe("203.0.113.9");
    expect(clientOf(new Headers({ "x-forwarded-for": "1.1.1.1, 203.0.113.7" }))).toBe("203.0.113.7");
    expect(clientOf(new Headers())).toBe("unknown");
    expect(clientOf(new Headers({ "x-real-ip": "2001:db8:1:2:9:9:9:9" }))).toBe("2001:db8:1:2::/64");
  });
});
