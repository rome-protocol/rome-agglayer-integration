// @vitest-environment jsdom
// With the bridge fee on, Max of wrapped SOL from a Solana wallet waits until a quote has named the fee, so it never fills an amount the fee then pushes over the balance.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import { NATIVE_SOL_MINT } from "../app/balances";
import type { ScreenProps } from "../app/screenProps";
import { BridgeCard } from "./BridgeCard";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const OTHER_MINT = "Mint1111111111111111111111111111111111111111";
const rome: ChainView = { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null };
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } };
const wsol: TokenEntry = { address: "0xaa", mint: NATIVE_SOL_MINT, symbol: "wSOL", name: "Wrapped SOL", decimals: 9, addedBy: "rome" };
const noop = () => {};
const list = <T,>(...items: T[]): T[] => items;
const props = (over: Partial<ScreenProps> = {}): ScreenProps => ({
  tab: "bridge", chains: [rome, sepolia], tokens: list(wsol), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true, fee: true } }, wallets: { evm: null, solana: SOL }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 107, direction: "fromRome", romeSide: "solana", otherId: 0, mint: NATIVE_SOL_MINT, amount: "", balance: 3_000_000_000n, ownSol: 3_000_000_000n, quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop, ...over,
});

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });
const mount = async (p: ScreenProps) => { await act(async () => root.render(<BridgeCard {...p} />)); };
const buttons = () => [...host.querySelectorAll("button")].map((b) => b.textContent);

describe("Max of wrapped SOL with the bridge fee on", () => {
  it("is not offered until a quote has named the fee, then fills the balance that already has the fee taken off", async () => {
    await mount(props({ feeWait: true }));
    expect(buttons()).not.toContain("Max");
    // The fee is known (a quote named it): the page lowers the balance by it and Max is there.
    const onAmount = vi.fn();
    await mount(props({ feeWait: false, balance: 2_900_000_000n, onAmount }));
    expect(buttons()).toContain("Max");
    await act(async () => { [...host.querySelectorAll("button")].find((b) => b.textContent === "Max")!.click(); });
    expect(onAmount).toHaveBeenCalledWith("2.9");
  });
  it("leaves Max alone for a token that is not wrapped SOL, and when no fee is waited for", async () => {
    await mount(props({ feeWait: true, mint: OTHER_MINT, tokens: list({ ...wsol, mint: OTHER_MINT, symbol: "USDT" }) }));
    expect(buttons()).toContain("Max");
    await mount(props());
    expect(buttons()).toContain("Max");
  });
});
