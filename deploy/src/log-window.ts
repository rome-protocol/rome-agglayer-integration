// eth_getLogs in windows: the Rome proxy refuses a range wider than its cap, so the window is a setting read from the proxy, never a constant.

/** The window setting: a whole number of blocks, at least 1. */
export function parseLogWindow(v: string | undefined): bigint {
  if (v === undefined || !/^\d+$/.test(v) || BigInt(v) < 1n) throw new Error("--log-window must be a whole number of blocks, at least 1 (the proxy's eth_getLogs cap)");
  return BigInt(v);
}

/** Runs `read` over [from, to] in consecutive windows of `window` blocks and joins the answers in block order. */
export async function readLogsInWindows<T>(read: (fromBlock: bigint, toBlock: bigint) => Promise<readonly T[]>, from: bigint, to: bigint, window: bigint): Promise<T[]> {
  if (window < 1n) throw new Error("the log window must be at least 1 block");
  const out: T[] = [];
  for (let start = from; start <= to; start += window) {
    const end = start + window - 1n > to ? to : start + window - 1n;
    out.push(...(await read(start, end)));
  }
  return out;
}
