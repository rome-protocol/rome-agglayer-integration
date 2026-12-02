import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_KEYS, clientKey, createRateLimiter } from "../src/api/ratelimit.js";

afterEach(() => vi.restoreAllMocks());

describe("rate limiter", () => {
  it("counts a key per window", () => {
    let t = 0;
    const allow = createRateLimiter({ max: 2, windowMs: 1000, now: () => t });
    expect([allow("a"), allow("a"), allow("a"), allow("b")]).toEqual([true, true, false, true]);
    t = 1000;
    expect(allow("a")).toBe(true);
  });

  it("sweeps once per window and never holds more than the cap: 20k keys, then a call that walks nothing", () => {
    const t = 0;
    const allow = createRateLimiter({ max: 5, windowMs: 1000, now: () => t });
    for (let i = 0; i < 20_000; i++) {
      allow(`k${i}`);
      expect(allow.size()).toBeLessThanOrEqual(MAX_KEYS);
    }
    // The sweep for this window is done: a further call from a known or a new key does not iterate the map.
    const walk = vi.spyOn(Map.prototype, Symbol.iterator);
    const forEach = vi.spyOn(Map.prototype, "forEach");
    allow("k19999");
    allow("fresh");
    expect(walk).not.toHaveBeenCalled();
    expect(forEach).not.toHaveBeenCalled();
    expect(allow.size()).toBeLessThanOrEqual(MAX_KEYS);
  });

  it("drops expired keys at the next sweep", () => {
    let t = 0;
    const allow = createRateLimiter({ max: 1, windowMs: 1000, now: () => t });
    for (let i = 0; i < 50; i++) allow(`k${i}`);
    t = 1000;
    allow("later");
    expect(allow.size()).toBe(1);
  });

  it("keys an IPv6 client by its /64 and leaves IPv4 alone", () => {
    expect(clientKey("203.0.113.9")).toBe("203.0.113.9");
    expect(clientKey("::ffff:203.0.113.9")).toBe("203.0.113.9");
    const net = clientKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd");
    expect(clientKey("2001:0db8:0001:0002:1:2:3:4")).toBe(net);
    expect(clientKey("2001:db8:1:2::9")).toBe(net);
    expect(clientKey("2001:db8:1:3::9")).not.toBe(net);
    expect(clientKey("::1")).toBe(clientKey("0:0:0:0:5::1"));
    expect(clientKey("fe80::1%eth0")).toBe(clientKey("fe80::2"));
  });
});
