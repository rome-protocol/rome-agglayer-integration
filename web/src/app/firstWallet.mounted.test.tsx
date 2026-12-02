// @vitest-environment jsdom
// The first wallet sets the home side, end to end through the mounted app: nothing is decided until the wallets have reconnected, an EVM-only visitor lands on Rome <-> chain and is never asked for Solana, a Solana-first visitor is asked for an EVM wallet, and the side the visitor picks beats the first wallet's.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const view = { evm: null as string | null, solana: null as string | null, names: { evm: null, solana: null }, icons: { evm: null, solana: null }, busy: false, error: null, epoch: 0, restored: true };
vi.mock("../wallet/WalletProvider", async (orig) => ({ ...(await orig<typeof import("../wallet/WalletProvider")>()), useWallet: () => view }));
vi.mock("../wallet/solanaLane", () => ({ buildLaneCtx: async () => ({}), readOwnSol: async () => 0n }));
vi.mock("../newscreens/lazyChooser", () => ({ LazyChooser: () => null }));

const chains = [
  { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const DAI = { address: "0xb1", mint: "DaiMint22222222222222222222222222222222222", symbol: "DAI", name: "DAI (Rome)", decimals: 18, addedBy: "rome" };

let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const listing = () => vi.stubGlobal("fetch", vi.fn(async (input: string) => {
  const u = new URL(String(input), "http://x");
  const json = (b: unknown, status = 200) => ({ ok: status < 400, status, json: async () => b });
  if (u.pathname === "/v1/switches") return json({ outbound: true, inbound: true, foreignSpl: true });
  if (u.pathname === "/v1/chains") return json({ chains });
  const tokens = structuredClone([DAI]);
  if (u.pathname === "/v1/tokens") return json({ tokens });
  if (u.pathname === "/v1/balances") return json({ token: { symbol: "DAI", decimals: 18 }, balances: [] });
  if (u.pathname === "/v1/transfers") return json({ transfers: [] });
  return json({ error: "not_stubbed" }, 404);
}));
const show = async () => {
  const { BridgeApp } = await import("./BridgeApp");
  const { WalletProvider } = await import("../wallet/WalletProvider");
  await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
  await flush();
};
const set = (evm: string | null, solana: string | null, restored = true) => Object.assign(view, { evm, solana, restored });
const bar = () => host.querySelector(".sg-wallets")!;
const cta = () => host.querySelector(".sg-cta")?.textContent ?? "";
const press = async (el: Element | null) => { await act(async () => { (el as HTMLElement).click(); }); await flush(); };
beforeEach(() => { vi.resetModules(); set(null, null); localStorage.clear(); listing(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); localStorage.clear(); });

describe("the first wallet sets the home side", () => {
  it("decides nothing until the wallets have reconnected, then an EVM wallet alone moves the page to Rome and chain with no Solana ask", async () => {
    set(EVM, null, false);
    await show();
    expect(cta()).toBe("Connect a Solana wallet");
    expect(bar().querySelector(".sg-chip.add")).not.toBeNull();
    set(EVM, null, true);
    await show();
    expect(bar().querySelectorAll(".sg-chip:not(.add)")).toHaveLength(1);
    expect(bar().querySelector(".sg-add")).toBeNull();
    expect(host.textContent).not.toContain("Connect a Solana wallet");
    expect(cta()).not.toContain("Connect");
  });
  it("a Solana wallet first stays on Solana and is asked for an EVM wallet next", async () => {
    set(null, SOL);
    await show();
    expect(cta()).toBe("Connect an EVM wallet");
    expect(bar().querySelector(".sg-chip.add")?.getAttribute("aria-label")).toBe("Connect EVM wallet");
  });
  it("the first wallet is kept while a second one joins, and the side goes when none is left", async () => {
    set(EVM, null);
    await show();
    set(EVM, SOL);
    await show();
    expect(bar().querySelector(".sg-add")).toBeNull();
    expect(bar().querySelectorAll(".sg-chip:not(.add)")).toHaveLength(2);
    set(null, null);
    await show();
    set(null, SOL);
    await show();
    expect(cta()).toBe("Connect an EVM wallet");
  });
  it("the side the visitor picks wins over the first wallet's", async () => {
    set(EVM, null);
    await show();
    expect(bar().querySelector(".sg-add")).toBeNull();
    await press(host.querySelector(".sg-box.from .sg-pill"));
    const tile = [...document.querySelectorAll(".sg-tile")].find((t) => t.textContent?.startsWith("Solana"));
    expect(tile).toBeDefined();
    await press(tile ?? null);
    expect(cta()).toBe("Connect a Solana wallet");
    expect(bar().querySelector(".sg-chip.add")).not.toBeNull();
  });
});
