// @vitest-environment jsdom
// The connect asks follow the route: the top-bar Connect, the add-chip, the chooser and the card's button ask only for the wallet kinds the route needs and does not have.
import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import type { Lane } from "../wallet/controller";
import { NewScreens } from "./NewScreens";

vi.mock("./lazyChooser", () => ({ LazyChooser: ({ kinds }: { kinds?: Lane[] }) => <div data-testid="chooser">{(kinds ?? ["all"]).join(",")}</div> }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, publicRpcUrl: "https://rome.example/rpc", solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 },
];
const held = (...t: TokenEntry[]): TokenEntry[] => t;
const usdt: TokenEntry = { address: "0xaa", mint: "MintUsdt", symbol: "USDT", name: "USDT", decimals: 6, verified: true };

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x0" })))); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const mount = async (wallets: { evm: string | null; solana: string | null }, romeSide: "solana" | "rome") => {
  const props = {
    tab: "bridge", chains, loadFailed: false, wallets, custom: null, romeSide, direction: "fromRome", otherId: 0, amount: "", balance: null,
    bridge: { kind: "ready", switches: { outbound: true, inbound: true } },
    evmChainId: 11155111, ethereumChainId: 11155111, romeChainId: 100,
    quote: { kind: "idle" }, error: null, busy: false,
    onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
  };
  await act(async () => root.render(<NewScreens {...({ ...props, tokens: held(usdt), mint: usdt.mint } as unknown as ComponentProps<typeof NewScreens>)} />));
  await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
};
const bar = () => host.querySelector(".sg-wallets")!;
const cta = () => host.querySelector(".sg-cta")?.textContent ?? "";
const press = async (el: Element | null) => { await act(async () => { (el as HTMLElement).click(); }); await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const chooser = () => document.querySelector('[data-testid="chooser"]')?.textContent ?? null;

describe("EVM wallet first: the page is Rome to the AggLayer chain and asks for no Solana wallet", () => {
  it("shows one EVM chip, no Solana add-chip, and a button that does not ask for Solana", async () => {
    await mount({ evm: EVM, solana: null }, "rome");
    expect(bar().querySelectorAll(".sg-chip:not(.add)")).toHaveLength(1);
    expect(bar().querySelector(".sg-add")).toBeNull();
    expect(host.textContent).not.toContain("Connect a Solana wallet");
    expect(cta()).not.toContain("Connect");
  });
  it("the card's Connect with no wallet asks for the EVM wallet only", async () => {
    await mount({ evm: null, solana: null }, "rome");
    expect(cta()).toContain("Connect a wallet");
    await press(host.querySelector(".sg-cta"));
    expect(chooser()).toBe("evm");
  });
  it("the top-bar Connect asks for the EVM wallet only", async () => {
    await mount({ evm: null, solana: null }, "rome");
    await press(bar().querySelector(".sg-connect"));
    expect(chooser()).toBe("evm");
  });
  it("switching the Rome side to Solana asks for the Solana wallet, and only for it", async () => {
    await mount({ evm: EVM, solana: null }, "solana");
    expect(cta()).toBe("Connect a Solana wallet");
    expect(bar().querySelector(".sg-chip.add")).not.toBeNull();
    await press(host.querySelector(".sg-cta"));
    expect(chooser()).toBe("solana");
  });
});

describe("Solana wallet first: Solana to the AggLayer chain asks for an EVM wallet next", () => {
  it("the button and the chooser ask for the EVM wallet", async () => {
    await mount({ evm: null, solana: SOL }, "solana");
    expect(cta()).toBe("Connect an EVM wallet");
    expect(bar().querySelector(".sg-chip.add")).not.toBeNull();
    await press(host.querySelector(".sg-cta"));
    expect(chooser()).toBe("evm");
  });
  it("no wallet on a Solana route lists both kinds in the chooser", async () => {
    await mount({ evm: null, solana: null }, "solana");
    await press(bar().querySelector(".sg-connect"));
    expect(chooser()).toBe("solana,evm");
  });
});

describe("a connect asked from anywhere on the page", () => {
  it("a named kind is that kind; no kind is the route's missing kinds", async () => {
    await mount({ evm: EVM, solana: null }, "rome");
    await act(async () => { window.dispatchEvent(new CustomEvent(CONNECT_EVENT, { detail: { lane: "solana" } })); });
    expect(chooser()).toBe("solana");
  });
  it("no kind with the route's wallets all there falls back to whatever is missing (the lists' Connect it too)", async () => {
    await mount({ evm: EVM, solana: null }, "rome");
    await act(async () => { window.dispatchEvent(new CustomEvent(CONNECT_EVENT, { detail: {} })); });
    expect(chooser()).toBe("solana");
  });
});
