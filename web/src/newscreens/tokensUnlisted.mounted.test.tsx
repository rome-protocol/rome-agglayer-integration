// @vitest-environment jsdom
// The Tokens tab with a pasted address that is not in the list: the check Add a token makes, in one line, and the button into Add a token only for a token it can set up.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import type { Unlisted } from "../addtoken/unlisted";

const check = vi.fn<(typed: { kind: string }, d: { lane: string; romes: unknown[] }) => Promise<Unlisted>>();
vi.mock("../addtoken/unlisted", () => ({ checkUnlisted: (typed: { kind: string }, d: { lane: string; romes: unknown[] }) => check(typed, d) }));

import { NewTokens, type TokensPageProps } from "./TokensPage";
import { TYPING_PAUSE_MS } from "./tokenSearch";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { check.mockReset(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const chains: ChainView[] = [
  { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 200010, explorerUrl: "https://rome.example", solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example" },
];
const LISTED = "0x00000000000000000000000000000000000000a2";
const UNKNOWN = "0xE9A82f536C9b12B6346560d7A5d30cD91A41e8ac";
const MINT = "So11111111111111111111111111111111111111112";
const usdc: TokenEntry = { address: LISTED, mint: "UsdcMint1111111111111111111111111111111111111", symbol: "USDC", name: "USD Coin", decimals: 6, verified: true };

const base: TokensPageProps = { rows: [usdc], chains, details: true, romeId: null, solana: chains[0]!.solana ?? null, wallet: null, loadFailed: false, romeFlow: true };
const mount = async (over: Partial<TokensPageProps> = {}) => { await act(async () => root.render(<NewTokens {...base} {...over} />)); };
const type = async (text: string) => {
  const input = host.querySelector<HTMLInputElement>(".sg-search input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, TYPING_PAUSE_MS + 60)); });
};
const button = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Check in Add a token");
const line = () => host.querySelector(".sg-rt-line")?.textContent ?? "";
const notice = () => host.querySelector(".sg-tp-notice");
const head = () => notice()?.querySelector("b")?.textContent ?? "";
const why = () => notice()?.querySelector(".sg-tp-why")?.textContent ?? "";
const known = (over: Partial<Extract<Unlisted, { kind: "known" }>>): Unlisted => ({ kind: "known", head: "Rome ETH (wETH) is not on Solgate.", line: null, href: null, canCheck: false, ...over });

describe("a pasted address that is not in the list", () => {
  it("a listed address is its row, with no check", async () => {
    await mount();
    await type(LISTED);
    expect(host.querySelectorAll("li.sg-tp-row")).toHaveLength(1);
    expect(check).not.toHaveBeenCalled();
    expect(button()).toBeUndefined();
  });
  it("words that find nothing keep the generic line, with no check", async () => {
    await mount();
    await type("zzzz");
    expect(line()).toBe("No match. Paste a mint or 0x address.");
    expect(check).not.toHaveBeenCalled();
  });
  it("says Checking… while the check runs", async () => {
    check.mockReturnValue(new Promise(() => undefined));
    await mount();
    await type(UNKNOWN);
    expect(line()).toBe("Checking…");
  });
  it("an eligible token is named, with the button that opens Add a token with the address", async () => {
    check.mockResolvedValue(known({ canCheck: true }));
    const onCheckInAdd = vi.fn();
    await mount({ onCheckInAdd });
    await type(UNKNOWN);
    expect(head()).toBe("Rome ETH (wETH) is not on Solgate.");
    await act(async () => { button()!.click(); });
    expect(onCheckInAdd).toHaveBeenCalledWith(UNKNOWN);
  });
  it("asks for the payer's kind and the Rome chains of the page", async () => {
    check.mockResolvedValue(known({ canCheck: true }));
    await mount({ lane: "solana" });
    await type(UNKNOWN);
    expect(check.mock.calls[0]![0]).toEqual({ kind: "evm", address: UNKNOWN });
    expect(check.mock.calls[0]![1]).toMatchObject({ lane: "solana" });
    expect(check.mock.calls[0]![1].romes).toHaveLength(1);
  });
  it("without a way to open Add a token there is no button", async () => {
    check.mockResolvedValue(known({ canCheck: true }));
    await mount();
    await type(UNKNOWN);
    expect(button()).toBeUndefined();
  });
  it("a token from another bridge: the reason and no button", async () => {
    check.mockResolvedValue(known({ line: "Rome Alpha holds wETH as another version. Only Rome can make it bridgeable to Solana." }));
    await mount({ onCheckInAdd: vi.fn() });
    await type(UNKNOWN);
    expect(head()).toBe("Rome ETH (wETH) is not on Solgate.");
    expect(why()).toBe("Rome Alpha holds wETH as another version. Only Rome can make it bridgeable to Solana.");
    expect(button()).toBeUndefined();
  });
  it("a Rome-native or not eligible token gets the reason and no button", async () => {
    check.mockResolvedValue(known({ line: "Not bridgeable to Solana at this time." }));
    await mount({ onCheckInAdd: vi.fn() });
    await type(UNKNOWN);
    expect(why()).toBe("Not bridgeable to Solana at this time.");
    expect(button()).toBeUndefined();
  });
  it("is a notice box: a warning glyph, the bold head, the reason on its own line, the short address with a copy control", async () => {
    check.mockResolvedValue(known({ line: "Not bridgeable to Solana at this time." }));
    await mount({ onCheckInAdd: vi.fn() });
    await type(UNKNOWN);
    const box = notice()!;
    expect(box.querySelector(".sg-tp-glyph svg")).not.toBeNull();
    expect(box.querySelector("b")?.textContent).toBe("Rome ETH (wETH) is not on Solgate.");
    expect(box.querySelector(".sg-tp-why")?.textContent).toBe("Not bridgeable to Solana at this time.");
    expect(box.querySelector(".mono")?.textContent).toBe("0xE9A8…e8ac");
    expect(box.querySelector("button.sg-copy")).not.toBeNull();
    expect(box.querySelector(".sg-rt-line")).toBeNull();
  });
  it("a token with no reason has no reason line, and the button sits in the same notice", async () => {
    check.mockResolvedValue(known({ canCheck: true }));
    await mount({ onCheckInAdd: vi.fn() });
    await type(UNKNOWN);
    expect(why()).toBe("");
    expect(notice()!.contains(button()!)).toBe(true);
  });
  it("a Solana mint that can be added has the button; a refused one has the reason and a link", async () => {
    check.mockResolvedValue(known({ head: "Wrapped SOL (SOL) is not on Solgate.", canCheck: true }));
    const onCheckInAdd = vi.fn();
    await mount({ onCheckInAdd });
    await type(MINT);
    expect(check.mock.calls[0]![0]).toEqual({ kind: "mint", mint: MINT });
    await act(async () => { button()!.click(); });
    expect(onCheckInAdd).toHaveBeenCalledWith(MINT);
    check.mockResolvedValue(known({ head: "Wrapped SOL (SOL) is not on Solgate.", line: "Moves by its issuer's own bridge.", href: "https://issuer.example" }));
    await type("");
    await type(MINT);
    expect(host.querySelector(".sg-tp-notice .sg-tp-why a")?.getAttribute("href")).toBe("https://issuer.example");
  });
  it("with no Rome flow, a pasted 0x address shows the no-match line, makes no check and has no button", async () => {
    check.mockResolvedValue(known({ canCheck: true }));
    await mount({ romeFlow: false, onCheckInAdd: vi.fn() });
    await type(UNKNOWN);
    expect(line()).toBe("No match. Paste a mint or 0x address.");
    expect(check).not.toHaveBeenCalled();
    expect(button()).toBeUndefined();
  });
  it("with no Rome flow, a pasted Solana mint is still checked", async () => {
    check.mockResolvedValue(known({ head: "Wrapped SOL (SOL) is not on Solgate.", canCheck: true }));
    await mount({ romeFlow: undefined, onCheckInAdd: vi.fn() });
    await type(MINT);
    expect(check).toHaveBeenCalledTimes(1);
    expect(button()).toBeDefined();
  });
  it("no token at the address", async () => {
    check.mockResolvedValue({ kind: "none" });
    await mount();
    await type(UNKNOWN);
    expect(line()).toBe("No token found at that address.");
  });
  it("a failed read says it could not reach Solgate, and Retry reads again", async () => {
    check.mockRejectedValueOnce(new Error("down"));
    check.mockResolvedValue(known({ canCheck: true }));
    await mount({ onCheckInAdd: vi.fn() });
    await type(UNKNOWN);
    expect(host.querySelector("[role=alert]")?.textContent).toBe("Solgate could not load this list. Try again. Retry");
    await act(async () => { [...host.querySelectorAll("button")].find((b) => b.textContent === "Retry")!.click(); });
    expect(check).toHaveBeenCalledTimes(2);
    expect(button()).toBeDefined();
  });
});
