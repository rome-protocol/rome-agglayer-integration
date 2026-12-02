// @vitest-environment jsdom
// The amount on the bridge form is always fully visible: on a phone it shares one row with the token pill, shrinking to the room left; on every width a long amount shrinks a step to fit and, past that, wraps.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { transfer } from "../status/fixtures";
import { BridgeCard } from "./BridgeCard";
import { Flight } from "./Flight";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const list = <T,>(...items: T[]): T[] => items;
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const rome: ChainView = { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null };
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } };
const token: TokenEntry = { address: "0xaa", mint: "Mint1111111111111111111111111111111111111111", symbol: "USDT", name: "Tether USD", decimals: 18, addedBy: "rome", originNetwork: 0, originToken: `0x${"7a1c".repeat(10)}`, splDecimals: 9, adapter: "0xad" };
const noop = () => {};
const props = (over: Partial<ScreenProps> = {}): ScreenProps => ({
  tab: "bridge", chains: [rome, sepolia], tokens: list(token), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: EVM, solana: SOL }, custom: null, evmChainId: 11155111,
  ethereumChainId: 11155111, romeChainId: 107, direction: "toRome", romeSide: "solana", otherId: 0, mint: token.mint, amount: "", balance: null, quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop, ...over,
});

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

function Held({ p, start }: { p: ScreenProps; start: string }) {
  const [amount, setAmount] = useState(start);
  return <BridgeCard {...p} amount={amount} onAmount={setAmount} />;
}
const mount = async (p: ScreenProps, start = "") => { await act(async () => root.render(<Held key={start} p={p} start={start} />)); };
const field = () => host.querySelector<HTMLTextAreaElement>('[aria-label="Amount you send"]')!;
const figure = () => host.querySelector<HTMLElement>('[aria-label="Amount you get"]')!;
const LONG = "12345678.123456789";

describe("the amount you send", () => {
  it("is a one-row box that grows when the amount wraps, and takes no line break", async () => {
    await mount(props());
    expect(field().tagName).toBe("TEXTAREA");
    expect(field().rows).toBe(1);
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    await act(async () => { field().dispatchEvent(enter); });
    expect(enter.defaultPrevented).toBe(true);
  });
  it("tells its frame how many characters it holds, so the figure can shrink a step to fit", async () => {
    await mount(props(), LONG);
    expect(field().closest<HTMLElement>(".sg-amount-label")?.style.getPropertyValue("--n")).toBe(String(LONG.length));
    await mount(props(), "");
    expect(field().closest<HTMLElement>(".sg-amount-label")?.style.getPropertyValue("--n")).toBe("1");
  });
});

describe("the amount you send, when it needs a second row", () => {
  it("is drawn as the whole number and, apart from it, the point with its decimals: the second part goes down whole, so it breaks only at the point", async () => {
    await mount(props(), "18000000000.123456789");
    const shown = host.querySelector(".sg-amount.mirror")!;
    expect(shown.innerHTML).toBe('<span class="sg-whole">18000000000</span><span class="sg-dec">.123456789</span>');
    expect(shown.textContent).toBe("18000000000.123456789");
  });
  it("is the box's own text that is typed into and read, with no width or height of its own to set", async () => {
    await mount(props(), "18000000000.123456789");
    expect(field().style.width).toBe("");
    expect(field().style.height).toBe("");
  });
});

describe("the amount you receive", () => {
  it("tells its frame how many characters it holds", async () => {
    await mount(props(), LONG);
    expect(figure().closest<HTMLElement>(".sg-amount-label")?.style.getPropertyValue("--n")).toBe(String("12,345,678.123456789".length));
  });
  it("is the whole number and, apart from it, the point with its decimals, so a long figure wraps at the point only; its text is the figure with thousands separators", async () => {
    await mount(props(), LONG);
    expect(figure().innerHTML).toBe('<span class="sg-whole">12,345,678</span><span class="sg-dec">.123456789</span>');
    expect(figure().textContent).toBe("12,345,678.123456789");
  });
  it("leaves a whole figure and the empty one as they are", async () => {
    await mount(props(), "25");
    expect(figure().innerHTML).toBe('<span class="sg-whole">25</span>');
    await mount(props(), "");
    expect(figure().textContent).toBe("0");
  });
});

describe("the files: the phone puts the amount beside the pill, every width fits or wraps it", () => {
  const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
  const phone = css.slice(css.lastIndexOf("@media (max-width: 640px) {"));
  const rule = (src: string, selector: string) => src.split("\n").find((l) => l.trim().startsWith(`${selector} {`)) ?? "";
  it("on the phone the amount and the token pill share one row: the pill is one width, the amount takes the room left and stays on one line", () => {
    expect(rule(phone, ".sg-box .sg-row")).toContain("flex-wrap: nowrap");
    expect(rule(phone, ".sg-box .sg-amount-label")).toContain("flex: 1 1 0");
    expect(rule(phone, ".sg-box .sg-pill")).toContain("width: 160px");
    expect(rule(phone, ".sg-box .sg-amount, .sg-box .sg-amount span, .sg-box textarea.sg-amount")).toContain("white-space: nowrap");
  });
  it("on every width the amount drops under the chip when it does not fit beside it at its smallest size", () => {
    expect(rule(css, ".sg-row")).toContain("flex-wrap: wrap");
    expect(rule(css, ".sg-amount-label")).toMatch(/flex: 1 1 calc\(var\(--n, 1\) \* 11\.2px/);
  });
  it("the frame measures itself, the figure shrinks to fit it down to a floor, and past the floor it wraps at its point and nowhere else", () => {
    expect(rule(css, ".sg-amount-label")).toContain("container-type: inline-size");
    expect(css).toMatch(/\.sg-amount \{[^}]*font-size: clamp\(/);
    expect(rule(css, ".sg-whole, .sg-dec")).toContain("display: inline-block");
  });
  it("the box keeps the pixels it had for a short amount: 38 px on the desktop and 32 px on the phone", () => {
    expect(rule(css, ".sg-amount")).toContain("var(--amount-max");
    expect(rule(css, ".sg-amount")).toContain("--amount-max: 38px");
    expect(rule(css.slice(css.indexOf("@media (max-width: 640px) {")), ".sg-amount")).toContain("--amount-max: 32px");
  });
});

describe("the arriving figure", () => {
  it("shrinks to fit and breaks only after its point", () => {
    const out = renderToStaticMarkup(<Flight state={{ id: "t1", problem: null, transfer: { ...transfer("ready_to_claim"), token: { symbol: "USDT", decimals: 18 }, amount: "999999999", arrives: { amount: "0", remainder: "999999999" } } }} chains={[rome, sepolia]} tokens={[token]} wallets={{ evm: null, solana: SOL }} />);
    expect(out).toContain('<span class="sg-whole">0</span><span class="sg-dec">.000000000999999999</span>');
    expect(out).toMatch(/class="amt" style="--n:20"/);
  });
  it("has the same fit in the files", () => {
    const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
    expect(css).toMatch(/\.sg-flight-sum \.amt \{[^}]*font-size: clamp\(/);
    expect(css).toMatch(/\.sg-flight-sum \{[^}]*container-type: inline-size/);
  });
});
