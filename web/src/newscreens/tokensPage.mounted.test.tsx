// @vitest-environment jsdom
// The Tokens tab, mounted: the states, a row per token, one row open at a time with its addresses, copy and explorer links, the verified filter, search by any address, and Bridge.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import { NewTokens, type TokensPageProps } from "./TokensPage";
import { TYPING_PAUSE_MS } from "./tokenSearch";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const chains: ChainView[] = [
  { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 200010, explorerUrl: "https://rome.example", solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example" },
];
const ETH_ADDR = "0x00000000000000000000000000000000000000b2";
const dai: TokenEntry = { address: "0x00000000000000000000000000000000000000a1", mint: "DaiMint11111111111111111111111111111111111111", symbol: "DAI", name: "Dai Stablecoin (Rome)", decimals: 18, originNetwork: 0, originToken: ETH_ADDR, originSymbol: "DAI", originName: "Dai Stablecoin", verified: true, evm: { "0": ETH_ADDR } };
const usdc: TokenEntry = { address: "0x00000000000000000000000000000000000000a2", mint: "UsdcMint1111111111111111111111111111111111111", symbol: "USDC", name: "USD Coin", decimals: 6, verified: true };
const junk: TokenEntry = { address: "0x00000000000000000000000000000000000000a3", mint: "JunkMint1111111111111111111111111111111111111", symbol: "JNK", name: "Junk", decimals: 6, verified: false, addedBy: "user" };
const old: TokenEntry = { ...dai, mint: "OldMint111111111111111111111111111111111111111", symbol: "oDAI", name: "Old Dai", originSymbol: "oDAI", originName: "Old Dai", legacy: true, verified: false };

const base: TokensPageProps = { rows: [dai, usdc, junk], chains, details: true, romeId: null, solana: chains[0]!.solana ?? null, wallet: null, loadFailed: false };
const mount = async (over: Partial<TokensPageProps> = {}) => { await act(async () => root.render(<NewTokens {...base} {...over} />)); };
const rows = () => [...host.querySelectorAll<HTMLElement>("li.sg-tp-row")];
const rowText = (i: number) => rows()[i]!.querySelector(".sg-tp-toggle")!.textContent ?? "";
const toggle = (i: number) => rows()[i]!.querySelector<HTMLButtonElement>("button.sg-tp-toggle")!;
const type = async (text: string) => {
  const input = host.querySelector<HTMLInputElement>(".sg-search input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, TYPING_PAUSE_MS + 60)); });
};

describe("states", () => {
  it("says Loading… while the tokens are read, with the search held", async () => {
    await mount({ rows: null });
    expect(host.querySelector("[role=status]")?.textContent).toBe("Loading…");
    expect(host.querySelector<HTMLInputElement>(".sg-search input")!.disabled).toBe(true);
    expect(host.querySelector("section")?.getAttribute("aria-busy")).toBe("true");
    expect(rows()).toHaveLength(0);
  });
  it("says it could not reach Solgate, with a Retry that reads again", async () => {
    const onRetry = vi.fn();
    await mount({ rows: null, loadFailed: true, onRetry });
    expect(host.querySelector("[role=alert]")?.textContent).toBe("Solgate could not load this list. Try again. Retry");
    await act(async () => { [...host.querySelectorAll("button")].find((b) => b.textContent === "Retry")!.click(); });
    expect(onRetry).toHaveBeenCalledOnce();
  });
  it("says there are no tokens when the list is empty", async () => {
    await mount({ rows: [] });
    expect(host.textContent).toContain("No tokens yet.");
  });
  it("says nothing matches a search that finds nothing", async () => {
    await mount();
    await type("zzzz");
    expect(rows()).toHaveLength(0);
    expect(host.textContent).toContain("No match.");
  });
  it("does not say no match while the search finds unverified tokens the filter hides", async () => {
    await mount();
    await type("JNK");
    expect(rows()).toHaveLength(0);
    expect(host.textContent).not.toContain("No match.");
    expect(host.querySelector(".sg-tp-more")?.textContent).toBe("1 more unverified Show");
  });
});

describe("the rows", () => {
  it("is a list with one row per verified token, with its symbol, name and the route it crosses as chain names, and no Unverified tag", async () => {
    await mount();
    expect(host.querySelector("ul.sg-tp-list")?.getAttribute("role")).toBe("list");
    expect(rows()).toHaveLength(2);
    expect(rowText(0)).toContain("DAI");
    expect(rowText(0)).toContain("Dai Stablecoin");
    expect(rows()[0]!.querySelector(".sg-tp-route")?.textContent).toBe("Ethereum Sepolia · Rome Alpha · Solana");
    expect(rows()[1]!.querySelector(".sg-tp-route")?.textContent).toBe("Rome Alpha · Solana");
    expect(host.textContent).not.toContain("Unverified");
  });
  it("tags an unverified token Unverified once the filter is off, and never lists a legacy token", async () => {
    await mount({ rows: [dai, junk, old] });
    expect(host.textContent).toContain("1 more unverified");
    expect(host.textContent).not.toContain("oDAI");
    await act(async () => { host.querySelector<HTMLInputElement>(".sg-tp-only input")!.click(); });
    expect(rows()).toHaveLength(2);
    expect(rows().find((r) => r.textContent?.includes("JNK"))!.querySelector(".sg-tag.unv")?.textContent).toBe("Unverified");
    expect(host.textContent).not.toContain("oDAI");
    expect(host.querySelector(".sg-tp-more")).toBeNull();
  });
  it("starts with Verified only on; the count line's Show turns it off", async () => {
    await mount();
    const box = host.querySelector<HTMLInputElement>(".sg-tp-only input")!;
    expect(box.checked).toBe(true);
    expect(host.querySelector(".sg-tp-more")?.textContent).toBe("1 more unverified Show");
    await act(async () => { host.querySelector<HTMLButtonElement>(".sg-tp-more button")!.click(); });
    expect(box.checked).toBe(false);
    expect(rows()).toHaveLength(3);
  });
  it("moves focus to the Verified only box when Show takes its own button away", async () => {
    await mount();
    host.querySelector<HTMLButtonElement>(".sg-tp-more button")!.focus();
    await act(async () => { host.querySelector<HTMLButtonElement>(".sg-tp-more button")!.click(); });
    expect(host.querySelector(".sg-tp-more")).toBeNull();
    expect(document.activeElement).toBe(host.querySelector(".sg-tp-only input"));
  });
  it("has no filter and hides nothing without token details", async () => {
    await mount({ details: false, rows: [dai, usdc, junk] });
    expect(host.querySelector(".sg-tp-only")).toBeNull();
    expect(rows()).toHaveLength(3);
    expect(host.textContent).not.toContain("more unverified");
  });
  it("names every control", async () => {
    await mount({ onBridge: () => {} });
    for (const b of host.querySelectorAll("button")) expect((b.getAttribute("aria-label") ?? b.textContent ?? "").length, b.outerHTML).toBeGreaterThan(0);
  });
});

describe("a row opens", () => {
  it("one at a time, with aria-expanded on its button, showing the token's address on each chain", async () => {
    await mount();
    expect(toggle(0).getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector(".sg-tp-addrs")).toBeNull();
    await act(async () => { toggle(0).click(); });
    expect(toggle(0).getAttribute("aria-expanded")).toBe("true");
    expect(toggle(0).getAttribute("aria-controls")).toBe(host.querySelector(".sg-tp-addrs")!.id);
    expect([...host.querySelectorAll(".sg-tp-chain")].map((c) => c.textContent)).toEqual(["Ethereum Sepolia", "Rome Alpha", "Solana"]);
    await act(async () => { toggle(1).click(); });
    expect(toggle(0).getAttribute("aria-expanded")).toBe("false");
    expect(toggle(1).getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelectorAll(".sg-tp-addrs")).toHaveLength(1);
    await act(async () => { toggle(1).click(); });
    expect(host.querySelector(".sg-tp-addrs")).toBeNull();
  });
  it("gives an explorer link per chain from the chain list and a copy button that copies the address", async () => {
    const write = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    await mount();
    await act(async () => { toggle(0).click(); });
    const links = [...host.querySelectorAll<HTMLAnchorElement>(".sg-tp-addr a")];
    expect(links.map((a) => a.href)).toEqual([`https://eth.example/address/${ETH_ADDR}`, `https://rome.example/address/${dai.address}`, `https://sol.example/address/${dai.mint}?cluster=devnet`]);
    expect(links.every((a) => a.target === "_blank" && a.rel.includes("noopener"))).toBe(true);
    expect(links[0]!.getAttribute("aria-label")).toBe("Open DAI on Ethereum Sepolia in the explorer");
    const copy = host.querySelector<HTMLButtonElement>("button.sg-copy")!;
    expect(copy.getAttribute("aria-label")).toBe("Copy the DAI address on Ethereum Sepolia");
    await act(async () => { copy.click(); });
    expect(write).toHaveBeenCalledWith(ETH_ADDR);
  });
  it("says a chain with no copy yet has none, and a chain's own coin is a coin", async () => {
    const eth: TokenEntry = { ...dai, mint: "EthMint1111111111111111111111111111111111111111", symbol: "ETH", originSymbol: "ETH", originName: "Ether", originToken: "0x0000000000000000000000000000000000000000", evm: { "0": "0x0000000000000000000000000000000000000000" } };
    const two: ChainView[] = [...chains, { networkId: 9, name: "Katana Bokuto", kind: "agglayer", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null }];
    await mount({ rows: [{ ...eth, evm: { ...eth.evm, "9": null } }], chains: two });
    await act(async () => { toggle(0).click(); });
    const lines = [...host.querySelectorAll(".sg-tp-addr")].map((l) => l.textContent);
    expect(lines[0]).toContain("Native coin");
    expect(lines[1]).toContain("Not there yet");
    expect(rows()[0]!.querySelector(".sg-tp-route")?.textContent).toBe("Ethereum Sepolia · Rome Alpha · Solana");
  });
});

describe("search", () => {
  it("finds by name, and by the Solana mint, the Rome address or an address on a network, in full or by its start", async () => {
    await mount();
    await type("stable");
    expect(rows()).toHaveLength(1);
    for (const q of [dai.mint, dai.address, ETH_ADDR, ETH_ADDR.slice(0, 41), dai.mint.slice(0, 6)]) {
      await type(q);
      expect(rows().map((r) => r.querySelector("b")!.textContent), q).toEqual(["DAIVerified"]);
    }
    await type("");
    expect(rows()).toHaveLength(2);
  });
});

describe("Bridge", () => {
  it("is a button named for the token that hands the token over", async () => {
    const onBridge = vi.fn();
    await mount({ onBridge });
    const b = rows()[1]!.querySelector<HTMLButtonElement>("button.sg-tp-bridge")!;
    expect(b.textContent).toBe("Bridge →");
    expect(b.getAttribute("aria-label")).toBe("Bridge USDC");
    await act(async () => { b.click(); });
    expect(onBridge).toHaveBeenCalledWith(usdc);
  });
  it("is not there without a handler", async () => {
    await mount();
    expect(host.querySelector(".sg-tp-bridge")).toBeNull();
  });
});
