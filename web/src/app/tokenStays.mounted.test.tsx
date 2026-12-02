// @vitest-environment jsdom
// The token on the card changes only when the visitor changes it (WW and ZZ): a wallet connecting, a chain or side pick and a flip leave the token and the typed amount alone; the card opens on the list's first token and no default ever replaces it.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE_SOL_MINT } from "./balances";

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
  const { BridgeApp } = await import("./BridgeApp");
  const { WalletProvider } = await import("../wallet/WalletProvider");
  await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
  await flush();
};
const sym = () => host.querySelector(".sg-box.from .sg-pill b")?.textContent ?? "";
const cta = () => host.querySelector(".sg-cta") as HTMLButtonElement | null;
const amountText = () => (host.querySelector("textarea.sg-amount") as HTMLTextAreaElement).value;
const type = async (text: string) => {
  const box = host.querySelector("textarea.sg-amount") as HTMLTextAreaElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text); box.dispatchEvent(new Event("input", { bubbles: true })); });
  await flush();
};
const openFrom = async () => { await act(async () => { (host.querySelector(".sg-box.from .sg-pill") as HTMLElement).click(); }); await flush(); };
const openTo = async () => { await act(async () => { (host.querySelector(".sg-box.to .sg-pill") as HTMLElement).click(); }); await flush(); };
const pickRow = async (symbol: string) => {
  const row = document.querySelector(`button.sg-pick[aria-label^="${symbol}"]`) as HTMLElement;
  await act(async () => { row.click(); }); await flush();
};
/** The picker list as the person reads it: headings and rows in order. */
const tile = async (name: string) => {
  const t = [...document.querySelectorAll("button.sg-tile")].find((b) => (b.textContent ?? "").includes(name)) as HTMLElement;
  await act(async () => { t.click(); }); await flush();
};
const close = async () => { await act(async () => { (document.querySelector('button[aria-label="Close"]') as HTMLElement | null)?.click(); }); await flush(); };
beforeEach(() => { vi.resetModules(); view.evm = EVM; view.solana = SOL; ownSol = 0n; held = {}; noRoute = []; delay = 0; details = false; localStorage.clear(); listing(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; vi.unstubAllGlobals(); localStorage.clear(); });

// STS is the largest on Solana; DAI is not.
const HOLD = { [STS.address]: { sol: 700, sep: 5, amoy: 6, rome: 3 }, [DAI.address]: { sol: 10, sep: 800, amoy: 900, rome: 2 }, [ETH.address]: { sol: 2, sep: 1, amoy: 1, rome: 400 } };

describe("a token the visitor picked stays (cases 1 and 2)", () => {
  it("stays when the EVM wallet connects after the pick, with the amount", async () => {
    view.evm = null; held = HOLD;
    await show(); await sleep(200);
    await openFrom(); await pickRow("DAI"); await type("1.5");
    view.evm = EVM; await show(); await sleep(200);
    expect(sym()).toBe("DAI");
    expect(amountText()).toBe("1.5");
  });
  it("stays through both wallets connecting, Solana first or EVM first", async () => {
    view.evm = null; view.solana = null; held = HOLD;
    await show();
    await openFrom(); await pickRow("ETH");
    view.solana = SOL; await show(); await sleep(200);
    expect(sym()).toBe("ETH");
    view.evm = EVM; await show(); await sleep(200);
    expect(sym()).toBe("ETH");
    view.evm = null; view.solana = null; await show();
    view.evm = EVM; await show(); await sleep(200);
    expect(sym()).toBe("ETH");
  });
  it("stays through a Rome tile, back to the Solana tile, and the other AggLayer chain, with the amount", async () => {
    held = HOLD; await show(); await sleep(200);
    await openFrom(); await pickRow("DAI"); await type("1.5");
    await openFrom(); await tile("Rome Alpha"); await close();
    expect(sym()).toBe("DAI");
    await openFrom(); await tile("Solana"); await close();
    expect(sym()).toBe("DAI");
    await openTo(); await tile("Polygon Amoy"); await close();
    expect(sym()).toBe("DAI");
    expect(amountText()).toBe("1.5");
  });
  it("stays on a token with no route on the new chain: the button says so and the amount is kept", async () => {
    held = HOLD; noRoute = [DAI.address]; await show(); await sleep(200);
    await openFrom(); await pickRow("DAI"); await type("1");
    await openTo(); await tile("Polygon Amoy"); await close();
    await waitFor(() => (cta()?.textContent ?? "").includes("not bridged"));
    expect(sym()).toBe("DAI");
    expect(cta()?.textContent).toMatch(/^DAI is not bridged between Rome Alpha and .+ yet\.$/);
    expect(cta()?.disabled).toBe(true);
    expect(amountText()).toBe("1");
  });
});

const pickedMark = () => [...document.querySelectorAll(".sg-list li")].filter((l) => l.className.includes("picked")).map((l) => l.querySelector("b")?.textContent).join(",");
/** The card's token each time it changed over `ms`. */
const syms = async (ms: number, step = 10): Promise<string[]> => { const seen: string[] = []; for (let i = 0; i < ms / step; i++) { const x = sym(); if (seen[seen.length - 1] !== x) seen.push(x); await sleep(step); } return seen; };

describe("the card's token is never replaced by itself (ZZ)", () => {
  it("a wallet restored at page open and slow reads: the card shows the first token the whole time", async () => {
    held = HOLD; delay = 40;
    await show();
    expect(await syms(800)).toEqual(["DAI"]);
  });
  it("the picker opened before the reads finish: the card and the picked mark do not move", async () => {
    held = HOLD; delay = 40;
    await show();
    await openFrom();
    expect(pickedMark()).toBe("DAI");
    await sleep(800);
    expect(sym()).toBe("DAI");
    expect(pickedMark()).toBe("DAI");
  });
  it("the real restore order (no wallets and not restored, then the restore lands with Solana): no jump", async () => {
    held = HOLD; delay = 20;
    view.evm = null; view.solana = null; view.restored = false;
    await show(); await sleep(100);
    expect(sym()).toBe("DAI");
    view.restored = true; view.solana = SOL;
    await show();
    expect(await syms(800)).toEqual(["DAI"]);
  });
  it("a wallet disconnecting and reconnecting during the reads: no jump", async () => {
    held = HOLD; delay = 40;
    await show();
    view.evm = null; await show(); await sleep(100);
    view.evm = EVM; await show();
    expect(await syms(900)).toEqual(["DAI"]);
  });
  it("the same after the Activity tab and back to Bridge", async () => {
    held = HOLD; await show(); await sleep(300);
    const tab = (name: string) => [...host.querySelectorAll("button.sg-tab")].find((b) => (b.textContent ?? "").trim().startsWith(name)) as HTMLElement;
    await act(async () => { tab("Activity").click(); }); await flush();
    await act(async () => { tab("Bridge").click(); }); await flush();
    await sleep(300);
    expect(sym()).toBe("DAI");
  });
  it("a side pick and a chain pick keep the first token, then the picked token stays", async () => {
    held = HOLD; await show(); await sleep(200);
    await openFrom(); await tile("Rome Alpha"); await close();
    expect(sym()).toBe("DAI");
    await openFrom(); await tile("Solana"); await close();
    await openTo(); await tile("Polygon Amoy"); await close();
    expect(sym()).toBe("DAI");
  });
  it("with an amount typed, a side pick keeps the token and the amount", async () => {
    held = HOLD; await show(); await sleep(200);
    await type("2");
    await openFrom(); await tile("Rome Alpha"); await close();
    expect(sym()).toBe("DAI");
    expect(amountText()).toBe("2");
  });
  it("with no wallet at the start, the card keeps the first token when Solana connects, then EVM", async () => {
    view.evm = null; view.solana = null; held = HOLD;
    await show();
    const first = sym();
    expect(first).toBe("DAI");
    view.solana = SOL; await show(); await sleep(300);
    expect(sym()).toBe(first);
    view.evm = EVM; await show(); await sleep(300);
    expect(sym()).toBe(first);
    await type("3");
    expect(sym()).toBe(first);
  });
  it("with no wallet at the start and an amount typed, connecting wallets keeps the token and the amount", async () => {
    view.evm = null; view.solana = null; held = HOLD;
    await show();
    await type("3");
    view.solana = SOL; await show(); await sleep(300);
    view.evm = EVM; await show(); await sleep(300);
    expect(sym()).toBe("DAI");
    expect(amountText()).toBe("3");
  });
  it("with no wallet at the start, EVM connecting first (the home side moves to Rome) keeps the token", async () => {
    view.evm = null; view.solana = null; held = HOLD;
    await show();
    const first = sym();
    view.evm = EVM; await show(); await sleep(300);
    expect(sym()).toBe(first);
    view.solana = SOL; await show(); await sleep(300);
    expect(sym()).toBe(first);
  });
  it("a wallet change to other addresses keeps the card's token", async () => {
    held = HOLD; await show(); await sleep(200);
    held = { [STS.address]: { sol: 1 }, [DAI.address]: { sol: 900 } };
    view.solana = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"; view.evm = "0x9a8b7c6d5e4f30211234567890abcdef12345678";
    await show(); await sleep(300);
    expect(sym()).toBe("DAI");
  });
});
