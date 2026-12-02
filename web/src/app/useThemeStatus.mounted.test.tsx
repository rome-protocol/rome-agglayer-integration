// @vitest-environment jsdom
// The theme's state for this visitor, mounted over the real /v1/switches reader and a controllable wallet: on, off or pending, for everyone and for a list of wallets
// (an EVM wallet and a Solana wallet can both be connected, and either one in the list turns it on).
import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WalletView } from "../wallet/controller";
import { BridgeStateProvider } from "./BridgeState";
import { useThemeStatus } from "./useThemeStatus";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let wallet: WalletView;
vi.mock("../wallet/WalletProvider", () => ({ useWallet: () => wallet }));

const EVM = "0x" + "ab".repeat(20);
const EVM_2 = "0x" + "cd".repeat(20);
const SOL = new PublicKey(new Uint8Array(32).fill(9)).toBase58();
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const view = (over: Partial<WalletView> = {}): WalletView => ({ evm: null, solana: null, names: { evm: null, solana: null }, icons: { evm: null, solana: null }, busy: false, error: null, epoch: 0, restored: true, ...over });

let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
function Probe() { return <span data-testid="status">{useThemeStatus()}</span>; }
const status = () => host.querySelector('[data-testid="status"]')?.textContent;
async function mount(theme: unknown, answer: "ok" | "fail" | "never" = "ok") {
  vi.stubGlobal("fetch", vi.fn(() => (answer === "fail" ? Promise.reject(new Error("down")) : answer === "never" ? new Promise(() => {}) : Promise.resolve({ ok: true, status: 200, json: async () => ({ outbound: true, inbound: true, ...(theme === undefined ? {} : { theme }) }) }))));
  await act(async () => { root.render(<BridgeStateProvider><Probe /></BridgeStateProvider>); });
  await flush();
}

beforeEach(() => { wallet = view(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe("useThemeStatus", () => {
  it("is pending until the switches answer, and stays pending when the request fails (nothing is known)", async () => {
    await mount("on", "never");
    expect(status()).toBe("pending");
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount("on", "fail");
    expect(status()).toBe("pending");
  });

  it("is on and off as the switch says, with or without a wallet, and off when the answer has no theme", async () => {
    await mount("on");
    expect(status()).toBe("on");
    for (const theme of ["off", undefined]) {
      await act(async () => root.unmount());
      root = createRoot(host);
      wallet = view({ evm: EVM });
      await mount(theme);
      expect(status()).toBe("off");
    }
  });

  it("for a list: on for a listed EVM wallet, on for a listed Solana wallet beside an unlisted EVM one, off for neither", async () => {
    const theme = { wallets: [sha256(EVM), sha256(SOL)] };
    wallet = view({ evm: EVM });
    await mount(theme);
    expect(status()).toBe("on");
    await act(async () => root.unmount());
    root = createRoot(host);
    wallet = view({ evm: EVM_2, solana: SOL });
    await mount(theme);
    expect(status()).toBe("on");
    await act(async () => root.unmount());
    root = createRoot(host);
    wallet = view({ evm: EVM_2 });
    await mount(theme);
    expect(status()).toBe("off");
  });

  it("for a list: pending while the wallets are still reconnecting, off once they are known and none is listed, and on when a listed wallet connects", async () => {
    const theme = { wallets: [sha256(EVM)] };
    wallet = view({ restored: false });
    await mount(theme);
    expect(status()).toBe("pending");
    wallet = view();
    await mount(theme);
    expect(status()).toBe("off");
    wallet = view({ evm: EVM });
    await mount(theme);
    expect(status()).toBe("on");
  });
});
