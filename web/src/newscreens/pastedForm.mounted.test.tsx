// @vitest-environment jsdom
// A whole flow, mounted: paste a token (LINK on Sepolia) with the wallet on another network, press Use, and switch the wallet to Sepolia (and between accounts) inside the wallet. The form's
// balance and Max follow the wallet; they were read once in the picker before, so a token used with no balance never got one.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeApp } from "../app/BridgeApp";
import { WalletProvider } from "../wallet/WalletProvider";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const chains = [
  { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const tokens = [{ address: "0xa1", mint: "So11111111111111111111111111111111111111112", symbol: "wSOL", name: "Wrapped SOL", decimals: 9, addedBy: "rome" }];
const LINK = "0x779877a7b0d9e8603169ddbd7836e478b4624789";
const ONE = "0x5667a1b2c3d4e5f60718293a4b5c6d7e8f90e597";
const TWO = "0x00000000000000000000000000000000000000aa";

let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const text = () => document.body.textContent ?? "";
const until = async (done: () => boolean) => { for (let i = 0; i < 600 && !done(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); expect(done()).toBe(true); };
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { ((el as HTMLElement).matches(".sg-trow") ? (el as HTMLElement).querySelector<HTMLElement>(".sg-pick")! : (el as HTMLElement)).click(); }); await flush(); };

/** A wallet that announces itself and changes network or account from outside, as MetaMask does. */
function wallet() {
  const handlers: Record<string, ((...a: unknown[]) => void)[]> = {};
  const w = { chainId: "0x1", accounts: [ONE] };
  const provider = {
    request: async ({ method }: { method: string }) => {
      if (method === "eth_accounts" || method === "eth_requestAccounts") return w.accounts;
      if (method === "eth_chainId") return w.chainId;
      if (method === "eth_call") {
        // balanceOf(holder): one account holds 12.5 LINK, the other 3.
        return `0x${(w.accounts[0] === TWO ? 3_000_000_000_000_000_000n : 12_500_000_000_000_000_000n).toString(16).padStart(64, "0")}`;
      }
      return null;
    },
    on: (e: string, h: (...a: unknown[]) => void) => { (handlers[e] ??= []).push(h); },
    removeListener: (e: string, h: (...a: unknown[]) => void) => { handlers[e] = (handlers[e] ?? []).filter((x) => x !== h); },
  };
  return {
    provider,
    switchChain: (id: string) => { w.chainId = id; handlers["chainChanged"]?.forEach((h) => h(id)); },
    switchAccount: (a: string) => { w.accounts = [a]; handlers["accountsChanged"]?.forEach((h) => h([a])); },
  };
}

let w: ReturnType<typeof wallet>;
beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem("agglayer.wallet", JSON.stringify({ evm: "io.test.wallet" }));
  w = wallet();
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: { info: { rdns: "io.test.wallet", name: "MetaMask" }, provider: w.provider } }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const u = new URL(String(input), "http://x");
    const json = (b: unknown, status = 200) => ({ ok: status < 400, status, json: async () => b });
    if (u.pathname === "/v1/switches") return json({ outbound: true, inbound: true, foreignSpl: true });
    if (u.pathname === "/v1/chains") return json({ chains });
    if (u.pathname === "/v1/tokens") return json({ tokens });
    if (u.pathname === "/v1/tokens/origin") return json({ network: 0, address: u.searchParams.get("address"), born: { network: 0, token: u.searchParams.get("address") } });
    if (u.pathname === "/v1/tokens/info") return json({ network: 0, address: u.searchParams.get("address"), name: "ChainLink Token", symbol: "LINK", decimals: 18 });
    if (u.pathname === "/v1/balances") return json({ token: { symbol: "wSOL", decimals: 9 }, balances: [] });
    if (u.pathname === "/v1/transfers") return json({ transfers: [] });
    return json({ error: "not_stubbed" }, 404);
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); localStorage.clear(); });

const usePasted = async () => {
  await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
  await flush();
  await until(() => [...document.body.querySelectorAll("button")].some((b) => /on Ethereum Sepolia\. Change/.test(b.getAttribute("aria-label") ?? "")));
  await click([...document.body.querySelectorAll("button")].find((b) => /on Ethereum Sepolia\. Change/.test(b.getAttribute("aria-label") ?? "")));
  const box = document.body.querySelector('input[placeholder="Search or paste address"]') as HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, LINK); box.dispatchEvent(new Event("input", { bubbles: true })); });
  await until(() => text().includes("ChainLink Token"));
  await click([...document.body.querySelectorAll("button.sg-cta")].find((b) => b.textContent === "Use LINK"));
  await until(() => document.body.querySelector('[role="dialog"]') === null);
};
const max = () => [...document.body.querySelectorAll("button")].find((b) => b.textContent === "Max");

describe("the form on a pasted token follows the wallet", () => {
  it("shows no balance and no Max while the wallet is on another network, and both once the wallet is switched to the token's chain inside the wallet", async () => {
    await usePasted();
    expect(text()).toContain("LINK");
    expect(text()).not.toContain("12.5 LINK");
    expect(max()).toBeUndefined();
    await act(async () => { w.switchChain("0xaa36a7"); });
    await until(() => text().includes("12.5 LINK"));
    expect(max()).toBeTruthy();
  });

  it("reads the balance again for the account the wallet switched to, and drops it when the wallet leaves the chain", async () => {
    await usePasted();
    await act(async () => { w.switchChain("0xaa36a7"); });
    await until(() => text().includes("12.5 LINK"));
    await act(async () => { w.switchAccount(TWO); });
    await until(() => text().includes("3 LINK"));
    expect(text()).not.toContain("12.5 LINK");
    await act(async () => { w.switchChain("0x89"); });
    await until(() => !text().includes("3 LINK"));
    expect(max()).toBeUndefined();
  });
});
