// The Tokens tab's model: names, route, addresses per chain, search over every address, the verified filter and what Bridge picks.
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import { NATIVE_SOL_MINT } from "../app/balances";
import { bridgeChoice, listOf, namesOf, placesOf, routeOf, tokenFinds } from "./tokensModel";

const ROME_SOL = { cluster: "devnet", explorerUrl: "https://sol.example" };
const chains: ChainView[] = [
  { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 200010, explorerUrl: "https://rome.example/", solana: ROME_SOL },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example" },
  { networkId: 9, name: "Katana Bokuto", kind: "agglayer", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 737373, explorerUrl: "http://insecure.example" },
];
const MINT = "So1anaMint1111111111111111111111111111111111";
const ROME_ADDR = "0x00000000000000000000000000000000000000a1";
const ETH_ADDR = "0x00000000000000000000000000000000000000b2";
const KAT_ADDR = "0x00000000000000000000000000000000000000c3";

const dai: TokenEntry = { address: ROME_ADDR, mint: MINT, symbol: "DAI", name: "Dai Stablecoin (Rome)", decimals: 18, originNetwork: 0, originToken: ETH_ADDR, originSymbol: "DAI", originName: "Dai Stablecoin", verified: true, evm: { "0": ETH_ADDR, "9": KAT_ADDR } };
const usdc: TokenEntry = { address: "0x00000000000000000000000000000000000000a2", mint: "UsdcMint1111111111111111111111111111111111111", symbol: "USDC", name: "USD Coin", decimals: 6, verified: true };
const junk: TokenEntry = { address: "0x00000000000000000000000000000000000000a3", mint: "JunkMint1111111111111111111111111111111111111", symbol: "ＤＡＩ", name: "Dai Junk", decimals: 6, verified: false, addedBy: "user" };
const wsol: TokenEntry = { address: "0x00000000000000000000000000000000000000a4", mint: NATIVE_SOL_MINT, symbol: "wSOL", name: "Wrapped SOL", decimals: 9, verified: true };
const eth: TokenEntry = { address: "0x00000000000000000000000000000000000000a5", mint: "EthMint11111111111111111111111111111111111111", symbol: "ETH", name: "Ether (Rome)", decimals: 18, originNetwork: 0, originToken: "0x0000000000000000000000000000000000000000", originSymbol: "ETH", originName: "Ether", evm: { "0": "0x0000000000000000000000000000000000000000", "9": null } };
const legacy: TokenEntry = { ...dai, mint: "LegacyMint111111111111111111111111111111111111", legacy: true, verified: false };

describe("names", () => {
  it("a token born on another chain is named by its origin, any other as on Solana (wrapped SOL is SOL)", () => {
    expect(namesOf(dai)).toEqual({ symbol: "DAI", name: "Dai Stablecoin" });
    expect(namesOf(usdc)).toEqual({ symbol: "USDC", name: "USD Coin" });
    expect(namesOf(wsol)).toEqual({ symbol: "SOL", name: "Wrapped SOL" });
  });
});

describe("places and route", () => {
  it("lists the chains in route order: the home chain, the other AggLayer chains, the Rome chain, Solana, with each explorer from the chain list", () => {
    const places = placesOf(dai, chains, null, ROME_SOL);
    expect(places.map((p) => p.name)).toEqual(["Ethereum Sepolia", "Katana Bokuto", "Rome Alpha", "Solana"]);
    expect(places.map((p) => p.address)).toEqual([ETH_ADDR, KAT_ADDR, ROME_ADDR, MINT]);
    expect(places[0]!.href).toBe(`https://eth.example/address/${ETH_ADDR}`);
    // An explorer that is not https is no link.
    expect(places[1]!.href).toBeNull();
    expect(places[2]!.href).toBe(`https://rome.example/address/${ROME_ADDR}`);
    expect(places[3]!.href).toBe(`https://sol.example/address/${MINT}?cluster=devnet`);
    expect(routeOf(places)).toBe("Ethereum Sepolia · Katana Bokuto · Rome Alpha · Solana");
  });
  it("a Solana-born token with no copy elsewhere crosses Rome and Solana only", () => {
    expect(routeOf(placesOf(usdc, chains, null, ROME_SOL))).toBe("Rome Alpha · Solana");
  });
  it("a chain's own coin has no address, and a chain with no copy yet is held apart and left off the route", () => {
    const places = placesOf(eth, chains, null, ROME_SOL);
    expect(places.map((p) => [p.name, p.held])).toEqual([["Ethereum Sepolia", "coin"], ["Katana Bokuto", "none"], ["Rome Alpha", "address"], ["Solana", "address"]]);
    expect(places[0]!.address).toBeNull();
    expect(routeOf(places)).toBe("Ethereum Sepolia · Rome Alpha · Solana");
  });
  it("names the Rome chain chosen, and the chain as Rome when the list has none; no link to Solana's explorer without its network", () => {
    const two: ChainView[] = [...chains, { ...chains[0]!, networkId: 8, name: "Rome Beta", explorerUrl: "https://beta.example" }];
    expect(placesOf(usdc, two, 8, ROME_SOL).map((p) => p.name)).toEqual(["Rome Beta", "Solana"]);
    const bare = placesOf(usdc, null, null, null);
    expect(bare.map((p) => p.name)).toEqual(["Rome", "Solana"]);
    expect(bare.map((p) => p.href)).toEqual([null, null]);
  });
});

describe("search", () => {
  it("finds by name or symbol, either side's, anywhere in it and in any case", () => {
    expect(tokenFinds(dai, "stable")).toBe(true);
    expect(tokenFinds(dai, "da")).toBe(true);
    expect(tokenFinds(dai, "usd")).toBe(false);
    expect(tokenFinds(dai, "")).toBe(true);
  });
  it("finds by the Solana mint, the Rome address, the origin address and the address on each network, in full or by the first 4 or more characters, never from the middle", () => {
    for (const a of [MINT, ROME_ADDR, ETH_ADDR, KAT_ADDR]) {
      expect(tokenFinds(dai, a), a).toBe(true);
      expect(tokenFinds(dai, a.toUpperCase().replace("0X", "0x"), ), a).toBe(true);
      expect(tokenFinds(dai, a.slice(0, 6)), a).toBe(true);
      expect(tokenFinds(dai, a.slice(10, 20)), a).toBe(false);
    }
    expect(tokenFinds(dai, "0x0")).toBe(false);
    // The address on an AggLayer chain that only the evm map holds.
    expect(tokenFinds({ ...usdc, evm: { "9": KAT_ADDR } }, KAT_ADDR)).toBe(true);
  });
});

describe("the list", () => {
  const pool = [junk, dai, usdc, wsol, legacy];
  it("with the verified filter on, hides the unverified ones and counts them; a legacy row is never listed", () => {
    const { shown, hidden } = listOf(pool, true, "", true);
    expect(shown.map((e) => e.t.mint)).toEqual([dai.mint, usdc.mint, wsol.mint]);
    expect(hidden).toBe(1);
  });
  it("with it off, shows every token, the verified first", () => {
    const { shown, hidden } = listOf(pool, true, "", false);
    expect(shown.map((e) => e.t.mint)).toEqual([dai.mint, usdc.mint, wsol.mint, junk.mint]);
    expect(hidden).toBe(0);
  });
  it("counts only the unverified tokens the search finds, and tags a look-alike", () => {
    expect(listOf(pool, true, "usdc", true)).toMatchObject({ hidden: 0 });
    const found = listOf(pool, true, "da", true);
    expect(found.shown.map((e) => e.symbol)).toEqual(["DAI"]);
    expect(found.hidden).toBe(1);
    const all = listOf(pool, true, "da", false).shown.find((e) => e.t === junk)!;
    expect(all.look).toEqual({ unverified: true, lookalike: "DAI" });
  });
  it("hides nothing without token details: nothing is known to be unverified", () => {
    const plain = pool.map((t) => { const x = { ...t }; delete x.verified; return x; });
    const { shown, hidden } = listOf(plain, false, "", true);
    expect(shown).toHaveLength(plain.filter((t) => t.legacy !== true).length);
    expect(hidden).toBe(0);
  });
});

describe("Bridge", () => {
  it("picks the token's home chain when the list has it, and keeps the direction", () => {
    expect(bridgeChoice(dai, chains, "toRome")).toEqual({ direction: "toRome", otherId: 0 });
    expect(bridgeChoice(dai, chains, "fromRome")).toEqual({ direction: "fromRome", otherId: 0 });
    expect(bridgeChoice(usdc, chains, "toRome")).toEqual({ direction: "toRome", otherId: null });
    expect(bridgeChoice(dai, null, "toRome")).toEqual({ direction: "toRome", otherId: null });
    // A home that is a Rome chain is not an AggLayer chain to send from.
    expect(bridgeChoice({ originNetwork: 7 }, chains, "toRome").otherId).toBeNull();
  });
  it("opens a legacy token on the exit direction, the only one it can go", () => {
    expect(bridgeChoice(legacy, chains, "toRome")).toEqual({ direction: "fromRome", otherId: 0 });
  });
});
