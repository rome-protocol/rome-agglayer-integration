// @vitest-environment jsdom
// The Bridge link in the whole page (1.9): with the switch off the address and the form are untouched; on, the form is filled once and the address is cleaned; an Activity link stays an Activity filter; ?transfer= wins;
// a failed read applies nothing; and a link connects nothing, signs nothing and calls no write route.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Keypair } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const CC = "CC", SOL = "SOL";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const OTHER = `0x${"ab".repeat(20)}`;
const view = { evm: EVM as string | null, solana: null as string | null, names: { evm: null, solana: null }, icons: { evm: null, solana: null }, busy: false, error: null, epoch: 0, restored: true };
vi.mock("../wallet/WalletProvider", async (orig) => ({ ...(await orig<typeof import("../wallet/WalletProvider")>()), useWallet: () => view }));
vi.mock("../wallet/solanaLane", () => ({ buildLaneCtx: async () => ({}), readOwnSol: async () => 0n }));
vi.mock("../wallet/evm", async (orig) => ({ ...(await orig<typeof import("../wallet/evm")>()), readEvmChainId: async () => 11155111 }));
vi.mock("../newscreens/lazyChooser", () => ({ LazyChooser: () => null }));
// The runner is the real one; its deps are kept so the test can read what a Bridge click would record the send under.
const held = vi.hoisted(() => ({ deps: null as null | { wallets(): { evm: string | null; solana: string | null }; record(i: { networkId: number; txHash: string; wallets: { evm: string | null; solana: string | null } }): Promise<unknown> } }));
const heldAdder = vi.hoisted(() => ({ deps: null as null | { wallets(): { evm: string | null; solana: string | null } } }));
vi.mock("../addtoken/add", async (orig) => {
  const m = await orig<typeof import("../addtoken/add")>();
  return { ...m, createAdder: (deps: Parameters<typeof m.createAdder>[0]) => { heldAdder.deps = deps as never; return m.createAdder(deps); } };
});
vi.mock("../steps/run", async (orig) => {
  const m = await orig<typeof import("../steps/run")>();
  return { ...m, createRunner: (deps: Parameters<typeof m.createRunner>[0]) => { held.deps = deps as never; return m.createRunner(deps); } };
});

const chain = (networkId: number, name: string, kind: string, extra: Record<string, unknown> = {}) => ({ networkId, name, kind, nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 1000 + networkId, explorerUrl: "https://x.example", bridge: null, ...extra });
const chains = [chain(74, "Rome Hadrian", "rome", { solana: { cluster: "devnet", explorerUrl: "https://sol.example" } }), chain(0, "Ethereum Sepolia", "ethereum"), chain(75, "Ostia", "agglayer")];
const token = (symbol: string, over: Record<string, unknown> = {}) => ({ address: `0x${symbol.length}`.padEnd(42, "0"), mint: `Mint${symbol}`, symbol, name: symbol, decimals: 9, verified: true, evm: { "75": "0xcc", "0": "0xaa" }, ...over });
const tokens: Array<ReturnType<typeof token>> = [token("SOL"), token("CC", { decimals: 10, splDecimals: 9, originNetwork: 75, originSymbol: "CC", evm: { "75": "0xcc" } })];

let switches: Record<string, unknown>;
let failChains: boolean;
let calls: { method: string; path: string; body?: string }[];
let hold: Promise<void> | null;
let spied: string[];
let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
beforeEach(() => {
  switches = { outbound: true, inbound: true, bridgeLinks: true };
  failChains = false;
  hold = null;
  spied = [];
  held.deps = null;
  heldAdder.deps = null;
  calls = [];
  view.evm = EVM;
  view.solana = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const u = new URL(String(input), "http://x");
    calls.push({ method: init?.method ?? "GET", path: u.pathname, ...(typeof init?.body === "string" && { body: init.body }) });
    const json = (b: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => b });
    if (u.pathname === "/v1/switches") return json(switches);
    if (u.pathname === "/v1/chains" && hold) await hold;
    if (u.pathname === "/v1/transfers" && init?.method === "POST") return json({ transfer: { id: "t1", status: "sent" } }, 201);
    if (u.pathname === "/v1/chains") return failChains ? json({ error: "x" }, 500) : json({ chains });
    if (u.pathname === "/v1/tokens") return json({ tokens });
    if (u.pathname === "/v1/transfers") return json({ transfers: [], next: null });
    return json({ error: "not_stubbed" }, 404);
  }));
  vi.resetModules();
  // A wallet asked for anything at all would show here.
  (window as unknown as { ethereum?: unknown }).ethereum = { request: async (a: unknown) => { spied.push(`request ${JSON.stringify(a)}`); return null; } };
  window.addEventListener("eip6963:requestProvider", spyEvent);
});
const spyEvent = () => { spied.push("eip6963:requestProvider"); };
afterEach(async () => { window.removeEventListener("eip6963:requestProvider", spyEvent); delete (window as unknown as { ethereum?: unknown }).ethereum; await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

const show = async (url: string) => {
  window.history.replaceState(null, "", url);
  const { BridgeApp } = await import("./BridgeApp");
  const { WalletProvider } = await import("../wallet/WalletProvider");
  await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
  await flush();
};
const text = () => host.textContent ?? "";
const amount = () => host.querySelector<HTMLTextAreaElement>("textarea")!;
const pills = () => [...host.querySelectorAll<HTMLElement>("button.sg-pill")].map((b) => b.getAttribute("aria-label") ?? "");
const writes = () => calls.filter((c) => c.method !== "GET");

describe("a link with the switch off", () => {
  it("leaves the address and the form as they are", async () => {
    switches = { outbound: true, inbound: true };
    await show(`/?from=ostia&to=solana-devnet&token=${CC}&amount=1.5&to_address=${OTHER}`);
    expect(window.location.search).toBe(`?from=ostia&to=solana-devnet&token=${CC}&amount=1.5&to_address=${OTHER}`);
    expect(amount().value).toBe("");
    expect(text()).not.toContain("from a link");
  });
});

describe("a link with the switch on", () => {
  it("fills the form once and takes the link out of the address (one replaceState, no new history step)", async () => {
    const length = window.history.length;
    await show(`/?tab=bridge&from=ostia&to=solana-devnet&token=${CC}&amount=1.5&x=1`);
    expect(amount().value).toBe("1.5");
    expect(pills()).toEqual(["CC on Ostia. Change", "CC on Solana. Change"]);
    expect(window.location.search).toBe("?x=1");
    expect(window.history.length).toBe(length);
  });
  it("fills the direction both ways: Solana to Ostia, and an AggLayer chain into the Rome chain", async () => {
    await show(`/?from=solana&to=ostia&token=${SOL}&amount=2`);
    expect(amount().value).toBe("2");
    expect(pills()).toEqual(["SOL on Solana. Change", "SOL on Ostia. Change"]);
    await act(async () => root.unmount());
    root = createRoot(host);
    await show(`/?from=ostia&to=hadrian&token=${CC}&amount=1`);
    expect(pills()).toEqual(["CC on Ostia. Change", "CC on Rome Hadrian. Change"]);
  });
  it("ignores what does not fit: an unknown chain, a bad amount; the address is cleaned all the same", async () => {
    await show(`/?from=nowhere&token=${SOL}&amount=0`);
    expect(amount().value).toBe("");
    expect(pills()[0]).not.toContain("Ostia");
    expect(window.location.search).toBe("");
  });
  it("is not a link on another tab: an Activity link with a numeric from stays an Activity filter", async () => {
    await show("/?tab=activity&from=74");
    expect(window.location.search).toBe("?tab=activity&from=74");
  });
  it("is not applied with ?transfer=, and nothing is removed", async () => {
    await show(`/?from=ostia&transfer=abc&amount=1&token=${SOL}`);
    expect(window.location.search).toContain("from=ostia");
    expect(window.location.search).toContain("transfer=abc");
    expect(amount()?.value ?? "").toBe("");
  });
  it("applies nothing when the chains cannot be read, and leaves the address alone", async () => {
    failChains = true;
    await show(`/?from=ostia&to=solana&token=${SOL}&amount=1`);
    expect(amount().value).toBe("");
    expect(window.location.search).toBe(`?from=ostia&to=solana&token=${SOL}&amount=1`);
  });
  it("applies nothing when the switches cannot be read", async () => {
    switches = { error: "x" };
    await show(`/?from=ostia&to=solana&token=${SOL}&amount=1`);
    expect(amount().value).toBe("");
    expect(window.location.search).toBe(`?from=ostia&to=solana&token=${SOL}&amount=1`);
  });
  it("is applied once: a later edit of the amount stays through a render, and the address is the plain page", async () => {
    await show(`/?from=ostia&to=solana&token=${SOL}&amount=1`);
    expect(window.location.search).toBe("");
    expect(amount().value).toBe("1");
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      set.call(amount(), "2");
      amount().dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(amount().value).toBe("2");
    const { BridgeApp } = await import("./BridgeApp");
    const { WalletProvider } = await import("../wallet/WalletProvider");
    await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
    await flush();
    expect(amount().value).toBe("2");
  });
  it("connects nothing, signs nothing and calls no write route: no wallet is asked for anything", async () => {
    await show(`/?from=hadrian&to=ostia&token=${SOL}&amount=1&to_address=${OTHER}`);
    expect(writes()).toEqual([]);
    expect(spied).toEqual([]);
  });
  it("applies nothing when the person has moved to another tab before the lists arrive, and leaves that address alone", async () => {
    let release!: () => void;
    hold = new Promise<void>((r) => { release = r; });
    window.history.replaceState(null, "", `/?from=ostia&to=solana&token=${SOL}&amount=1`);
    const { BridgeApp } = await import("./BridgeApp");
    const { WalletProvider } = await import("../wallet/WalletProvider");
    await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
    window.history.replaceState(null, "", "/?tab=activity&from=74");
    release();
    await flush();
    expect(amount()?.value ?? "").toBe("");
    expect(window.location.search).toBe("?tab=activity&from=74");
  });
});

describe("a link's address in the page", () => {
  const note = () => host.querySelector<HTMLElement>(".sg-linknote");
  const openDetails = () => { const b = [...host.querySelectorAll("button")].find((x) => x.textContent?.startsWith("Details")); return b ? click(b) : Promise.resolve(); };
  const detail = (name: string) => [...host.querySelectorAll("dl.sg-facts > div")].find((d) => d.querySelector("dt")?.textContent === name)?.querySelector("dd")?.textContent;
  const click = (el: Element) => act(async () => { (el as HTMLElement).click(); await new Promise((r) => setTimeout(r, 0)); });
  it("shows the note for an address that is not the connected wallet, and Use my wallet clears it", async () => {
    await show(`/?from=ostia&to=hadrian&token=${SOL}&amount=1&to_address=${OTHER}`);
    expect(note()?.querySelector(".sg-linkaddr")?.textContent).toBe(OTHER);
    expect(text()).toContain("2 steps · send now, claim on Rome Hadrian");
    await click([...note()!.querySelectorAll("button")].find((b) => b.textContent === "Use my wallet")!);
    expect(note()).toBeNull();
  });
  it("shows no note for the connected wallet's own address", async () => {
    await show(`/?from=ostia&to=hadrian&token=${SOL}&amount=1&to_address=${EVM.toLowerCase()}`);
    expect(note()).toBeNull();
  });
  it("flipping the direction drops the address, and flipping back does not bring it back", async () => {
    await show(`/?from=ostia&to=hadrian&token=${SOL}&amount=1&to_address=${OTHER}`);
    expect(note()).not.toBeNull();
    const flip = () => host.querySelector<HTMLButtonElement>('button[aria-label="Switch direction"]')!;
    await click(flip());
    expect(note()).toBeNull();
    await click(flip());
    expect(note()).toBeNull();
  });
  it("a wallet that connects later with the same address turns the note off and brings the own-wallet claim row back", async () => {
    view.evm = null;
    await show(`/?from=ostia&to=hadrian&token=${SOL}&amount=1&to_address=${EVM}`);
    expect(note()?.textContent).toContain("Check it before you sign. A send cannot be undone.");
    await openDetails();
    expect(detail("Claim on Rome Hadrian")).toBe("By the receiving wallet");
    view.evm = EVM;
    const { BridgeApp } = await import("./BridgeApp");
    const { WalletProvider } = await import("../wallet/WalletProvider");
    await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
    await flush();
    expect(note()).toBeNull();
    expect(detail("Claim on Rome Hadrian")).toBe("From your wallet");
  });
});

describe("the send's record under a link's Solana address", () => {
  const address = Keypair.generate().publicKey.toBase58();
  const hash = `0x${"11".repeat(32)}`;
  const posted = () => writes().filter((c) => c.path === "/v1/transfers").map((c) => JSON.parse(c.body!) as { networkId: number; txHash: string; wallets?: { evm?: string; solana?: string } });
  it("is posted with the link's address as the Solana wallet, so the row is a Solana wallet's and the worker never claims it for the address (Sepolia ETH to a Solana address)", async () => {
    view.evm = EVM; view.solana = null;
    await show(`/?from=sepolia&to=solana-devnet&token=${SOL}&amount=1&to_address=${address}`);
    const wallets = held.deps!.wallets();
    expect(wallets).toEqual({ evm: EVM, solana: address });
    await held.deps!.record({ networkId: 0, txHash: hash, wallets });
    expect(posted()).toEqual([{ networkId: 0, txHash: hash, wallets: { evm: EVM, solana: address } }]);
  });
  it("keeps the connected Solana wallet when the link names none, and for an address of the EVM lane", async () => {
    view.evm = EVM; view.solana = "ConnectedSolanaWallet1111111111111111111111";
    await show(`/?from=ostia&to=solana-devnet&token=${SOL}&amount=1`);
    expect(held.deps!.wallets()).toEqual({ evm: EVM, solana: "ConnectedSolanaWallet1111111111111111111111" });
    await act(async () => root.unmount());
    root = createRoot(host);
    view.solana = null;
    await show(`/?from=ostia&to=hadrian&token=${SOL}&amount=1&to_address=${OTHER}`);
    expect(held.deps!.wallets()).toEqual({ evm: EVM, solana: null });
  });
  it("leaves the token adder on the connected wallets: the Add card pays with the connected wallet, never with a link's address", async () => {
    view.evm = EVM; view.solana = null;
    await show(`/?from=sepolia&to=solana-devnet&token=${SOL}&amount=1&to_address=${address}`);
    expect(held.deps!.wallets()).toEqual({ evm: EVM, solana: address });
    expect(heldAdder.deps!.wallets()).toEqual({ evm: EVM, solana: null });
  });
});
