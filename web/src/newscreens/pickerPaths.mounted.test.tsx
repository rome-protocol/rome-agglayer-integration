// @vitest-environment jsdom
// The picker: a side whose wallet is not connected opens the wallet chooser on that kind (the connect fix), and a token the list does not hold offers no closed path.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import { TESTNET_SOLANA } from "../app/networkFixtures";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import { TokenPicker, type TokenPickerProps } from "./TokenPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const rome: ChainView = { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, explorerUrl: "https://rome.example" };
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example" };
const LINK = "0x779877a7b0d9e8603169ddbd7836e478b4624789";
const UNKNOWN_MINT = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const EVM = "0x5667a1b2c3d4e5f60718293a4b5c6d7e8f90e597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const listed: TokenEntry[] = [{ address: "0xaa", mint: "Mint1111111111111111111111111111111111111111", symbol: "USDT", name: "Tether USD", decimals: 6, addedBy: "rome" }];

let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const text = () => document.body.textContent ?? "";
const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); expect(done()).toBe(true); };
const type = async (value: string) => {
  const el = document.body.querySelector('input[placeholder="Search or paste address"]') as HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
  await flush();
};
const tile = (label: string): HTMLButtonElement => [...document.body.querySelectorAll<HTMLButtonElement>("button.sg-tile")].find((b) => b.textContent?.includes(label))!;
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }); };

let asked: unknown[];
const onAsk = (e: Event) => { asked.push((e as CustomEvent).detail); };
beforeEach(() => {
  asked = [];
  window.addEventListener(CONNECT_EVENT, onAsk);
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const u = new URL(String(input), "http://x");
    const json = (b: unknown, status = 200) => ({ ok: status < 400, status, json: async () => b });
    if (u.pathname === "/v1/tokens/origin") return json({ network: 0, address: u.searchParams.get("address"), born: Object.fromEntries([["network", 0], ["token", u.searchParams.get("address")]]) });
    if (u.pathname === "/v1/tokens/info") return json({ network: 0, address: u.searchParams.get("address"), name: "ChainLink Token", symbol: "LINK", decimals: 18 });
    return json({ error: "not_stubbed" }, 404);
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { window.removeEventListener(CONNECT_EVENT, onAsk); await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const props = (over: Partial<TokenPickerProps> = {}): TokenPickerProps => ({
  title: "Send from.", side: { kind: "solana" }, romeSide: "solana", onRomeSide: () => {}, chains: [rome, sepolia], onOther: () => {}, ...(Object.fromEntries([["tokens", listed]]) as Pick<TokenPickerProps, "tokens">), mint: null, onMint: () => {},
  solana: TESTNET_SOLANA, wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null, ethereumChainId: 11155111, walletChainId: null,
  onUseNew: () => {}, onAddToken: () => {}, onClose: () => {}, readHolder: async () => 0n, ...over,
});
const show = async (over: Partial<TokenPickerProps> = {}) => { await act(async () => root.render(<TokenPicker {...props(over)} />)); await flush(); };

describe("picking a side whose wallet is not connected opens the wallet chooser on that kind", () => {
  it("asks for a Solana wallet when Solana is picked with none connected, naming the kind itself", async () => {
    await show();
    await click(tile("Solana"));
    expect(asked).toEqual([{ kinds: ["solana"] }]);
  });
  it("asks for an EVM wallet when a Rome chain is picked with none connected", async () => {
    await show();
    await click(tile("Rome Alpha"));
    expect(asked).toEqual([{ kinds: ["evm"] }]);
  });
  it("asks for an EVM wallet when another chain is picked with none connected", async () => {
    await show({ side: { kind: "other", chain: sepolia } });
    await click(tile("Ethereum Sepolia"));
    expect(asked).toEqual([{ kinds: ["evm"] }]);
  });
  it("asks for nothing when that wallet is already connected", async () => {
    await show({ wallets: { evm: EVM, solana: SOL } });
    await click(tile("Solana"));
    await click(tile("Rome Alpha"));
    expect(asked).toEqual([]);
    await show({ side: { kind: "other", chain: sepolia }, wallets: { evm: EVM, solana: null } });
    await click(tile("Ethereum Sepolia"));
    expect(asked).toEqual([]);
  });
  it("asks only for the kind it needs: a Solana wallet connected, the Rome tile still asks for an EVM one", async () => {
    await show({ wallets: { evm: null, solana: SOL } });
    await click(tile("Solana"));
    expect(asked).toEqual([]);
    await click(tile("Rome Alpha"));
    expect(asked).toEqual([{ kinds: ["evm"] }]);
  });
});

describe("a token the list does not hold, while the list is closed", () => {
  const evmSide = { side: { kind: "other" as const, chain: sepolia }, wallets: { evm: EVM, solana: null } };
  it("is open as it was: the pasted token has Use, 'New to Solana' and the Bridge-to-Rome-first line", async () => {
    await show(evmSide);
    await type(LINK);
    await until(() => text().includes("ChainLink Token"));
    expect(text()).toContain("Use LINK");
    expect(text()).toContain("New to Solana");
    expect(text()).toContain("Shows in Solana wallets as");
  });
  it("is closed: the card says it is not on Solgate, with no Use, no Solana name and no bridge-first line", async () => {
    await show({ ...evmSide, listingClosed: true });
    await type(LINK);
    await until(() => text().includes("ChainLink Token"));
    expect(text()).toContain("LINK is not on Solgate.");
    expect(text()).not.toContain("Use LINK");
    expect(text()).not.toContain("New to Solana");
    expect(text()).not.toContain("Shows in Solana wallets as");
    expect(text()).not.toMatch(/Bridge it to .* first/);
    expect(document.body.querySelector(".sg-found button.sg-cta")).toBeNull();
  });
  it("is closed: an unknown Solana mint says it is not on Solgate and has no Add it link; open, it has the link", async () => {
    await show({ side: { kind: "solana" }, listingClosed: true });
    await type(UNKNOWN_MINT);
    expect(text()).toContain("That token is not on Solgate.");
    expect(text()).not.toContain("Add it");
    await show({ side: { kind: "solana" } });
    await type(UNKNOWN_MINT);
    expect(text()).toContain("Add it");
  });
});
