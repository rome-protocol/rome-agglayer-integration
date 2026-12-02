// @vitest-environment jsdom
// AGGLAYER_AUTOCLAIM_DEPOSITS in the whole page, through the real wiring (BridgeApp, useClaims, Flight): the switch alone never drops a claim countdown. Only a transfer the API marks `autoClaim` loses it;
// a DAI deposit or ETH below the floor keeps its countdown with the switch on (before the per-transfer mark, the page read the switch and dropped every Ethereum deposit's countdown).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { transfer } from "../status/fixtures";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const view = { evm: EVM as string | null, solana: null as string | null, names: { evm: null, solana: null }, icons: { evm: null, solana: null }, busy: false, error: null, epoch: 0, restored: true };
vi.mock("../wallet/WalletProvider", async (orig) => ({ ...(await orig<typeof import("../wallet/WalletProvider")>()), useWallet: () => view }));
vi.mock("../wallet/solanaLane", () => ({ buildLaneCtx: async () => ({}), readOwnSol: async () => 0n }));
vi.mock("../wallet/evm", async (orig) => ({ ...(await orig<typeof import("../wallet/evm")>()), readEvmChainId: async () => 11155111 }));
vi.mock("../newscreens/lazyChooser", () => ({ LazyChooser: () => null }));

const chains = [
  { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, etaInSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const deposit = (over: Record<string, unknown>) => transfer("certified", {
  id: "d1", direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Alpha" }, recipient: EVM, toSolanaWallet: false,
  token: { symbol: "ETH", decimals: 18, originNetwork: 0, address: "0x0000000000000000000000000000000000000000" }, amount: "10000000000000000", createdAt: new Date(Date.now() - 60_000).toISOString(), ...over,
} as never);
const DAI = { token: { symbol: "DAI", decimals: 18, originNetwork: 0, address: "0x6b175474e89094c44da98b954eedeac495271d0f" }, amount: "1000000000000000000000" };

let row: ReturnType<typeof deposit>;
let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const u = new URL(String(input), "http://x");
    const json = (b: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => b });
    if (u.pathname === "/v1/switches") return json({ outbound: true, inbound: true, receive: true, autoClaimDeposits: true });
    if (u.pathname === "/v1/chains") return json({ chains });
    if (u.pathname === "/v1/tokens") return json({ tokens: [] });
    if (u.pathname === "/v1/transfers") return json({ transfers: [row], next: null });
    if (u.pathname === `/v1/transfers/${row.id}`) return json({ transfer: row });
    return json({ error: "not_stubbed" }, 404);
  }));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

const follow = async () => {
  window.history.replaceState(null, "", `/?transfer=${row.id}`);
  const { BridgeApp } = await import("./BridgeApp");
  const { WalletProvider } = await import("../wallet/WalletProvider");
  await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
  await flush();
};
const countdown = () => /Claim opens|Claim on Rome/.test(host.textContent ?? "");

describe("the Arriving view's claim countdown, the switch being on", () => {
  it("stays for a DAI deposit to the person's own wallet: the API does not mark it", async () => {
    row = deposit(DAI);
    await follow();
    expect(host.textContent).toContain("DAI");
    expect(countdown()).toBe(true);
  });
  it("stays for ETH below the floor: the API does not mark it", async () => {
    row = deposit({ amount: "1000" });
    await follow();
    expect(countdown()).toBe(true);
  });
  it("is gone for ETH over the floor, which the API marks autoClaim", async () => {
    row = deposit({ autoClaim: true });
    await follow();
    expect(host.querySelector("h2")).not.toBeNull();
    expect(countdown()).toBe(false);
  });
});
