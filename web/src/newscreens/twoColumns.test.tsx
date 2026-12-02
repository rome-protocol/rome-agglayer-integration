// @vitest-environment jsdom
// Add a token on a desktop screen (1024 px and wider) is two columns: on the left the box and the lists; on the right the card of the token picked. Below 1024 px it is one column: the list, or the card with the way back.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { TESTNET_SOLANA } from "../app/networkFixtures";
import type { AddViewProps } from "../addtoken/viewProps";
import { facts, OTHER } from "../addtoken/fixtures";
import { evmShown, FACTORY, ROME_NET } from "../setup/fixtures";
import { NewAddToken, NewAddTokenView, type RomeAccess } from "./AddPage";
import { useWide, WIDE_QUERY } from "./useWide";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};
const rome = (id: number, name: string): ChainView => ({ networkId: id, name, kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100 + id, explorerUrl: "https://rome.example" });
const alpha = rome(ROME_NET, "Rome Alpha");
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 };
/** What is in the left column and what is in the right. */
const columns = (html: string) => {
  const doc = document.createElement("div");
  doc.innerHTML = html;
  return { left: doc.querySelector(".sg-left"), right: doc.querySelector(".sg-pane"), doc };
};
const tok = (n: number) => ({ romeNetworkId: ROME_NET, originNetwork: 0, originToken: `0x${n.toString(16).padStart(40, "7")}`, address: `0x${(n + 4096).toString(16).padStart(40, "c")}`, name: `Token ${n}`, symbol: `TK${n}`, decimals: 18, state: "eligible" });

describe("a Solana token, on a wide screen", () => {
  const f = (over = {}) => ({ kind: "ready" as const, facts: facts({ mint: OTHER, name: "Samoyed Coin", symbol: "SAMO", decimals: 9, supply: "1000000000000000000", mintAuthority: null, freezeAuthority: null, ...over }) });
  const props: AddViewProps = {
    text: "", onText: noop, facts: { kind: "idle" }, solana: TESTNET_SOLANA, open: "open", wallets: { evm: null, solana: "SolWallet1111111111111111111111111111111111" },
    add: { kind: "idle" }, onAdd: noop, onConnect: noop, bridgeFailed: false, onBridgeIt: noop,
  };
  const saved = { favorites: [{ mint: OTHER, symbol: "SAMO", name: "Samoyed Coin" }], recent: [{ mint: "Mint2222222222222222222222222222222222222222", symbol: "BONK", name: "Bonk" }], onPickSaved: noop, onStar: noop, starred: new Set<string>() };
  const view = (p: Partial<AddViewProps> = {}) => columns(renderToStaticMarkup(<NewAddTokenView {...props} {...saved} wide {...p} />));
  it("has the mint box, Favorites and Recent on the left, and no pane on the right while nothing is pasted", () => {
    const { left, right, doc } = view();
    expect(doc.querySelector(".sg-two.solo")).toBeTruthy();
    expect(left?.querySelector('input[aria-label="Token mint address"]')).toBeTruthy();
    expect(left?.textContent).toContain("Favorites");
    expect(left?.textContent).toContain("Recent");
    expect(right).toBeFalsy();
  });
  it("keeps Favorites and Recent on the left once a mint is pasted, with its panel on the right", () => {
    const { left, right } = view({ text: OTHER, facts: f() });
    expect(left?.textContent).toContain("Favorites");
    expect(right?.textContent).toContain("SAMO");
    expect(right?.textContent).toContain("Decimals9");
    expect(right?.textContent).toContain("Add SAMO");
  });
  it("puts the answers to a paste on the right", () => {
    const bad = view({ text: "not a mint" });
    expect(bad.right?.textContent).toContain("Enter a valid Solana token address.");
    const closed = view({ open: "closed" });
    expect(closed.right?.textContent).toContain("Adding tokens is not open yet");
    expect(closed.left?.textContent).not.toContain("not open yet");
  });
  it("leaves the saved tokens alone while an add runs: a tap on one changes nothing, as the mint box is read-only then", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const onPickSaved = vi.fn();
    await act(async () => root.render(<NewAddTokenView {...props} {...saved} onPickSaved={onPickSaved} text={OTHER} facts={f()} add={{ kind: "signing", index: 1, total: 1, label: "Create", phase: "wallet" }} wide />));
    await act(async () => { (host.querySelector('.sg-left .sg-trow .sg-pick') as HTMLElement).click(); });
    expect(onPickSaved).not.toHaveBeenCalled();
    await act(async () => root.render(<NewAddTokenView {...props} {...saved} onPickSaved={onPickSaved} text={OTHER} facts={f()} wide />));
    await act(async () => { (host.querySelector('.sg-left .sg-trow .sg-pick') as HTMLElement).click(); });
    expect(onPickSaved).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
    host.remove();
  });
  it("is one column below 1024 px, with Favorites and Recent only under an empty box, as it was", () => {
    const one = renderToStaticMarkup(<NewAddTokenView {...props} {...saved} text={OTHER} facts={f()} />);
    expect(one).not.toContain("sg-two");
    expect(one).not.toContain("Favorites");
  });
});

describe("which screens are wide", () => {
  let host: HTMLElement;
  let root: Root;
  let listeners: ((e: { matches: boolean }) => void)[];
  let matches: boolean;
  const Probe = () => <span>{useWide() ? "wide" : "narrow"}</span>;
  beforeEach(() => {
    listeners = [];
    matches = false;
    vi.stubGlobal("matchMedia", (q: string) => ({ media: q, get matches() { return q === WIDE_QUERY && matches; }, addEventListener: (_: string, l: (e: { matches: boolean }) => void) => listeners.push(l), removeEventListener: (_: string, l: (e: { matches: boolean }) => void) => { listeners = listeners.filter((x) => x !== l); } }));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  it("is 1024 px and wider, followed as the window changes", async () => {
    expect(WIDE_QUERY).toBe("(min-width: 1024px)");
    await act(async () => root.render(<Probe />));
    expect(host.textContent).toBe("narrow");
    matches = true;
    await act(async () => { listeners.forEach((l) => l({ matches: true })); });
    expect(host.textContent).toBe("wide");
  });
  it("is narrow where the browser cannot say, and on the server", async () => {
    vi.stubGlobal("matchMedia", undefined);
    await act(async () => root.render(<Probe />));
    expect(host.textContent).toBe("narrow");
    expect(renderToStaticMarkup(<Probe />)).toBe("<span>narrow</span>");
  });
});

describe("the one box with its state, on a wide screen", () => {
  let host: HTMLElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal("matchMedia", (q: string) => ({ media: q, matches: q === WIDE_QUERY, addEventListener: noop, removeEventListener: noop }));
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      const u = new URL(String(input), "http://x");
      const json = (b: unknown) => ({ ok: true, status: 200, json: async () => b });
      if (u.pathname === "/v1/rome/tokens") return json({ romeNetworkId: ROME_NET, tokens: [tok(1), tok(2)], next: null, ready: true, indexedTo: 1, updatedAt: null, stale: false });
      if (u.pathname === "/v1/setup/steps") { const t = u.searchParams.get("romeToken")!; const m = [tok(1), tok(2)].find((x) => x.address === t)!; return json({ ...evmShown, romeNetwork: ROME_NET, romeToken: t, meta: { name: m.name, symbol: m.symbol, decimals: 18 }, origin: { network: 0, token: m.originToken } }); }
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { ((el as HTMLElement).matches(".sg-trow") ? (el as HTMLElement).querySelector<HTMLElement>(".sg-pick")! : (el as HTMLElement)).click(); }); await flush(); };
  const access: RomeAccess = { chains: [alpha, sepolia], romeId: null, tokens: [], walletNames: { evm: "MetaMask", solana: "Phantom" }, signers: { evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn() }, details: true, focus: null, onFocusUsed: noop, onSendToken: noop };
  it("keeps the list when a token is picked, swaps the card when another is, and has nothing to go back to", async () => {
    await act(async () => root.render(<NewAddToken add={{ state: { kind: "idle" }, start: noop, reset: noop, connect: noop }} solana={TESTNET_SOLANA} wallets={{ evm: "0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597", solana: null }} open="open" onBridgeIt={async () => true} rome={access} />));
    await flush();
    expect(host.querySelector(".sg-two.solo")).toBeTruthy();
    expect(host.querySelector(".sg-pane")).toBeNull();
    const rows = () => [...host.querySelectorAll(".sg-left .sg-trow")];
    expect(rows()).toHaveLength(2);
    await click(rows()[0]);
    expect(host.querySelector(".sg-pane")?.textContent).toContain("TK1");
    expect(rows()).toHaveLength(2);
    expect(rows()[0]?.classList.contains("picked")).toBe(true);
    await click(rows()[1]);
    expect(host.querySelector(".sg-pane")?.textContent).toContain("TK2");
    expect(host.querySelector(".sg-pane")?.textContent).not.toContain("TK1");
    expect(host.textContent).not.toContain("‹ Add a token");
    // Make it bridgeable to Solana runs the steps in the right column, not in a dialog over the page.
    await click([...host.querySelectorAll(".sg-pane button")].find((b) => b.textContent === "Make it bridgeable to Solana"));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector(".sg-pane")?.textContent).toContain("Making it bridgeable.");
    expect(host.querySelectorAll(".sg-left .sg-trow")).toHaveLength(2);
    // While the steps run the pick stays on the token being set up: another row changes neither the mark nor the card.
    await click(rows()[0]);
    expect(rows()[1]?.classList.contains("picked")).toBe(true);
    expect(rows()[0]?.classList.contains("picked")).toBe(false);
    expect(host.querySelector(".sg-pane")?.textContent).toContain("Making it bridgeable.");
    // No wallet popup opens by itself: the step has its own button, and the wallet is asked after the press.
    const sign = () => [...host.querySelectorAll(".sg-pane button")].find((b) => /^Sign in /.test(b.textContent ?? "") && !(b as HTMLButtonElement).disabled);
    for (let i = 0; i < 400 && !sign(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(host.querySelector(".sg-pane")?.textContent).toContain("Step 1 of 3: Begin");
    expect(access.signers.evmTx).not.toHaveBeenCalled();
    await click(sign());
    for (let i = 0; i < 400 && (access.signers.evmTx as ReturnType<typeof vi.fn>).mock.calls.length === 0; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(access.signers.evmTx).toHaveBeenCalledWith(expect.objectContaining({ to: FACTORY }));
  });
  it("on a phone is the list, or the card alone with the way back", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ media: q, matches: false, addEventListener: noop, removeEventListener: noop }));
    await act(async () => root.render(<NewAddToken add={{ state: { kind: "idle" }, start: noop, reset: noop, connect: noop }} solana={TESTNET_SOLANA} wallets={{ evm: "0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597", solana: null }} open="open" onBridgeIt={async () => true} rome={access} />));
    await flush();
    expect(host.querySelector(".sg-pane")).toBeNull();
    await click(host.querySelector(".sg-left .sg-trow"));
    expect(host.querySelector(".sg-left")).toBeNull();
    expect(host.querySelector(".sg-pane")?.textContent).toContain("‹ Add a token");
    await click([...host.querySelectorAll("button")].find((b) => b.textContent === "‹ Add a token"));
    expect(host.querySelector(".sg-pane")).toBeNull();
    expect(host.querySelectorAll(".sg-left .sg-trow")).toHaveLength(2);
  });
});

describe("the stylesheet", () => {
  const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
  it("lays the two columns out from 1024 px, as wide as the header's content, and keeps the panel in view while the list scrolls", () => {
    const m = css.match(/@media \(min-width: 1024px\) \{([\s\S]*?)\n\}/);
    expect(m).toBeTruthy();
    const wide = m![1]!;
    expect(wide).toMatch(/\.sg-two \{[^}]*display: grid[^}]*\}/);
    expect(wide).toMatch(/\.sg-two \{[^}]*max-width: 1120px[^}]*\}/);
    expect(wide).toMatch(/\.sg-pane \{[^}]*position: sticky[^}]*\}/);
    expect(css).toMatch(/\.sg-nav-in \{[^}]*max-width: 1120px/);
  });
  it("has no two columns below 1024 px", () => {
    expect(css.replace(/@media \(min-width: 1024px\) \{[\s\S]*?\n\}/, "")).not.toMatch(/\.sg-two \{[^}]*display: grid/);
  });
});
