// @vitest-environment jsdom
// The Claim tab with the Messages redesign (messagesScreens): a message the wallet sent from Ethereum into Rome (not in the transfers read) is listed in Ready to claim and counted once; an outbound one,
// present in both reads, shows and counts once; the row reads "A message to 0x..."; a failed messages read leaves the tab as it was; with the switch off the Claim tab lists only what the transfers read gives.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { message } from "../messages/fixtures";
import { NATIVE_SOL_MINT } from "./balances";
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
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
/** A message the wallet sent out of Rome to Ethereum, as the messages read gives it. */
const outbound = message({ id: "out", source: { networkId: 7, name: "Rome Alpha" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, sender: { networkId: 7, address: EVM, solanaWallet: false }, createdAt: "2026-11-20T09:00:00Z" });
/** A message the wallet sent from Ethereum into Rome: the receiver is a contract, so the transfers read never lists it for this wallet. */
const inbound = message({ id: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Alpha" }, sender: { networkId: 0, address: EVM, solanaWallet: false }, createdAt: "2026-11-21T09:00:00Z" });
/** The same outbound message as the transfers read gives it. */
const asRow = (m: typeof outbound) => ({ id: m.id, status: m.status, direction: m.destination.networkId === 7 ? "in" : "out", source: m.source, destination: m.destination, amount: "0", recipient: m.receiver, message: { origin: { networkId: m.sender.networkId, name: m.source.name, address: m.sender.address }, dataHash: m.dataHash }, createdAt: m.createdAt });

const DETAILS_SWITCH = "tokenDetails";
let screens = true;
let details = false;
let listedTokens: unknown[] = [];
let transferRows: unknown[] | null = null;
let messagesFail = false;
let messageUrls: string[];
let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
beforeEach(() => {
  screens = true;
  details = false;
  listedTokens = [];
  transferRows = null;
  messagesFail = false;
  messageUrls = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const u = new URL(String(input), "http://x");
    const json = (b: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => b });
    if (u.pathname === "/v1/switches") return json({ outbound: true, inbound: true, messages: true, ...(screens ? { messagesScreens: true } : {}), ...(details ? { [DETAILS_SWITCH]: true } : {}) });
    if (u.pathname === "/v1/chains") return json({ chains });
    if (u.pathname === "/v1/tokens") return json(Object.fromEntries([["tokens", listedTokens]]));
    if (u.pathname === "/v1/transfers") return json({ transfers: transferRows ?? [asRow(outbound)], next: null });
    if (u.pathname === "/v1/messages") {
      messageUrls.push(`${u.pathname}${u.search}`);
      if (messagesFail) return json({ error: "upstream_unavailable" }, 503);
      return json({ items: u.searchParams.get("status") === "claimable" ? [inbound, outbound] : [inbound, outbound], next: null });
    }
    return json({ error: "not_stubbed" }, 404);
  }));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); view.solana = null; window.history.replaceState(null, "", "/"); });

const show = async (url: string) => {
  window.history.replaceState(null, "", url);
  const { BridgeApp } = await import("./BridgeApp");
  const { WalletProvider } = await import("../wallet/WalletProvider");
  await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
  await flush();
};
const claimTab = () => [...host.querySelectorAll<HTMLElement>(".sg-tab")].find((t) => t.textContent?.startsWith("Claim"))!;
const rows = () => [...host.querySelectorAll<HTMLElement>(".sg-rows > li .sg-amt")].map((e) => e.textContent);

describe("the Claim tab with messagesScreens on", () => {
  it("lists the message the wallet sent into Rome beside the outbound one, each once, and the tab's number counts both", async () => {
    await show("/?tab=claim");
    expect(rows()).toEqual([`A message to 0x6732…bc1c`, `A message to 0x6732…bc1c`]);
    expect(host.querySelectorAll(".sg-rows > li")).toHaveLength(2);
    expect(claimTab().textContent).toContain("2");
    expect(host.textContent).not.toContain("A message A message");
  });
  it("reads the messages the wallet sent that are ready to claim, once for the page and the Claim tab", async () => {
    await show("/?tab=claim");
    const claimable = messageUrls.filter((u) => u.includes("status=claimable"));
    expect(claimable.length).toBeGreaterThan(0);
    expect(claimable.every((u) => u.includes(`sender=${EVM}`))).toBe(true);
    expect(messageUrls.every((u) => u.includes("status=claimable"))).toBe(true);
  });
  it("counts the inbound message in the number from the other tabs too", async () => {
    await show("/?tab=activity");
    expect(claimTab().textContent).toContain("2");
  });
  it("leaves the tab as it was when the messages read fails: the transfers rows alone, as they read without it", async () => {
    messagesFail = true;
    await show("/?tab=claim");
    expect(host.querySelectorAll(".sg-rows > li")).toHaveLength(1);
    expect(claimTab().textContent).toContain("1");
  });
});

describe("the Claim tab with messagesScreens off", () => {
  it("lists only what the transfers read gives, reads no messages, and the row says A message", async () => {
    screens = false;
    await show("/?tab=claim");
    expect(messageUrls).toEqual([]);
    expect(host.querySelectorAll(".sg-rows > li")).toHaveLength(1);
    expect(rows()).toEqual(["A message"]);
    expect(claimTab().textContent).toContain("1");
  });
});

// The two Bridge surfaces the switch reaches that are live on Rubicon: the ETH About panel (8.2) and the Arrived card's wrapped SOL line (8.4). With the switch off they are as they were; the gate is tested through the whole app, so a prop forced on anywhere between the switch and the screen fails here.
describe("the Bridge surfaces behind messagesScreens", () => {
  // Each case loads the app afresh: its switches and token list are read once for a page load.
  beforeEach(() => { vi.resetModules(); localStorage.clear(); });
  const ZERO = `0x${"0".repeat(40)}`;
  const ETH = { address: "0xc2", mint: "EthMint222222222222222222222222222222222222", symbol: "roETH", name: "Ether (Rome)", decimals: 8, addedBy: "rome", verified: true, originNetwork: 0, originToken: ZERO, splDecimals: 8, adapter: "0xad" };
  const press = (el: Element) => act(async () => { (el as HTMLElement).click(); });
  const aboutText = async (): Promise<string> => {
    await show("/?tab=bridge");
    await press(host.querySelector(".sg-box.from .sg-pill")!);
    await flush();
    const info = [...document.querySelectorAll<HTMLElement>("button.sg-info")].find((b) => /^About /.test(b.getAttribute("aria-label") ?? ""))!;
    await press(info);
    await flush();
    return document.querySelector('[role="dialog"]')?.textContent ?? "";
  };
  it("the ETH About panel reads the zero address as a short address with the switch off", async () => {
    details = true;
    listedTokens = [ETH];
    screens = false;
    const off = await aboutText();
    expect(off).toContain("Address there");
    expect(off).toContain("0x0000…0000");
    expect(off).not.toContain("Native coin");
  });
  it("the ETH About panel reads Native coin with the switch on", async () => {
    details = true;
    listedTokens = [ETH];
    screens = true;
    const on = await aboutText();
    expect(on).toContain("Address there");
    expect(on).toContain("Native coin");
    expect(on).not.toContain("0x0000…0000");
  });

  const ROSOL = "0x00000000000000000000000000000000000000c1";
  const WRAPPED = "Arrived as wrapped SOL. To get SOL, unwrap it in your Solana wallet.";
  const arrived = async (): Promise<string> => {
    view.solana = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
    listedTokens = [{ address: ROSOL, mint: NATIVE_SOL_MINT, symbol: "roSOL", name: "Wrapped SOL (Rome)", decimals: 9, addedBy: "rome", verified: true }];
    const t = transfer("received", { id: "s-1", direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Alpha" }, token: { symbol: "SOL", decimals: 9, originNetwork: 7, address: ROSOL }, amount: "1000000000", recipient: "0xaa", toSolanaWallet: true });
    transferRows = [t];
    await show("/?tab=activity");
    const row = host.querySelector<HTMLElement>(".sg-rows > li .sg-lrow")!;
    await press(row.matches("button") ? row : (row.querySelector("button") ?? row));
    await flush();
    return host.textContent ?? "";
  };
  it("the Arrived card of a Solana wallet's wrapped SOL has no line with the switch off", async () => {
    screens = false;
    const off = await arrived();
    expect(off).toContain("Arrived.");
    expect(off).not.toContain(WRAPPED);
  });
  it("the Arrived card of a Solana wallet's wrapped SOL has the line with the switch on", async () => {
    screens = true;
    const on = await arrived();
    expect(on).toContain("Arrived.");
    expect(on).toContain(WRAPPED);
  });
});
