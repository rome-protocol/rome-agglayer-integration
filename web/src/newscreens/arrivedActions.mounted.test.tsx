// @vitest-environment jsdom
// The Arrived card's actions (AGGLAYER_ARRIVED_ACTIONS): Add to wallet from the arrival fact the API says for this transfer (no token list needed), with the chain switch first inside the click; no wallet connected opens the chooser;
// the "Another wallet" menu adds to a wallet that is not the connected one and leaves the connected wallet alone; a wallet that cannot add gets the A18d line and Copy address; Copy address, Token and Transaction; the Solana wallet's mint row; the recipient line;
// the OnRome line leaves out the address and its link. Switch off: the card is as it was.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry, TransferView } from "../app/api";
import { transfer } from "../status/fixtures";

const chain = { id: 100 };
const watch = vi.fn<(a: unknown) => Promise<boolean>>(async () => true);
const switched = vi.fn<(id: number, add: unknown) => Promise<void>>(async (id) => { chain.id = id; });
const wallets: { id: string; name: string; icon?: string; connected: boolean }[] = [];
const watchIn = vi.fn<(id: string, a: unknown, c: unknown) => Promise<boolean>>(async () => true);
vi.mock("../wallet/evm", () => ({
  readEvmChainId: vi.fn(async () => chain.id),
  subscribeEvmChain: vi.fn(() => () => {}),
  switchEvmNetwork: (id: number, add: unknown) => switched(id, add),
  watchEvmAsset: (a: unknown) => watch(a),
  listEvmWallets: vi.fn(async () => wallets),
  watchEvmAssetIn: (id: string, a: unknown, c: unknown) => watchIn(id, a, c),
}));
vi.mock("../addtoken/copyCache", () => ({ findRomeCopyShared: vi.fn(async () => null) }));
const { Flight } = await import("./Flight");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, publicRpcUrl: "https://rome-rpc.example", nativeDecimals: 18, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", nativeDecimals: 18, etaSeconds: 1080, autoClaim: null, chainId: 11155111, publicRpcUrl: "https://sepolia-rpc.example", explorerUrl: "https://eth.example", bridge: null },
  { networkId: 39, name: "X Layer", kind: "agglayer", nativeSymbol: "OKB", etaSeconds: 600, autoClaim: null, chainId: 1952, explorerUrl: "https://xl.example", bridge: null },
];
const ADDR = `0x${"ab".repeat(20)}`;
const ME = "0x00000000000000000000000000000000000000aa";
const arrival = { chainId: 11155111, address: ADDR, symbol: "NEWTK", decimals: 18 };
/** A token that left Rome for Ethereum and arrived: not in the token list. */
const toEthereum = (over: Partial<TransferView> = {}): TransferView => transfer("claimed", { id: "a1", direction: "out", source: { networkId: 7, name: "Rome Test Chain" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, recipient: ME, token: { symbol: "NEWTK", decimals: 18, originNetwork: 7, address: `0x${"01".repeat(20)}` }, arrival, ...over });
const intoRome = (over: Partial<TransferView> = {}): TransferView => transfer("claimed", { id: "a2", direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Test Chain" }, recipient: ME, token: { symbol: "NEWTK", decimals: 18, originNetwork: 0, address: `0x${"01".repeat(20)}` }, arrival: { ...arrival, chainId: 100 }, ...over });
const intoSolana = (over: Partial<TransferView> = {}): TransferView => transfer("received", { id: "a3", direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Test Chain" }, toSolanaWallet: true, recipient: ME, token: { symbol: "wSOL", decimals: 9, originNetwork: 0, address: `0x${"02".repeat(20)}` }, ...over });
const SOL_MINT = "So11111111111111111111111111111111111111112";
const listed: TokenEntry[] = [{ address: `0x${"02".repeat(20)}`, mint: SOL_MINT, symbol: "wSOL", name: "Solana", decimals: 9, addedBy: "rome", originNetwork: 0, originToken: `0x${"02".repeat(20)}` }];

let host: HTMLElement;
let root: Root;
const connect = vi.fn();
const state = (t: TransferView) => ({ id: t.id, transfer: t, problem: null });
const mount = async (t: TransferView, o: { evm?: string | null; on?: boolean; list?: TokenEntry[]; names?: string | null; onMake?: boolean; details?: boolean } = {}) => {
  await act(async () => {
    root.render(<Flight state={state(t)} chains={chains} tokens={o.list ?? []} details={o.details ?? false} wallets={{ evm: o.evm === undefined ? ME : o.evm, solana: null }} walletNames={{ evm: o.names === undefined ? "Test Wallet" : o.names, solana: null }} walletIcons={{ evm: null, solana: null }}
      arrivedActions={o.on ?? true} onConnect={connect} onClose={() => {}} {...(o.onMake ? { onMakeBridgeable: () => {} } : {})} />);
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const text = () => host.textContent ?? "";
const button = (label: RegExp) => [...host.querySelectorAll<HTMLElement>("button, a")].find((b) => label.test(b.textContent ?? ""));
const click = async (el: HTMLElement | undefined) => { await act(async () => { el!.click(); }); };

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  chain.id = 100;
  wallets.length = 0;
  for (const f of [watch, switched, watchIn, connect]) f.mockClear();
  watch.mockImplementation(async () => true);
  switched.mockImplementation(async (id) => { chain.id = id; });
  watchIn.mockImplementation(async () => true);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

describe("switch off: the Arrived card is as it was", () => {
  it("has the View on explorer button and no row, and the Add button only from the token list", async () => {
    await mount(toEthereum(), { on: false });
    expect(text()).toContain("View on explorer");
    expect(host.querySelector(".sg-arrived-acts")).toBeNull();
    expect(button(/Add .* to wallet/)).toBeUndefined();
    expect(text()).not.toContain("Another wallet");
    expect(text()).not.toContain("Copy address");
  });
  it("with no wallet connected there is no Add button either", async () => {
    await mount(toEthereum(), { on: false, evm: null });
    expect(button(/Add/)).toBeUndefined();
  });
});

describe("Add to wallet from the arrival fact", () => {
  it("Ethereum, a first-time token the list does not hold: the button is there from the fact, switches the wallet to the chain first, then lists the token with the chain's own symbol and decimals", async () => {
    await mount(toEthereum());
    const add = button(/Add NEWTK to wallet/);
    expect(add).toBeDefined();
    await click(add);
    expect(switched).toHaveBeenCalledWith(11155111, expect.objectContaining({ chainId: 11155111, rpcUrl: "https://sepolia-rpc.example" }));
    expect(watch).toHaveBeenCalledWith({ address: ADDR, symbol: "NEWTK", decimals: 18 });
    expect(switched.mock.invocationCallOrder[0]!).toBeLessThan(watch.mock.invocationCallOrder[0]!);
    expect(text()).toContain("NEWTK added to Test Wallet");
  });
  it("Rome: the wallet already on the chain is not switched", async () => {
    chain.id = 100;
    await mount(intoRome());
    await click(button(/Add NEWTK to wallet/));
    expect(switched).not.toHaveBeenCalled();
    expect(watch).toHaveBeenCalledWith(expect.objectContaining({ address: ADDR, decimals: 18 }));
  });
  it("an AggLayer chain (X Layer) names its own chain in the explorer link of the token", async () => {
    await mount(toEthereum({ destination: { networkId: 39, name: "X Layer" }, arrival: { ...arrival, chainId: 1952 } }));
    expect(host.querySelector<HTMLAnchorElement>('a[aria-label="Open NEWTK in the explorer"]')?.href).toBe(`https://xl.example/address/${ADDR}`);
  });
  it("a refused switch is silent and adds nothing; any other failure to add says A18d with Copy address", async () => {
    chain.id = 1;
    switched.mockImplementationOnce(async () => { throw Object.assign(new Error("User rejected the request."), { code: 4001 }); });
    await mount(toEthereum());
    await click(button(/Add NEWTK to wallet/));
    expect(watch).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    chain.id = 11155111;
    watch.mockImplementationOnce(async () => { throw new Error("wallet_watchAsset is not supported"); });
    await click(button(/Add NEWTK to wallet/));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("cannot add tokens here. Add NEWTK manually using this address.");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Copy address");
  });
  it("a cancelled request says nothing and does not mark the token added", async () => {
    chain.id = 11155111;
    watch.mockImplementationOnce(async () => false);
    await mount(toEthereum());
    await click(button(/Add NEWTK to wallet/));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(text()).not.toContain("added to");
  });
  it("with no wallet connected the button is still there: a click opens the wallet chooser and asks nothing of any wallet; once connected the next click adds", async () => {
    await mount(toEthereum(), { evm: null });
    await click(button(/Add NEWTK to wallet/));
    expect(connect).toHaveBeenCalledTimes(1);
    expect(switched).not.toHaveBeenCalled();
    expect(watch).not.toHaveBeenCalled();
    await mount(toEthereum(), { evm: ME });
    chain.id = 11155111;
    await click(button(/Add NEWTK to wallet/));
    expect(watch).toHaveBeenCalledTimes(1);
  });
  it("the chain's own coin has an arrival of null: no Add, no address, only the transaction", async () => {
    await mount(toEthereum({ arrival: null }));
    expect(button(/Add/)).toBeUndefined();
    expect(text()).not.toContain("Copy address");
    expect(button(/Transaction/)).toBeDefined();
  });
  it("falls back to the token list's address when the record carries no arrival (the page's own claim, the record a step behind)", async () => {
    const bare = toEthereum();
    delete bare.arrival;
    const entry: TokenEntry = { address: `0x${"01".repeat(20)}`, mint: SOL_MINT, symbol: "NEWTK", name: "New", decimals: 18, addedBy: "rome", originNetwork: 7, originToken: `0x${"01".repeat(20)}`, evm: { "0": ADDR } };
    await mount(bare, { list: [entry] });
    expect(button(/Add NEWTK to wallet/)).toBeDefined();
  });
});

describe("the quiet row", () => {
  it("Copy address, Token and Transaction for an EVM destination", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } });
    await mount(toEthereum());
    await click(button(/^Copy address/));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(ADDR);
    expect(button(/Copied/)).toBeDefined();
    expect(host.querySelector<HTMLAnchorElement>('a[aria-label="Open NEWTK in the explorer"]')?.href).toBe(`https://eth.example/address/${ADDR}`);
    expect(host.querySelector<HTMLAnchorElement>('a[aria-label="Open the transaction in the explorer"]')?.href).toContain("https://explorer.example/tx/");
    expect(text()).not.toContain("View on explorer");
  });
  it("leaves out Copy address and Token while the 'is on Rome' line is drawn (it has both), and keeps the Add button and the transaction", async () => {
    const { findRomeCopyShared } = await import("../addtoken/copyCache");
    vi.mocked(findRomeCopyShared).mockResolvedValue({ address: ADDR, symbol: "NEWTK" } as never);
    await mount(intoRome(), { onMake: true });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(host.querySelector(".sg-onrome")).not.toBeNull();
    expect(text()).not.toContain("Copy address");
    expect(host.querySelector('a[aria-label="Open NEWTK in the explorer"]')).toBeNull();
    expect(button(/Add NEWTK to wallet/)).toBeDefined();
    expect(button(/Transaction/)).toBeDefined();
    vi.mocked(findRomeCopyShared).mockResolvedValue(null);
  });
  it("offers no Add while the card says the token is not the verified one it looks like (no Another wallet either); the transaction stays", async () => {
    wallets.push({ id: "me", name: "Test Wallet", connected: true }, { id: "r1", name: "Second Wallet", connected: false });
    const verified: TokenEntry = { address: `0x${"dd".repeat(20)}`, mint: "Mint4444444444444444444444444444444444444444", symbol: "USDC", name: "USD Coin", decimals: 6, addedBy: "rome", verified: true };
    await mount(toEthereum({ token: { symbol: "\uFF35\uFF33\uFF24\uFF23", decimals: 6, originNetwork: 7, address: `0x${"01".repeat(20)}` } }), { list: [verified], details: true });
    expect(text()).toContain("Not the verified USDC.");
    expect(button(/Add .* to wallet/)).toBeUndefined();
    expect(button(/Another wallet/)).toBeUndefined();
    expect(button(/Transaction/)).toBeDefined();
  });
  it("a connected account that is not the recipient: one quiet line, and the button stays", async () => {
    await mount(toEthereum({ recipient: `0x${"cc".repeat(20)}` }));
    expect(text()).toContain("Sent to 0xcc");
    expect(text()).toContain("not the account connected.");
    expect(button(/Add NEWTK to wallet/)).toBeDefined();
    await mount(toEthereum());
    expect(text()).not.toContain("not the account connected");
  });
});

describe("Another wallet", () => {
  beforeEach(() => { wallets.push({ id: "me", name: "Test Wallet", connected: true }, { id: "r1", name: "Second Wallet", connected: false }, { id: "r2", name: "Third Wallet", connected: false }); });

  it("lists the announced wallets except the connected one, and adds to the one picked without touching the connected wallet; the page marks it added", async () => {
    await mount(toEthereum());
    const open = button(/Another wallet/);
    expect(open).toBeDefined();
    await click(open);
    const names = [...host.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent);
    expect(names).toEqual(["Second Wallet", "Third Wallet"]);
    expect(host.querySelector(".sg-menu-head")?.textContent).toBe("Add NEWTK to");
    await click(button(/Second Wallet/));
    expect(watchIn).toHaveBeenCalledWith("r1", { address: ADDR, symbol: "NEWTK", decimals: 18 }, { chainId: 11155111, add: expect.objectContaining({ chainId: 11155111 }) });
    expect(watch).not.toHaveBeenCalled();
    expect(switched).not.toHaveBeenCalled();
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(text()).toContain("NEWTK added to Second Wallet");
    await click(button(/Another wallet/));
    expect(host.querySelector('[role="menuitem"] svg')).not.toBeNull();
    expect(connect).not.toHaveBeenCalled();
  });
  it("Escape closes the menu with the focus on the trigger, and the card behind does not see it", async () => {
    const behind = vi.fn();
    document.addEventListener("keydown", behind);
    await mount(toEthereum());
    const trigger = button(/Another wallet/)!;
    await click(trigger);
    expect(host.querySelector('[role="menu"]')).not.toBeNull();
    trigger.focus();
    await act(async () => { trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    document.removeEventListener("keydown", behind);
    expect(host.querySelector('[role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(behind).not.toHaveBeenCalled();
  });
  it("a wallet that refuses without being connected gets the A18d line and Copy address, never a connect", async () => {
    watchIn.mockImplementationOnce(async () => { throw new Error("Unauthorized: not connected"); });
    await mount(toEthereum());
    await click(button(/Another wallet/));
    await click(button(/Third Wallet/));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Third Wallet cannot add tokens here. Add NEWTK manually using this address.");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Copy address");
    expect(text()).not.toContain("added to");
    expect(connect).not.toHaveBeenCalled();
  });
  it("a cancelled request says nothing", async () => {
    watchIn.mockImplementationOnce(async () => false);
    await mount(toEthereum());
    await click(button(/Another wallet/));
    await click(button(/Second Wallet/));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(text()).not.toContain("added to");
  });
  it("is not drawn when the connected wallet is the only one (a wallet's own browser), or with no wallet connected", async () => {
    wallets.length = 0;
    wallets.push({ id: "me", name: "Test Wallet", connected: true });
    await mount(toEthereum());
    expect(button(/Another wallet/)).toBeUndefined();
    wallets.push({ id: "r1", name: "Second Wallet", connected: false });
    await mount(toEthereum(), { evm: null });
    expect(button(/Another wallet/)).toBeUndefined();
  });
  it("Escape closes the menu", async () => {
    await mount(toEthereum());
    await click(button(/Another wallet/));
    await act(async () => { host.querySelector('[role="menu"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(host.querySelector('[role="menu"]')).toBeNull();
  });
});

describe("a Solana wallet", () => {
  it("has the mint to copy, its page on the Solana explorer for the cluster, and the transaction: no Add, no Another wallet", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } });
    await mount(intoSolana(), { list: listed });
    expect(button(/Add/)).toBeUndefined();
    expect(button(/Another wallet/)).toBeUndefined();
    await click(button(/Copy mint address/));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(SOL_MINT);
    expect(host.querySelector<HTMLAnchorElement>('a[aria-label="Open wSOL in the explorer"]')?.href).toBe(`https://sol.example/address/${SOL_MINT}?cluster=devnet`);
    expect(button(/Transaction/)).toBeDefined();
    expect(text()).not.toContain("Sent to");
  });
  it("a token the list does not hold has the transaction only", async () => {
    await mount(intoSolana(), { list: [] });
    expect(text()).not.toContain("Copy mint address");
    expect(button(/Transaction/)).toBeDefined();
  });
});

describe("the words", () => {
  it("never says Receive on the card", async () => {
    wallets.push({ id: "me", name: "Test Wallet", connected: true }, { id: "r1", name: "Second Wallet", connected: false });
    await mount(toEthereum());
    await click(button(/Another wallet/));
    expect(text()).not.toMatch(/Receive/);
  });
});
