// @vitest-environment jsdom
// The picker's bounded layout (AGGLAYER_PICKER_LAYOUT): the card is bounded to the window and the token list is its one scrolling part; every rule sits under.sg-picker, so the other dialogs and the switch-off picker keep today's look.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadSwitches } from "../app/api";
import { pickerLayoutOn } from "./details";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
const rule = (selector: string) => css.split("\n").find((l) => l.startsWith(`${selector} {`)) ?? "";
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const view = { evm: EVM as string | null, solana: SOL as string | null, names: { evm: null, solana: null }, icons: { evm: null, solana: null }, busy: false, error: null, epoch: 0, restored: true };
vi.mock("../wallet/WalletProvider", async (orig) => ({ ...(await orig<typeof import("../wallet/WalletProvider")>()), useWallet: () => view }));
vi.mock("../wallet/solanaLane", () => ({ buildLaneCtx: async () => ({}), readOwnSol: async () => 0n }));
vi.mock("../wallet/evm", async (orig) => ({ ...(await orig<typeof import("../wallet/evm")>()), readEvmChainId: async () => 11155111 }));
vi.mock("../newscreens/lazyChooser", () => ({ LazyChooser: () => null }));

const chains = [
  { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const LIST = Array.from({ length: 40 }, (_, i) => ({ address: `0x${(i + 1).toString(16)}`, mint: `Mint${String(i).padStart(2, "0")}${"1".repeat(38)}`, symbol: `T${i}`, name: `Token ${i}`, decimals: 6, addedBy: "rome", verified: true }));
let pickerLayout: boolean | undefined;

describe("the picker layout styles", () => {
  it("bounds the card to the window in dvh and lets the card scroll when the window is too short", () => {
    const r = rule(".sg-picker");
    expect(r).toContain("max-height: min(720px, calc(100dvh - 60px))");
    expect(r).toContain("overflow-y: auto");
  });
  it("makes the token list the one scrolling part, with a thin bar from the existing tokens", () => {
    const r = rule(".sg-picker .sg-list");
    for (const part of ["flex: 1 1 auto", "min-height: 9rem", "overflow-y: auto", "overscroll-behavior: contain", "scrollbar-width: thin", "scrollbar-color: var(--border-default) transparent"]) expect(r, part).toContain(part);
  });
  it("gives the chain list the same thin bar, in the base rules and not in the phone block", () => {
    const r = rule(".sg-picker .sg-chainlist");
    expect(r).toContain("scrollbar-width: thin");
    expect(r).toContain("scrollbar-color: var(--border-default) transparent");
    expect(css.indexOf(".sg-picker .sg-chainlist {")).toBeLessThan(css.indexOf("@media (max-width: 640px)"));
    expect(css.split("@media (max-width: 640px)")[1] ?? "").not.toContain(".sg-picker");
  });
  it("changes no rule outside .sg-picker: the dialog and the list keep today's lines", () => {
    expect(rule(".sg-dialog")).toContain("overflow: hidden");
    expect(rule(".sg-dialog")).not.toContain("max-height");
    expect(rule(".sg-list")).toBe(".sg-list { padding: 6px 10px; display: flex; flex-direction: column; }");
    expect(rule(".sg-chainlist")).not.toContain("scrollbar");
    // Every new line starts with.sg-picker.
    const mine = css.split("\n").filter((l) => /\bsg-picker\b/.test(l));
    expect(mine.length).toBe(3);
    for (const l of mine) expect(l.startsWith(".sg-picker")).toBe(true);
  });
});

describe("the picker layout switch", () => {
  let host: HTMLElement;
  let root: Root;
  const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  const stub = () => vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const u = new URL(String(input), "http://x");
    const json = (b: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => b });
    if (u.pathname === "/v1/switches") return json({ outbound: true, inbound: true, foreignSpl: true, ...(pickerLayout === undefined ? {} : { pickerLayout }) });
    if (u.pathname === "/v1/chains") return json({ chains });
    if (u.pathname === "/v1/tokens") return json({ tokens: structuredClone(LIST) });
    if (u.pathname === "/v1/transfers") return json({ transfers: [] });
    return json({ error: "not_stubbed" }, 404);
  }));
  const show = async () => {
    const { BridgeApp } = await import("../app/BridgeApp");
    const { WalletProvider } = await import("../wallet/WalletProvider");
    await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
    await flush();
    await act(async () => { (host.querySelector(".sg-box.from .sg-pill") as HTMLElement).click(); });
    await flush();
  };
  beforeEach(() => { vi.resetModules(); pickerLayout = undefined; localStorage.clear(); stub(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.innerHTML = ""; vi.unstubAllGlobals(); localStorage.clear(); });
  const panel = () => document.querySelector<HTMLElement>('[role="dialog"]')!;

  it("on: the dialog carries sg-picker and the 40 token rows sit in the one scrolling .sg-list", async () => {
    pickerLayout = true;
    await show();
    expect(panel().classList.contains("sg-dialog")).toBe(true);
    expect(panel().classList.contains("sg-picker")).toBe(true);
    const lists = panel().querySelectorAll(".sg-list");
    expect(lists.length).toBe(1);
    expect(lists[0]!.querySelectorAll(".sg-pick").length).toBe(40);
  });
  it("off, false or not published: no sg-picker, today's markup", async () => {
    for (const off of [false, undefined]) {
      pickerLayout = off;
      await show();
      expect(panel().className).toBe("sg-dialog");
      expect(panel().querySelectorAll(".sg-list .sg-pick").length).toBe(40);
      await act(async () => root.unmount());
      root = createRoot(host);
    }
  });
  it("the page reads it from the switches only when the answer says exactly true", async () => {
    const answer = (extra: object) => vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ outbound: true, inbound: true, ...extra }) }));
    expect((await loadSwitches(answer({ pickerLayout: true }) as never)).pickerLayout).toBe(true);
    for (const other of [false, "true", 1, undefined]) expect((await loadSwitches(answer({ pickerLayout: other }) as never)).pickerLayout, String(other)).toBeUndefined();
    const ready = (switches: object) => ({ kind: "ready", switches }) as never;
    expect(pickerLayoutOn(ready({ outbound: true, inbound: true, pickerLayout: true }))).toBe(true);
    expect(pickerLayoutOn(ready({ outbound: true, inbound: true }))).toBe(false);
    expect(pickerLayoutOn({ kind: "loading" } as never)).toBe(false);
  });
});
