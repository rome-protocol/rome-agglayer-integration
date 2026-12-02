// The Claim row's token mark: a chain coin or a token the record names by its listed key (wSOL) shows the logo the list holds for it, never a letter, while a listed token with no logo keeps the letter and a chain coin is never Unverified.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry, TransferView } from "../app/api";
import { transfer } from "../status/fixtures";
import { entryOfTransfer, lookOfTransfer } from "./lookalike";
import { NewLists } from "./Lists";

const ZERO = "0x0000000000000000000000000000000000000000";
const WSOL = "0x39f364aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SOL_LISTED = "0x800b00000000000000000000000000000000cccc";
const rome: ChainView = { networkId: 74, name: "Rome Hadrian", kind: "rome", nativeSymbol: "SOL", etaSeconds: null, autoClaim: null, chainId: 200010, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } } as ChainView;
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } } as ChainView;
const chains = [rome, sepolia];

const eth: TokenEntry = { address: "0xb90e60a6aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", mint: "MintEth", symbol: "roETH", name: "Ether (Rome)", originSymbol: "ETH", decimals: 18, verified: true, originNetwork: 0, originToken: ZERO, logo: "/v1/logos/eth" };
const sol: TokenEntry = { address: SOL_LISTED, mint: "MintSol", symbol: "SOL", name: "Solana", decimals: 9, verified: true, logo: "/v1/logos/sol" };
const bare: TokenEntry = { address: "0xdd00000000000000000000000000000000000001", mint: "MintBare", symbol: "STK", name: "Sample token", decimals: 6, verified: true, originNetwork: 0, originToken: "0xdd" };
const list = [eth, sol, bare];

const ethClaim = (over: Partial<TransferView> = {}) => transfer("ready_to_claim", { id: "e1", direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 74, name: "Rome Hadrian" }, token: { symbol: "ETH", decimals: 18, originNetwork: 0, address: ZERO, listedKey: `0:${ZERO}` }, amount: "100000000000000000", ...over });
const wsolClaim = () => transfer("ready_to_claim", { id: "w1", direction: "in", source: { networkId: 74, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, token: { symbol: "wSOL", decimals: 9, originNetwork: 74, address: WSOL, listedKey: `74:${SOL_LISTED}` }, amount: "1000000000" });
const bareClaim = () => transfer("ready_to_claim", { id: "b1", direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 74, name: "Rome Hadrian" }, token: { symbol: "STK", decimals: 6, originNetwork: 0, address: "0xdd", listedKey: "0:0xdd" }, amount: "1000000" });
const claimPage = (t: TransferView, details = false) => renderToStaticMarkup(<NewLists tab="claim" history={{ kind: "ready", transfers: [t], partial: false }} chains={chains} tokens={list} details={details} open activeId={null} onOpen={() => {}} />);

describe("the Claim row's token mark", () => {
  it("shows the list's ETH logo for an ETH transfer (token address 0x0)", () => {
    const html = claimPage(ethClaim());
    expect(html).toMatch(/<img[^>]*src="[^"]*\/v1\/logos\/eth"/);
  });
  it("shows the list's logo for a wSOL transfer whose listed key points at the list's SOL entry", () => {
    const html = claimPage(wsolClaim());
    expect(html).toMatch(/<img[^>]*src="[^"]*\/v1\/logos\/sol"/);
    expect(entryOfTransfer(list, wsolClaim())).toBe(sol);
  });
  it("keeps the letter for a listed token whose list has no logo", () => {
    const html = claimPage(bareClaim());
    expect(html).toContain('data-letter="S"');
    expect(html).not.toContain("<img");
    expect(html).not.toContain("/v1/logos/");
  });
  it("still finds nothing but the chain-coin stub when the list does not hold the coin (no list, or a list without it)", () => {
    expect(entryOfTransfer(null, ethClaim())?.verified).toBe(true);
    expect(entryOfTransfer(null, ethClaim())?.logo).toBeUndefined();
    expect(entryOfTransfer([sol, bare], ethClaim({ token: { symbol: "ETH", decimals: 18, address: ZERO } }))?.logo).toBeUndefined();
  });
  it("never tags a chain coin Unverified, listed or not, verified entry or not", () => {
    expect(lookOfTransfer(list, true, ethClaim()).unverified).toBe(false);
    expect(lookOfTransfer([{ address: "0xee", mint: "MintEe", symbol: "roETH", name: "Ether", decimals: 18, verified: false }], true, ethClaim({ token: { symbol: "ETH", decimals: 18, address: ZERO, listedKey: "74:0xee" } })).unverified).toBe(false);
    expect(lookOfTransfer(null, true, ethClaim()).unverified).toBe(false);
    expect(plainHas(claimPage(ethClaim(), true), "Unverified")).toBe(false);
  });
});
const plainHas = (html: string, s: string) => html.includes(s);
