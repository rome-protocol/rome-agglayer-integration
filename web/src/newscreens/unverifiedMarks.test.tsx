// the Unverified tag and the look-alike line wherever a token's symbol is drawn before the person sends or pays: the bridge card's pills, the picker's paste card.
// (The Activity token menu and the Add a token mint card are in activityFilters.mounted.test.tsx and addBox.mounted.test.tsx.)
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import { FoundCard } from "./TokenPicker";
import { NewScreens } from "./NewScreens";
import { lookOfPasted } from "./lookalike";

const noop = () => {};
const DETAILS = "tokenDetails";
const plain = (h: string): string => h.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const ZERO = "0x0000000000000000000000000000000000000000";
const chain = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const rome = chain({ networkId: 1, name: "Rome Hadrian", kind: "rome", chainId: 100 });
const eth = chain({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", chainId: 11155111 });
const token = (o: Partial<TokenEntry> & Pick<TokenEntry, "symbol" | "address">): TokenEntry => ({ mint: `Mint${o.address}`, name: o.symbol, decimals: 6, originNetwork: 0, originToken: o.address, ...o });
const real = token({ symbol: "USDT", address: "0xaa", verified: true });
const fake = token({ symbol: "USDT", address: "0xbb", name: "Fake Tether" });
const coin = token({ symbol: "ETH", address: "0xee", originToken: ZERO, decimals: 18 });

const screen = (tokens: Array<TokenEntry>, mint: string, over: Record<string, unknown> = {}, details = true) => plain(renderToStaticMarkup(<NewScreens {...({
  tab: "bridge", chains: [rome, eth], tokens, loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true, ...(details ? { [DETAILS]: true } : {}) } }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "toRome", romeSide: "rome", otherId: 0, mint, amount: "", balance: null, quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop, ...over,
} as unknown as ComponentProps<typeof NewScreens>)} />));

describe("the bridge card's pills", () => {
  it("tag an unverified token, and name the verified token its symbol copies, on both pills", () => {
    const out = screen([real, fake], fake.mint);
    expect(out.match(/Unverified/g)).toHaveLength(2);
    expect(out.match(/Not the verified USDT\./g)).toHaveLength(2);
  });
  it("tag nothing for a verified token, a chain coin, or with details off", () => {
    expect(screen([real, fake], real.mint)).not.toContain("Unverified");
    expect(screen([real, coin], coin.mint)).not.toContain("Unverified");
    expect(screen([real, fake], fake.mint, {}, false)).not.toContain("Unverified");
  });
  it("tag a pasted token Solgate has not seen, by its symbol", () => {
    const found = { address: "0xcc", name: "Copy", symbol: "USDT", decimals: 6, balance: null };
    const out = screen([real], real.mint, { pasted: { found, chain: eth } });
    expect(out).toContain("Unverified");
    expect(out).toContain("Not the verified USDT.");
  });
  it("tag no pasted chain coin", () => {
    const found = { address: ZERO, name: "Ether", symbol: "ETH", decimals: 18, balance: null };
    expect(screen([real], real.mint, { pasted: { found, chain: eth } })).not.toContain("Unverified");
  });
});

describe("the pill's tag stays whole and is announced", () => {
  const html = (tokens: Array<TokenEntry>, mint: string) => renderToStaticMarkup(<NewScreens {...({
    tab: "bridge", chains: [rome, eth], tokens, loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true, [DETAILS]: true } }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
    ethereumChainId: 11155111, romeChainId: 100, direction: "toRome", romeSide: "rome", otherId: 0, mint, amount: "", balance: null, quote: { kind: "idle" }, error: null, busy: false,
    onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
  } as unknown as ComponentProps<typeof NewScreens>)} />);
  it("draws the tag outside the symbol's clipped line", () => {
    const out = html([real, fake], fake.mint);
    expect(out).not.toMatch(/<b>[^<]*<span class="sg-tag unv">/);
    expect(out.match(/<\/b><span class="sg-tag unv">Unverified<\/span>/g)).toHaveLength(2);
  });
  it("puts the unverified state in the pill's accessible name, and only for an unverified token", () => {
    expect(html([real, fake], fake.mint).match(/aria-label="USDT, unverified on [^"]*\. Change"/g)).toHaveLength(2);
    expect(html([real, fake], real.mint)).not.toContain("unverified on");
  });
});

describe("the picker's paste card", () => {
  const found = { address: "0xcc", name: "Copy", symbol: "USDT", decimals: 6, balance: null };
  const card = (look: ComponentProps<typeof FoundCard>["look"]) => plain(renderToStaticMarkup(<FoundCard found={found} chain={eth} tag={{ kind: "other", chain: eth }} rome="Rome Hadrian" onUse={noop} {...(look ? { look } : {})} />));
  it("shows the tag and the look-alike line it is given", () => {
    const out = card(lookOfPasted([real], true, found.address, found.symbol));
    expect(out).toContain("Unverified");
    expect(out).toContain("Not the verified USDT.");
  });
  it("shows neither when it is given none", () => {
    expect(card(undefined)).not.toContain("Unverified");
  });
  it("lookOfPasted never tags a chain coin, and says nothing with details off", () => {
    expect(lookOfPasted([real], true, ZERO, "ETH").unverified).toBe(false);
    expect(lookOfPasted([real], false, found.address, "USDT").unverified).toBe(false);
  });
});
