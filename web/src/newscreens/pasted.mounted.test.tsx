// @vitest-environment jsdom
// A token pasted on an AggLayer chain's picker, mounted in a DOM: what it is comes from the API (no wallet, no network of the wallet's own), and the holder's balance is the wallet's read when it is on that chain,
// read again when the wallet switches networks or accounts while the picker is open.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import { TESTNET_SOLANA } from "../app/networkFixtures";
import { TokenPicker, type TokenPickerProps } from "./TokenPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const rome: ChainView = { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, explorerUrl: "https://rome.example" };
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example" };
const LINK = "0x779877a7b0d9e8603169ddbd7836e478b4624789";
const EVM = "0x5667a1b2c3d4e5f60718293a4b5c6d7e8f90e597";
const tokens: TokenEntry[] = [{ address: "0xaa", mint: "Mint1111111111111111111111111111111111111111", symbol: "USDT", name: "Tether USD", decimals: 6, addedBy: "rome" }];

let host: HTMLElement;
let root: Root;
let urls: string[];
let infoStatus: number;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const text = () => document.body.textContent ?? "";
const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); expect(done()).toBe(true); };
const type = async (value: string) => {
  const el = document.body.querySelector('input[placeholder="Search or paste address"]') as HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
  await flush();
};
const held = () => document.body.querySelector(".sg-found-top .held")?.textContent ?? null;

beforeEach(() => {
  urls = [];
  infoStatus = 200;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    urls.push(String(input));
    const u = new URL(String(input), "http://x");
    const json = (b: unknown, status = 200) => ({ ok: status < 400, status, json: async () => b });
    if (u.pathname === "/v1/tokens/origin") return json({ network: 0, address: u.searchParams.get("address"), born: { network: 0, token: u.searchParams.get("address") } });
    if (u.pathname === "/v1/tokens/info") return infoStatus === 200 ? json({ network: 0, address: u.searchParams.get("address"), name: "ChainLink Token", symbol: "LINK", decimals: 18 }) : json({ error: "x" }, infoStatus);
    return json({ error: "not_stubbed" }, 404);
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const readHolder = vi.fn<(address: string, holder: string) => Promise<bigint>>(async () => 12_500_000_000_000_000_000n);
const props = (over: Partial<TokenPickerProps> = {}): TokenPickerProps => ({
  title: "Send from.", side: { kind: "other", chain: sepolia }, romeSide: "rome", onRomeSide: () => {}, chains: [rome, sepolia], onOther: () => {}, tokens, mint: null, onMint: () => {},
  solana: TESTNET_SOLANA, wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null, ethereumChainId: 11155111, walletChainId: null,
  onUseNew: () => {}, onAddToken: () => {}, onClose: () => {}, readHolder, ...over,
});
const show = async (over: Partial<TokenPickerProps> = {}) => { await act(async () => root.render(<TokenPicker {...props(over)} />)); await flush(); };
beforeEach(() => { readHolder.mockClear(); });

describe("a token pasted on an AggLayer chain's picker", () => {
  it("the paste card says Unverified, and Not the verified LINK when the symbol copies a verified token's, with details on", async () => {
    const listedLink: TokenEntry = { address: "0xbb", mint: "MintOfListedLink", symbol: "LINK", name: "Chainlink", decimals: 18, addedBy: "rome", verified: true };
    const withListed = (t: TokenEntry): TokenEntry[] => [...tokens, t];
    await show({ details: true, tokens: withListed(listedLink) });
    await type(LINK);
    await until(() => text().includes("ChainLink Token"));
    const card = document.body.querySelector(".sg-found-card")?.textContent ?? "";
    expect(card).toContain("Unverified");
    expect(card).toContain("Not the verified LINK.");
  });
  it("shows what the token is from the API with no wallet connected, and says nothing of connecting or switching", async () => {
    await show();
    await type(LINK);
    await until(() => text().includes("ChainLink Token"));
    expect(text()).toContain("LINK");
    expect(text()).toContain("New to Solana");
    // The picker's detail leaves out the decimals: they are for the details, not for choosing.
    expect(document.body.querySelector(".sg-found-facts")?.textContent).not.toContain("Decimals");
    expect(text()).not.toMatch(/Connect your EVM wallet|Switch your wallet/);
    expect(held()).toBeNull();
    expect(readHolder).not.toHaveBeenCalled();
    expect(urls.some((u) => u.startsWith(`/v1/tokens/info?network=0&address=${LINK}`))).toBe(true);
  });

  it("shows it with a wallet on another network, with no balance line and no request to switch", async () => {
    await show({ wallets: { evm: EVM, solana: null }, walletChainId: 1 });
    await type(LINK);
    await until(() => text().includes("ChainLink Token"));
    expect(text()).not.toMatch(/Connect your EVM wallet|Switch your wallet/);
    expect(held()).toBeNull();
    expect(readHolder).not.toHaveBeenCalled();
  });

  it("reads the holder's balance when the wallet is on the token's chain", async () => {
    await show({ wallets: { evm: EVM, solana: null }, walletChainId: 11155111 });
    await type(LINK);
    await until(() => held() !== null);
    expect(held()).toBe("12.5");
    expect(readHolder).toHaveBeenCalledWith(LINK, EVM);
  });

  it("follows the wallet's own switch to that chain while the picker stays open: the balance line appears, the token is not asked of the API again, and it goes when the wallet leaves", async () => {
    const wallets = { evm: EVM, solana: null };
    await show({ wallets, walletChainId: 1 });
    await type(LINK);
    await until(() => text().includes("ChainLink Token"));
    expect(held()).toBeNull();
    const asked = urls.filter((u) => u.startsWith("/v1/tokens/info")).length;
    // The wallet's network changes (the page reads it again after chainChanged): the same picker, the new network.
    await show({ wallets, walletChainId: 11155111 });
    await until(() => held() === "12.5");
    expect(urls.filter((u) => u.startsWith("/v1/tokens/info")).length).toBe(asked);
    await show({ wallets, walletChainId: 137 });
    await until(() => held() === null);
    expect(text()).toContain("ChainLink Token");
  });

  it("reads the balance again for the account the wallet switched to", async () => {
    const other = "0x00000000000000000000000000000000000000aa";
    await show({ wallets: { evm: EVM, solana: null }, walletChainId: 11155111 });
    await type(LINK);
    await until(() => held() !== null);
    readHolder.mockResolvedValueOnce(3_000_000_000_000_000_000n);
    await show({ wallets: { evm: other, solana: null }, walletChainId: 11155111 });
    await until(() => held() === "3");
    expect(readHolder).toHaveBeenLastCalledWith(LINK, other);
  });

  it("never shows a balance read for an earlier account after the wallet disconnects", async () => {
    await show({ wallets: { evm: EVM, solana: null }, walletChainId: 11155111 });
    await type(LINK);
    await until(() => held() !== null);
    await show({ wallets: { evm: null, solana: null }, walletChainId: null });
    await flush();
    expect(held()).toBeNull();
    expect(text()).toContain("ChainLink Token");
  });

  it("says it could not read a token at that address when the API finds none there, and that it could not check just now when the API cannot answer", async () => {
    infoStatus = 404;
    await show();
    await type(LINK);
    await until(() => text().includes("No token exists at that address on Ethereum Sepolia."));
    infoStatus = 503;
    await type(`0x${"1".repeat(40)}`);
    await until(() => text().includes("Solgate cannot check tokens on Ethereum Sepolia right now."));
    // Try again asks for the token again.
    infoStatus = 404;
    await act(async () => { ([...document.body.querySelectorAll("button")].find((b) => b.textContent === "Try again") as HTMLElement).click(); });
    await until(() => text().includes("No token exists at that address on Ethereum Sepolia."));
  });
});
