// The Hadrian list after a fresh start (2026-11-10): ETH and the five ERC-20 new forms, read with no earlier facts, while Rome's node fails some Solana-backed reads for a moment.
import { encodeAbiParameters, encodeEventTopics, zeroAddress, type Abi, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { splFactoryAbi } from "../src/routes/abis.js";
import { loadForeignTokens, tokenKeyOf, type AdapterFacts, type ScanState } from "../src/routes/foreign.js";
import { CallReverted, NodeTransient } from "../src/routes/reader.js";
import type { TokenEntry } from "../src/api/tokens.js";

const FACTORY = "0x00000000000000000000000000000000000000f5" as Hex;
const BRIDGE = "0x00000000000000000000000000000000000000b1" as Hex;
const MINT = `0x${"11".repeat(32)}` as Hex;

/** The seven of the Hadrian window (ETH and the five ERC-20 new forms); each origin's adapter and wrapper are made up from its index. */
const ROWS = [
  { sym: "ETH", name: "Ether", origin: zeroAddress },
  { sym: "DAI", name: "DAI", origin: "0x00000000000000000000000000000000000000a1" },
  { sym: "AAVE", name: "AAVE", origin: "0x00000000000000000000000000000000000000a2" },
  { sym: "EURS", name: "EURS", origin: "0x00000000000000000000000000000000000000a3" },
  { sym: "STK", name: "Sample Token", origin: "0x00000000000000000000000000000000000000a4" },
  { sym: "WBTC", name: "WBTC", origin: "0x00000000000000000000000000000000000000a5" },
].map((r, i) => ({ ...r, adapter: `0x00000000000000000000000000000000000001${i}0` as Hex, wrapper: `0x00000000000000000000000000000000000002${i}0` as Hex }));

const EXPECTED = [
  ["ETH", "Ether (Rome)", "ETH", "Ether"],
  ["DAI", "DAI (Rome)", "DAI", "DAI"],
  ["AAVE", "AAVE (Rome)", "AAVE", "AAVE"],
  ["EURS", "EURS (Rome)", "EURS", "EURS"],
  ["STK", "Sample Token (Rome)", "STK", "Sample Token"],
  ["WBTC", "WBTC (Rome)", "WBTC", "WBTC"],
];

/** What Rome's node answers when its Solana node fails for a moment: the revert's own error code, another message (reader.ts: NodeTransient). */
const upstream = (): Error => new NodeTransient("eth_call: the node could not answer just now (upstream request failed; details are in the proxy log)");

/** The chain, and a node that fails the first `failFirst` reads of each wrapper's name with its upstream error (the revert's own code); `failTokens` limits that to some. */
function chain(opts: { failFirst?: number; failTokens?: string[]; /** Called on every read; throws to fail it. */ flaky?: (to: string, fn: string) => void } = {}) {
  const wrapperReads = new Map<string, number>();
  const asked: string[] = [];
  const reads = {
    blockNumber: async () => 1000,
    logs: async () => ROWS.map((r) => ({ topics: encodeEventTopics({ abi: splFactoryAbi, eventName: "SetUp", args: { originNetwork: 0, originToken: r.origin as Hex } }) as Hex[], data: encodeAbiParameters([{ type: "address" }, { type: "address" }], [r.adapter, r.wrapper]) })),
  };
  const read = async <T>(_n: number, to: Hex, _abi: Abi, fn: string, args: readonly unknown[]): Promise<T> => {
    const t = to.toLowerCase();
    asked.push(`${t}:${fn}`);
    opts.flaky?.(t, fn);
    const byKey = ROWS.find((r) => tokenKeyOf(0, r.origin as Hex) === args[0]);
    if (t === FACTORY) return (fn === "adapterOf" ? (byKey?.adapter ?? zeroAddress) : true) as T;
    if (t === BRIDGE) {
      const r = args.length ? ROWS.find((x) => x.origin === args[1]) : ROWS[0];
      return (r?.adapter ?? zeroAddress) as T;
    }
    const a = ROWS.find((r) => r.adapter === t);
    if (a) return ({ mintId: MINT, wrapper: a.wrapper, name: a.name, symbol: a.sym, decimals: 18, splDecimals: 9 } as Record<string, unknown>)[fn] as T;
    const w = ROWS.find((r) => r.wrapper === t);
    if (w) {
      const n = (wrapperReads.get(w.sym) ?? 0) + 1;
      if (fn === "name") wrapperReads.set(w.sym, n);
      if (fn === "name" && n <= (opts.failFirst ?? 0) && (opts.failTokens ?? ROWS.map((r) => r.sym)).includes(w.sym)) throw upstream();
      return (fn === "name" ? `${w.name} (Rome)` : w.sym) as T;
    }
    throw new CallReverted("execution reverted");
  };
  return { read, reads, asked };
}

const load = (c: ReturnType<typeof chain>, facts = new Map<string, AdapterFacts>(), log: (e: string) => void = () => undefined, kept?: Map<string, TokenEntry>, previous?: readonly TokenEntry[]) => {
  let saved: ScanState | null = null; // a fresh start: no scan position, no facts
  return loadForeignTokens({ read: c.read as never, reads: c.reads as never, romeNetworkId: 74, bridge: BRIDGE, factory: FACTORY, fromBlock: 0, scan: { load: async () => saved, save: async (s) => void (saved = s) }, facts, log, retryMs: 0, ...(kept && { kept }), ...(previous && { previous }) });
};
/** A small seeded generator (mulberry32): the same failures every run. */
const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const rows = (list: Awaited<ReturnType<typeof load>>) => list.map((t) => [t.symbol, t.name, t.originSymbol, t.originName]);

describe("the foreign list after a fresh start", () => {
  it("is the six EVM-born tokens with each chain's own strings, from an empty cache", async () => {
    expect(rows(await load(chain()))).toEqual(EXPECTED);
  });

  it("is the same six when the node fails a wrapper's name on its first tries (the 2026-11-10 failure: five of six were dropped, silently)", async () => {
    const said: string[] = [];
    expect(rows(await load(chain({ failFirst: 2 }), new Map(), (e) => said.push(e)))).toEqual(EXPECTED);
    expect(said).toEqual([]);
  });

  it("is the same six, by the factory's rule, when five wrappers keep failing: each said, and the stand-ins are not kept", async () => {
    const said: string[] = [];
    const facts = new Map<string, AdapterFacts>();
    expect(rows(await load(chain({ failFirst: 99, failTokens: ["ETH", "DAI", "EURS", "STK", "WBTC"] }), facts, (e) => said.push(e)))).toEqual(EXPECTED);
    expect(said).toHaveLength(5);
    expect(facts.size).toBe(1); // only the one that answered (AAVE)
  });

  it("one token's strings failing never drops the list: a revert on a read of the token itself (not a string) still leaves only that token out, said", async () => {
    const c = chain();
    const said: string[] = [];
    const read = (async (n: number, to: Hex, abi: Abi, fn: string, args: readonly unknown[]) => {
      if (to.toLowerCase() === ROWS[3]!.adapter && fn === "mintId") throw new CallReverted("execution reverted");
      return c.read(n, to, abi, fn, args);
    }) as never;
    let saved: ScanState | null = null;
    const out = await loadForeignTokens({ read, reads: c.reads as never, romeNetworkId: 74, bridge: BRIDGE, factory: FACTORY, fromBlock: 0, scan: { load: async () => saved, save: async (s) => void (saved = s) }, facts: new Map(), log: (e) => said.push(e), retryMs: 0 });
    expect(out.map((t) => t.symbol)).toEqual(["ETH", "DAI", "AAVE", "STK", "WBTC"]);
    expect(said).toEqual(["foreign list: left out, a read reverted"]);
  });

  it("ETH reads no ERC-20: its strings are Ether · ETH whatever the adapter answers", async () => {
    const c = chain();
    await load(c);
    expect(c.asked).not.toContain(`${ROWS[0]!.adapter}:name`);
    expect(c.asked).not.toContain(`${ROWS[0]!.adapter}:symbol`);
  });

  // the node's transient answers hit EVERY read, not only the wrapper's strings. A token is never dropped, and never listed less, because the node had a bad moment.
  describe("a node that fails any read for a moment", () => {
    const READS = ["adapterOf", "isAdapter", "getTokenWrappedAddress", "WETHToken", "mintId", "wrapper", "decimals", "splDecimals", "name", "symbol"];
    for (const fn of READS) {
      it(`${fn}: the first tries fail, the token is still listed with its strings (nothing said, nothing dropped)`, async () => {
        const left = new Map<string, number>();
        const c = chain({ flaky: (to, f) => { if (f !== fn) return; const n = (left.get(to) ?? 0) + 1; left.set(to, n); if (n <= 2) throw upstream(); } });
        const said: string[] = [];
        expect(rows(await load(c, new Map(), (e) => said.push(e)))).toEqual(EXPECTED);
        expect(said).toEqual([]);
      });
    }

    it("a token whose reads never answer keeps the entry it was last listed with (said): never fewer tokens", async () => {
      const kept = new Map<string, TokenEntry>();
      const facts = new Map<string, AdapterFacts>();
      expect(rows(await load(chain(), facts, () => undefined, kept))).toEqual(EXPECTED);
      const said: string[] = [];
      // The node is down for the DAI adapter's reads from now on (the facts are cached, so the validating reads are what fail).
      const c = chain({ flaky: (to) => { if (to === ROWS[1]!.adapter.toLowerCase()) throw upstream(); } });
      facts.clear();
      const out = await load(c, facts, (e) => said.push(e), kept);
      expect(rows(out)).toEqual(EXPECTED);
      expect(said).toEqual(["foreign list: reads unanswered, the token keeps its last entry"]);
    });

    it("cold start: a token with no earlier entry whose reads never answer is left off, said, and the other five are listed (the refresh does not fail)", async () => {
      const said: string[] = [];
      const c = chain({ flaky: (to) => { if (to === ROWS[1]!.adapter.toLowerCase()) throw upstream(); } });
      const out = await load(c, new Map(), (e) => said.push(e), new Map());
      expect(out.map((t) => t.symbol)).toEqual(["ETH", "AAVE", "EURS", "STK", "WBTC"]);
      expect(said).toEqual(["foreign list: tokens not read, left off this list until the next refresh"]);
    });

    it("cold start after the token was listed before: its entry comes from the list in the cache (the process kept nothing), so it never disappears", async () => {
      const before = await load(chain());
      const c = chain({ flaky: (to) => { if (to === ROWS[1]!.adapter.toLowerCase()) throw upstream(); } });
      const said: string[] = [];
      const out = await load(c, new Map(), (e) => said.push(e), new Map(), before);
      expect(rows(out)).toEqual(EXPECTED);
      expect(said).toEqual(["foreign list: reads unanswered, the token keeps its last entry"]);
    });

    it("warm: a failing token keeps its earlier entry while a new token that fails is left off, and the next refresh lists it", async () => {
      const kept = new Map<string, TokenEntry>();
      const facts = new Map<string, AdapterFacts>();
      await load(chain(), facts, () => undefined, kept);
      // Two tokens fail for a moment: DAI (listed before) and the kept entry of WBTC is dropped from memory, as if it were new.
      kept.delete(`${FACTORY.toLowerCase()}:0:${ROWS[5]!.origin}`);
      facts.clear();
      const down = chain({ flaky: (to) => { if ([ROWS[1]!.adapter, ROWS[5]!.adapter].includes(to as Hex)) throw upstream(); } });
      const out = await load(down, facts, () => undefined, kept);
      expect(out.map((t) => t.symbol)).toEqual(["ETH", "DAI", "AAVE", "EURS", "STK"]);
      expect(rows(await load(chain(), facts, () => undefined, kept))).toEqual(EXPECTED);
    });

    it("a genuine revert ('execution reverted') still leaves only that token out, said", async () => {
      const said: string[] = [];
      const c = chain({ flaky: (to, fn) => { if (to === ROWS[2]!.adapter.toLowerCase() && fn === "wrapper") throw new CallReverted("execution reverted"); } });
      const out = await load(c, new Map(), (e) => said.push(e), new Map());
      expect(out.map((t) => t.symbol)).toEqual(["ETH", "DAI", "EURS", "STK", "WBTC"]);
      expect(said).toEqual(["foreign list: left out, a read reverted"]);
    });

    it("a fresh start where the node fails 30% of ALL reads at random (seeded): a refresh lists the six or only tokens never listed before; a token listed once is never missing later; the same facts and entries carry over, and the six come", async () => {
      for (const seed of [1, 2, 3, 4, 5]) {
        const rnd = seeded(seed);
        const kept = new Map<string, TokenEntry>();
        const facts = new Map<string, AdapterFacts>();
        const c = chain({ flaky: () => { if (rnd() < 0.3) throw upstream(); } });
        let good = 0;
        const seen = new Set<string>();
        for (let refresh = 0; refresh < 12; refresh++) {
          try {
            const out = await load(c, facts, () => undefined, kept);
            // A token listed once is listed in every later refresh; one never listed may be left off for now. Each shows the wrapper's strings (read, or by the factory's rule: the same); the origin's own strings are there unless every read of them failed (then the wrapper's stand on every side, said).
            const symbols = out.map((t) => t.symbol);
            for (const sym of seen) expect(symbols).toContain(sym);
            for (const t of out) {
              seen.add(t.symbol);
              const i = EXPECTED.findIndex((r) => r[0] === t.symbol);
              expect([t.symbol, t.name]).toEqual([EXPECTED[i]![0], EXPECTED[i]![1]]);
              expect([t.originSymbol, t.originName]).toSatisfy((o: unknown[]) => (o[0] === undefined && o[1] === undefined) || (o[0] === EXPECTED[i]![2] && o[1] === EXPECTED[i]![3]));
            }
            if (out.length === EXPECTED.length) good++;
          } catch (e) {
            expect(String(e)).toMatch(/could not answer just now/); // the scan itself failed: the last list stands
          }
        }
        expect(good).toBeGreaterThan(0);
      }
    });
  });
});
