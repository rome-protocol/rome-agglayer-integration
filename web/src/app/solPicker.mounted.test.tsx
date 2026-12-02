// @vitest-environment jsdom
// The picker's wrapped-SOL row shows the wallet's own SOL whichever token is selected: the app reads that SOL whenever the list holds wrapped SOL and a Solana wallet is connected.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE_SOL_MINT } from "./balances";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const view = { evm: null, solana: "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX", names: { evm: null, solana: "Phantom" }, busy: false, error: null, epoch: 0, restored: true };
const readOwnSol = vi.fn<(...a: unknown[]) => Promise<bigint>>(async () => 2_000_000_000n);
vi.mock("../wallet/WalletProvider", async (orig) => ({ ...(await orig<typeof import("../wallet/WalletProvider")>()), useWallet: () => view }));
vi.mock("../wallet/solanaLane", () => ({ buildLaneCtx: async () => ({}), readOwnSol: (...a: unknown[]) => readOwnSol(...a) }));

const chains = [
  { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const DAI = { address: "0xb1", mint: "DaiMint22222222222222222222222222222222222", symbol: "DAI", name: "DAI (Rome)", decimals: 18, addedBy: "rome" };
const WSOL = { address: "0xa1", mint: NATIVE_SOL_MINT, symbol: "wSOL", name: "Wrapped SOL", decimals: 9, addedBy: "rome" };

let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const listing = (listed: unknown[]) => vi.stubGlobal("fetch", vi.fn(async (input: string) => {
  const u = new URL(String(input), "http://x");
  const tokens = structuredClone(listed);
  const json = (b: unknown, status = 200) => ({ ok: status < 400, status, json: async () => b });
  if (u.pathname === "/v1/switches") return json({ outbound: true, inbound: true, foreignSpl: true });
  if (u.pathname === "/v1/chains") return json({ chains });
  if (u.pathname === "/v1/tokens") return json({ tokens });
  if (u.pathname === "/v1/balances") return json({ token: { symbol: "DAI", decimals: 18 }, balances: [] });
  if (u.pathname === "/v1/transfers") return json({ transfers: [] });
  return json({ error: "not_stubbed" }, 404);
}));
const mountApp = async () => {
  const { BridgeApp } = await import("./BridgeApp");
  const { WalletProvider } = await import("../wallet/WalletProvider");
  await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
  await flush();
};
beforeEach(() => { vi.resetModules(); readOwnSol.mockReset(); readOwnSol.mockImplementation(async () => 2_000_000_000n); localStorage.clear(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); localStorage.clear(); });

describe("the wallet's own SOL for the picker", () => {
  it("is read while another token than wrapped SOL is selected, because the list holds wrapped SOL", async () => {
    listing([DAI, WSOL]);
    readOwnSol.mockImplementation(async () => 0n);
    await mountApp();
    expect(host.textContent).toContain("DAI");
    for (let i = 0; i < 100 && readOwnSol.mock.calls.length === 0; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(readOwnSol).toHaveBeenCalled();
  });
  // (ZZ): the card's token changes only when the visitor changes it, so 2 SOL in the wallet does not move the card off the list's first token.
  it("leaves the card on the list's first token while the wallet holds 2 SOL", async () => {
    listing([DAI, WSOL]);
    await mountApp();
    for (let i = 0; i < 100 && readOwnSol.mock.calls.length === 0; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(host.querySelector(".sg-box.from .sg-pill b")?.textContent).toBe("DAI");
  });
  it("is not read when the list holds no wrapped SOL", async () => {
    listing([DAI]);
    await mountApp();
    expect(host.textContent).toContain("DAI");
    await act(async () => { await new Promise((r) => setTimeout(r, 500)); });
    expect(readOwnSol).not.toHaveBeenCalled();
  });
});
