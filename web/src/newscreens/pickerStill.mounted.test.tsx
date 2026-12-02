// @vitest-environment jsdom
// The picker list does not reshuffle under the person while it is open (WW): it keeps its order while reads are in, moves at most once when all are in, and the picked row is scrolled into view.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE_SOL_MINT } from "../app/balances";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const view = { evm: EVM as string | null, solana: SOL as string | null, names: { evm: null, solana: null }, icons: { evm: null, solana: null }, busy: false, error: null, epoch: 0, restored: true };
let ownSol = 0n;
vi.mock("../wallet/WalletProvider", async (orig) => ({ ...(await orig<typeof import("../wallet/WalletProvider")>()), useWallet: () => view }));
vi.mock("../wallet/solanaLane", () => ({ buildLaneCtx: async () => ({}), readOwnSol: async () => ownSol }));
vi.mock("../wallet/evm", async (orig) => ({ ...(await orig<typeof import("../wallet/evm")>()), readEvmChainId: async () => 11155111 }));
vi.mock("../newscreens/lazyChooser", () => ({ LazyChooser: () => null }));

const chains = [
  { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
  { networkId: 1, name: "Polygon Amoy", kind: "ethereum", nativeSymbol: "POL", etaSeconds: 1080, autoClaim: null, chainId: 80002, explorerUrl: "https://amoy.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const tok = (address: string, mint: string, symbol: string, decimals: number, more: object = {}) => ({ address, mint, symbol, name: `${symbol} (Rome)`, decimals, addedBy: "rome", ...more });
const DAI = tok("0xb1", "DaiMint22222222222222222222222222222222222", "DAI", 18);
const ETH = tok("0xb2", "EthMint22222222222222222222222222222222222", "ETH", 18);
const STS = tok("0xb3", "StsMint22222222222222222222222222222222222", "STS", 6);
const WSOL = tok("0xb4", NATIVE_SOL_MINT, "wSOL", 9);
const LIST = [DAI, ETH, STS, WSOL];
const units = (n: number, decimals: number) => (BigInt(n) * 10n ** BigInt(decimals)).toString();

type H = { sol?: number; sep?: number; amoy?: number; rome?: number };
let held: Record<string, H> = {};
let noRoute: string[] = [];
let delay = 0; // ms per token index for balance reads
let details = false;
let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const sleep = async (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const waitFor = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await sleep(10); };
const listing = () => vi.stubGlobal("fetch", vi.fn(async (input: string) => {
  const u = new URL(String(input), "http://x");
  const json = (b: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => b });
  if (u.pathname === "/v1/switches") return json({ outbound: true, inbound: true, foreignSpl: true, ...(details ? Object.fromEntries([["tokenDetails", true]]) : {}) });
  if (u.pathname === "/v1/chains") return json({ chains });
  if (u.pathname === "/v1/tokens") return json({ tokens: structuredClone(LIST).map((t) => ({ ...t, verified: true })) });
  if (u.pathname === "/v1/balances") {
    const idx = LIST.findIndex((x) => x.address === u.searchParams.get("token"));
    const t = LIST[idx]!;
    if (delay) await new Promise((r) => setTimeout(r, delay * (idx + 1)));
    const h = held[t.address] ?? {};
    const e = (holder: string, networkId: number | null, whole: number | undefined) => ({ networkId, chain: "x", holder, address: holder === "solana" ? SOL : EVM, amount: units(whole ?? 0, t.decimals), asOf: "2026-11-17T00:00:00Z" });
    return json({ token: { symbol: t.symbol, decimals: t.decimals }, balances: [e("solana", null, h.sol), e("evm", 0, h.sep), e("evm", 1, h.amoy), e("evm", 7, h.rome)] });
  }
  if (u.pathname === "/v1/quote") {
    const t = LIST.find((x) => x.address === u.searchParams.get("token"))!;
    if (noRoute.includes(t.address)) return json({ error: "token_not_supported", reason: "unmapped", message: "no route", rome: "Rome Alpha", chain: "x" }, 422);
    return json({ error: "upstream_unavailable" }, 503);
  }
  if (u.pathname === "/v1/transfers") return json({ transfers: [] });
  return json({ error: "not_stubbed" }, 404);
}));
const show = async () => {
  const { BridgeApp } = await import("../app/BridgeApp");
  const { WalletProvider } = await import("../wallet/WalletProvider");
  await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
  await flush();
};
const sym = () => host.querySelector(".sg-box.from .sg-pill b")?.textContent ?? "";
const openFrom = async () => { await act(async () => { (host.querySelector(".sg-box.from .sg-pill") as HTMLElement).click(); }); await flush(); };
/** The picker list as the person reads it: headings and rows in order. */
const list = (): string => [...document.querySelectorAll(".sg-list > div")].map((d) => `${d.querySelector(".sg-group, h3, .sg-mono-label")?.textContent ?? "-"}[${[...d.querySelectorAll("li")].map((l) => `${l.querySelector("b")?.textContent ?? "?"}${l.className.includes("picked") ? "*" : ""}${l.querySelector(".held")?.textContent ? "=" + l.querySelector(".held")!.textContent : ""}`).join(",")}]`).join(" | ");
const tile = async (name: string) => {
  const t = [...document.querySelectorAll("button.sg-tile")].find((b) => (b.textContent ?? "").includes(name)) as HTMLElement;
  await act(async () => { t.click(); }); await flush();
};
beforeEach(() => { vi.resetModules(); view.evm = EVM; view.solana = SOL; ownSol = 0n; held = {}; noRoute = []; delay = 0; details = false; localStorage.clear(); listing(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; vi.unstubAllGlobals(); localStorage.clear(); });

const HOLD = { [STS.address]: { sol: 700, sep: 5, amoy: 6, rome: 3 }, [DAI.address]: { sol: 10, sep: 800, amoy: 900, rome: 2 }, [ETH.address]: { sol: 2, sep: 1, amoy: 1, rome: 400 } };
/** The rows' order alone: the headings and the symbols, with no figures and no picked mark. */
const order = () => list().replace(/=[^,\]|]*/g, "").replaceAll("*", "").replaceAll("wSOL", "SOL");
/** The distinct orders seen, one sample every 20 ms. */
const orders = async (n: number): Promise<string[]> => { const seen: string[] = []; for (let i = 0; i < n; i++) { const o = order(); if (seen[seen.length - 1] !== o) seen.push(o); await sleep(20); } return seen; };

describe("the picker list stays still while it is open (case 4)", () => {
  for (const d of [false, true]) {
    it(`a side tile whose wallet has no read yet keeps the order, and the list moves once when every read is in (details=${d})`, async () => {
      details = d; delay = 25; view.evm = null; held = HOLD;
      await show(); await waitFor(() => sym() === "STS");
      await openFrom(); await sleep(500);
      const solana = order();
      view.evm = EVM; await show();
      expect(order()).toBe(solana);
      await tile("Rome Alpha");
      const seen = await orders(25);
      // The Solana order holds while the Rome reads come in, then the list moves once.
      expect(seen[0]).toBe(solana);
      expect(seen.length).toBeLessThanOrEqual(2);
      expect(order()).not.toBe(solana);
    });
    it(`a side tile whose reads are all in already shows the rows in their place at once (details=${d})`, async () => {
      details = d; delay = 25; held = HOLD;
      await show(); await waitFor(() => sym() === "STS");
      await openFrom(); await sleep(500);
      await tile("Rome Alpha");
      const seen = await orders(10);
      // No frame with the balances wiped (the plain list): the rows are already in their place, and move at most once.
      expect(seen.length).toBeLessThanOrEqual(2);
      expect(seen[0]).toContain("Your tokens");
    });
  }
});

describe("the picker list on its own (cases 5 and 7)", () => {
  const tk = (a: string, m: string, s: string) => ({ address: a, mint: m, symbol: s, name: s, decimals: 6, addedBy: "rome" });
  const mkTokens = () => [tk("0x1", "M1", "AAA"), tk("0x2", "M2", "BBB"), tk("0x3", "M3", "CCC")];
  const tokens = mkTokens();
  const amounts: Record<string, string> = { "0x1": "1000000", "0x2": "9000000", "0x3": "5000000" };
  let reads = 0;
  let slow = false;
  const read = (async (a: string) => { reads++; if (slow) await new Promise((r) => setTimeout(r, 40)); return { token: { decimals: 6 }, balances: [{ networkId: null, chain: "Solana", holder: "solana", address: "S", amount: amounts[a] }] }; }) as never;
  const rowsOf = () => [...document.querySelectorAll(".sg-list li")].map((l) => l.querySelector("b")?.textContent + (l.querySelector(".held")?.textContent ? "=" + l.querySelector(".held")!.textContent : "")).join(",");
  const props = (own: bigint, mint = "M1") => ({ title: "t", side: { kind: "solana" }, romeSide: "solana", onRomeSide() {}, chains: [], onOther() {}, tokens, mint, onMint() {}, solana: null, wallets: { evm: null, solana: "S" }, walletNames: { evm: null, solana: null }, ownSol: own, ethereumChainId: null, onUseNew() {}, onAddToken() {}, onClose() {}, readBalances: read } as unknown as import("./TokenPicker").TokenPickerProps);
  it("a changed SOL balance keeps the rows where they are and reads nothing again", async () => {
    const { TokenPicker } = await import("./TokenPicker");
    reads = 0; slow = false;
    await act(async () => root.render(<TokenPicker {...props(1n)} />));
    await sleep(60);
    expect(rowsOf()).toBe("BBB=9,CCC=5,AAA=1");
    const done = reads;
    slow = true;
    await act(async () => root.render(<TokenPicker {...props(2n)} />));
    expect(rowsOf()).toBe("BBB=9,CCC=5,AAA=1");
    await sleep(120);
    expect(rowsOf()).toBe("BBB=9,CCC=5,AAA=1");
    expect(reads).toBe(done);
  });
  it("the picked row is scrolled into view again when the list's one move changes the order", async () => {
    const { TokenPicker } = await import("./TokenPicker");
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    reads = 0; slow = true;
    await act(async () => root.render(<TokenPicker {...props(1n, "M1")} />));
    await sleep(5);
    expect(rowsOf().split(",").map((r) => r.split("=")[0])).toEqual(["AAA", "BBB", "CCC"]);
    const atOpen = into.mock.calls.length;
    expect(atOpen).toBe(1);
    await sleep(250);
    expect(rowsOf()).toBe("BBB=9,CCC=5,AAA=1");
    expect(into.mock.calls.length).toBe(atOpen + 1);
    expect((into.mock.contexts[atOpen] as HTMLElement).getAttribute("aria-current")).toBe("true");
    const settled = into.mock.calls.length;
    await act(async () => root.render(<TokenPicker {...props(2n, "M1")} />));
    await sleep(60);
    expect(into.mock.calls.length).toBe(settled);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
  it("the picked row is scrolled into view when the picker opens", async () => {
    const { TokenPicker } = await import("./TokenPicker");
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    await act(async () => root.render(<TokenPicker {...props(1n, "M3")} />));
    await sleep(20);
    expect(into).toHaveBeenCalledWith({ block: "nearest" });
    expect((into.mock.contexts[0] as HTMLElement).getAttribute("aria-current")).toBe("true");
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });
});
