// The wallets are in the top bar (one Connect, one chooser, two chips), and the boxes keep only the balance.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import type { NewScreensProps } from "./BridgeCard";
import { NewScreens } from "./NewScreens";
import { WalletBar } from "./WalletBar";

const noop = () => {};
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");

const bar = (wallets: { solana: string | null; evm: string | null }) => renderToStaticMarkup(<WalletBar wallets={wallets} names={{ solana: null, evm: null }} onConnect={noop} onDisconnect={noop} />);

describe("the wallets in the top bar", () => {
  it("is one Connect while no wallet is connected", () => {
    const out = bar({ solana: null, evm: null });
    expect(out.match(/class="sg-connect/g)).toHaveLength(1);
    expect(out).toContain('aria-label="Connect a wallet"');
    expect(out).not.toContain("sg-chip");
  });
  it("is two chips once both are connected, Solana first, each with its mark, address and dot", () => {
    const out = bar({ solana: SOL, evm: EVM });
    const sol = out.indexOf('aria-label="Solana wallet BsdL…YxMX"');
    const evm = out.indexOf('aria-label="EVM wallet 0x5667…e597"');
    expect(sol).toBeGreaterThan(-1);
    expect(evm).toBeGreaterThan(sol);
    expect(out).toContain('<span class="addr">BsdL…YxMX</span>');
    expect(out).not.toContain("sg-connect");
  });
  it("is one chip and an add-chip for the missing side, in the place of that side (Solana first)", () => {
    const evmOnly = bar({ solana: null, evm: EVM });
    expect(evmOnly.indexOf("Connect Solana")).toBeLessThan(evmOnly.indexOf('aria-label="EVM wallet'));
    expect(evmOnly).toContain('aria-label="Connect Solana wallet"');
    const solOnly = bar({ solana: SOL, evm: null });
    expect(solOnly.indexOf('aria-label="Solana wallet')).toBeLessThan(solOnly.indexOf("Connect EVM"));
    expect(solOnly).toContain('aria-label="Connect EVM wallet"');
  });
  it("keeps its menu out of sight until a chip is pressed", () => {
    expect(bar({ solana: SOL, evm: EVM })).not.toContain("Copy address");
  });
  it("draws the chips as marks and a dot on a phone, the add-chip with a plus, and the receiving address on the To row", () => {
    expect(css).toContain(".sg-wallets .sg-chip .addr { display: none; }");
    expect(css).toMatch(/\.sg-wallets \.sg-chip\.add \{ display: inline-flex; \}/);
    expect(css).toMatch(/\.sg-rcv \{ display: inline-flex;/);
  });
  it("shows the receiving address at every width: the base rule draws it and no media query hides it", () => {
    expect(css).not.toMatch(/\.sg-rcv \{ display: none/);
    const queries = css.match(/@media[^{]*\{[\s\S]*?\n\}/g) ?? [];
    for (const q of queries) expect(q).not.toMatch(/\.sg-rcv \{ display: none/);
  });
  it("keeps the bar on one row only from 900 px, where the logo, four tabs, network and two chips fit; below it the pages have a row of their own", () => {
    expect(css).toMatch(/@media \(min-width: 900px\) \{\s*\.sg-nav-in \{ flex-wrap: nowrap;/);
    expect(css).not.toContain("@media (min-width: 941px)");
    expect(css).toContain("@media (min-width: 641px) and (max-width: 899px)");
  });
  it("keeps logo, network and wallets on one phone row at 390 and 360 px", () => {
    expect(css).toMatch(/\.sg-connect \{ padding: 5px 10px; font-size: 13px;/);
    const narrow = css.slice(css.indexOf("@media (max-width: 380px)"));
    expect(narrow).toContain(".sg-net { padding: 4px 8px;");
    expect(narrow).toContain(".sg-wallets .sg-connect svg { display: none; }");
  });
});

const rome: ChainView = { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } };
const eth: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111 };
const token = { address: "0xabc0000000000000000000000000000000000001", mint: "So11111111111111111111111111111111111111112", symbol: "SOL", name: "Solana", decimals: 9 } as unknown as TokenEntry;
const page = (p: Partial<NewScreensProps> = {}) => renderToStaticMarkup(<NewScreens {...({
  tab: "bridge", chains: [rome, eth], ...Object.fromEntries([["tokens", [token]]]), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: token.mint, amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false, onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop, ...p,
} as NewScreensProps)} />);

describe("the boxes", () => {
  it("carry no Connect and no wallet chip of their own", () => {
    for (const out of [page(), page({ wallets: { solana: SOL, evm: EVM } })]) {
      const card = out.slice(out.indexOf('aria-label="Bridge form"'));
      expect(card).not.toContain("sg-nc");
      expect(card).not.toContain("sg-chip");
      expect(card).not.toContain(">Connect<");
    }
  });
  it("show the receiving wallet's address on the To label row (at every width: the bar's chips are marks)", () => {
    const out = page({ wallets: { solana: SOL, evm: EVM } });
    const to = out.slice(out.indexOf('aria-label="To"'));
    expect(to).toMatch(/<span class="sg-rcv">[\s\S]*?0x5667…e597<\/span>/);
    const from = out.slice(out.indexOf('aria-label="From"'), out.indexOf('aria-label="To"'));
    expect(from).not.toContain("sg-rcv");
  });
  it("draw the receiving wallet's own icon beside its address, never a chain mark", () => {
    const icon = "data:image/png;base64,iVBORw0KGgo=";
    const to = (out: string) => out.slice(out.indexOf('aria-label="To"'));
    const withIcon = page({ wallets: { solana: SOL, evm: EVM }, walletIcons: { solana: null, evm: icon } });
    const rcv = to(withIcon).match(/<span class="sg-rcv">[\s\S]*?<\/span>[\s\S]*?<\/span>/)?.[0] ?? "";
    expect(rcv).toContain(`<span class="sg-wm"`);
    expect(rcv).toContain(`src="${icon}"`);
    expect(rcv).not.toContain("sg-cm");
    const bare = to(page({ wallets: { solana: SOL, evm: EVM }, walletIcons: { solana: null, evm: null } }));
    expect(bare).toMatch(/<span class="sg-rcv"><span class="sg-wm glyph"/);
    for (const out of [to(withIcon), bare]) expect(out.match(/<span class="sg-rcv">[\s\S]*?0x5667/)?.[0] ?? "").not.toContain("sg-cm");
  });
  it("show the balance on the label row and Max beside it on the From box", () => {
    const out = page({ wallets: { solana: SOL, evm: null }, balances: null, balance: 5_000_000_000n });
    expect(out).toContain("sg-max");
  });
});
