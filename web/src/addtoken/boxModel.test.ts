import { describe, expect, it } from "vitest";
import type { TokenEntry } from "../app/api";
import { keyOf } from "../newscreens/favorites";
import { NO_MATCH, NO_TOKEN, PLACEHOLDER, composeShelves, listedMatches, matchesWords, shortLine, targetOf, typedOf, type BoxRow } from "./boxModel";
import type { NotYet } from "./lookup";
import type { RomeListToken } from "./romeModel";

const MINT = "4Qm7Zk2pRtYh8WvXc3nLd9sBfJgAeU6iNoPqTrMwK5aH";
const EVM = "0x779877A7B0D9E8603169DdbD7836e478b4624789";
const rome = (n: number, symbol: string, name = symbol, net = 7): RomeListToken => ({ romeNetworkId: net, originNetwork: 0, originToken: `0x${"1".repeat(40)}`, address: `0x${n.toString(16).padStart(40, "0")}`, name, symbol, decimals: 18, state: "eligible" });
const asRome = (t: RomeListToken): BoxRow => ({ kind: "rome", key: keyOf(t.romeNetworkId, t.address), token: t });
const mintRow = (mint: string, symbol: string, name = symbol): BoxRow => ({ kind: "mint", key: keyOf("solana", mint), token: { mint, symbol, name } });
const entry = (mint: string, symbol: string, name: string): TokenEntry => ({ address: "0x1", mint, symbol, name, decimals: 9 });

describe("what is typed in the one box", () => {
  it("is nothing, a word, a Solana mint or an EVM address", () => {
    expect(typedOf("")).toEqual({ kind: "empty" });
    expect(typedOf("   ")).toEqual({ kind: "empty" });
    expect(typedOf(MINT)).toEqual({ kind: "mint", mint: MINT });
    expect(typedOf(`  ${MINT} `)).toEqual({ kind: "mint", mint: MINT });
    expect(typedOf(EVM)).toEqual({ kind: "evm", address: EVM });
    expect(typedOf("link")).toEqual({ kind: "word", words: "link" });
    expect(typedOf("  Orbit  Dollar ")).toEqual({ kind: "word", words: "Orbit  Dollar" });
  });
  it("takes a half-typed address as words, which the API searches by their start", () => {
    expect(typedOf("0x7798")).toEqual({ kind: "word", words: "0x7798" });
    expect(typedOf(EVM.slice(0, 41))).toEqual({ kind: "word", words: EVM.slice(0, 41) });
  });
  it("takes a base58 string that is not a key as words", () => {
    expect(typedOf(MINT.slice(0, 40)).kind).toBe("word");
  });
});

describe("matching words", () => {
  it("is every word in the symbol or the name, in any case", () => {
    expect(matchesWords({ symbol: "wSOL", name: "Wrapped SOL" }, "sol")).toBe(true);
    expect(matchesWords({ symbol: "mSOL", name: "Marinade staked SOL" }, "staked sol")).toBe(true);
    expect(matchesWords({ symbol: "BONK", name: "Bonk" }, "sol")).toBe(false);
  });
  it("finds the tokens Solgate lists for the words, never more than the cap", () => {
    const list = ["wSOL", "mSOL", "jitoSOL", "BONK"].map((s, i) => entry(`m${i}`, s, s));
    expect(listedMatches(list, "sol", 5).map((t) => t.symbol)).toEqual(["wSOL", "mSOL", "jitoSOL"]);
    expect(listedMatches(list, "sol", 2)).toHaveLength(2);
    expect(listedMatches(list, "", 5)).toEqual([]);
    expect(listedMatches(null, "sol", 5)).toEqual([]);
  });
});

describe("the list's shelves: Favorites, Received, Recent, Not on Solana yet", () => {
  const [dai, link, orb, aave, wbtc, uni, ldo] = [rome(1, "DAI"), rome(2, "LINK"), rome(3, "ORB"), rome(4, "AAVE"), rome(5, "WBTC"), rome(6, "UNI"), rome(7, "LDO")];
  const base = { favorites: new Set([asRome(dai).key]), recents: [asRome(aave).key], searching: false };
  const input = (over = {}) => ({ rome: [dai, link, orb, aave, wbtc, uni, ldo].map(asRome), romePool: [dai, link, orb, aave, wbtc, uni, ldo].map(asRome), mints: [], mintPool: [], received: [link, orb].map(asRome), ...base, ...over });
  it("puts the favorites first, then what was received, then the recent, then the rest, each token once", () => {
    const s = composeShelves(input());
    expect(s.favorites.map((r) => r.key)).toEqual([asRome(dai).key]);
    expect(s.received.map((r) => r.key)).toEqual([link, orb].map((t) => asRome(t).key));
    expect(s.recent.map((r) => r.key)).toEqual([asRome(aave).key]);
    expect(s.rest.map((r) => r.key)).toEqual([wbtc, uni, ldo].map((t) => asRome(t).key));
  });
  it("shows a token in one shelf only: a favorite that was received stays a favorite, a received token that is recent stays received", () => {
    const s = composeShelves(input({ favorites: new Set([asRome(link).key]), recents: [asRome(orb).key, asRome(aave).key] }));
    expect(s.favorites.map((r) => r.key)).toEqual([asRome(link).key]);
    expect(s.received.map((r) => r.key)).toEqual([asRome(orb).key]);
    expect(s.recent.map((r) => r.key)).toEqual([asRome(aave).key]);
    expect([...s.favorites, ...s.received, ...s.recent, ...s.rest].map((r) => r.key)).toHaveLength(new Set([...s.favorites, ...s.received, ...s.recent, ...s.rest].map((r) => r.key)).size);
  });
  it("keeps Solana tokens in the same shelves: a starred Solana token is a favorite, and a token Solgate lists matching the words is under its own heading", () => {
    const sol = mintRow(MINT, "USDT", "Tether");
    const s = composeShelves(input({ favorites: new Set([asRome(dai).key, sol.key]), mintPool: [sol], mints: [] }));
    expect(s.favorites.map((r) => r.kind)).toEqual(["rome", "mint"]);
    const found = composeShelves(input({ searching: true, mints: [mintRow("m1", "wSOL")], mintPool: [mintRow("m1", "wSOL")], favorites: new Set(), recents: [] }));
    expect(found.listed.map((r) => r.key)).toEqual([keyOf("solana", "m1")]);
    expect(found.recent).toEqual([]);
  });
  it("shows no recent while words are typed, and the received only if they match", () => {
    const s = composeShelves(input({ searching: true }));
    expect(s.recent).toEqual([]);
    expect(s.received.length).toBe(2);
  });
  it("leaves the received out of the rest, and a recent token that is gone from the pool out of the recent", () => {
    const s = composeShelves(input({ recents: ["7:0xgone"] }));
    expect(s.recent).toEqual([]);
    expect(s.rest.map((r) => r.key)).not.toContain(asRome(link).key);
  });
  it("is empty shelves for nothing", () => {
    expect(composeShelves({ rome: [], romePool: [], mints: [], mintPool: [], received: [], favorites: new Set(), recents: [], searching: false })).toEqual({ favorites: [], received: [], recent: [], rest: [], listed: [] });
  });
});

describe("the words of the page", () => {
  it("are the ones the design gives", () => {
    expect(PLACEHOLDER).toBe("Search, or paste a mint or 0x address");
    expect(NO_MATCH).toBe("No match. Paste a mint or 0x address.");
    expect(NO_TOKEN).toBe("No token found at that address.");
  });
  it("says what the wallet holds against what the setup needs, or nothing while either is not known or the wallet holds enough", () => {
    expect(shortLine({ coin: "USDC", have: 400000000000000000n, decimals: 18, need: 1.223, where: "Rome Alpha" })).toEqual({ have: "0.4 USDC on Rome Alpha", need: "≈ 1.2 USDC" });
    expect(shortLine({ coin: "SOL", have: 50_000_000n, decimals: 9, need: 0.1451, where: null })).toEqual({ have: "0.05 SOL", need: "≈ 0.15 SOL" });
    expect(shortLine({ coin: "USDC", have: 2_000_000_000_000_000_000n, decimals: 18, need: 1.223, where: "Rome Alpha" })).toBeNull();
    expect(shortLine({ coin: "USDC", have: null, decimals: 18, need: 1.223, where: "Rome Alpha" })).toBeNull();
    // A held amount is written by the amount rule (cut, never larger): 18.597 USDC against a cost of 18.6 never reads as 18.60.
    expect(shortLine({ coin: "USDC", have: 18_597_000_000_000_000_000n, decimals: 18, need: 18.6, where: "Rome Alpha" })).toEqual({ have: "18.597 USDC on Rome Alpha", need: "≈ 18.6 USDC" });
    expect(shortLine({ coin: "SOL", have: 169_999_999n, decimals: 9, need: 0.17, where: null })).toEqual({ have: "0.169999 SOL", need: "≈ 0.17 SOL" });
    expect(shortLine({ coin: "USDC", have: 0n, decimals: 18, need: 1.223, where: "Rome Alpha" })).toEqual({ have: "0 USDC on Rome Alpha", need: "≈ 1.2 USDC" });
  });
});

describe("which token's card is shown", () => {
  const item = (n: number): NotYet => ({ found: { address: EVM, name: "Chainlink", symbol: "LINK", decimals: 18, balance: null }, chain: { networkId: n, name: `C${n}`, kind: "ethereum", nativeSymbol: null, etaSeconds: null, autoClaim: null }, origin: { network: n, token: EVM } });
  const hit = (n: number, a = EVM) => ({ networkId: n, address: a, symbol: "LINK", name: "Chainlink" });
  const found = (rome: ReturnType<typeof hit>[], notYet: NotYet[] = []) => ({ kind: "found" as const, rome, notYet });
  it("is the row picked, whatever is typed", () => {
    expect(targetOf({ kind: "rome", networkId: 7, address: EVM }, typedOf(MINT), { kind: "idle" })).toEqual({ kind: "rome", networkId: 7, address: EVM });
    expect(targetOf({ kind: "mint", mint: MINT }, typedOf(""), { kind: "idle" })).toEqual({ kind: "mint", mint: MINT });
  });
  it("is the one token a pasted address is: the Rome copy, or a token not on Rome yet", () => {
    expect(targetOf(null, typedOf(EVM), found([hit(7)]))).toEqual({ kind: "rome", networkId: 7, address: EVM });
    expect(targetOf(null, typedOf(EVM), found([], [item(0)]))).toEqual({ kind: "notyet", item: item(0) });
  });
  it("is none when two chains answer (the rows are there to choose from), while it is read, and when it is not a token", () => {
    expect(targetOf(null, typedOf(EVM), found([hit(7), hit(8)]))).toEqual({ kind: "none" });
    expect(targetOf(null, typedOf(EVM), found([hit(7)], [item(0)]))).toEqual({ kind: "none" });
    expect(targetOf(null, typedOf(EVM), { kind: "reading" })).toEqual({ kind: "none" });
    expect(targetOf(null, typedOf(EVM), { kind: "none" })).toEqual({ kind: "none" });
  });
  it("is a pasted mint, and a picked not-yet row by its chain", () => {
    expect(targetOf(null, typedOf(MINT), { kind: "idle" })).toEqual({ kind: "mint", mint: MINT });
    expect(targetOf({ kind: "notyet", chain: 9, address: EVM }, typedOf(EVM), found([], [item(0), item(9)]))).toEqual({ kind: "notyet", item: item(9) });
    expect(targetOf({ kind: "notyet", chain: 5, address: EVM }, typedOf(EVM), found([], [item(0)]))).toEqual({ kind: "none" });
  });
  it("is none for words and for nothing", () => {
    expect(targetOf(null, typedOf("link"), { kind: "idle" })).toEqual({ kind: "none" });
    expect(targetOf(null, typedOf(""), { kind: "idle" })).toEqual({ kind: "none" });
  });
});
