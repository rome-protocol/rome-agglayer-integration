// @vitest-environment jsdom
// Each chain shows its own name: a token born on another chain is its origin's own strings ("DAI", "ETH") on an EVM chain's side and the held wrapper's ("roDAI", "roETH") on Rome and on Solana.
// A token with one set of strings (roSOL, a Solana-born token) wears it on every side.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { NATIVE_SOL_MINT } from "../app/balances";
import { dustLine, depositArrival } from "../bridge/precision";
import { BridgeCard } from "./BridgeCard";
import { nameOn, symbolOn } from "./model";
import { tokenMatches } from "./tokenSearch";
import { subParts } from "./details";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const rome: ChainView = { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } } as ChainView;
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } } as ChainView;
const dai: TokenEntry = { address: "0xaa", mint: "Mint1111111111111111111111111111111111111111", symbol: "roDAI", name: "Dai Stablecoin (Rome)", originSymbol: "DAI", originName: "Dai Stablecoin", decimals: 18, splDecimals: 9, addedBy: "rome", adapter: "0xab", originNetwork: 0, originToken: "0xdd" };
const eth: TokenEntry = { ...dai, address: "0xee", mint: "Mint2222222222222222222222222222222222222222", symbol: "roETH", name: "Ether (Rome)", originSymbol: "ETH", originName: "Ether", originToken: "0x0000000000000000000000000000000000000000" };
const rosol: TokenEntry = { address: "0xcc", mint: NATIVE_SOL_MINT, symbol: "roSOL", name: "Wrapped SOL (Rome)", decimals: 9, addedBy: "rome" };
const solBorn: TokenEntry = { address: "0xbb", mint: "Mint3333333333333333333333333333333333333333", symbol: "BONK", name: "Bonk", decimals: 5, addedBy: "rome" };
const side = { other: { kind: "other", chain: sepolia }, rome: { kind: "rome", chain: rome }, solana: { kind: "solana" } } as const;
const noop = () => {};

describe("symbolOn and nameOn: each chain its own strings", () => {
  it("an EVM chain's side says the origin's own strings; Rome and Solana say the wrapper's", () => {
    expect([symbolOn(dai, side.other), nameOn(dai, side.other)]).toEqual(["DAI", "Dai Stablecoin"]);
    expect([symbolOn(dai, side.rome), nameOn(dai, side.rome)]).toEqual(["roDAI", "Dai Stablecoin (Rome)"]);
    expect([symbolOn(dai, side.solana), nameOn(dai, side.solana)]).toEqual(["roDAI", "Dai Stablecoin (Rome)"]);
  });
  it("ETH alike: ETH on the chains, roETH on Rome and Solana", () => {
    expect([symbolOn(eth, side.other), symbolOn(eth, side.rome), symbolOn(eth, side.solana)]).toEqual(["ETH", "roETH", "roETH"]);
  });
  it("roSOL (Rome-born, its Ethereum copy is 'Wrapped SOL (Rome)' · roSOL on chain) and a Solana-born token keep one set of strings on every side; wrapped SOL is the wallet's SOL on Solana", () => {
    expect([symbolOn(rosol, side.other), symbolOn(rosol, side.rome), symbolOn(rosol, side.solana)]).toEqual(["roSOL", "roSOL", "SOL"]);
    expect([symbolOn(solBorn, side.other), symbolOn(solBorn, side.rome), symbolOn(solBorn, side.solana)]).toEqual(["BONK", "BONK", "BONK"]);
    expect(nameOn(solBorn, side.other)).toBe("Bonk");
  });
  it("a token list entry read before the origin's strings were carried falls back to the one set it has", () => {
    const old: TokenEntry = { ...dai };
    delete old.originSymbol;
    delete old.originName;
    expect([symbolOn(old, side.other), nameOn(old, side.other)]).toEqual(["roDAI", "Dai Stablecoin (Rome)"]);
  });
});

describe("search and the picker's grey line", () => {
  it("either side's strings find it: DAI and roDAI both do", () => {
    for (const q of ["dai", "roDAI", "Dai Stable"]) expect(tokenMatches(dai, q)).toBe(true);
  });
  it("the grey line names the token as the side the picker draws", () => {
    expect(subParts(dai, "0xaa…", "from Ethereum Sepolia", true, nameOn(dai, side.other))).toEqual(["Dai Stablecoin", "from Ethereum Sepolia"]);
    expect(subParts(dai, "0xaa…", "from Ethereum Sepolia", true, nameOn(dai, side.rome))).toEqual(["Dai Stablecoin (Rome)", "from Ethereum Sepolia"]);
  });
});

describe("the dust line", () => {
  it("the dust line says what arrives as Rome calls it and what stays with the bridge as its origin's chain calls it", () => {
    expect(dustLine("DAI", "1.5", "0.000000000999999999", "Solana", "roDAI")).toBe("You get 1.5 roDAI on Solana. 0.000000000999999999 DAI is below one Solana unit and stays with the bridge.");
    const row = { direction: "in", toSolanaWallet: true, destination: { name: "Rome" }, token: { symbol: "DAI", decimals: 18 }, arrives: { amount: "1500000000000000000", remainder: "999999999" }, receives: { symbol: "roDAI" } };
    expect(depositArrival(row)).toEqual({ kind: "dust", line: "You get 1.5 roDAI on Solana. 0.000000000999999999 DAI is below one Solana unit and stays with the bridge." });
  });
});

describe("the bridge card", () => {
  let host: HTMLElement;
  let root: Root;
  beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
  const list = <T,>(...items: T[]): T[] => items;
  const props = (entry: TokenEntry, direction: "toRome" | "fromRome", over: Partial<ScreenProps> = {}): ScreenProps => ({
    tab: "bridge", chains: [rome, sepolia], tokens: list(entry), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: EVM, solana: SOL }, custom: null, evmChainId: 11155111,
    ethereumChainId: 11155111, romeChainId: 107, direction, romeSide: "solana", otherId: 0, mint: entry.mint, amount: "", balance: 2_500_000_000_000_000_000n, quote: { kind: "idle" }, error: null, busy: false,
    onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop, ...over,
  });
  const pills = () => [...host.querySelectorAll<HTMLElement>(".sg-pill")].map((b) => b.getAttribute("aria-label"));
  it.each([["DAI", dai, "roDAI"], ["ETH", eth, "roETH"]] as const)("into Rome the Ethereum side says %s and the Solana side says the ro name", async (origin, entry, held) => {
    await act(async () => root.render(<BridgeCard {...props(entry, "toRome")} />));
    expect(pills()).toEqual([`${origin} on Ethereum Sepolia. Change`, `${held} on Solana. Change`]);
  });
  it.each([["DAI", dai, "roDAI"], ["ETH", eth, "roETH"]] as const)("out of Rome the Solana side says the ro name and the Ethereum side says %s", async (origin, entry, held) => {
    await act(async () => root.render(<BridgeCard {...props(entry, "fromRome")} />));
    expect(pills()).toEqual([`${held} on Solana. Change`, `${origin} on Ethereum Sepolia. Change`]);
  });
  it("the over-balance refusal names the sending side: Not enough DAI into Rome, Not enough roDAI out of it", async () => {
    const typed = { amount: "5", balance: 1_000_000_000_000_000_000n };
    await act(async () => root.render(<BridgeCard {...props(dai, "toRome", typed)} />));
    expect(host.textContent).toContain("Not enough DAI");
    expect(host.textContent).not.toContain("Not enough roDAI");
    await act(async () => root.render(<BridgeCard {...props(dai, "fromRome", typed)} />));
    expect(host.textContent).toContain("Not enough roDAI");
  });
  it("roSOL and a Solana-born token keep one name on both sides", async () => {
    await act(async () => root.render(<BridgeCard {...props(solBorn, "toRome")} />));
    expect(pills()).toEqual(["BONK on Ethereum Sepolia. Change", "BONK on Solana. Change"]);
  });
});
