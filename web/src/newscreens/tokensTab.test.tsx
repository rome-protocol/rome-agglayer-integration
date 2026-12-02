// The Tokens tab behind its switch (tokensPage, AGGLAYER_TOKENS_PAGE): ON adds the tab to the bar and ?tab=tokens opens it; OFF has no tab and ?tab=tokens is the Bridge. Also the address, the title and the guide bar's link.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BridgeStateValue } from "../app/BridgeState";
import { loadSwitches, type ChainView, type Switches, type TokenEntry } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { replaceTab, shownTab, tabHref, tabOf, TAB_LINKS, TAB_TITLES, tokensOn } from "../app/tabUrl";
import { BridgeStateProvider } from "../app/BridgeState";
import { GuidePageView } from "../guide/GuidePage";
import { NewScreens } from "./NewScreens";

const chains: ChainView[] = [
  { networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null },
];
const dai: TokenEntry = { address: "0x00000000000000000000000000000000000000a1", mint: "DaiMint11111111111111111111111111111111111111", symbol: "DAI", name: "Dai (Rome)", decimals: 18, verified: true };
const tokens: Array<TokenEntry> = [dai];
const PAGE = "tokensPage";
const DETAILS = "tokenDetails";
const ON = { [PAGE]: true } as const;
const ready = (switches: Partial<Switches>): BridgeStateValue => ({ kind: "ready", switches: { outbound: true, inbound: true, ...switches } });
const noop = () => {};
const base: ScreenProps = {
  tab: "tokens", chains, tokens, loadFailed: false, bridge: ready({ ...ON, [DETAILS]: true }), wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: null, amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
};
const html = (over: Partial<ScreenProps>) => renderToStaticMarkup(<NewScreens {...base} {...over} />);
const bar = (out: string) => out.match(/<nav class="sg-nav"[\s\S]*?<\/nav>/)?.[0] ?? "";

describe("the switch ON", () => {
  it("puts Tokens in the bar's More menu, and opens the tab (More is the current tab)", () => {
    const out = html({});
    expect([...bar(out).matchAll(/<button[^>]*class="sg-tab"[^>]*>([^<]*)/g)].map((m) => m[1])).toEqual(["Bridge", "Claim", "Activity", "More"]);
    expect(bar(out)).toMatch(/<button[^>]*aria-current="page"[^>]*>More</);
    expect(out).toContain('aria-label="Tokens"');
    expect(out).toMatch(/<h1[^>]*>Tokens\.<\/h1>/);
    expect(out).toContain("Dai");
  });
  it("keeps More closed on every other tab, and More is current on the Add a token tab too", () => {
    for (const tab of ["bridge", "claim", "activity", "add"] as const) expect(bar(html({ tab })), tab).toContain('aria-haspopup="menu" aria-expanded="false"');
    expect(bar(html({ tab: "add" }))).toMatch(/<button[^>]*aria-current="page"[^>]*>More</);
    expect(bar(html({ tab: "bridge" }))).not.toMatch(/<button[^>]*aria-current="page"[^>]*>More</);
  });
  it("waits with Loading… while the switches are read, and has no tab in the bar yet", () => {
    const out = html({ bridge: { kind: "loading" } });
    expect(out).toContain("Loading…");
    expect(out).toMatch(/<h1[^>]*>Tokens\.<\/h1>/);
    expect(bar(out)).not.toContain(">Tokens<");
  });
});

describe("the switch OFF", () => {
  it("has no Tokens tab on any page", () => {
    for (const tab of ["bridge", "claim", "activity", "add"] as const) expect(bar(html({ tab, bridge: ready({}) })), tab).not.toContain("Tokens");
  });
  it("opens the Bridge for ?tab=tokens, with the switch off or the switches unreadable", () => {
    for (const bridge of [ready({}), { kind: "failed" } as const]) {
      const out = html({ bridge });
      expect(out, bridge.kind).not.toMatch(/<h1[^>]*>Tokens\.<\/h1>/);
      expect(bar(out), bridge.kind).not.toContain(">Tokens<");
      expect(bar(out), bridge.kind).toMatch(/<button[^>]*aria-current="page"[^>]*>Bridge</);
    }
  });
  it("counts only a switch that says true", () => {
    expect(tokensOn(ready(ON))).toBe(true);
    expect(tokensOn(ready({}))).toBe(false);
    expect(tokensOn({ kind: "loading" })).toBe(false);
    expect(tokensOn({ kind: "failed" })).toBe(false);
    expect(shownTab("tokens", ready({}))).toBe("bridge");
    expect(shownTab("tokens", { kind: "failed" })).toBe("bridge");
    expect(shownTab("tokens", { kind: "loading" })).toBe("tokens");
    expect(shownTab("tokens", ready(ON))).toBe("tokens");
    for (const t of ["claim", "activity", "add", "bridge"] as const) expect(shownTab(t, ready({}))).toBe(t);
  });
});

describe("the switches answer", () => {
  const answer = (body: object) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  it("reads tokensPage only when it is exactly true", async () => {
    expect((await loadSwitches(answer({ outbound: true, inbound: true, ...ON }))).tokensPage).toBe(true);
    for (const v of [false, "true", 1, null]) expect((await loadSwitches(answer({ outbound: true, inbound: true, [PAGE]: v }))).tokensPage, String(v)).toBeUndefined();
    expect((await loadSwitches(answer({ outbound: true, inbound: true }))).tokensPage).toBeUndefined();
  });
});

describe("the address and the title", () => {
  it("?tab=tokens is the tab, TAB_LINKS and the title name it, and the Bridge has no ?tab", () => {
    expect(tabOf("?tab=tokens")).toBe("tokens");
    expect(tabOf("?tab=nope")).toBe("bridge");
    expect(TAB_LINKS.tokens).toBe("/?tab=tokens");
    expect(TAB_TITLES.tokens).toBe("Tokens · Solgate");
    expect(tabHref("tokens", "/?transfer=abc")).toBe("/?transfer=abc&tab=tokens");
    expect(tabHref("bridge", "/?tab=tokens")).toBe("/");
  });
  it("replaceTab swaps the entry in place and leaves the history as long as it was", () => {
    const replace = vi.fn();
    const push = vi.fn();
    vi.stubGlobal("window", { location: { pathname: "/", search: "?tab=tokens", hash: "" }, history: { replaceState: replace, pushState: push } });
    replaceTab("bridge");
    expect(replace).toHaveBeenCalledWith(null, "", "/");
    expect(push).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
  it("BridgeApp tells the page the tab it shows, and every tab's title", () => {
    const src = readFileSync(join(import.meta.dirname, "..", "app", "BridgeApp.tsx"), "utf8");
    expect(src).toContain("const tab = shownTab(asked, bridge);");
    expect(src).toContain("document.title = tab === \"bridge\" ? firstTitle.current : TAB_TITLES[tab];");
  });
});

describe("the guide's bar", () => {
  it("has no Tokens link before the switches say so (the page reads them, as every page does)", () => {
    expect(bar(renderToStaticMarkup(<GuidePageView chains={chains} />))).not.toContain("Tokens");
    expect(bar(renderToStaticMarkup(<BridgeStateProvider><GuidePageView chains={chains} /></BridgeStateProvider>))).not.toContain("Tokens");
  });
});
