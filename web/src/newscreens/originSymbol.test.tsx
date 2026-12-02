// @vitest-environment jsdom
// only the "ro" SYMBOL prefix is dropped; the name stays "<origin name> (Rome)". A token the current factory set up wears the origin's own symbol on every side
// ("Dai Stablecoin (Rome)" · DAI on Rome and Solana, "Dai Stablecoin" · DAI on Ethereum), so the letter mark follows the symbol (D, not R) with no special case. The earlier factory's forms (roDAI) stay as the chain says.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { TESTNET_SOLANA } from "../app/networkFixtures";
import { NATIVE_SOL_MINT } from "../app/balances";
import { romeName, romeSymbol } from "../app/walletNames";
import { AboutPanelView } from "./About";
import { BridgeCard } from "./BridgeCard";
import { nameOn, roLine, symbolOn } from "./model";
import { tokenMatches } from "./tokenSearch";
import { TokenPicker, type TokenPickerProps } from "./TokenPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const noop = () => {};
const asList = <T,>(items: T[]): T[] => items;
const rome: ChainView = { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: TESTNET_SOLANA } as ChainView;
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } } as ChainView;
const side = { other: { kind: "other", chain: sepolia }, rome: { kind: "rome", chain: rome }, solana: { kind: "solana" } } as const;

// The current factory's forms: the wrapper's name keeps " (Rome)", its symbol is the origin's.
const base = { decimals: 18, splDecimals: 9, addedBy: "rome", adapter: "0xab", originNetwork: 0, originToken: "0xdd" } as const;
const dai: TokenEntry = { ...base, address: "0xaa", mint: "Mint1111111111111111111111111111111111111111", symbol: "DAI", name: "Dai Stablecoin (Rome)", originSymbol: "DAI", originName: "Dai Stablecoin" };
const eth: TokenEntry = { ...base, address: "0xee", mint: "Mint2222222222222222222222222222222222222222", symbol: "ETH", name: "Ether (Rome)", originSymbol: "ETH", originName: "Ether", originToken: "0x0000000000000000000000000000000000000000" };
const wsol: TokenEntry = { address: "0xcc", mint: NATIVE_SOL_MINT, symbol: "SOL", name: "Wrapped SOL (Rome)", decimals: 9, addedBy: "rome" };
// A token whose own symbol starts with "ro" is not an earlier form: its symbol is its origin's.
const roUsd: TokenEntry = { ...dai, address: "0xff", mint: "Mint4444444444444444444444444444444444444444", symbol: "roUSD", name: "Rouble USD (Rome)", originSymbol: "roUSD", originName: "Rouble USD" };
// An earlier factory's (v2/v3) forms, as before.
const oldDai: TokenEntry = { ...dai, address: "0xa1", mint: "Mint5555555555555555555555555555555555555555", symbol: "roDAI" };
const oldSol: TokenEntry = { ...wsol, symbol: "roSOL" };

describe("the new forms: the origin's own symbol on every side, the name with (Rome) on Rome and Solana", () => {
  it("symbolOn and nameOn", () => {
    for (const t of [dai, eth]) expect([symbolOn(t, side.other), symbolOn(t, side.rome), symbolOn(t, side.solana)]).toEqual([t.originSymbol, t.originSymbol, t.originSymbol]);
    expect([nameOn(dai, side.other), nameOn(dai, side.rome), nameOn(dai, side.solana)]).toEqual(["Dai Stablecoin", "Dai Stablecoin (Rome)", "Dai Stablecoin (Rome)"]);
    expect([nameOn(eth, side.other), nameOn(eth, side.rome)]).toEqual(["Ether", "Ether (Rome)"]);
  });
  it("Rome's own Wrapped SOL form is SOL on Rome and on Solana, its name keeps (Rome)", () => {
    expect([symbolOn(wsol, side.other), symbolOn(wsol, side.rome), symbolOn(wsol, side.solana)]).toEqual(["SOL", "SOL", "SOL"]);
    expect(nameOn(wsol, side.rome)).toBe("Wrapped SOL (Rome)");
  });
  it("the earlier forms still read as the chain says: roDAI on Rome and Solana, DAI on Ethereum; roSOL one set, SOL in a Solana wallet", () => {
    expect([symbolOn(oldDai, side.other), symbolOn(oldDai, side.rome), symbolOn(oldDai, side.solana)]).toEqual(["DAI", "roDAI", "roDAI"]);
    expect([symbolOn(oldSol, side.other), symbolOn(oldSol, side.rome), symbolOn(oldSol, side.solana)]).toEqual(["roSOL", "roSOL", "SOL"]);
  });
  it("search finds a new form by its symbol or its name, once", () => {
    for (const q of ["dai", "Dai Stable", "(Rome)"]) expect(tokenMatches(dai, q)).toBe(true);
  });
});

describe("the one line on what ro marks is for the earlier forms only", () => {
  it("no line for a new form, a new Wrapped SOL, or an origin symbol that merely starts with ro", () => {
    for (const t of [dai, eth, wsol, roUsd]) expect(roLine(t, "Ethereum Sepolia")).toBeNull();
  });
  it("no line for a new form whose origin symbol starts with ro and is cut to 10 bytes (the symbol is the cut form of the origin's)", () => {
    const long: TokenEntry = { ...roUsd, address: "0xf1", symbol: "roUSDTOKEN", originSymbol: "roUSDTOKEN12" };
    expect(roLine(long, "Ethereum Sepolia")).toBeNull();
  });
  it("the earlier forms keep it: roDAI, roSOL", () => {
    expect(roLine(oldDai, "Ethereum Sepolia")).toBe("ro marks a token Rome's bridge made. roDAI is Rome's token for the one from Ethereum Sepolia.");
    expect(roLine(oldSol, null)).toBe("roSOL is Solana's own wSOL, on Rome.");
  });
  it("the (i) panel of a new form has no ro line; the panel of an earlier form has", () => {
    const panel = (t: TokenEntry) => renderToStaticMarkup(<AboutPanelView token={t} side={{ kind: "solana" }} chains={[rome, sepolia]} solana={TESTNET_SOLANA} facts={{ kind: "idle" }} onUse={noop} onClose={noop} />);
    expect(panel(dai)).not.toContain("ro marks");
    expect(panel(oldDai)).toContain("ro marks");
  });
});

describe("the set-up preview shows what the wallet will show: the name with (Rome), the origin's symbol", () => {
  it("romeName and romeSymbol", () => {
    expect([romeName("Dai Stablecoin"), romeSymbol("DAI")]).toEqual(["Dai Stablecoin (Rome)", "DAI"]);
    expect(romeSymbol("S".repeat(11))).toBe("S".repeat(10));
  });
});

describe("the letter mark follows the symbol: D for DAI on every side", () => {
  const props = (rows: TokenEntry[], s: TokenPickerProps["side"]): TokenPickerProps => ({
    title: "Send from.", side: s, romeSide: "solana", onRomeSide: noop, chains: [rome, sepolia], onOther: noop, tokens: asList(rows), mint: rows[0]!.mint, onMint: noop, solana: TESTNET_SOLANA,
    wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null, ethereumChainId: 11155111, onUseNew: noop, onAddToken: noop, onClose: noop,
  });
  const letters = (rows: TokenEntry[], s: TokenPickerProps["side"]) => [...renderToStaticMarkup(<TokenPicker {...props(rows, s)} />).matchAll(/data-letter="([^"]*)"/g)].map((m) => m[1]);
  it("the picker draws D, not R, on Rome, Solana and Ethereum", () => {
    for (const s of [side.rome, side.solana, side.other]) expect(letters([dai], s)).toContain("D");
    for (const s of [side.rome, side.solana, side.other]) expect(letters([dai], s)).not.toContain("R");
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
  it.each([["DAI", dai], ["ETH", eth]] as const)("%s reads the same on both sides, in both directions", async (symbol, entry) => {
    await act(async () => root.render(<BridgeCard {...props(entry, "toRome")} />));
    expect(pills()).toEqual([`${symbol} on Ethereum Sepolia. Change`, `${symbol} on Solana. Change`]);
    await act(async () => root.render(<BridgeCard {...props(entry, "fromRome")} />));
    expect(pills()).toEqual([`${symbol} on Solana. Change`, `${symbol} on Ethereum Sepolia. Change`]);
  });
  it("the over-balance refusal names DAI on both directions", async () => {
    const typed = { amount: "5", balance: 1_000_000_000_000_000_000n };
    await act(async () => root.render(<BridgeCard {...props(dai, "fromRome", typed)} />));
    expect(host.textContent).toContain("Not enough DAI");
    expect(host.textContent).not.toContain("Not enough roDAI");
  });
});
