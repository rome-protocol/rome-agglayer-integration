/** The most keys held at once; a new key past it takes the place of the oldest one. */
export const MAX_KEYS = 10_000;

/** The key a client counts under: an IPv4 address as is, an IPv6 address by its /64 (one client can use a whole /64). */
export function clientKey(ip: string): string {
  const addr = (ip.split("%")[0] ?? "").toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (mapped) return mapped[1]!;
  if (!addr.includes(":")) return addr;
  // Groups before and after "::", with an IPv4 tail turned into two groups.
  const side = (part: string): string[] =>
    part === "" ? [] : part.split(":").flatMap((g) => {
      const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(g);
      return v4 ? [((Number(v4[1]) << 8) | Number(v4[2])).toString(16), ((Number(v4[3]) << 8) | Number(v4[4])).toString(16)] : [g];
    });
  const [head = "", tail] = addr.split("::");
  const h = side(head);
  const groups = tail === undefined ? h : [...h, ...Array<string>(Math.max(0, 8 - h.length - side(tail).length)).fill("0"), ...side(tail)];
  return `${groups.slice(0, 4).map((g) => g.padStart(4, "0")).join(":")}::/64`;
}

/**
 * A fixed window per key, in memory: `allow(key)` is false once the key has used `max` in the current window.
 * Expired keys are swept once per window, and the map never holds more than `maxKeys`: when it is full the oldest key is dropped and the new one admitted,
 * so a flood of keys locks no one out and no count is wiped all at once.
 */
export function createRateLimiter(opts: { max: number; windowMs: number; now?: () => number; maxKeys?: number }): ((key: string) => boolean) & { size: () => number } {
  const now = opts.now ?? Date.now;
  const maxKeys = opts.maxKeys ?? MAX_KEYS;
  const windows = new Map<string, { count: number; resetAt: number }>();
  let nextSweepAt = 0;
  const allow = (key: string): boolean => {
    const t = now();
    if (t >= nextSweepAt) {
      for (const [k, w] of windows) if (w.resetAt <= t) windows.delete(k);
      nextSweepAt = t + opts.windowMs;
    }
    let w = windows.get(key);
    if (!w || w.resetAt <= t) {
      // Full: the oldest key makes room for the new one (never a lockout of new clients, never a wipe of every count).
      if (!w && windows.size >= maxKeys) windows.delete(windows.keys().next().value!);
      windows.set(key, (w = { count: 0, resetAt: t + opts.windowMs }));
    }
    w.count += 1;
    return w.count <= opts.max;
  };
  return Object.assign(allow, { size: () => windows.size });
}
