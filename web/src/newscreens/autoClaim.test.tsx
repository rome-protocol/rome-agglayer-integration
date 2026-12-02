// @vitest-environment jsdom
// AGGLAYER_AUTOCLAIM_DEPOSITS (the page's part): the worker claims an ETH deposit over the floor to the person's own EVM wallet on Rome, so before Ready to claim that transfer has no claim countdown (the API says so on the row: `autoClaim`), the send card shows no claim, and a row that skips Ready to claim still reads Sent, Confirmed, Arrived.
// Every other transfer keeps its countdown, whatever the switch: a DAI or USDT deposit, or ETH below the floor, is never claimed by the worker.
import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, QuoteView, TokenEntry, TransferView } from "../app/api";
import { loadSwitches } from "../app/api";
import type { ClaimControl } from "../claim/control";
import { transfer } from "../status/fixtures";
import { flightSteps } from "./model";
import { Flight } from "./Flight";
import { proofWait } from "./flightFacts";
import { NewScreens } from "./NewScreens";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const view = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const chains = [
  view({ networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } }),
  view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", chainId: 11155111, etaInSeconds: 360 }),
  view({ networkId: 3, name: "Katana Bokuto", kind: "agglayer", nativeSymbol: "ETH", chainId: 129399, etaInSeconds: 360 }),
];
const SENT_AT = Date.parse("2026-10-30T08:00:00Z");
const mine = { receive: true, evm: EVM };
const deposit = (status: Parameters<typeof transfer>[0], over: Partial<TransferView> = {}) =>
  transfer(status, { direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, recipient: EVM, toSolanaWallet: false, ...over });
/** What the API marks: ETH over the floor to an EVM wallet (`autoClaim: true`); a DAI or USDT deposit, ETH below the floor and any other row carry no mark. */
const claimedByWorker = (status: Parameters<typeof transfer>[0], over: Partial<TransferView> = {}) => deposit(status, { autoClaim: true, ...over });

describe("the claim countdown of a transfer the worker claims", () => {
  it("is none for ETH over the floor to the person's own wallet before Ready to claim", () => {
    for (const status of ["sent", "certified", "settled"] as const) expect(proofWait(claimedByWorker(status), chains, SENT_AT + 60_000, mine), status).toBeNull();
  });
  it("stays for a DAI deposit to the person's own wallet, the switch being on: the API does not mark it", () => {
    const dai = deposit("certified", { token: { symbol: "DAI", decimals: 18, originNetwork: 0, address: "0x6b175474e89094c44da98b954eedeac495271d0f" }, amount: "1000000000000000000000" });
    expect(proofWait(dai, chains, SENT_AT + 60_000, mine)).toMatchObject({ button: "Claim on Rome Hadrian" });
  });
  it("stays for ETH below the floor: the API does not mark it", () => {
    const dust = deposit("certified", { token: { symbol: "ETH", decimals: 18, originNetwork: 0, address: "0x0000000000000000000000000000000000000000" }, amount: "1000" });
    expect(proofWait(dust, chains, SENT_AT + 60_000, mine)).toMatchObject({ button: "Claim on Rome Hadrian" });
  });
  it("keeps the countdown of another chain's deposit: the worker never claims it", () => {
    expect(proofWait(deposit("certified", { source: { networkId: 3, name: "Katana Bokuto" } }), chains, SENT_AT + 60_000, mine)).toMatchObject({ button: "Claim on Rome Hadrian" });
  });
  it("keeps the wait for the proof once the row is Ready to claim (the person claims, and the proof-ready check still applies)", () => {
    expect(proofWait(deposit("ready_to_claim"), chains, SENT_AT + 60_000, mine, true)).toMatchObject({ button: "Claim on Rome Hadrian" });
  });
});

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });
const claims = (over: Partial<ClaimControl> = {}): ClaimControl => ({ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), toActivity: undefined, receive: true, evm: EVM, ...over });
const state = (status: Parameters<typeof transfer>[0], over: Partial<TransferView> = {}) => ({ id: `t-${status}`, transfer: deposit(status, over), problem: null });

describe("the Arriving view with the auto-claim on", () => {
  it("has no 'Claim opens' button at Confirmed for a transfer the API marks autoClaim, and a DAI deposit with the switch on keeps one", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(SENT_AT + 61_000);
    await act(async () => { root.render(<Flight state={state("settled", { autoClaim: true })} chains={chains} wallets={{ evm: EVM, solana: null }} claims={claims()} />); });
    expect(host.textContent).not.toContain("Claim opens");
    expect([...host.querySelectorAll("button")].some((b) => b.textContent?.includes("Claim"))).toBe(false);
    const dai = { token: { symbol: "DAI", decimals: 18, originNetwork: 0, address: "0x6b175474e89094c44da98b954eedeac495271d0f" }, amount: "1000000000000000000000" };
    await act(async () => { root.render(<Flight state={state("settled", dai)} chains={chains} wallets={{ evm: EVM, solana: null }} claims={claims()} />); });
    expect(host.textContent).toContain("Claim opens");
  });
  it("shows the ordinary Claim button at Ready to claim (a deposit the worker left)", async () => {
    await act(async () => { root.render(<Flight state={state("ready_to_claim")} chains={chains} wallets={{ evm: EVM, solana: null }} claims={claims()} />); });
    expect([...host.querySelectorAll("button")].some((b) => b.textContent?.includes("Claim"))).toBe(true);
  });
});

describe("a row that skips Ready to claim", () => {
  it("reads Sent, Confirmed, Arrived with nothing left to do", () => {
    const t = deposit("claimed");
    const skipped = { ...t, status: "received" as const, stages: [t.stages![0]!, t.stages![1]!, t.stages![2]!, { ...t.stages![4]!, status: "claimed" as const }, { ...t.stages![4]!, status: "received" as const }] };
    const steps = flightSteps(skipped, chains);
    expect(steps.every((s) => s.state === "done")).toBe(true);
  });
});

describe("the send card with the auto-claim on", () => {
  const held = (...t: TokenEntry[]): TokenEntry[] => t;
  const usdt: TokenEntry = { address: "0xaa", mint: "MintUsdt", symbol: "USDT", name: "USDT", decimals: 6, verified: true };
  const quote = (over: Partial<QuoteView>): QuoteView => ({
    direction: "in", amount: "1500000", token: { address: "0xaa", symbol: "USDT", decimals: 6, originNetwork: 0, originToken: "0xaa" },
    source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, sourceGas: { gasUnits: 90000, cost: "1200000000000000", symbol: "ETH", mechanism: "bridgeAsset" },
    claimCost: { gasUnits: 200000, cost: "2500000000000000000", symbol: "USDC" }, unavailable: {}, steps: null, etaSeconds: 1080, stale: false, ...over,
  });
  const screen = (q: QuoteView) => renderToStaticMarkup(<NewScreens {...({
    tab: "bridge", chains, tokens: held(usdt), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: EVM, solana: null }, custom: null, evmChainId: 11155111,
    ethereumChainId: 11155111, romeChainId: 100, direction: "toRome", romeSide: "rome", otherId: 0, mint: usdt.mint, amount: "1.5", balance: 5_000_000n,
    quote: { kind: "ready", quote: q, amount: "1.5", symbol: "USDT" }, error: null, busy: false, onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop, detailsOpen: true,
  } as unknown as ComponentProps<typeof NewScreens>)} />);
  it("shows no claim row and no 'claim on arrival' when the quote says the worker claims it", () => {
    const out = screen(quote({ autoClaim: true }));
    expect(out).not.toContain("<dt>Claim on Rome Hadrian</dt>");
    expect(out.replace(/<[^>]*>/g, " ")).not.toContain("claim on arrival");
  });
  it("shows them as today when the quote does not (below the floor, or the switch off)", () => {
    const out = screen(quote({}));
    expect(out).toContain("<dt>Claim on Rome Hadrian</dt>");
    expect(out.replace(/<[^>]*>/g, " ")).toContain("then claim");
  });
  // a deposit the person claims by hand (USDT, WBTC, ETH under the floor) is two steps, said once above the button, in the summary and in Details; an auto-claimed ETH deposit is not.
  it("shows a claim by hand as 2 steps, and never as 'claim on arrival'", () => {
    const out = screen(quote({}));
    expect(out).toContain('<p class="sg-steps-line">2 steps · send now, claim on Rome Hadrian in ≈ 18 min</p>');
    expect(out).toContain("<dt>Claim on Rome Hadrian</dt>");
    expect(out.replace(/<[^>]*>/g, " ")).not.toMatch(/claim on arrival/i);
  });
  it("shows no 2 steps line for the deposit the worker claims", () => {
    const out = screen(quote({ autoClaim: true }));
    expect(out).not.toContain("sg-steps-line");
    expect(out.replace(/<[^>]*>/g, " ")).not.toContain("then claim");
  });
  it("names the chain and the wallet in Details for a claim by hand with no cost figure", () => {
    const out = screen(quote({ claimCost: null }));
    expect(out).toContain('<dt>Claim on Rome Hadrian</dt><dd class="txt">From your wallet</dd>');
    expect(out).not.toContain("Claim on arrival");
  });
});

// the 2 steps line is decided by the route, not by the quote. A deposit the person claims by hand shows it with no quote, while one loads and with one in; only an ETH deposit from Ethereum with the switch on is left out until a quote says otherwise.
describe("the 2 steps line before and with a quote", () => {
  const COIN = "0x0000000000000000000000000000000000000000";
  const eth: TokenEntry = { address: "0xee", mint: "MintEth", symbol: "ETH", name: "Ether (Rome)", decimals: 18, verified: true, originNetwork: 0, originToken: COIN, originSymbol: "ETH", originName: "Ether" };
  const usdt: TokenEntry = { address: "0xaa", mint: "MintUsdt", symbol: "USDT", name: "USDT", decimals: 6, verified: true, originNetwork: 0, originToken: "0x00000000000000000000000000000000000000dd" };
  const ethQuote = (over: Partial<QuoteView> = {}): QuoteView => ({
    direction: "in", amount: "1000000000000000000", token: { address: eth.address, symbol: "ETH", decimals: 18, originNetwork: 0, originToken: COIN },
    source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, sourceGas: { gasUnits: 90000, cost: "1200000000000000", symbol: "ETH", mechanism: "bridgeAsset" },
    claimCost: { gasUnits: 200000, cost: "2500000000000000000", symbol: "USDC" }, unavailable: {}, steps: null, etaSeconds: 360, stale: false, ...over,
  });
  const card = (o: { token: TokenEntry; quote: unknown; on?: boolean; otherId?: number; amount?: string }) => { const listed = [o.token]; return renderToStaticMarkup(<NewScreens {...({
    tab: "bridge", chains, tokens: listed, loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true, ...(o.on === false ? {} : { autoClaimDeposits: true }) } }, wallets: { evm: EVM, solana: null }, custom: null, evmChainId: 11155111,
    ethereumChainId: 11155111, romeChainId: 100, direction: "toRome", romeSide: "rome", otherId: o.otherId ?? 0, mint: o.token.mint, amount: o.amount ?? "1", balance: 5_000_000_000_000_000_000n,
    quote: o.quote, error: null, busy: false, onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop, detailsOpen: true,
  } as unknown as ComponentProps<typeof NewScreens>)} />); };
  const idle = { kind: "idle" };
  const loading = { kind: "loading" };
  const ready = (q: QuoteView) => ({ kind: "ready", quote: q, amount: "1", symbol: q.token.symbol });
  const line = /<p class="sg-steps-line">2 steps · send now, claim on Rome Hadrian in ≈ 6 min<\/p>/;

  it("shows the line for a claim by hand with no quote at all (USDT from Ethereum, nothing typed or loading)", () => {
    for (const quote of [idle, loading]) {
      const out = card({ token: usdt, quote, amount: quote === idle ? "" : "1" });
      expect(out, JSON.stringify(quote)).toMatch(line);
    }
  });
  it("shows the line for ETH from Ethereum with no quote when the switch is off (the worker claims nothing)", () => {
    expect(card({ token: eth, quote: loading, on: false })).toMatch(line);
    expect(card({ token: eth, quote: idle, on: false, amount: "" })).toMatch(line);
  });
  it("shows the line for ETH from another chain with no quote (the worker only claims from Ethereum)", () => {
    expect(card({ token: eth, quote: loading, otherId: 3 }).replace(/Ethereum Sepolia/g, "")).toContain("2 steps · send now, claim on Rome Hadrian");
  });
  it("shows no line, no claim row and no 'then claim' for ETH from Ethereum with the switch on and no quote yet (it may be the worker's)", () => {
    for (const quote of [idle, loading]) {
      const out = card({ token: eth, quote, amount: quote === idle ? "" : "1" });
      expect(out, JSON.stringify(quote)).not.toContain("sg-steps-line");
      expect(out).not.toContain("<dt>Claim on Rome Hadrian</dt>");
      expect(out.replace(/<[^>]*>/g, " ")).not.toContain("then claim");
    }
  });
  it("follows the quote once it is in: no line when it says the worker claims, the line when it does not (ETH under the floor)", () => {
    expect(card({ token: eth, quote: ready(ethQuote({ autoClaim: true })) })).not.toContain("sg-steps-line");
    expect(card({ token: eth, quote: ready(ethQuote()) })).toMatch(line);
    expect(card({ token: eth, quote: ready(ethQuote()) })).toContain("<dt>Claim on Rome Hadrian</dt>");
  });
});

describe("the switch", () => {
  it("is read from GET /v1/switches only when it says true", async () => {
    const fetchJson = (body: unknown) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
    expect((await loadSwitches(fetchJson({ outbound: true, inbound: true, autoClaimDeposits: true }))).autoClaimDeposits).toBe(true);
    expect((await loadSwitches(fetchJson({ outbound: true, inbound: true, autoClaimDeposits: false }))).autoClaimDeposits).toBeUndefined();
    expect((await loadSwitches(fetchJson({ outbound: true, inbound: true }))).autoClaimDeposits).toBeUndefined();
  });
});
