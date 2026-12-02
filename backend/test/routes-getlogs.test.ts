// eth_getLogs against Rome's proxy: it answers at most proxy_get_logs_max_concurrent at once and refuses the rest with -32005 "too many concurrent log queries, retry".
// The reader keeps its own calls under a cap, tries a busy refusal again, and says the node's code and message; the scan saves the windows read before one that failed.
import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import { scanLogs } from "../src/routes/foreign.js";
import { LogsRefused, createRouteReads, setLogsAtOnce, type RouteReads } from "../src/routes/reader.js";

const NODE = "https://node.example/v2/secret-key-123";
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const BUSY = { jsonrpc: "2.0", id: 1, error: { code: -32005, message: "too many concurrent log queries, retry" } };
const q = (n = 0) => ({ address: "0xab", topics: ["0x01"] as Hex[], fromBlock: n, toBlock: n + 9 });
const readsOver = (answer: (n: number) => Promise<Response> | Response, extra: { logsAtOnce?: number } = {}) => {
  let calls = 0;
  const reads = createRouteReads({ rpcFor: async () => NODE, solanaRpc: async () => NODE, logsRetryMs: 1, ...extra, fetch: (async () => answer(++calls)) as unknown as typeof fetch });
  return { reads, calls: () => calls };
};

describe("eth_getLogs in flight", () => {
  it("never exceeds the cap under a burst, and every read still gets its answer", async () => {
    let now = 0;
    let peak = 0;
    const { reads } = readsOver(async () => {
      now += 1;
      peak = Math.max(peak, now);
      await new Promise((r) => setTimeout(r, 5));
      now -= 1;
      return json({ jsonrpc: "2.0", id: 1, result: [] });
    }, { logsAtOnce: 2 });
    const got = await Promise.all(Array.from({ length: 25 }, (_, i) => reads.logs?.(7, q(i * 10))));
    expect(got).toHaveLength(25);
    expect(peak).toBe(2);
  });

  it("is one cap for every reader of the process unless a reader names its own, and a refused read frees its place", async () => {
    setLogsAtOnce(1);
    try {
      let now = 0;
      let peak = 0;
      const slow = async () => {
        now += 1;
        peak = Math.max(peak, now);
        await new Promise((r) => setTimeout(r, 5));
        now -= 1;
        return json({ jsonrpc: "2.0", id: 1, result: [] });
      };
      const a = readsOver(slow).reads;
      const b = readsOver(slow).reads;
      await Promise.all([a.logs?.(7, q()), b.logs?.(7, q(10)), a.logs?.(7, q(20)), b.logs?.(7, q(30))]);
      expect(peak).toBe(1);
      const failing = readsOver(() => json({ error: { code: -32000, message: "no" } })).reads;
      await expect(failing.logs?.(7, q())).rejects.toThrow();
      await expect(a.logs?.(7, q(40))).resolves.toEqual([]);
    } finally {
      setLogsAtOnce(2);
    }
  });

  it("tries a -32005 busy refusal again with a wait, and gives the logs once the node answers", async () => {
    const { reads, calls } = readsOver((n) => (n <= 3 ? json(BUSY) : json({ jsonrpc: "2.0", id: 1, result: [{ topics: ["0x01"], data: "0x02", blockNumber: "0x5", logIndex: "0x0" }] })));
    expect(await reads.logs?.(7, q())).toEqual([{ topics: ["0x01"], data: "0x02", block: 5, index: 0 }]);
    expect(calls()).toBe(4);
  });

  it("gives up after its tries and says the node's code and message in the error", async () => {
    const { reads, calls } = readsOver(() => json(BUSY));
    const e = await reads.logs?.(7, q()).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(LogsRefused);
    expect(String((e as Error).message)).toContain("-32005");
    expect(String((e as Error).message)).toContain("too many concurrent log queries, retry");
    expect(calls()).toBe(6);
  });

  it("does not try again a refusal that is no busy signal (a range too wide has the same code), and names the code and message", async () => {
    const { reads, calls } = readsOver(() => json({ jsonrpc: "2.0", id: 1, error: { code: -32005, message: `max 1000000 for ${NODE}` } }));
    const e = (await reads.logs?.(7, q()).catch((x: unknown) => x)) as Error;
    expect(calls()).toBe(1);
    expect(e.message).toContain("code -32005");
    expect(e.message).toContain("max 1000000");
    expect(e.message).not.toContain("secret-key");
  });
});

describe("scanLogs with a window refused", () => {
  const head = 5 * 1000 - 1;
  const reads = (failFrom: number | null): Pick<RouteReads, "logs" | "blockNumber"> => ({
    async logs(_id, w) {
      if (failFrom !== null && w.fromBlock === failFrom) throw new Error("eth_getLogs: the node refused the call (code -32005: too many concurrent log queries, retry)");
      return [{ topics: [], data: "0x", block: w.fromBlock }];
    },
  });

  it("hands on the windows read before the first one that failed, so the caller saves them, then throws that failure", async () => {
    const saved: { blocks: (number | undefined)[]; next: number }[] = [];
    await expect(scanLogs({ reads: reads(3000), romeNetworkId: 1, address: "0xab" as Hex, topics: [], from: 0, head, window: 1000 }, async (logs, next) => { saved.push({ blocks: logs.map((l) => l.block), next }); })).rejects.toThrow(/-32005/);
    expect(saved).toEqual([{ blocks: [0, 1000, 2000], next: 3000 }]);
  });

  it("saves nothing when the first window failed, and reads on from the saved position next run", async () => {
    const saved: number[] = [];
    await expect(scanLogs({ reads: reads(0), romeNetworkId: 1, address: "0xab" as Hex, topics: [], from: 0, head, window: 1000 }, async (_l, next) => { saved.push(next); })).rejects.toThrow();
    expect(saved).toEqual([]);
    const blocks: (number | undefined)[] = [];
    await scanLogs({ reads: reads(null), romeNetworkId: 1, address: "0xab" as Hex, topics: [], from: 3000, head, window: 1000 }, async (logs, next) => { blocks.push(...logs.map((l) => l.block)); saved.push(next); });
    expect(blocks).toEqual([3000, 4000]);
    expect(saved).toEqual([5000]);
  });
});
