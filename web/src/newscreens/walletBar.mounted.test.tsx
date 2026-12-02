// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Lane } from "../wallet/controller";
import { WalletBar } from "./WalletBar";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const show = async (wallets: { solana: string | null; evm: string | null }, connect: (k: Lane[]) => void = () => {}, disconnect: (l: Lane) => void = () => {}) =>
  act(async () => root.render(<WalletBar wallets={wallets} names={{ solana: "Phantom", evm: null }} onConnect={connect} onDisconnect={disconnect} />));
const click = async (el: Element | null) => { await act(async () => { (el as HTMLElement).click(); }); };
const PNG = "data:image/png;base64,iVBORw0KGgo=";
const SVG = "data:image/svg+xml;base64,PHN2Zy8+";
const showWith = async (wallets: { solana: string | null; evm: string | null }, extra: { icons?: Record<Lane, string | null>; lanes?: Lane[]; names?: Record<Lane, string | null> } = {}, connect: (k: Lane[]) => void = () => {}) =>
  act(async () => root.render(<WalletBar wallets={wallets} names={extra.names ?? { solana: "Phantom", evm: "Rabby" }} {...(extra.icons ? { icons: extra.icons } : {})} {...(extra.lanes ? { lanes: extra.lanes } : {})} onConnect={connect} onDisconnect={() => {}} />));
const q = (sel: string) => host.querySelector(sel);

describe("the wallet chips", () => {
  it("Connect opens the one chooser for both kinds, Solana first", async () => {
    const asked: Lane[][] = [];
    await show({ solana: null, evm: null }, (k) => asked.push(k));
    await click(q(".sg-connect"));
    expect(asked).toEqual([["solana", "evm"]]);
  });
  it("the missing side's button opens the chooser for that kind only", async () => {
    const asked: Lane[][] = [];
    await show({ solana: SOL, evm: null }, (k) => asked.push(k));
    await click(q(".sg-connect.dt"));
    await click(q(".sg-chip.add"));
    expect(asked).toEqual([["evm"], ["evm"]]);
  });
  it("a chip opens its menu with the wallet's name and address; Copy and Disconnect are there; one menu at a time", async () => {
    const gone: Lane[] = [];
    await show({ solana: SOL, evm: EVM }, () => {}, (l) => gone.push(l));
    expect(q(".sg-menu")).toBeNull();
    const chips = host.querySelectorAll(".sg-chip");
    await click(chips[0]!);
    expect(q(".sg-menu")?.textContent).toContain("Phantom");
    expect(q(".sg-menu")?.textContent).toContain("BsdL…YxMX");
    await click(chips[1]!);
    expect(host.querySelectorAll(".sg-menu")).toHaveLength(1);
    expect(q(".sg-menu")?.textContent).toContain("EVM wallet");
    await click([...host.querySelectorAll(".sg-mi")].find((b) => b.textContent?.startsWith("Disconnect")) ?? null);
    expect(gone).toEqual(["evm"]);
    expect(q(".sg-menu")).toBeNull();
  });
  it("Copy address copies it and says so", async () => {
    const write = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    await show({ solana: SOL, evm: null });
    await click(q(".sg-chip"));
    await click([...host.querySelectorAll(".sg-mi")].find((b) => b.textContent?.startsWith("Copy")) ?? null);
    expect(write).toHaveBeenCalledWith(SOL);
    expect(q(".sg-menu")?.textContent).toContain("Copied");
  });
  it("Escape and a press outside close the menu", async () => {
    await show({ solana: SOL, evm: EVM });
    await click(q(".sg-chip"));
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(q(".sg-menu")).toBeNull();
    await click(q(".sg-chip"));
    await act(async () => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(q(".sg-menu")).toBeNull();
  });
  it("a wallet that disconnects takes its menu with it", async () => {
    await show({ solana: SOL, evm: EVM });
    await click(q(".sg-chip"));
    await show({ solana: null, evm: EVM });
    expect(q(".sg-menu")).toBeNull();
  });
});

describe("the wallet's own icon on the chips", () => {
  it("draws the connected wallet's icon, not a chain mark, and names the wallet on the chip", async () => {
    await showWith({ solana: SOL, evm: EVM }, { icons: { solana: SVG, evm: PNG } });
    const chips = host.querySelectorAll(".sg-chip");
    expect(chips[0]!.querySelector(".sg-wm img")?.getAttribute("src")).toBe(SVG);
    expect(chips[1]!.querySelector(".sg-wm img")?.getAttribute("src")).toBe(PNG);
    expect(chips[0]!.querySelector("img")?.getAttribute("alt")).toBe("");
    expect(chips[0]!.getAttribute("aria-label")).toBe("Phantom BsdL…YxMX");
    expect(host.querySelector(".sg-cm")).toBeNull();
  });
  it("draws the same icon at the head of the chip's menu", async () => {
    await showWith({ solana: null, evm: EVM }, { icons: { solana: null, evm: PNG } });
    await click(q(".sg-chip:not(.add)"));
    expect(q(".sg-menu-head .sg-wm img")?.getAttribute("src")).toBe(PNG);
    expect(q(".sg-menu-head .sg-cm")).toBeNull();
  });
  it("takes only data:image URLs: any other is the wallet glyph", async () => {
    for (const bad of ["https://cdn.example/w.png", "javascript:alert(1)", "data:text/html;base64,PGI+", ""]) {
      await showWith({ solana: SOL, evm: null }, { icons: { solana: bad, evm: null } });
      expect(q(".sg-chip:not(.add) img")).toBeNull();
      expect(q(".sg-chip:not(.add) .sg-wm.glyph svg")).not.toBeNull();
    }
  });
  it("is the wallet glyph with no icon, and when the image does not load", async () => {
    await showWith({ solana: SOL, evm: EVM });
    expect(host.querySelectorAll(".sg-chip .sg-wm.glyph")).toHaveLength(2);
    await showWith({ solana: SOL, evm: null }, { icons: { solana: PNG, evm: null } });
    const img = q(".sg-chip:not(.add) img") as HTMLImageElement;
    await act(async () => { img.dispatchEvent(new Event("error")); });
    expect(q(".sg-chip:not(.add) img")).toBeNull();
    expect(q(".sg-chip:not(.add) .sg-wm.glyph")).not.toBeNull();
  });
});

describe("the bar asks only for the wallets the route needs", () => {
  it("one EVM wallet on Rome to an AggLayer chain: no add-chip, no Connect Solana", async () => {
    await showWith({ solana: null, evm: EVM }, { lanes: ["evm"] });
    expect(q(".sg-add")).toBeNull();
    expect(host.textContent).not.toContain("Connect Solana");
  });
  it("the chip menu keeps an optional Connect Solana wallet item that asks for Solana only", async () => {
    const asked: Lane[][] = [];
    await showWith({ solana: null, evm: EVM }, { lanes: ["evm"] }, (k) => asked.push(k));
    await click(q(".sg-chip"));
    const item = [...host.querySelectorAll(".sg-mi")].find((b) => b.textContent?.startsWith("Connect Solana wallet"));
    expect(item).toBeTruthy();
    await click(item ?? null);
    expect(asked).toEqual([["solana"]]);
    expect(q(".sg-menu")).toBeNull();
  });
  it("a Solana route with only an EVM wallet shows the Solana add-chip and no menu item for it", async () => {
    await showWith({ solana: null, evm: EVM }, { lanes: ["solana", "evm"] });
    expect(q(".sg-chip.add")).not.toBeNull();
    await click(q(".sg-chip:not(.add)"));
    expect([...host.querySelectorAll(".sg-mi")].some((b) => b.textContent?.startsWith("Connect"))).toBe(false);
  });
  it("the first Connect lists only the needed kinds", async () => {
    const asked: Lane[][] = [];
    await showWith({ solana: null, evm: null }, { lanes: ["evm"] }, (k) => asked.push(k));
    await click(q(".sg-connect"));
    expect(asked).toEqual([["evm"]]);
  });
  it("a Solana wallet alone on a Rome route still shows its chip, and the EVM wallet is asked for", async () => {
    await showWith({ solana: SOL, evm: null }, { lanes: ["evm"] });
    expect(q(".sg-chip:not(.add)")).not.toBeNull();
    expect(q(".sg-chip.add")).not.toBeNull();
  });
  it("the add-chip for a missing wallet shows the generic wallet glyph, never a chain mark, and still names the kind", async () => {
    await showWith({ solana: SOL, evm: null });
    const evmAdd = q(".sg-chip.add")!;
    expect(evmAdd.getAttribute("aria-label")).toBe("Connect EVM wallet");
    expect(evmAdd.querySelector(".sg-wm.glyph svg")).not.toBeNull();
    expect(evmAdd.querySelector(".sg-cm")).toBeNull();
    expect(evmAdd.querySelector("img")).toBeNull();
    expect(q(".sg-connect.dt")?.textContent).toBe("Connect EVM");
    await showWith({ solana: null, evm: EVM });
    const solAdd = q(".sg-chip.add")!;
    expect(solAdd.getAttribute("aria-label")).toBe("Connect Solana wallet");
    expect(solAdd.querySelector(".sg-wm.glyph svg")).not.toBeNull();
    expect(solAdd.querySelector(".sg-cm")).toBeNull();
    expect(q(".sg-connect.dt")?.textContent).toBe("Connect Solana");
  });
});
