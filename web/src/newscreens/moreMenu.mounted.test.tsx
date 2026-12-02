// @vitest-environment jsdom
// The bar's More menu: it holds Tokens (with its switch on), Add a token and the Theme choice, opens under its own button, and closes on Escape, on a press outside and on a choice.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { NewScreens } from "./NewScreens";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const none: never[] = [];
const SWITCH = "tokensPage";
const on = (tokens: boolean) => ({ [SWITCH]: tokens });
const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 },
];
const props = (o: { tab?: string; withTokens?: boolean; onTab?: (t: string) => void } = {}) => ({
  tab: o.tab ?? "bridge", chains, ...Object.fromEntries([["tokens", none]]), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true, ...on(o.withTokens ?? false) } }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: "", amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false, onTab: o.onTab ?? (() => {}), onDirection: () => {}, onRomeSide: () => {}, onOther: () => {}, onMint: () => {}, onAmount: () => {}, onAction: () => {},
}) as unknown as ComponentProps<typeof NewScreens>;

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });
const more = () => host.querySelector<HTMLButtonElement>(".sg-moretab > button")!;
const menu = () => host.querySelector<HTMLElement>('.sg-moretab [role="menu"]');
const lines = () => [...host.querySelectorAll<HTMLElement>('.sg-moretab [role="menuitem"]')].map((e) => e.textContent);

describe("the More menu", () => {
  it("is the last tab, opens under its own button (inside its wrapper, not at the row's edge) and lists Add a token, and Tokens only with its switch on", async () => {
    await act(async () => root.render(<NewScreens {...props()} />));
    expect(menu()).toBeNull();
    expect(more().getAttribute("aria-haspopup")).toBe("menu");
    expect(more().getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector(".sg-tabs")?.lastElementChild).toBe(more().parentElement);
    await act(async () => more().click());
    expect(more().getAttribute("aria-expanded")).toBe("true");
    expect(menu()?.parentElement).toBe(more().parentElement);
    expect(lines()).toEqual(["Add a token"]);
    await act(async () => root.render(<NewScreens {...props({ withTokens: true })} />));
    expect(lines()).toEqual(["Tokens", "Add a token"]);
  });
  it("goes to the page a line names and closes", async () => {
    const seen: string[] = [];
    await act(async () => root.render(<NewScreens {...props({ withTokens: true, onTab: (t) => seen.push(t) })} />));
    await act(async () => more().click());
    await act(async () => host.querySelectorAll<HTMLElement>('.sg-moretab [role="menuitem"]')[0]!.click());
    expect(seen).toEqual(["tokens"]);
    expect(menu()).toBeNull();
  });
  it("closes on Escape (focus back on More) and on a press outside it", async () => {
    await act(async () => root.render(<NewScreens {...props()} />));
    await act(async () => more().click());
    await act(async () => { menu()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(more());
    await act(async () => more().click());
    await act(async () => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(menu()).toBeNull();
  });
  it("is the current tab while a page of its menu is shown, and not otherwise", async () => {
    await act(async () => root.render(<NewScreens {...props({ tab: "add" })} />));
    expect(more().getAttribute("aria-current")).toBe("page");
    await act(async () => root.render(<NewScreens {...props({ tab: "claim" })} />));
    expect(more().getAttribute("aria-current")).toBeNull();
  });
  it("opens at the left of its button on a wide screen and at its right edge on a phone (never at the row's left edge)", () => {
    const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
    expect(css).toMatch(/\.sg-moretab \{ position: relative;/);
    expect(css).toMatch(/\.sg-moretab-menu \{ left: 0; right: auto; top: calc\(100% \+ 6px\);/);
    expect(css).toMatch(/@media \(max-width: 640px\) \{[^@]*\.sg-menu\.sg-moretab-menu \{ left: auto; right: 0; \}/);
  });
});
