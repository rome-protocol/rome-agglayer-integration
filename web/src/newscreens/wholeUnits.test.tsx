// @vitest-environment jsdom
// Amounts between Solana and an EVM chain move in whole Solana units: the bridge card mounted in a DOM and driven the way a person drives it (typing, pasting, Max, the shares), and the arriving panel for a deposit sent from elsewhere.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, QuoteView, TokenEntry } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import type { ClaimControl } from "../claim/control";
import { transfer } from "../status/fixtures";
import { BridgeCard } from "./BridgeCard";
import { Flight } from "./Flight";
import { NewLists } from "./Lists";
import { TOO_SMALL_LINE } from "../bridge/precision";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const list = <T,>(...items: T[]): T[] => items;
const MINT = "Mint1111111111111111111111111111111111111111";
const ORIGIN = `0x${"7a1c".repeat(10)}`;
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const rome = (networkId: number, name: string): ChainView => ({ networkId, name, kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100 + networkId, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null });
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } };
const one = [rome(7, "Rome Test Chain"), sepolia];
const two = [rome(7, "Rome Alpha"), rome(8, "Rome Beta"), sepolia];
const entry = (d: number, m: number | undefined, over: Partial<TokenEntry> = {}): TokenEntry => ({ address: "0xaa", mint: MINT, symbol: "USDT", name: "Tether USD", decimals: d, addedBy: "rome", ...(m !== undefined && { originNetwork: 0, originToken: ORIGIN, splDecimals: m, adapter: "0xad" }), ...over });
const noop = () => {};
const BALANCE = 2_500_000_000_123_456_789n;
const props = (token: TokenEntry, over: Partial<ScreenProps> = {}): ScreenProps => ({
  tab: "bridge", chains: one, tokens: list(token), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: EVM, solana: SOL }, custom: null, evmChainId: 11155111,
  ethereumChainId: 11155111, romeChainId: 107, direction: "toRome", romeSide: "solana", otherId: 0, mint: MINT, amount: "", balance: BALANCE, quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop, ...over,
});

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

/** The card with its amount held the way the page holds it (BridgeApp keeps the text). */
function Held({ p, start = "" }: { p: ScreenProps; start?: string }) {
  const [amount, setAmount] = useState(start);
  return <BridgeCard {...p} amount={amount} onAmount={setAmount} />;
}
const mount = async (p: ScreenProps, start = "") => { await act(async () => root.render(<Held p={p} start={start} />)); };
const input = () => host.querySelector<HTMLTextAreaElement>('[aria-label="Amount you send"]')!;
const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
const type = async (text: string) => { await act(async () => { setter.call(input(), text); input().dispatchEvent(new Event("input", { bubbles: true })); }); };
const paste = async (text: string) => { await act(async () => { input().dispatchEvent(new Event("paste", { bubbles: true })); setter.call(input(), text); input().dispatchEvent(new Event("input", { bubbles: true })); }); };
const press = async (name: string) => { const b = [...host.querySelectorAll("button")].find((x) => x.textContent === name); expect(b, name).toBeTruthy(); await act(async () => { b!.click(); }); };
const text = () => host.textContent ?? "";
const STEP_LINE = "Up to 9 decimals on Solana.";
const notes = () => [...host.querySelectorAll('[role="status"]')].map((n) => n.textContent).filter((t) => t?.includes("decimals on Solana"));

describe("the amount box of an 18/9 token", () => {
  it("stops typing at 9 decimals: the tenth digit is not accepted, and no line is shown for typing", async () => {
    await mount(props(entry(18, 9)));
    await type("1.234567891");
    await type("1.2345678912");
    expect(input().value).toBe("1.234567891");
    expect(notes()).toEqual([]);
    // A digit put in the middle is not taken either: nothing is cut from the end.
    await type("1.5234567891");
    expect(input().value).toBe("1.234567891");
  });
  it("keeps the first 9 decimals of a pasted longer amount and says once, in one line, what the step is", async () => {
    await mount(props(entry(18, 9)));
    await paste("0.123456789123456789");
    expect(input().value).toBe("0.123456789");
    expect(notes()).toEqual([STEP_LINE]);
    // Typing on takes the line away; it is not repeated.
    await type("0.1234567891");
    expect(notes()).toEqual([]);
  });
  it("says nothing for a pasted amount that fits the step", async () => {
    await mount(props(entry(18, 9)));
    await paste("12.5");
    expect(input().value).toBe("12.5");
    expect(notes()).toEqual([]);
  });
  it("sends the same stop on the way out of Solana", async () => {
    await mount(props(entry(18, 9), { direction: "fromRome", wallets: { evm: null, solana: SOL } }));
    await type("1.234567891");
    await type("1.2345678912");
    expect(input().value).toBe("1.234567891");
    await paste("0.123456789123456789");
    expect(notes()).toEqual([STEP_LINE]);
  });
  it("rounds Max and 25% / 50% down to the step; the rest stays in the wallet", async () => {
    await mount(props(entry(18, 9)));
    await press("Max");
    expect(input().value).toBe("2.5");
    await press("25%");
    expect(input().value).toBe("0.625");
    await press("50%");
    expect(input().value).toBe("1.25");
  });
  it("accepts 18,000,000,000 and refuses the real edge of a Solana token account, naming the amount as too large", async () => {
    await mount(props(entry(18, 9), { balance: null }));
    await type("18000000000");
    expect(host.querySelector(".sg-problem")).toBeNull();
    await type("18446744073.709551615");
    expect(host.querySelector(".sg-problem")).toBeNull();
    await type("18446744073.709551616");
    expect(host.querySelector(".sg-cta")?.textContent).toBe("Amount too large");
    expect(host.querySelector(".sg-problem")).toBeNull(); // the button says it once
  });
  it("is the same on any Rome chain: two on the list, the second chosen, the same step, and no chain's name in the line", async () => {
    await mount(props(entry(18, 9), { chains: two, romeId: 8 }));
    await paste("0.123456789123456789");
    expect(notes()).toEqual([STEP_LINE]);
    for (const bad of ["Hadrian", "Rubicon", "200010"]) expect(text()).not.toContain(bad);
  });
});

describe("a token that moves as it did", () => {
  it("6 of 6: the box stops at 6 as before, a longer paste is cut with no line, Max is the whole balance", async () => {
    await mount(props(entry(6, 6), { balance: 2_500_001n }));
    await type("1.2345678");
    expect(input().value).toBe("1.234567");
    await paste("0.1234567891");
    expect(input().value).toBe("0.123456");
    expect(notes()).toEqual([]);
    await press("Max");
    expect(input().value).toBe("2.500001");
  });
  it("a token born on Solana: the same, whatever its places", async () => {
    await mount(props(entry(6, undefined, { symbol: "JUP" }), { balance: 2_500_001n }));
    await paste("0.1234567891");
    expect(input().value).toBe("0.123456");
    expect(notes()).toEqual([]);
    await press("Max");
    expect(input().value).toBe("2.500001");
  });
  it("an owner setup with fewer places than min(d, 9): the box stops at its own, 6", async () => {
    await mount(props(entry(18, 6)));
    await type("1.234567");
    await type("1.2345678");
    expect(input().value).toBe("1.234567");
    await paste("0.123456789");
    expect(notes()).toEqual(["Up to 6 decimals on Solana."]);
    await press("Max");
    expect(input().value).toBe("2.5");
  });
});

describe("You get", () => {
  const quote = (arrives?: QuoteView["arrives"]): QuoteView => ({
    direction: "in", amount: "1500000000000000000", token: { address: ORIGIN, symbol: "USDT", decimals: 18, originNetwork: 0, originToken: ORIGIN },
    source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Test Chain" }, sourceGas: null, claimCost: null, unavailable: {}, steps: null, etaSeconds: 1080, stale: false, ...(arrives && { arrives }),
  });
  const toBox = () => host.querySelector('[aria-label="Amount you get"]')?.textContent;
  it("shows the exact amount the quote says arrives", async () => {
    await mount(props(entry(18, 9), { amount: "1.5", quote: { kind: "ready", quote: quote({ amount: "1499999999000000000", remainder: "0" }), amount: "1.5", symbol: "USDT" } }), "1.5");
    expect(toBox()).toBe("1.499999999");
  });
  it("shows the typed amount while no quote has come, and for a quote that says nothing about it", async () => {
    await mount(props(entry(18, 9)), "1.5");
    expect(toBox()).toBe("1.5");
    await mount(props(entry(18, 9), { quote: { kind: "ready", quote: quote(), amount: "1.5", symbol: "USDT" } }), "1.5");
    expect(toBox()).toBe("1.5");
  });
});

describe("a deposit sent from elsewhere that is not whole Solana units", () => {
  const chains = [rome(1, "Rome Alpha"), sepolia];
  const dust = (arrives: { amount: string; remainder: string }, over: Partial<Parameters<typeof transfer>[1]> = {}) => transfer("ready_to_claim", {
    id: "d1", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Alpha" }, token: { symbol: "USDT", decimals: 18 },
    amount: String(BigInt(arrives.amount) + BigInt(arrives.remainder)), recipient: "0xaa", arrives, ...over,
  });
  const control = (over: Partial<ClaimControl> = {}): ClaimControl => ({ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), receive: true, ...over });
  const flight = (t: ReturnType<typeof transfer>, claims = control()) => renderToStaticMarkup(<Flight state={{ id: t.id, transfer: t, problem: null }} chains={chains} wallets={{ evm: null, solana: SOL }} claims={claims} />);
  const plain = (h: string) => h.replace(/<\/span><span class="sg-dec">/g, "").replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  it("shows what arrives and what stays with the bridge, in one plain line", () => {
    const out = plain(flight(dust({ amount: "1500000000000000000", remainder: "500000000" })));
    expect(out).toContain("You get 1.5 USDT on Solana. 0.0000000005 USDT is below one Solana unit and stays with the bridge.");
    expect(out).toContain("Claim on Solana");
  });
  it("says nothing extra for a whole amount, and nothing for a token with no figures from the API", () => {
    expect(plain(flight(dust({ amount: "1500000000000000000", remainder: "0" })))).not.toContain("below one Solana unit");
    const bare = transfer("ready_to_claim", { id: "d2", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Alpha" }, token: { symbol: "USDT", decimals: 6 }, amount: "25000000", recipient: "0xaa" });
    expect(plain(flight(bare))).not.toContain("below one Solana unit");
  });
  it("refuses a deposit below one Solana unit before any signature: one plain line, and the Receive button cannot be pressed", () => {
    const run = vi.fn();
    const out = flight(dust({ amount: "0", remainder: "999999999" }), control({ run }));
    expect(plain(out)).toContain(TOO_SMALL_LINE);
    expect(out).toMatch(/<button[^>]*disabled[^>]*>Claim on Solana<\/button>/);
    expect(run).not.toHaveBeenCalled();
  });
  it("writes the deposit in full, never cutting a part below one Solana unit to 0", () => {
    expect(plain(flight(dust({ amount: "0", remainder: "999999999" })))).toContain("0.000000000999999999 USDT");
    expect(plain(flight(dust({ amount: "0", remainder: "999999999" })))).not.toMatch(/ 0 USDT/);
    expect(plain(flight(dust({ amount: "1500000000000000000", remainder: "500000000" })))).toContain("1.5000000005 USDT");
  });
  it("shows the same lines in the Claim tab: the dust line with a live Receive, and for a sub-unit deposit the refusal and no Receive button", () => {
    const list = (t: ReturnType<typeof transfer>) => renderToStaticMarkup(<NewLists tab="claim" history={{ kind: "ready", transfers: [t], partial: false }} chains={chains} open activeId={null} onOpen={() => {}} claims={control()} />);
    const withDust = list(dust({ amount: "1500000000000000000", remainder: "500000000" }));
    expect(plain(withDust)).toContain("You get 1.5 USDT on Solana. 0.0000000005 USDT is below one Solana unit and stays with the bridge.");
    expect(plain(withDust)).toContain("Sepolia → Solana Claim");
    expect(withDust).toContain(">Claim<");
    const tiny = list(dust({ amount: "0", remainder: "999999999" }));
    expect(plain(tiny)).toContain(TOO_SMALL_LINE);
    expect(plain(tiny)).not.toContain("ready to claim");
    expect(tiny).not.toContain(">Claim<");
  });
  it("names the Rome chain of the record, whichever it is", () => {
    const out = plain(flight(dust({ amount: "1500000000000000000", remainder: "500000000" }, { destination: { networkId: 8, name: "Rome Beta" } })));
    expect(out).toContain("below one Solana unit");
    for (const bad of ["Hadrian", "Rubicon"]) expect(out).not.toContain(bad);
  });
});

describe("a deposit sent from elsewhere to an EVM address on a Rome chain, in a token that is not whole Solana units", () => {
  const chains = [rome(1, "Rome Alpha"), sepolia];
  const WHERE = "Rome Alpha";
  const DUST = `You get 1.5 USDT on ${WHERE}. 0.0000000005 USDT is below one Solana unit and stays with the bridge.`;
  const evmDeposit = (arrives: { amount: string; remainder: string }, over: Partial<Parameters<typeof transfer>[1]> = {}) => transfer("ready_to_claim", {
    id: "e1", direction: "in", toSolanaWallet: false, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: WHERE }, token: { symbol: "USDT", decimals: 18 },
    amount: String(BigInt(arrives.amount) + BigInt(arrives.remainder)), recipient: EVM, arrives, ...over,
  });
  const control = (over: Partial<ClaimControl> = {}): ClaimControl => ({ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), receive: true, evm: EVM, ...over });
  const flight = (t: ReturnType<typeof transfer>, claims = control()) => renderToStaticMarkup(<Flight state={{ id: t.id, transfer: t, problem: null }} chains={chains} wallets={{ evm: EVM, solana: null }} claims={claims} />);
  const list = (tab: "claim" | "activity", t: ReturnType<typeof transfer>) => renderToStaticMarkup(<NewLists tab={tab} history={{ kind: "ready", transfers: [t], partial: false }} chains={chains} open activeId={null} onOpen={() => {}} claims={control()} />);
  const plain = (h: string) => h.replace(/<\/span><span class="sg-dec">/g, "").replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  const some = { amount: "1500000000000000000", remainder: "500000000" };
  const tiny = { amount: "0", remainder: "999999999" };

  it("shows in the arriving view what arrives on the Rome chain and what stays with the bridge, with the Claim button live", () => {
    const out = flight(evmDeposit(some));
    expect(plain(out)).toContain(DUST);
    expect(out).toMatch(/<button[^>]*>Claim on Rome Alpha<\/button>/);
    expect(out).not.toMatch(/<button[^>]*disabled/);
  });
  it("says nothing extra for a whole amount", () => {
    expect(plain(flight(evmDeposit({ amount: "1500000000000000000", remainder: "0" })))).not.toContain("below one Solana unit");
  });
  it("refuses a sub-unit deposit before any signature: one plain line naming the chain, and the Claim button cannot be pressed", () => {
    const run = vi.fn();
    const out = flight(evmDeposit(tiny), control({ run }));
    expect(plain(out)).toContain("Too small to arrive on Rome Alpha.");
    expect(plain(out)).not.toContain("on Solana");
    expect(out).toMatch(/<button[^>]*disabled[^>]*>Claim on Rome Alpha<\/button>/);
    expect(run).not.toHaveBeenCalled();
  });
  it("shows the same lines in the Claim tab: the dust line with a live Claim, and for a sub-unit deposit the refusal and no Claim button", () => {
    const withDust = list("claim", evmDeposit(some));
    expect(plain(withDust)).toContain(DUST);
    expect(withDust).toContain('aria-label="Claim on Rome Alpha"');
    const small = list("claim", evmDeposit(tiny));
    expect(plain(small)).toContain("Too small to arrive on Rome Alpha.");
    expect(small).not.toContain('aria-label="Claim on Rome Alpha"');
  });
  it("shows the same lines in the Activity rows", () => {
    expect(plain(list("activity", evmDeposit(some)))).toContain(DUST);
    expect(plain(list("activity", evmDeposit(tiny)))).toContain("Too small to arrive on Rome Alpha.");
    expect(plain(list("activity", evmDeposit({ amount: "1500000000000000000", remainder: "0" })))).not.toContain("below one Solana unit");
  });
  it("names the chain of the record, whichever Rome chain it is, and a Solana wallet's deposit still says Solana", () => {
    const beta = evmDeposit(some, { destination: { networkId: 8, name: "Rome Beta" } });
    expect(plain(flight(beta, control()))).toContain("You get 1.5 USDT on Rome Beta.");
    expect(plain(flight(evmDeposit(some, { toSolanaWallet: true })))).toContain("You get 1.5 USDT on Solana.");
  });
});
