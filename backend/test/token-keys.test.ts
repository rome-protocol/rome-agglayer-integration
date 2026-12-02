// Which stored token keys are one token (api/tokenkeys.ts, AGGLAYER_ACTIVITY_FILTERS): the live SOL case (Rome's earlier wrapper and the wrapper factory-cached wrapper of one mint) and the live ETH case (its origin and its Rome copy) as fixtures;
// never merged by symbol; a bounded set.
import { describe, expect, it } from "vitest";
import { KEY_SET_MAX, canonicalKeyOf, createTokenKeys, type LegacyWrapper } from "../src/api/tokenkeys.js";
import type { TokenEntry } from "../src/api/tokens.js";

const ROME = 74;
const addr = (n: number): string => `0x${n.toString(16).padStart(40, "0")}`;
const ZERO = addr(0);
const entry = (over: Partial<TokenEntry>): TokenEntry => ({ address: addr(1), mint: "MintA", symbol: "TKA", name: "Token A", decimals: 9, addedBy: "rome", ...over });

// SOL: the wrapper the wrapper factory has cached for the mint (listed) and Rome's earlier wrapper of the same mint (a registry legacy row).
const SOL_CACHED = addr(0x800b);
const SOL_EARLIER = addr(0x2522);
const sol = entry({ address: SOL_CACHED, mint: "SolMint", symbol: "SOL", name: "Wrapped SOL (Rome)" });
const solEarlier: LegacyWrapper = { address: SOL_EARLIER, mint: "SolMint", replacedBy: SOL_CACHED };
// ETH: born on network 0 (the zero address), set up as SPL: the wrapper on Rome and the adapter the bridge maps to are its Rome copy.
const ETH_WRAPPER = addr(0xb90e);
const ETH_ADAPTER = addr(0xe7a0);
const eth = entry({ address: ETH_WRAPPER, mint: "EthMint", symbol: "ETH", name: "Ether (Rome)", adapter: ETH_ADAPTER, originNetwork: 0, originToken: ZERO, originSymbol: "ETH", originName: "Ether" });
// A different token that also says SOL: nothing joins it to the first.
const OTHER_SOL = addr(0x0d0d);
const otherSol = entry({ address: OTHER_SOL, mint: "OtherMint", symbol: "SOL", name: "Wrapped SOL (Rome)" });

const listOf = (...l: TokenEntry[]) => ({ tokens: l });
const keysOf = (id: { keys: { network: number; address: string }[] }): string[] => id.keys.map((k) => `${k.network}:${k.address}`).sort();

describe("the keys of one token", () => {
  it("canonical key: its origin when born elsewhere, else its wrapper on Rome", () => {
    expect(canonicalKeyOf(sol, ROME)).toBe(`${ROME}:${SOL_CACHED}`);
    expect(canonicalKeyOf(eth, ROME)).toBe(`0:${ZERO}`);
  });

  it("SOL: Rome's earlier wrapper is the cached wrapper's token, from either key; the cached wrapper is the one listed key", () => {
    const keys = createTokenKeys(listOf(sol), [solEarlier], ROME);
    for (const k of [SOL_CACHED, SOL_EARLIER]) {
      const id = keys.of(ROME, k);
      expect(id.listed).toBe(`${ROME}:${SOL_CACHED}`);
      expect(id.legacy).toBe(false);
      expect(keysOf(id)).toEqual([`${ROME}:${SOL_CACHED}`, `${ROME}:${SOL_EARLIER}`].sort());
    }
  });

  it("SOL: a legacy row with no mint is joined by `replacedBy`, which names the cached wrapper", () => {
    const keys = createTokenKeys(listOf(sol), [{ address: SOL_EARLIER, replacedBy: SOL_CACHED }], ROME);
    expect(keys.of(ROME, SOL_EARLIER).listed).toBe(`${ROME}:${SOL_CACHED}`);
    // One that replaces nothing listed is joined to nothing.
    expect(createTokenKeys(listOf(sol), [{ address: SOL_EARLIER, replacedBy: addr(0x9999) }], ROME).of(ROME, SOL_EARLIER).listed).toBeNull();
  });

  it("ETH: its origin and its Rome copy (wrapper and adapter) are one token", () => {
    const keys = createTokenKeys(listOf(eth), [], ROME);
    const want = [`0:${ZERO}`, `${ROME}:${ETH_WRAPPER}`, `${ROME}:${ETH_ADAPTER}`].sort();
    for (const [n, a] of [[0, ZERO], [ROME, ETH_WRAPPER], [ROME, ETH_ADAPTER]] as const) {
      const id = keys.of(n, a);
      expect(id.listed).toBe(`0:${ZERO}`);
      expect(keysOf(id)).toEqual(want);
    }
  });

  it("ETH: a legacy row of the same origin, kept apart in the list, is its token's too", () => {
    const old = entry({ address: addr(0x0a1d), mint: "OldEth", symbol: "ETH", originNetwork: 0, originToken: ZERO, legacy: true });
    const id = createTokenKeys({ ...listOf(eth), legacy: [old] }, [], ROME).of(ROME, addr(0x0a1d));
    expect(id.listed).toBe(`0:${ZERO}`);
    expect(keysOf(id)).toContain(`${ROME}:${addr(0x0a1d)}`);
  });

  it("two different tokens with one symbol are never one: no join by symbol, each keeps its own set", () => {
    const keys = createTokenKeys(listOf(sol, otherSol), [solEarlier], ROME);
    expect(keys.of(ROME, OTHER_SOL).listed).toBe(`${ROME}:${OTHER_SOL}`);
    expect(keysOf(keys.of(ROME, OTHER_SOL))).toEqual([`${ROME}:${OTHER_SOL}`]);
    expect(keysOf(keys.of(ROME, SOL_CACHED))).not.toContain(`${ROME}:${OTHER_SOL}`);
  });

  it("one mint is one token: a second list entry of it is a member, never a second token", () => {
    const again = entry({ address: addr(0x5151), mint: "SolMint", symbol: "SOL" });
    const id = createTokenKeys(listOf(sol, again), [], ROME).of(ROME, addr(0x5151));
    expect(id.listed).toBe(`${ROME}:${SOL_CACHED}`);
  });

  it("a legacy wrapper no listed token replaces is flagged legacy and filters by its own key; an unknown key is only itself", () => {
    const keys = createTokenKeys(listOf(sol), [{ address: addr(0x1e9a), mint: "GoneMint" }], ROME);
    expect(keys.of(ROME, addr(0x1e9a))).toEqual({ listed: null, legacy: true, keys: [{ network: ROME, address: addr(0x1e9a) }] });
    expect(keys.of(9, addr(0xfeed))).toEqual({ listed: null, legacy: false, keys: [{ network: 9, address: addr(0xfeed) }] });
  });

  it("a key is compared in lowercase", () => {
    const keys = createTokenKeys(listOf(sol), [solEarlier], ROME);
    expect(keys.of(ROME, SOL_EARLIER.toUpperCase().replace("0X", "0x")).listed).toBe(`${ROME}:${SOL_CACHED}`);
  });

  it("the set is bounded", () => {
    const many: LegacyWrapper[] = Array.from({ length: 40 }, (_, i) => ({ address: addr(0x7000 + i), mint: "SolMint" }));
    const id = createTokenKeys(listOf(sol), many, ROME).of(ROME, SOL_CACHED);
    expect(id.keys).toHaveLength(KEY_SET_MAX);
    expect(id.keys[0]).toEqual({ network: ROME, address: SOL_CACHED });
  });

  it("the set is cut with a report, and the canonical key and the asked key always stay", () => {
    const many: LegacyWrapper[] = Array.from({ length: 40 }, (_, i) => ({ address: addr(0x7000 + i), mint: "SolMint" }));
    const cuts: { canonical: string; size: number }[] = [];
    const keys = createTokenKeys(listOf(sol), many, ROME, (c) => cuts.push(c));
    const asked = addr(0x7000 + 39); // the last to join: a plain slice would drop it
    const id = keys.of(ROME, asked);
    expect(id.keys).toHaveLength(KEY_SET_MAX);
    expect(keysOf(id)).toContain(`${ROME}:${SOL_CACHED}`);
    expect(keysOf(id)).toContain(`${ROME}:${asked}`);
    expect(cuts).toEqual([{ canonical: `${ROME}:${SOL_CACHED}`, size: 41 }]);
    // A set within the bound is never reported.
    const quiet: unknown[] = [];
    createTokenKeys(listOf(sol), [solEarlier], ROME, (c) => quiet.push(c)).of(ROME, SOL_CACHED);
    expect(quiet).toEqual([]);
  });
});

// Hadrian's ETH (the registry shape): the Wormhole wETH (own Solana mint 6F5YW, `underlying` set) is replaced by roETH, then five Rome-minted ETH wrappers (each recut a new mint, no `underlying`) lead to the listed wrapper; 0x09a0 is the first ETH
// the factory owner set up (the bridge's WETH adapter, its own mint, no `underlying`) and is replaced by roETH. A row is joined by following `replacedBy` row by row, whatever order the file lists them, but a Solana-born row is only its mint's (MMMM):
// the Wormhole wETH never joins Ethereum's ETH.
describe("a chain of legacy wrappers (live Hadrian ETH)", () => {
  const WORMHOLE_WETH = addr(0x02ae);
  const OLD_A = addr(0x09a0);
  const R5757 = addr(0x5757);
  const B84A = addr(0xb84a);
  const C1BBE = addr(0x1bbe);
  const DA99 = addr(0xda99);
  const E6855 = addr(0x6855);
  const chain: LegacyWrapper[] = [
    { address: WORMHOLE_WETH, mint: "6F5YWWormholeWeth", replacedBy: R5757, solanaBorn: true },
    { address: R5757, mint: "2qbWVProEth", replacedBy: B84A },
    { address: B84A, mint: "EvKbhEth", replacedBy: C1BBE },
    { address: C1BBE, mint: "7e4qNvEth", replacedBy: DA99 },
    { address: DA99, mint: "HwDsKHEth", replacedBy: E6855 },
    { address: E6855, mint: "6iFwGZEth", replacedBy: ETH_WRAPPER },
    { address: OLD_A, mint: "HC4PnmEth", replacedBy: R5757 },
  ];
  const ethOnly = [R5757, B84A, C1BBE, DA99, E6855, OLD_A, ETH_WRAPPER].map((a) => `${ROME}:${a}`);
  const want = [`0:${ZERO}`, ...ethOnly, `${ROME}:${ETH_ADAPTER}`].sort();

  it("every Rome-minted ETH wrapper of the chain (0x09a0 included) is ETH's, in the file's order and reversed", () => {
    for (const rows of [chain, [...chain].reverse()]) {
      const keys = createTokenKeys(listOf(eth), rows, ROME);
      for (const a of [OLD_A, R5757, B84A, E6855]) {
        const id = keys.of(ROME, a);
        expect(id.listed).toBe(`0:${ZERO}`);
        expect(id.legacy).toBe(false);
        expect(keysOf(id)).toEqual(want);
      }
    }
  });

  it("the Wormhole wETH is never ETH's: no join by `replacedBy` into roETH, no line (legacy alone), and ETH's set does not hold it", () => {
    for (const rows of [chain, [...chain].reverse()]) {
      const keys = createTokenKeys(listOf(eth), rows, ROME);
      expect(keys.of(ROME, WORMHOLE_WETH)).toEqual({ listed: null, legacy: true, keys: [{ network: ROME, address: WORMHOLE_WETH }] });
      expect(keysOf(keys.of(0, ZERO))).not.toContain(`${ROME}:${WORMHOLE_WETH}`);
      expect(keysOf(keys.of(ROME, ETH_WRAPPER))).not.toContain(`${ROME}:${WORMHOLE_WETH}`);
    }
  });

  it("without the `solanaBorn` flag the same rows would join (the flag is what cuts the chain)", () => {
    const flat = chain.map((r) => ({ address: r.address, mint: r.mint, replacedBy: r.replacedBy }));
    expect(createTokenKeys(listOf(eth), flat, ROME).of(ROME, WORMHOLE_WETH).listed).toBe(`0:${ZERO}`);
  });

  it("a Solana-born row still joins the listed token of its own mint (SOL's same-mint chain 0x39f3 -> 0xad72 -> 0x2522 -> 0x800b)", () => {
    const S39F3 = addr(0x39f3);
    const SAD72 = addr(0xad72);
    const rows: LegacyWrapper[] = [
      { address: S39F3, mint: "SolMint", replacedBy: SAD72, solanaBorn: true },
      { address: SAD72, mint: "SolMint", replacedBy: SOL_EARLIER, solanaBorn: true },
      { address: SOL_EARLIER, mint: "SolMint", replacedBy: SOL_CACHED, solanaBorn: true },
    ];
    for (const r of [rows, [...rows].reverse()]) {
      const keys = createTokenKeys(listOf(sol, eth), [...r, ...chain], ROME);
      for (const a of [S39F3, SAD72, SOL_EARLIER, SOL_CACHED]) {
        expect(keys.of(ROME, a).listed).toBe(`${ROME}:${SOL_CACHED}`);
        expect(keysOf(keys.of(ROME, a))).toEqual([S39F3, SAD72, SOL_EARLIER, SOL_CACHED].map((x) => `${ROME}:${x}`).sort());
      }
    }
  });

  it("a Solana-born row of an unlisted mint is not carried over by `replacedBy` to a listed key either (Rubicon: wETH 0x01e8 -> ETH 0x5b1f)", () => {
    const keys = createTokenKeys(listOf(eth), [{ address: addr(0x01e8), mint: "7vfCXTWormholeWeth", replacedBy: ETH_WRAPPER, solanaBorn: true }], ROME);
    expect(keys.of(ROME, addr(0x01e8))).toMatchObject({ listed: null, legacy: true });
    expect(keysOf(keys.of(ROME, ETH_WRAPPER))).toEqual([`0:${ZERO}`, `${ROME}:${ETH_WRAPPER}`, `${ROME}:${ETH_ADAPTER}`].sort());
  });

  it("a `replacedBy` cycle stops, and joins nothing", () => {
    const loop: LegacyWrapper[] = [{ address: B84A, replacedBy: C1BBE }, { address: C1BBE, replacedBy: DA99 }, { address: DA99, replacedBy: B84A }];
    const keys = createTokenKeys(listOf(eth), loop, ROME);
    for (const a of [B84A, C1BBE, DA99]) expect(keys.of(ROME, a)).toEqual({ listed: null, legacy: true, keys: [{ network: ROME, address: a }] });
  });

  it("a chain that ends at a wrapper nobody lists stays legacy alone", () => {
    const gone: LegacyWrapper[] = [{ address: B84A, replacedBy: C1BBE }, { address: C1BBE, replacedBy: addr(0x9999) }];
    const keys = createTokenKeys(listOf(eth), gone, ROME);
    expect(keys.of(ROME, B84A)).toMatchObject({ listed: null, legacy: true });
    expect(keysOf(keys.of(ROME, ETH_WRAPPER))).not.toContain(`${ROME}:${B84A}`);
  });

  it("a row of the chain with a listed mint is that token's, wherever it sits (the mint wins over the chain)", () => {
    const rows: LegacyWrapper[] = [{ address: B84A, replacedBy: C1BBE }, { address: C1BBE, replacedBy: addr(0x9999), mint: "SolMint" }];
    expect(createTokenKeys(listOf(sol, eth), rows, ROME).of(ROME, B84A).listed).toBe(`${ROME}:${SOL_CACHED}`);
  });
});

// A token the list itself marks legacy (/v1/tokens `legacy`: two test tokens, LINK) gets no menu line: its rows (carried under its Sepolia origin key) are flagged legacy, and they still list.
describe("a token the list marks legacy", () => {
  const LEGACY = entry({ address: addr(0x236c), mint: "LegacyMint", symbol: "LEGRT", adapter: addr(0xc965), originNetwork: 0, originToken: addr(0xa64f), legacy: true });
  it("its Sepolia origin key, its Rome wrapper and its adapter are all legacy alone, with no listed key", () => {
    const keys = createTokenKeys({ ...listOf(sol, eth), legacy: [LEGACY] }, [], ROME);
    expect(keys.of(0, addr(0xa64f))).toEqual({ listed: null, legacy: true, keys: [{ network: 0, address: addr(0xa64f) }] });
    expect(keys.of(ROME, addr(0x236c))).toMatchObject({ listed: null, legacy: true });
    expect(keys.of(ROME, addr(0xc965))).toMatchObject({ listed: null, legacy: true });
  });
  it("one of a listed token's origin is that token's (its origin key is the listed key), not legacy", () => {
    const sameOrigin = entry({ address: addr(0x0a1d), mint: "OldEth", originNetwork: 0, originToken: ZERO, legacy: true });
    const id = createTokenKeys({ ...listOf(eth), legacy: [sameOrigin] }, [], ROME).of(0, ZERO);
    expect(id.listed).toBe(`0:${ZERO}`);
    expect(id.legacy).toBe(false);
  });
});
