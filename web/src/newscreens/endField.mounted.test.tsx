// @vitest-environment jsdom
// The From and To fields of the Messages form (messagesScreens): the app's own chain picker (the Bridge's tiles, marks, search and dialog) in place of a native dropdown.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EndField } from "./EndField";
import type { EndEntry } from "./EndChoice";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); document.body.style.overflow = ""; });

const entry = (key: string, name: string, over: Partial<EndEntry> = {}): EndEntry => ({ key, name, chain: { kind: "agglayer", name }, ...over });
const FEW = [entry("0", "Ethereum Sepolia", { chain: { kind: "ethereum", name: "Ethereum Sepolia" }, sub: "EVM wallets" }), entry("74", "Rome Hadrian", { chain: { kind: "rome", name: "Rome Hadrian" } }), entry("37", "Katana Bokuto")];
const MANY = Array.from({ length: 8 }, (_, i) => entry(String(i), `Chain ${["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta"][i]}`));

const mount = async (over: Partial<Parameters<typeof EndField>[0]> = {}) => {
  const onPick = vi.fn();
  await act(async () => root.render(<EndField label="From" title="Message from." entries={FEW} picked="0" onPick={onPick} {...over} />));
  return onPick;
};
const field = () => host.querySelector<HTMLButtonElement>("button.sg-endbtn")!;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const tiles = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] .sg-tile')];
const press = (el: Element) => act(async () => { (el as HTMLElement).click(); });

describe("the field", () => {
  it("shows the chosen chain's mark, its name and its small line, with a chevron, under its label", async () => {
    await mount();
    expect(host.querySelector(".sg-mono-label")?.textContent).toBe("From");
    expect(field().querySelector(".sg-cm")).not.toBeNull();
    expect(field().querySelector("b")?.textContent).toBe("Ethereum Sepolia");
    expect(field().querySelector("small")?.textContent).toBe("EVM wallets");
    expect(field().querySelector("svg")).not.toBeNull();
    expect(field().getAttribute("aria-label")).toBe("From: Ethereum Sepolia, EVM wallets");
    expect(field().getAttribute("aria-haspopup")).toBe("dialog");
  });
  it("shows no small line for a chain that has none, and its label is the name alone", async () => {
    await mount({ picked: "74" });
    expect(field().querySelector("small")).toBeNull();
    expect(field().getAttribute("aria-label")).toBe("From: Rome Hadrian");
  });
  it("is disabled while a send is under way", async () => {
    await mount({ disabled: true });
    expect(field().disabled).toBe(true);
    await press(field());
    expect(dialog()).toBeNull();
  });
});

describe("the dialog", () => {
  it("opens on a click with the field's title, and a tile for each chain with its mark, name and small line", async () => {
    await mount();
    await press(field());
    expect(dialog()?.querySelector("h2")?.textContent).toBe("Message from.");
    expect(tiles().map((t) => t.querySelector("b")?.textContent)).toEqual(["Ethereum Sepolia", "Rome Hadrian", "Katana Bokuto"]);
    expect(tiles()[0]!.querySelector("small")?.textContent).toBe("EVM wallets");
    expect(tiles().every((t) => t.querySelector(".sg-cm") !== null)).toBe(true);
    expect(tiles().map((t) => t.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
  });
  it("closes with Close, with Escape and with a click on the ground, picking nothing", async () => {
    const onPick = await mount();
    await press(field());
    await press(dialog()!.querySelector('button[aria-label="Close"]')!);
    expect(dialog()).toBeNull();
    await press(field());
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(dialog()).toBeNull();
    await press(field());
    await act(async () => { document.querySelector(".sg-veil")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
    expect(dialog()).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
  });
  it("a tile picks the chain and closes the dialog", async () => {
    const onPick = await mount();
    await press(field());
    await press(tiles()[2]!);
    expect(onPick).toHaveBeenCalledWith("37");
    expect(dialog()).toBeNull();
  });
  it("with more than six chains it shows the search box over a list of rows, not tiles, and the search narrows the list", async () => {
    const onPick = await mount({ entries: MANY, picked: "0" });
    await press(field());
    expect(tiles()).toHaveLength(0);
    const rows = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] .sg-crow')];
    expect(rows()).toHaveLength(8);
    const search = document.querySelector<HTMLInputElement>('[role="dialog"] .sg-chain-search input')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "ta"); search.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(rows().map((r) => r.querySelector(".name")?.textContent)).toEqual(["Chain Beta", "Chain Delta", "Chain Zeta", "Chain Eta", "Chain Theta"]);
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "zzz"); search.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("No chain matches that.");
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "gamma"); search.dispatchEvent(new Event("input", { bubbles: true })); });
    await press(rows()[0]!);
    expect(onPick).toHaveBeenCalledWith("2");
    expect(dialog()).toBeNull();
  });
  it("shows exactly six chains as tiles and seven as the search list", async () => {
    await mount({ entries: MANY.slice(0, 6) });
    await press(field());
    expect(tiles()).toHaveLength(6);
    await press(dialog()!.querySelector('button[aria-label="Close"]')!);
    await mount({ entries: MANY.slice(0, 7) });
    await press(field());
    expect(tiles()).toHaveLength(0);
    expect(document.querySelectorAll('[role="dialog"] .sg-crow')).toHaveLength(7);
  });
  it("in the list a row keeps its small line, so two Solana entries tell their Rome chains apart, and the search reads the name and the small line together", async () => {
    const sol = (key: string, rome: string) => entry(key, "Solana", { chain: { kind: "solana", name: "Solana" }, sub: `Solana wallets · ${rome}` });
    const onPick = await mount({ entries: [...MANY.slice(0, 5), sol("s74", "Rome Hadrian"), sol("s200", "Rome Rubicon")] });
    await press(field());
    const rows = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] .sg-crow')];
    expect(rows()).toHaveLength(7);
    expect(rows().slice(5).map((r) => r.querySelector(".sg-end-note")?.textContent)).toEqual(["Solana wallets · Rome Hadrian", "Solana wallets · Rome Rubicon"]);
    expect(rows().slice(0, 5).every((r) => r.querySelector(".sg-end-note") === null)).toBe(true);
    const search = document.querySelector<HTMLInputElement>('[role="dialog"] .sg-chain-search input')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "rubicon"); search.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(rows()).toHaveLength(1);
    await press(rows()[0]!);
    expect(onPick).toHaveBeenCalledWith("s200");
  });
  it("an entry that is not open reads Not yet open and cannot be picked, as a tile and as a row", async () => {
    const closed = [entry("0", "Ethereum Sepolia"), entry("sol", "Solana", { chain: { kind: "solana", name: "Solana" }, sub: "Solana wallets", closed: true })];
    const onPick = await mount({ entries: closed });
    await press(field());
    const tile = tiles()[1]!;
    expect(tile.disabled).toBe(true);
    expect(tile.textContent).toContain("Solana");
    expect(tile.querySelector("small")?.textContent).toBe("Not yet open");
    await press(tile);
    expect(onPick).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
    await press(dialog()!.querySelector('button[aria-label="Close"]')!);
    await mount({ entries: [...MANY, ...closed.slice(1)] });
    await press(field());
    const row = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] .sg-crow')].find((r) => r.querySelector(".name")?.textContent === "Solana")!;
    expect(row.disabled).toBe(true);
    expect(row.textContent).toContain("Not yet open");
    await press(row);
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe("the styles", () => {
  const css = readFileSync(join(import.meta.dirname, "messageSend.css"), "utf8");
  it("the field's and the dialog's own rules are under .sg-msg-send or .sg-end-pick, so no other picker draws differently", () => {
    const rules = css.split("\n").filter((l) => /\.sg-(endbtn|end-pick)\b/.test(l) && /\{/.test(l));
    expect(rules.length).toBeGreaterThan(3);
    expect(css).toContain(".sg-sides.sg-end-pick { padding-bottom: 22px; }");
    expect(rules.filter((l) => !/^(\.sg-msg-send \.sg-endbtn|\.sg-sides\.sg-end-pick|\.sg-end-pick)/.test(l))).toEqual([]);
  });
});
