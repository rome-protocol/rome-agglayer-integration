import { describe, expect, it } from "vitest";
import { handoverNames, handoverRows, originKeyOf, type BookState, type ChainLog } from "../../src/assetbook.ts";
import type { Address, Hex } from "viem";

const Z32 = `0x${"00".repeat(32)}` as Hex;
const m = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const TOKEN = "0x00000000000000000000000000000000000000a1" as Address;
const TOKEN2 = "0x00000000000000000000000000000000000000a2" as Address;
const log = (eventName: string, args: Record<string, unknown>): ChainLog => ({ blockNumber: 1n, logIndex: 0, eventName, args });

interface Held {
  blocked?: Hex[];
  born?: Record<string, Hex>;
  routes?: Record<string, { kind: number; solanaMint: string }>;
  legacy?: Address[];
}
const state = (h: Held): BookState => ({
  mintBlocked: async (x) => (h.blocked ?? []).includes(x),
  evmBornKey: async (x) => h.born?.[x] ?? Z32,
  route: async (k) => h.routes?.[k] ?? { kind: 0, solanaMint: Z32 },
  isLegacy: async (t) => (h.legacy ?? []).includes(t),
});

const makes = async () => true;
const makesNone = async () => false;

describe("handoverNames", () => {
  it("collects what the five events name, lowercase, and ignores a zero Solana mint", () => {
    const n = handoverNames([
      log("MintRefused", { mint: m(1) }),
      log("OriginRefused", { originNetwork: 0, originToken: TOKEN, solanaMint: Z32 }),
      log("IssuerRouteSet", { originNetwork: 0, originToken: TOKEN2, solanaMint: m(2) }),
      log("EvmBornMint", { mint: m(3), originKey: m(9) }),
      log("LegacyMarked", { key: m(8), legacy: TOKEN }),
      log("Mapped", { originNetwork: 0, originToken: TOKEN }),
    ]);
    expect([...n.mints].sort()).toEqual([m(1), m(2)]);
    expect([...n.evmBorn]).toEqual([m(3)]);
    expect([...n.keys].sort()).toEqual([originKeyOf(0, TOKEN), originKeyOf(0, TOKEN2)].sort());
    expect([...n.legacy]).toEqual([TOKEN.toLowerCase()]);
  });
});

describe("handoverRows", () => {
  const names = handoverNames([
    log("MintRefused", { mint: m(1) }),
    log("IssuerRouteSet", { originNetwork: 0, originToken: TOKEN, solanaMint: m(2) }),
    log("EvmBornMint", { mint: m(3), originKey: m(9) }),
    log("LegacyMarked", { key: m(8), legacy: TOKEN2 }),
  ]);
  const key = originKeyOf(0, TOKEN);
  const old: Held = { blocked: [m(1), m(2)], born: { [m(3)]: m(9) }, routes: { [key]: { kind: 1, solanaMint: m(2) } }, legacy: [TOKEN2] };

  it("is green when the successor holds everything the predecessor holds", async () => {
    const rows = await handoverRows(names, [state(old)], state({ ...old, legacy: [] }), "range", makesNone);
    expect(rows.filter((r) => !r.ok)).toEqual([]);
    expect(rows.at(-1)?.check).toMatch(/holds the 5 refusals/);
  });

  it("fails once per missing refusal, route, EVM-born mint and legacy mark, and the summary fails", async () => {
    const rows = await handoverRows(names, [state(old)], state({}), "range", makes);
    const bad = rows.filter((r) => !r.ok).map((r) => r.check);
    expect(bad).toHaveLength(6);
    expect(bad.some((c) => /Solana mint 0x0+1 is blocked/.test(c))).toBe(true);
    expect(bad.some((c) => /EVM-born/.test(c))).toBe(true);
    expect(bad.some((c) => /route of kind 1/.test(c))).toBe(true);
    expect(bad.some((c) => /is legacy in a predecessor book/.test(c))).toBe(true);
    expect(bad.at(-1)).toMatch(/holds the 5 refusals/);
  });

  it("an EVM-born mint of a predecessor is held when the successor blocks it, or marks it", async () => {
    const only = handoverNames([log("EvmBornMint", { mint: m(3), originKey: m(9) })]);
    const blocked = await handoverRows(only, [state(old)], state({ blocked: [m(3)] }), "range", makes);
    expect(blocked.filter((r) => !r.ok)).toEqual([]);
    const marked = await handoverRows(only, [state(old)], state({ born: { [m(3)]: m(9) } }), "range", makes);
    expect(marked.filter((r) => !r.ok)).toEqual([]);
    const neither = await handoverRows(only, [state(old)], state({ born: { [m(3)]: m(7) } }), "range", makes);
    expect(neither.filter((r) => !r.ok)[0]?.check).toMatch(/neither EVM-born nor blocked/);
  });

  it("a legacy form the successor's factory did not make is held without a mark: it cannot map it", async () => {
    const only = handoverNames([log("LegacyMarked", { key: m(8), legacy: TOKEN2 })]);
    const rows = await handoverRows(only, [state(old)], state({}), "range", makesNone);
    expect(rows.filter((r) => !r.ok)).toEqual([]);
    expect(rows.at(-1)?.check).toMatch(/holds the 1 refusals/);
    const made = await handoverRows(only, [state(old)], state({}), "range", makes);
    expect(made.filter((r) => !r.ok)[0]?.check).toMatch(/this book's factory made it and has not marked it legacy/);
    const marked = await handoverRows(only, [state(old)], state({ legacy: [TOKEN2] }), "range", makes);
    expect(marked.filter((r) => !r.ok)).toEqual([]);
  });

  it("a route of another kind on the successor is missing too", async () => {
    const rows = await handoverRows(names, [state(old)], state({ ...old, routes: { [key]: { kind: 2, solanaMint: m(2) } } }), "range", makes);
    expect(rows.filter((r) => !r.ok).map((r) => r.check)[0]).toMatch(/route of kind 1/);
  });

  it("needs nothing for a refusal the predecessors no longer hold, and reads every earlier book", async () => {
    const reopened = await handoverRows(names, [state({})], state({}), "range", makes);
    expect(reopened.filter((r) => !r.ok)).toEqual([]);
    const earlier = await handoverRows(names, [state({}), state({ blocked: [m(1)] })], state({}), "range", makes);
    expect(earlier.filter((r) => !r.ok)).toHaveLength(2);
  });

  it("an older book without the getters holds nothing of that kind", async () => {
    const none: BookState = { mintBlocked: async () => undefined, evmBornKey: async () => undefined, route: async () => undefined, isLegacy: async () => undefined };
    const rows = await handoverRows(names, [none], state({}), "range", makes);
    expect(rows.filter((r) => !r.ok)).toEqual([]);
  });
});
