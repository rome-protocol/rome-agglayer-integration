// The wallet's tokens set up through the registry's earlier factory versions (GET /v1/setup/mine): their Begun events are read per factory, and a finished one is listed like any other.
import { zeroAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { createSetupSteps } from "../src/api/setupsteps.js";
import { createCache } from "../src/db/cache.js";
import { createEarlierBegun, type BegunEntry } from "../src/routes/begun.js";
import { tokenKeyOf } from "../src/routes/foreign.js";
import { fakeRedis } from "./api-helpers.js";
import { EVM_WALLET } from "./routes-helpers.js";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Hex;
const FACT = A(0xf5);
const OLD = A(0xf2);
const BRIDGE = A(0xb1);
const ORIGIN = A(0xe1);
const ADAPTER = A(0xd1);
const PROXY = A(0xb7);
function entry(adapter: Hex, born: Hex, block: number): BegunEntry {
  const token: Hex = born;
  return { adapter, network: 0, token, caller: EVM_WALLET as Hex, block, index: 0 };
}

describe("createEarlierBegun", () => {
  const readers = (calls: string[]) => (f: { factory: Hex; fromBlock: number }) => ({
    refresh: async () => { calls.push(`refresh:${f.factory}:${f.fromBlock}`); if (f.factory === A(0xf3)) throw new Error("scan failed"); },
    byCaller: async () => [entry(f.factory === OLD ? ADAPTER : A(0xd2), ORIGIN, f.factory === OLD ? 10 : 20)],
  });
  const factories = async () => [{ address: OLD, deployBlock: 5 }, { address: A(0xf4), deployBlock: 7 }];

  it("reads every earlier factory from its own deploy block, and lists a wallet's events from all of them, newest first, each with its factory", async () => {
    const calls: string[] = [];
    const e = createEarlierBegun({ factories, open: readers(calls) });
    await e.refresh();
    expect(calls).toEqual([`refresh:${OLD}:5`, `refresh:${A(0xf4)}:7`]);
    expect((await e.byCaller(EVM_WALLET)).map((x) => [x.factory, x.block])).toEqual([[A(0xf4), 20], [OLD, 10]]);
  });

  it("keeps one reader per factory, and a factory that fails does not stop the others: the failure is thrown after them", async () => {
    const calls: string[] = [];
    const e = createEarlierBegun({ factories: async () => [{ address: A(0xf3), deployBlock: 1 }, { address: OLD, deployBlock: 5 }], open: readers(calls) });
    await expect(e.refresh()).rejects.toThrow(/Begun scan failed/);
    expect(calls).toEqual([`refresh:${A(0xf3)}:1`, `refresh:${OLD}:5`]);
    await expect(e.refresh()).rejects.toThrow();
    expect(calls.length).toBe(4);
  });
});

describe("GET /v1/setup/mine with an earlier factory", () => {
  /** The configured factory knows nothing; the earlier one has bound ADAPTER (or not, with `bound` false). */
  const make = (o: { bound?: boolean; mappedTo?: Hex; entries?: BegunEntry[]; own?: BegunEntry[]; metaOk?: boolean; earlierDown?: boolean; canonical?: Hex; bridgeMaps?: Hex; book?: boolean } = {}) => {
    const read = async (_n: number, to: string, _abi: unknown, fn: string, args: readonly unknown[] = []): Promise<unknown> => {
      to = to.toLowerCase();
      if (fn === "isAdapter") return to === OLD && o.bound !== false && String(args[0]).toLowerCase() === ADAPTER;
      if (fn === "adapterOf") return to === OLD && String(args[0]) === tokenKeyOf(0, ORIGIN) ? (o.mappedTo ?? ADAPTER) : zeroAddress;
      if (fn === "computeTokenProxyAddress") return PROXY;
      if (fn === "tokenInfoToWrappedToken") return o.bridgeMaps ?? ADAPTER;
      if (fn === "name") { if (o.metaOk === false) throw new Error("no token"); return "Old Token"; }
      if (fn === "symbol") return "OLD";
      if (fn === "decimals") return 6;
      if (fn === "openSetup") return true;
      throw new Error(`unexpected ${fn}`);
    };
    return createSetupSteps({
      factory: FACT, romeChainId: 200010, romeNetworkId: 7, cache: createCache(fakeRedis().redis as never), read: read as never, romeBridge: async () => BRIDGE,
      ...(o.book && { book: true, route: { routeOf: async () => null, admits: async () => true, canonicalOf: async () => o.canonical ?? zeroAddress } }),
      begun: { byCaller: async () => o.own ?? [] },
      earlier: { byCaller: async () => { if (o.earlierDown) throw new Error("the registry did not answer"); return (o.entries ?? [entry(ADAPTER, ORIGIN, 10)]).map((e) => ({ ...e, factory: OLD })); } },
    });
  };

  it("lists a token set up through an earlier factory as finished (set_up, nothing left), with its adapter and the Rome token's own name, symbol and decimals", async () => {
    const got = (await make().mine("203.0.113.9", { wallet: EVM_WALLET })).setups;
    expect(got).toEqual([{ romeNetwork: 7, romeToken: PROXY, adapter: ADAPTER, origin: expect.objectContaining({ network: 0 }), name: "Old Token", symbol: "OLD", decimals: 6, state: "set_up", left: [] }]);
    expect(got[0]?.origin.token).toBe(ORIGIN);
  });

  it("leaves out a setup the earlier factory never bound or has replaced, and a token that answers no name", async () => {
    expect((await make({ bound: false }).mine("203.0.113.9", { wallet: EVM_WALLET })).setups).toEqual([]);
    expect((await make({ mappedTo: A(0xd9) }).mine("203.0.113.9", { wallet: EVM_WALLET })).setups).toEqual([]);
    expect((await make({ metaOk: false }).mine("203.0.113.9", { wallet: EVM_WALLET })).setups).toEqual([]);
  });

  describe("book mode: only a token Solgate still carries", () => {
    const mine = async (o: Parameters<typeof make>[0]) => (await make({ book: true, ...o }).mine("203.0.113.9", { wallet: EVM_WALLET })).setups;

    it("lists an adapter that is the book's canonical form of its origin", async () => {
      expect(await mine({ canonical: ADAPTER })).toHaveLength(1);
    });

    it("leaves out an adapter whose origin the book now carries through another adapter, though the earlier factory still binds and maps it", async () => {
      expect(await mine({ canonical: A(0xd9) })).toEqual([]);
    });

    it("keeps a legacy row: no canonical form and the bridge still maps the origin to the adapter", async () => {
      expect(await mine({ canonical: zeroAddress, bridgeMaps: ADAPTER })).toHaveLength(1);
    });

    it("leaves out a row with no canonical form when the bridge maps the origin to something else", async () => {
      expect(await mine({ canonical: zeroAddress, bridgeMaps: A(0xd9) })).toEqual([]);
    });

    it("with no book the earlier factory's word stands", async () => {
      expect((await make({ canonical: A(0xd9) }).mine("203.0.113.9", { wallet: EVM_WALLET })).setups).toHaveLength(1);
    });
  });

  it("looks only at the newest begin of an origin: an older begin whose adapter is bound is not listed when a newer begin of the wallet named another adapter", async () => {
    const entries = [entry(A(0xd9), ORIGIN, 20), entry(ADAPTER, ORIGIN, 10)];
    expect((await make({ entries }).mine("203.0.113.9", { wallet: EVM_WALLET })).setups).toEqual([]);
    expect((await make({ entries: [entries[1] as BegunEntry, entries[1] as BegunEntry] }).mine("203.0.113.9", { wallet: EVM_WALLET })).setups).toHaveLength(1);
  });

  it("answers (here with an empty list) when the earlier factories cannot be read, rather than failing the whole call", async () => {
    expect((await make({ earlierDown: true }).mine("203.0.113.9", { wallet: EVM_WALLET })).setups).toEqual([]);
  });
});
