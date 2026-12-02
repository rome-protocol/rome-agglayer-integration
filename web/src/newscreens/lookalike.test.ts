// The look-alike and token look-ups made linear: one map per list, the same answers as the walk of the list they replace, and a guard that counts the reads a pass over a large list makes, so a return to
// the square of the list fails here and not as a slow page. Counts, not milliseconds: the same on any machine.
import { describe, expect, it } from "vitest";
import type { TokenEntry, TransferView } from "../app/api";
import { listOf } from "./tokensModel";
import { entryOfTransfer, foldSymbol, isChainCoin, lookOf, lookOfTransfer, NO_LOOK } from "./lookalike";

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const token = (i: number, over: Partial<TokenEntry> = {}): TokenEntry => ({ address: addr(i + 1), mint: `Mint${i}`, symbol: `T${i}`, name: `Token ${i}`, decimals: 6, ...over });

/** What the walk of the list answered before the maps (kept here as the reference). */
const walkEntry = (list: readonly TokenEntry[], t: TransferView): TokenEntry | undefined => {
  const a = t.token?.address?.toLowerCase();
  if (isChainCoin(a) || !a) return undefined;
  const n = t.token?.originNetwork;
  return list.find((e) => (n !== undefined && e.originNetwork === n && e.originToken?.toLowerCase() === a) || e.address.toLowerCase() === a);
};
const walkLike = (list: readonly TokenEntry[], symbol: string, self: TokenEntry | undefined): string | null => {
  const f = foldSymbol(symbol);
  if (f === "") return null;
  const hit = list.find((t) => t.verified === true && t.legacy !== true && t !== self && t.mint !== self?.mint && [t.symbol, t.originSymbol].some((s) => s !== undefined && foldSymbol(s) === f));
  return hit ? (hit.originSymbol ?? hit.symbol) : null;
};
const send = (address: string, originNetwork?: number): TransferView => ({ id: "t", status: "claimed", token: { symbol: "X", decimals: 6, address, ...(originNetwork !== undefined && { originNetwork }) } });

describe("the same answers as the walk of the list", () => {
  const list: TokenEntry[] = [
    token(0, { symbol: "USDC", verified: true }),
    token(1, { symbol: "ＵＳＤＣ", verified: false, addedBy: "user" }),
    token(2, { symbol: "roDAI", originSymbol: "DAI", verified: true, originNetwork: 0, originToken: addr(900) }),
    token(3, { symbol: "DAI", verified: false, originNetwork: 0, originToken: addr(900) }),
    token(4, { symbol: "DAI", verified: true, legacy: true }),
    token(5, { symbol: "WETH", verified: true, originNetwork: 7, originToken: addr(901) }),
    token(6, { symbol: "WETH", verified: true, address: addr(901) }),
    token(7, { symbol: "ﬁsh", verified: true }),
  ];
  it("finds a transfer's token by where it was born or by its address, the earlier in the list when both find one", () => {
    const cases = [send(addr(900), 0), send(addr(900)), send(addr(901), 7), send(addr(901), 8), send(addr(1)), send(addr(8).toUpperCase().replace("0X", "0x")), send(addr(555), 0), send(addr(901), 0)];
    for (const t of cases) expect(entryOfTransfer(list, t), JSON.stringify(t.token)).toBe(walkEntry(list, t));
    // Born on 7 as 0x…385 (an earlier row) and also the address of a later row: the earlier row wins, as the walk did.
    expect(entryOfTransfer(list, send(addr(901), 7))).toBe(list[5]);
    expect(entryOfTransfer(list, send(addr(901), 8))).toBe(list[6]);
  });
  it("names the verified token a symbol folds to, never the token itself, never a legacy row", () => {
    let compared = 0;
    for (const e of list) for (const s of [e.symbol, e.originSymbol ?? e.symbol, "usdc", "FISH", "dai", "", "  "]) {
      const look = lookOf(list, true, e, s);
      if (look === NO_LOOK) continue;
      compared++;
      expect(look.lookalike, `${e.mint} ${s}`).toBe(walkLike(list, s, e));
    }
    expect(compared).toBeGreaterThan(10);
    expect(lookOf(list, true, list[1], list[1]!.symbol)).toEqual({ unverified: true, lookalike: "USDC" });
    expect(lookOf(list, true, list[3], "DAI")).toEqual({ unverified: true, lookalike: "DAI" });
    expect(lookOf(list, true, list[3], "dai").lookalike).toBe("DAI");
    expect(lookOf(list, true, undefined, "ﬁsh").lookalike).toBe("ﬁsh");
  });
  it("answers an unlisted symbol with no look-alike, and nothing at all while details are off or the list is not read", () => {
    expect(lookOf(list, true, undefined, "ZZZ")).toEqual({ unverified: true, lookalike: null });
    expect(lookOf(list, false, undefined, "USDC")).toBe(NO_LOOK);
    expect(lookOf(null, true, undefined, "USDC")).toBe(NO_LOOK);
  });
  it("reads the list it is given: another array is another index", () => {
    const other = [token(0, { symbol: "USDC", verified: false })];
    expect(lookOf(list, true, undefined, "USDC").lookalike).toBe("USDC");
    expect(lookOf(other, true, undefined, "USDC").lookalike).toBeNull();
  });
  it("gives a transfer row its token's look from the same indexes", () => {
    expect(lookOfTransfer(list, true, { id: "t", status: "claimed", token: { symbol: "USDC", decimals: 6, address: addr(2) } })).toEqual({ unverified: true, lookalike: "USDC" });
  });
});

/** A list whose every read is counted: a token is a proxy, so every field a pass looks at is one more. */
function counted(n: number): { list: TokenEntry[]; reads: () => number } {
  let reads = 0;
  const list = Array.from({ length: n }, (_, i) => {
    // A tenth are verified; the rest are unverified, each with a symbol of its own, and every 7th has a look-alike among the verified.
    const verified = i % 10 === 0;
    const symbol = !verified && i % 7 === 0 ? `V${i - (i % 10)}` : `V${i}`;
    return new Proxy(token(i, { symbol, verified, originNetwork: i % 5, originToken: addr(100_000 + i) }), { get(t, k) { reads++; return (t as unknown as Record<PropertyKey, unknown>)[k]; } });
  });
  return { list, reads: () => reads };
}

/** What a page does over a list of n tokens: a look for every one (the Tokens page) and a token for each of two rows a token (Activity rows). */
function pass(n: number): number {
  const { list, reads } = counted(n);
  for (const e of list) lookOf(list, true, e, e.symbol);
  listOf(list, true, "", false);
  for (let i = 0; i < 2 * n; i++) entryOfTransfer(list, send(addr(100_000 + (i % n)), i % 5));
  return reads();
}

describe("cost over a large list (a guard on comparisons, not on time)", () => {
  it("grows in line with the list: 2,000 tokens cost about four times what 500 do, never sixteen", () => {
    const small = pass(500);
    const large = pass(2000);
    expect(large / small).toBeLessThan(6);
    // And in absolute terms: a few dozen reads a token, where a walk of the list is about two thousand a token.
    expect(large / 2000).toBeLessThan(60);
  });
  it("does not grow with the square when every token shares one symbol", () => {
    const run = (n: number) => {
      const { list, reads } = counted(n);
      const same = list.map((t) => new Proxy(t, { get(o, k) { return k === "symbol" ? "USDC" : (o as unknown as Record<PropertyKey, unknown>)[k]; } }));
      for (const e of same) lookOf(same, true, e, "USDC");
      return reads();
    };
    expect(run(2000) / run(500)).toBeLessThan(6);
  });
});
