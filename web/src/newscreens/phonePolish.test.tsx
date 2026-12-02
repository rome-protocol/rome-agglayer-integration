// @vitest-environment jsdom
// Phone polish: short token rows on a phone, an amount that wraps only at its decimal point, and thousands separators on the numbers the page only shows.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, QuoteView, TokenEntry } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { heldText } from "../app/balances";
import { rowAmount, rowAmountNote } from "./model";
import { transfer } from "../status/fixtures";
import { BridgeCard } from "./BridgeCard";
import { Flight } from "./Flight";
import { NewLists } from "./Lists";
import { AfterPoint, BREAK } from "./AmountField";
import { TokenPicker, type TokenPickerProps } from "./TokenPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const list = <T,>(...items: T[]): T[] => items;
const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
const phone = css.slice(css.indexOf("@media (max-width: 640px) {"));
const rule = (src: string, selector: string) => src.split("\n").find((l) => l.trim().startsWith(`${selector} {`)) ?? "";

const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const MINT = "Mint1111111111111111111111111111111111111111";
const ORIGIN = `0x${"7a1c".repeat(10)}`;
const rome: ChainView = { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null };
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } };
const token: TokenEntry = { address: "0xaa", mint: MINT, symbol: "USDT", name: "Tether USD", decimals: 18, addedBy: "rome", originNetwork: 0, originToken: ORIGIN, splDecimals: 9, adapter: "0xad" };
const noop = () => {};

describe("the token rows on a phone", () => {
  const sol = "Mint1111111111111111111111111111111111111111";
  const tokens: TokenEntry[] = [
    { address: "0x1", mint: sol, symbol: "wSOL", name: "Wrapped SOL", decimals: 9, addedBy: "rome", verified: true, evm: { "0": "0x00000000000000000000000000000000000000a1" } },
    { address: "0x2", mint: "Mint2222222222222222222222222222222222222222", symbol: "USDT", name: "Tether USD", decimals: 6, addedBy: "rome", originNetwork: 0, originToken: ORIGIN },
    { address: "0x3", mint: "Mint3333333333333333333333333333333333333333", symbol: "tJITO", name: "Jito test", decimals: 9, addedBy: "user" },
  ];
  const props = (over: Partial<TokenPickerProps> = {}): TokenPickerProps => ({
    title: "Send from.", side: { kind: "solana" }, romeSide: "solana", onRomeSide: noop, chains: [rome, sepolia], onOther: noop, tokens, mint: sol, onMint: noop,
    solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null,
    ethereumChainId: 11155111, onUseNew: noop, onAddToken: noop, onClose: noop, ...over,
  });
  const rows = (over: Partial<TokenPickerProps> = {}) => renderToStaticMarkup(<TokenPicker {...props(over)} />).split('class="sg-pick"').slice(1);
  const row = (list: string[], symbol: string) => list.find((r) => r.includes(`<b>${symbol}`) || r.includes(`<b><span class="sym">${symbol}<`))!;

  it("keeps the name in a part of its own and puts the rest of the line (the address or where it comes from) in another", () => {
    const list = rows();
    expect(row(list, "wSOL")).toContain('<small><span class="lead">Wrapped SOL</span><span class="rest"> · Mint…1111</span> <a ');
    expect(row(list, "USDT")).toContain('<small><span class="lead">Tether USD</span><span class="rest"> · from Ethereum Sepolia</span> <a ');
  });
  it("a token a person added has only its short address, and that stays the line a phone shows", () => {
    expect(row(rows(), "tJITO")).toContain('<small><span class="lead">Mint…3333</span> <a ');
    expect(row(rows(), "tJITO")).not.toContain("Jito test");
  });
  it("with details on, the way it came and the info icon are in the rest, never the name's part", () => {
    const list = rows({ details: true, tokens: [{ ...tokens[0]!, provenance: "Set up by a user" }] });
    const r = row(list, "wSOL");
    expect(r).toContain('<span class="lead">Wrapped SOL</span><span class="rest"> · Set up by a user</span>');
    expect(r).toContain('class="sg-info"');
    expect(r.indexOf('class="sg-info"')).toBeGreaterThan(r.indexOf('class="rest"'));
  });
  it("the files: under 640 px a row's grey line is one short line with an ellipsis, and the rest, the address link and the info icon are not drawn", () => {
    expect(rule(phone, ".sg-trow .text small")).toMatch(/white-space: nowrap/);
    expect(rule(phone, ".sg-trow .text small")).toMatch(/overflow: hidden/);
    expect(rule(phone, ".sg-trow .text small")).toMatch(/text-overflow: ellipsis/);
    const hidden = phone.split("\n").find((l) => l.includes(".sg-trow .text small .rest")) ?? "";
    expect(hidden).toContain(".sg-trow .text small a");
    // The info button is not hidden: it is the one control kept at the row's end on a phone.
    expect(hidden).not.toContain("sg-info");
    expect(hidden).toContain("display: none");
  });
  it("the files: on a phone the symbol's line does not wrap (the Verified mark is a small check), and the balance is a little smaller", () => {
    expect(rule(phone, ".sg-trow .held")).toContain("font-size: 12px");
  });
  it("a verified token's mark is a check with the word 'Verified' kept for screen readers, so a phone can show the check alone", () => {
    const list = rows({ details: true });
    const r = row(list, "wSOL");
    expect(r).toContain('<span class="sg-ver"><svg');
    expect(r).toContain('<span class="word">Verified</span>');
  });
  it("the files: a row's Verified pill is a bare check right after the symbol on every width (the word stays for screen readers), so a row is two lines", () => {
    expect(rule(css, ".sg-trow .sg-ver")).toMatch(/background: transparent/);
    expect(rule(css, ".sg-trow .sg-ver")).toMatch(/padding: 0/);
    expect(rule(css, ".sg-tp-toggle .sg-ver")).toMatch(/background: transparent/);
    const word = rule(css, ".sg-trow .sg-ver .word");
    expect(word).toMatch(/position: absolute/);
    expect(word).toMatch(/clip: rect\(0, 0, 0, 0\)/);
    expect(word).not.toMatch(/display: none/);
    expect(rule(phone, ".sg-trow .text b")).toContain("flex-wrap: wrap");
    expect(rule(phone, ".sg-trow .text b .sym")).toContain("white-space: nowrap");
    expect(rule(phone, ".sg-trow .text b .sg-tag")).toContain("white-space: nowrap");
    expect(row(rows({ details: true }), "wSOL")).toContain('<b><span class="sym">wSOL<span class="sg-ver">');
    expect(css).toMatch(/\.sg-trow \.text b \.sym \{ display: inline-flex/);
  });
  it("the About panel keeps the pill with its word: only the rows of a list (the picker, the Tokens page) draw the bare check", () => {
    expect(css).not.toMatch(/(^|\n)\.sg-ver \.word[^{]*\{[^}]*(position: absolute|display: none)/);
    expect(css).not.toMatch(/(^|\n)\.sg-fhead[^{]*\.sg-ver \.word/);
  });
  it("the desktop rows are not changed: the files hide nothing outside the phone block", () => {
    const desktop = css.slice(0, css.indexOf("@media (max-width: 640px) {"));
    expect(desktop).not.toMatch(/\.sg-trow \.text small \.rest[^{]*\{[^}]*display: none/);
  });
});

describe("an amount wraps only at its decimal point", () => {
  it("is the whole number, then the point and the decimals, as two parts that never break inside", () => {
    const out = renderToStaticMarkup(<AfterPoint text="12,345,678.123456789" />);
    expect(out).toBe('<span class="sg-whole">12,345,678</span><span class="sg-dec">.123456789</span>');
  });
  it("keeps a whole figure, and a figure with a point being typed, as one piece (the point is never alone), and leaves words as they are", () => {
    expect(renderToStaticMarkup(<AfterPoint text="25" />)).toBe('<span class="sg-whole">25</span>');
    expect(renderToStaticMarkup(<AfterPoint text="1,234,567" />)).toBe('<span class="sg-whole">1,234,567</span>');
    expect(renderToStaticMarkup(<AfterPoint text="12." />)).toBe('<span class="sg-whole">12.</span>');
    expect(renderToStaticMarkup(<AfterPoint text="Your tokens" />)).toBe("Your tokens");
    expect(renderToStaticMarkup(<AfterPoint text="—" />)).toBe("—");
  });
  it("the files: both parts are whole pieces of a line (they move down together, never split), and nothing in the figure breaks anywhere else", () => {
    const pieces = css.split("\n").find((l) => l.startsWith(".sg-whole")) ?? "";
    expect(pieces).toContain(".sg-dec");
    expect(pieces).toContain("display: inline-block");
    expect(pieces).toContain("max-width: 100%");
    expect(rule(css, ".sg-amount")).not.toContain("text-wrap: balance");
    expect(rule(css, ".sg-amount")).not.toContain("overflow-wrap: anywhere");
  });
});

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const props = (over: Partial<ScreenProps> = {}): ScreenProps => ({
  tab: "bridge", chains: [rome, sepolia], tokens: list(token), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: EVM, solana: SOL }, custom: null, evmChainId: 11155111,
  ethereumChainId: 11155111, romeChainId: 107, direction: "toRome", romeSide: "solana", otherId: 0, mint: MINT, amount: "", balance: null, quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop, ...over,
});
function Held({ p, start }: { p: ScreenProps; start: string }) {
  const [amount, setAmount] = useState(start);
  return <BridgeCard {...p} amount={amount} onAmount={setAmount} />;
}
const mount = async (p: ScreenProps, start = "") => { await act(async () => root.render(<Held key={start} p={p} start={start} />)); };
const input = () => document.body.querySelector<HTMLTextAreaElement>('[aria-label="Amount you send"]')!;
const mirror = () => document.body.querySelector<HTMLElement>(".sg-amount.mirror")!;
const toBox = () => document.body.querySelector<HTMLElement>('[aria-label="Amount you get"]')!;
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
const paste = async (text: string) => { await act(async () => { input().dispatchEvent(new Event("paste", { bubbles: true })); setter.call(input(), text); input().dispatchEvent(new Event("input", { bubbles: true })); }); };
const type = async (text: string) => { await act(async () => { setter.call(input(), text); input().dispatchEvent(new Event("input", { bubbles: true })); }); };
const cta = () => document.body.querySelector<HTMLButtonElement>("button.sg-cta")!;
const BIG = "12345678.123456789";
const GROUPED = "12,345,678.123456789";

describe("the From box", () => {
  it("shows what is typed as a two-part figure under the box, and the box itself keeps plain digits (a long one with an invisible break before its point, so the box wraps where the figure does)", async () => {
    await mount(props(), BIG);
    expect(input().value).toBe(BIG.replace(".", `${BREAK}.`));
    expect(input().value.replaceAll(BREAK, "")).toBe(BIG);
    expect(mirror().innerHTML).toBe('<span class="sg-whole">12345678</span><span class="sg-dec">.123456789</span>');
    expect(mirror().getAttribute("aria-hidden")).toBe("true");
  });
  it("no separator is added while typing", async () => {
    await mount(props());
    await type("1234567");
    expect(input().value).toBe("1234567");
    expect(mirror().textContent).toBe("1234567");
    await type("1234567.5");
    expect(input().value).toBe("1234567.5");
    expect(mirror().textContent).not.toContain(",");
  });
  it("takes a pasted amount with separators as the plain number it reads", async () => {
    await mount(props());
    await paste("12,345,678.123456789");
    expect(input().value.replaceAll(BREAK, "")).toBe(BIG);
    await paste(" 1,000 ");
    expect(input().value).toBe("1000");
  });
  it("a 25-digit amount is shown whole (never cut) and called too large", async () => {
    await mount(props({ balance: null }), "1234567890123456789012345");
    expect(mirror().textContent).toBe("1234567890123456789012345");
    expect(input().value).toBe("1234567890123456789012345");
    expect(document.body.querySelector(".sg-cta")?.textContent).toBe("Amount too large");
    expect(document.body.querySelector(".sg-problem")).toBeNull(); // the button says it once
  });
  it("the files: the box lies over the figure with its text clear, so the figure alone is drawn", () => {
    expect(css).toMatch(/textarea\.sg-amount \{[^}]*color: transparent/);
    expect(css).toMatch(/textarea\.sg-amount \{[^}]*position: absolute/);
    expect(rule(css, ".sg-amount-label")).toContain("position: relative");
  });
});

describe("the numbers the page only shows carry thousands separators", () => {
  const quote = (): QuoteView => ({
    direction: "in", amount: "12345678123456789000000000", token: { address: ORIGIN, symbol: "USDT", decimals: 18, originNetwork: 0, originToken: ORIGIN },
    source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Test Chain" }, sourceGas: null, claimCost: null, unavailable: {}, steps: null, etaSeconds: 1080, stale: false,
  });
  const step = { id: "s1", kind: "evm-tx" as const, chain: "Ethereum Sepolia", networkId: 0, to: "0xaa", data: "0x", value: "0", label: "Send", oneTime: false, skipIf: null };
  const ready = { kind: "ready" as const, quote: { ...quote(), steps: [step] }, amount: BIG, symbol: "USDT" };
  it("the To amount, whole part and decimals as two parts, the text with commas", async () => {
    await mount(props(), BIG);
    expect(toBox().textContent).toBe(GROUPED);
    expect(toBox().innerHTML).toBe('<span class="sg-whole">12,345,678</span><span class="sg-dec">.123456789</span>');
    expect(toBox().closest<HTMLElement>(".sg-amount-label")?.style.getPropertyValue("--n")).toBe(String(GROUPED.length));
  });
  it("tells the frame how long its widest part is, so a whole number wider than a line shrinks the figure and is not broken", async () => {
    const frame = () => toBox().closest<HTMLElement>(".sg-amount-label")!.style;
    await mount(props(), BIG);
    expect(frame().getPropertyValue("--p")).toBe("10");
    await mount(props(), "123456789012345678901234.123456789");
    expect(frame().getPropertyValue("--p")).toBe(String("123,456,789,012,345,678,901,234".length));
    await mount(props(), "5");
    expect(frame().getPropertyValue("--p")).toBe("1");
    expect(css).toMatch(/\.sg-amount \{[^}]*font-size: max\(11px, min\(/);
  });
  it("the button says what will be bridged with the separators", async () => {
    await mount(props({ quote: ready }), BIG);
    expect(cta().textContent).toBe(`Bridge ${GROUPED} USDT`);
  });
  it("You get in the details, and the line over a box (the wallet's balance)", async () => {
    await act(async () => root.render(<Held key="d" p={props({ quote: ready, balance: 12_345_678_123_456_789_000_000_000n })} start={BIG} />));
    const more = document.body.querySelector<HTMLButtonElement>("button.more")!;
    await act(async () => { more.click(); });
    expect(document.body.querySelector(".accent")?.textContent).toMatch(/^12,345,678\.123456789 USDT to /);
    expect(document.body.textContent).toContain("12,345,678.123456789 USDT");
  });
  it("a balance read in the wallet is grouped and written by the guide's number rules: 2 decimals from 1,000, the whole amount in its tooltip", async () => {
    await mount(props({ balance: 1_234_567_000_000_000_000_000n }));
    expect(document.body.textContent).toContain("1,234.56 USDT");
    expect(document.body.textContent).not.toContain("1234.567");
    expect(document.body.querySelector(".tip-cue")).not.toBeNull();
  });
  it("the balance's tooltip holds every place of an 18-place token, not six", async () => {
    await mount(props({ balance: 1_234_567_123_456_789_123_456n }));
    expect(document.body.textContent).toContain("1,234.56 USDT");
    await act(async () => { document.body.querySelector<HTMLElement>(".tip-cue")!.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe("1,234.567123456789123456 USDT");
  });
  it("a row's tooltip holds every place of an 18-place amount, and the old screens' balance line keeps six", () => {
    const t = transfer("sent", { token: { symbol: "USDT", decimals: 18 }, amount: "1234567123456789123456", direction: "in", toSolanaWallet: true, destination: { networkId: 7, name: "Rome Test Chain" }, source: { networkId: 0, name: "Ethereum Sepolia" } });
    expect(rowAmountNote(t)).toBe("1,234.567123456789123456");
    expect(heldText({ kind: "amount", value: 1_234_567_123_456_789_123_456n } as never, 18)).toBe("1234.567123");
  });
  it("a row never writes dust as 0: below a millionth it says so, with the whole amount in the tooltip", () => {
    const dust = transfer("sent", { token: { symbol: "ETH", decimals: 18 }, amount: "100000000000", direction: "in", toSolanaWallet: false, destination: { networkId: 7, name: "Rome Test Chain" }, source: { networkId: 0, name: "Ethereum Sepolia" } });
    expect(rowAmount(dust)).toBe("<0.000001 ETH");
    expect(rowAmountNote(dust)).toBe("0.0000001");
  });
  it("an amount row in Activity and in Claim, and the Arriving amount", () => {
    const t = transfer("ready_to_claim", { token: { symbol: "USDT", decimals: 6 }, amount: "1234567890000", direction: "in", toSolanaWallet: true, destination: { networkId: 7, name: "Rome Test Chain" }, source: { networkId: 0, name: "Ethereum Sepolia" } });
    expect(rowAmount(t)).toBe("1,234,567.89 USDT");
    const list = (tab: "activity" | "claim") => renderToStaticMarkup(<NewLists tab={tab} history={{ kind: "ready", transfers: [t], partial: false }} chains={[rome, sepolia]} open activeId={null} onOpen={noop} claims={{ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), receive: true }} />);
    expect(list("activity").replace(/<[^>]*>/g, "")).toContain("1,234,567.89 USDT");
    expect(list("claim").replace(/<[^>]*>/g, "")).toContain("1,234,567.89 USDT");
    const flight = renderToStaticMarkup(<Flight state={{ id: t.id, transfer: t, problem: null }} chains={[rome, sepolia]} wallets={{ evm: null, solana: SOL }} />);
    expect(flight.replace(/<[^>]*>/g, "")).toContain("1,234,567.89");
  });
  it("an Activity and a Claim row's long amount breaks only at its decimal point, as the boxes do", () => {
    const big = transfer("ready_to_claim", { token: { symbol: "USDT", decimals: 18 }, amount: "12345678123456789123456789", direction: "in", toSolanaWallet: true, destination: { networkId: 7, name: "Rome Test Chain" }, source: { networkId: 0, name: "Ethereum Sepolia" }, recipient: "0xaa", arrives: { amount: "12345678123456789000000000", remainder: "123456789" } });
    const list = (tab: "activity" | "claim") => renderToStaticMarkup(<NewLists tab={tab} history={{ kind: "ready", transfers: [big], partial: false }} chains={[rome, sepolia]} open activeId={null} onOpen={noop} claims={{ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), receive: true }} />);
    for (const tab of ["activity", "claim"] as const) expect(list(tab)).toContain('<span class="sg-amt"><span class="sg-whole">12,345,678</span><span class="sg-dec">.123456789123456789</span> USDT</span>');
  });
  it("the files: the Arriving card's wrapped amount has both lines at the right, as the To box", () => {
    expect(rule(css, ".sg-flight-sum .amt")).toContain("text-align: right");
    expect(css).not.toMatch(/past that it breaks after the point/);
  });
  it("the dust line: what arrives and what stays, grouped, decimals whole", () => {
    const dust = transfer("ready_to_claim", {
      id: "d1", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Test Chain" }, token: { symbol: "USDT", decimals: 18 },
      amount: "12345678123456789500000000", recipient: "0xaa", arrives: { amount: "12345678123456789000000000", remainder: "500000000" },
    });
    const out = renderToStaticMarkup(<Flight state={{ id: dust.id, transfer: dust, problem: null }} chains={[rome, sepolia]} wallets={{ evm: null, solana: SOL }} />).replace(/<[^>]*>/g, "").replace(/&#x27;/g, "'");
    expect(out).toContain("You get 12,345,678.123456789 USDT on Solana. 0.0000000005 USDT is below one Solana unit");
  });
});
