// The log window: the proxy's eth_getLogs cap is a setting, and a read over a long range goes in windows of it.
import { describe, expect, it } from "vitest";
import { parseLogWindow, readLogsInWindows } from "../../src/log-window.ts";

describe("readLogsInWindows", () => {
  const run = async (from: bigint, to: bigint, window: bigint) => {
    const calls: [bigint, bigint][] = [];
    const out = await readLogsInWindows(async (f, t) => { calls.push([f, t]); return [Number(f)]; }, from, to, window);
    return { calls, out };
  };
  it("covers the range once, in order, with no window wider than the setting", async () => {
    expect((await run(0n, 25n, 10n)).calls).toEqual([[0n, 9n], [10n, 19n], [20n, 25n]]);
    expect((await run(0n, 29n, 10n)).calls).toEqual([[0n, 9n], [10n, 19n], [20n, 29n]]);
    expect((await run(5n, 5n, 10n)).calls).toEqual([[5n, 5n]]);
    expect((await run(0n, 3n, 1n)).out).toEqual([0, 1, 2, 3]);
  });
  it("reads nothing for an empty range and refuses a window below 1", async () => {
    expect((await run(6n, 5n, 10n)).calls).toEqual([]);
    await expect(readLogsInWindows(async () => [], 0n, 5n, 0n)).rejects.toThrow(/at least 1 block/);
  });
});

describe("parseLogWindow", () => {
  it("takes a whole number of at least 1 and refuses anything else, an absent setting included", () => {
    expect(parseLogWindow("900000")).toBe(900_000n);
    for (const bad of [undefined, "", "0", "-5", "1.5", "abc"]) expect(() => parseLogWindow(bad)).toThrow(/--log-window/);
  });
});
