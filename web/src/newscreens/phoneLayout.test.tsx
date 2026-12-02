// The phone layout: one-row boxes with Max on the label row, one scrolling tab row with the guide's page in the footer, two-line Activity and Claim rows.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { agoOf } from "../status/model";
import { shortChain } from "./model";
import { NewScreens } from "./NewScreens";

const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const SOL_MINT = "So11111111111111111111111111111111111111112";
const catalog: TokenEntry[] = [{ address: "0xaa", mint: SOL_MINT, symbol: "wSOL", name: "Solana", decimals: 9, addedBy: "rome" }];
const noop = () => {};
const withTokens = (list: TokenEntry[]) => Object.fromEntries([["tokens", list]]) as Pick<ScreenProps, "tokens">;
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const base: ScreenProps = {
  tab: "bridge", chains, ...withTokens(catalog), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: SOL_MINT, amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
};
const page = (p: Partial<ScreenProps> = {}) => renderToStaticMarkup(<NewScreens {...base} {...p} />);
const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");

describe("Max is on the From label row, beside the balance", () => {
  const held = page({ wallets: { evm: null, solana: SOL }, balance: 5_000_000_000n });
  it("is a button of the label row, and the 25% and 50% shares are under the box", () => {
    const top = held.match(/<div class="sg-box-top"><span class="sg-mono-label">From<\/span>[\s\S]*?<\/div><\/div>/)?.[0] ?? "";
    expect(top).toContain('<button type="button" class="sg-max">Max</button>');
    expect(held.match(/>Max</g)).toHaveLength(1);
    expect(held).toContain(">25%<");
    expect(held).toContain(">50%<");
  });
  it("is not drawn for a zero balance or with no wallet", () => {
    expect(page({ wallets: { evm: null, solana: SOL }, balance: 0n })).not.toContain("sg-max");
    expect(page()).not.toContain("sg-max");
  });
  it("is the only button the phone keeps of the shares: the 25% and 50% row is hidden at 640 px and below", () => {
    expect(css).toMatch(/@media \(max-width: 640px\) \{[^@]*\.sg-pcts \{ display: none; \}/);
  });
});

describe("the pill names the chain without its leading 'Ethereum'", () => {
  it("writes Sepolia for Ethereum Sepolia and keeps Ethereum and the other names", () => {
    expect(shortChain("Ethereum Sepolia")).toBe("Sepolia");
    expect(shortChain("Ethereum")).toBe("Ethereum");
    expect(shortChain("Rome Hadrian")).toBe("Rome Hadrian");
    expect(shortChain("Katana Bokuto")).toBe("Katana Bokuto");
  });
  it("is the pill's second line, while the button's label keeps the whole name", () => {
    const out = page({ direction: "toRome" });
    expect(out).toContain("<small>on Sepolia</small>");
    expect(out).toContain('aria-label="wSOL on Ethereum Sepolia. Change"');
  });
});

describe("the tab row and the footer", () => {
  it("has the pages in the row (More last) and the guide's page in the footer, with no guide link in the bar", () => {
    const out = page();
    expect(out).toMatch(/<div class="sg-tabs">/);
    expect(out.match(/<nav class="sg-nav"[\s\S]*?<\/nav>/)?.[0]).not.toContain("How it works");
    expect(out).toContain('<footer class="sg-pagefoot"><a href="/how-it-works">How it works</a><a href="/terms">Terms of Use</a><a href="/risk">Risk Notice</a></footer>');
  });
  it("is one row of four tabs that do not shrink or wrap, spread across the width, with nothing scrolling sideways", () => {
    expect(css).toMatch(/@media \(max-width: 640px\) \{[^@]*\.sg-tabs \{[^}]*flex-wrap: nowrap;[^}]*justify-content: space-between;/);
    expect(css).not.toMatch(/@media \(max-width: 640px\) \{[^@]*\.sg-tabs \{[^}]*overflow-x/);
    expect(css).toMatch(/\.sg-tab \{ flex: none; white-space: nowrap;/);
  });
});

describe("how long ago", () => {
  const now = Date.parse("2026-11-16T12:00:00Z");
  const at = (ms: number) => new Date(now - ms).toISOString();
  const H = 3_600_000;
  it("is now under an hour, hours under a day, yesterday, then days", () => {
    expect(agoOf(at(20 * 60_000), now)).toBe("now");
    expect(agoOf(at(2 * H), now)).toBe("2 h ago");
    expect(agoOf(at(23 * H), now)).toBe("23 h ago");
    expect(agoOf(at(30 * H), now)).toBe("yesterday");
    expect(agoOf(at(50 * H), now)).toBe("2 d ago");
    expect(agoOf(at(5 * 24 * H), now)).toBe("5 d ago");
  });
  it("is the date after a month, and nothing for a time that cannot be read", () => {
    expect(agoOf(at(45 * 24 * H), now)).not.toMatch(/ago/);
    expect(agoOf(undefined, now)).toBe("");
    expect(agoOf("not a time", now)).toBe("");
  });
  it("is never in the future", () => {
    expect(agoOf(new Date(now + 5 * H).toISOString(), now)).toBe("now");
  });
});

describe("the rows are two lines", () => {
  it("lay the amount, tag and status on the first line and the route and time on the second, in sans", () => {
    expect(css).toMatch(/\.sg-lrow\.two \{ display: flex; flex-direction: column;/);
    expect(css).toMatch(/\.two \.sg-amt \{ font-family: var\(--sans\); font-weight: 700; font-size: 15px;/);
    expect(css).toMatch(/\.two \.sg-glyph \{ width: 18px; height: 18px; \}/);
  });
});

describe("the Claim row's button on a phone", () => {
  it("is put beside the two lines at every width the phone rule (max 640 px) does not cover, with no gap, so the phone's rule sends it under them and the chain is not cut", () => {
    const sel = ".sg-lrow.two.claim.mk > .sg-actcell";
    expect(css.split(`${sel} {`)).toHaveLength(2);
    const at = css.indexOf(`${sel} {`);
    const open = css.lastIndexOf("@media", at);
    expect(css.slice(open, css.indexOf("{", open))).toContain("not all and (max-width: 640px)");
    expect(css.slice(open, at)).not.toMatch(/\n\}\n/);
    expect(css).toMatch(/@media \(max-width: 640px\) \{[^@]*\.sg-lrow\.two\.claim > \.sg-actcell \{ grid-column: 1 \/ -1; grid-row: 3;/);
  });
});
