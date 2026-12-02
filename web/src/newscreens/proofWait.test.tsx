// @vitest-environment jsdom
// UI 8 (a button that is off says why, with the usual time and a bar), UI 9 (the token's logo on the Arriving view) and UI 10 (every picker row on the Solana side has its figure), and the pay choice of the short card.
import { buildView } from "../errors/view";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BalancesView, ChainView, TokenEntry, TransferView } from "../app/api";
import { TESTNET_SOLANA } from "../app/networkFixtures";
import { NATIVE_SOL_MINT } from "../app/balances";
import type { ClaimControl } from "../claim/control";
import { evmShown, ROME_TOKEN, solanaShown } from "../setup/fixtures";
import { MakeCard } from "../setup/SetupFlow";
import { followed, transfer } from "../status/fixtures";
import { Flight } from "./Flight";
import { proofWait } from "./flightFacts";
import { ProofWaitNote } from "./ProofWaiting";
import { TokenPicker, type TokenPickerProps } from "./TokenPicker";
import { ClaimError } from "../claim/api";
import { forgetFees } from "./flightFacts";
import { NewLists } from "./Lists";

const loadClaim = vi.hoisted(() => vi.fn());
vi.mock("../claim/api", async (orig) => ({ ...(await orig<typeof import("../claim/api")>()), loadClaim }));
vi.mock("../claim/receiver", () => ({ isReceiver: async () => true }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const view = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const chains = [view({ networkId: 1, name: "Rome Hadrian", kind: "rome" }), view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", etaInSeconds: 360, etaOutSeconds: 900 })];
const SENT_AT = Date.parse("2026-10-30T08:00:00Z");
const own = { receive: true, evm: null };
const deposit = (status: Parameters<typeof transfer>[0], over = {}) => transfer(status, { direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, toSolanaWallet: true, ...over });

const shortChains = (inSeconds: number) => [chains[0]!, { ...chains[1]!, etaInSeconds: inSeconds, etaOutSeconds: 300 }];

describe("the wait runs from the send", () => {
  it("counts from the 'sent' stage (the source chain's block time), not from when the record was created", () => {
    // The record was created 130 s after the send (a late recording): the wait is 70 s old at SENT_AT + 200 s, not 70 s.
    const late = deposit("certified", { createdAt: new Date(SENT_AT + 130_000).toISOString() });
    const w = proofWait(late, chains, SENT_AT + 200_000, own)!;
    expect(w.elapsed).toBe("3:20");
    expect(w.progress).toBeCloseTo(200 / 360);
  });
  it("falls back to the record's creation time when the record has no 'sent' stage, and to the first stage when it has neither", () => {
    const noSent = deposit("certified", { createdAt: new Date(SENT_AT + 30_000).toISOString(), stages: [{ status: "certified", txHash: null, at: new Date(SENT_AT).toISOString(), explorerUrl: null }] });
    expect(proofWait(noSent, chains, SENT_AT + 90_000, own)!.elapsed).toBe("1:00");
    const neither = deposit("certified", { createdAt: undefined as unknown as string, stages: [{ status: "certified", txHash: null, at: new Date(SENT_AT).toISOString(), explorerUrl: null }] });
    expect(proofWait(neither, chains, SENT_AT + 90_000, own)!.elapsed).toBe("1:30");
  });
});

describe("a short wait is told in seconds", () => {
  it("keeps the changing time so far out of the live region, so a screen reader is not told every ten seconds", () => {
    const w = proofWait(deposit("certified"), shortChains(120), SENT_AT + 40_000, own)!;
    expect(renderToStaticMarkup(<ProofWaitNote wait={w} />)).toContain('class="sg-eta" aria-live="off"');
  });
  it("says 'About 120 seconds.' for a usual time of 120 s, and keeps minutes from 3 min", () => {
    expect(proofWait(deposit("certified"), shortChains(120), SENT_AT + 10_000, own)!.usual).toBe("About 120 seconds.");
    expect(proofWait(deposit("certified"), shortChains(130), SENT_AT + 10_000, own)!.usual).toBe("About 130 seconds.");
    expect(proofWait(deposit("certified"), shortChains(112), SENT_AT + 10_000, own)!.usual).toBe("About 110 seconds.");
    expect(proofWait(deposit("certified"), shortChains(175), SENT_AT + 10_000, own)!.usual).toBe("About 3 min.");
    expect(proofWait(deposit("certified"), shortChains(180), SENT_AT + 10_000, own)!.usual).toBe("About 3 min.");
    expect(proofWait(deposit("certified"), shortChains(360), SENT_AT + 10_000, own)!.usual).toBe("About 6 min.");
  });
  it("counts the seconds down to the nearest ten, never shows 0, and keeps minutes from 3 min on", () => {
    const at = (secs: number, eta = 120) => proofWait(deposit("certified"), shortChains(eta), SENT_AT + secs * 1000, own)!;
    expect(at(0).opens).toBe("Claim opens in about 120 seconds");
    expect(at(28).opens).toBe("Claim opens in about 100 seconds");
    expect(at(67).opens).toBe("Claim opens in about 60 seconds");
    expect(at(112).opens).toBe("Claim opens in about 10 seconds");
    expect(at(119).opens).toBe("Claim opens in about 10 seconds");
    expect(at(121).opens).toBe("Claim opens when the proof is ready");
    // A usual time of 3 minutes or more is told in minutes all the way: the unit comes from the usual time, never from what is left.
    expect(at(0, 200).opens).toBe("Claim opens in ~4 min");
    expect(at(30, 200).opens).toBe("Claim opens in ~3 min");
    expect(at(100, 200).opens).toBe("Claim opens in ~2 min");
  });
  it("keeps minutes to the end of a 6 minute wait and never switches to seconds", () => {
    const at = (secs: number) => proofWait(deposit("certified"), chains, SENT_AT + secs * 1000, own)!;
    expect(at(200).opens).toBe("Claim opens in ~3 min");
    expect(at(300).opens).toBe("Claim opens in ~1 min");
    expect(at(350).opens).toBe("Claim opens in ~1 min");
    for (let secs = 0; secs <= 360; secs += 10) expect(at(secs).opens).not.toContain("seconds");
  });
  it("makes the countdown and the bar add up to the usual time in seconds", () => {
    for (const eta of [120, 150]) for (let secs = 0; secs < eta; secs += 7) {
      const w = proofWait(deposit("certified"), shortChains(eta), SENT_AT + secs * 1000, own)!;
      const left = Number(/(\d+)/.exec(w.opens)![1]);
      const m = w.minutes!;
      expect(left).toBe(Math.max(m.of - m.so, 10));
    }
  });
  it("counts a wait in minutes as it always did: the time left rounded up to whole minutes, never under 1", () => {
    const at = (secs: number, eta: number) => proofWait(deposit("certified"), shortChains(eta), SENT_AT + secs * 1000, own)!.opens;
    expect(at(0, 372)).toBe("Claim opens in ~7 min");
    expect(at(31, 330)).toBe("Claim opens in ~5 min");
    expect(at(271, 330)).toBe("Claim opens in ~1 min");
  });
  it("shows the time so far in seconds too (60 of about 120), and in minutes once the usual time is 3 min or more", () => {
    expect(proofWait(deposit("certified"), shortChains(120), SENT_AT + 67_000, own)!.minutes).toEqual({ so: 60, of: 120, unit: "s" });
    expect(proofWait(deposit("certified"), shortChains(130), SENT_AT + 3_000, own)!.minutes).toEqual({ so: 0, of: 130, unit: "s" });
    expect(proofWait(deposit("certified"), chains, SENT_AT + 120_000, own)!.minutes).toEqual({ so: 2, of: 6, unit: "min" });
  });
  it("says 'Still waiting.' and keeps the bar once past the usual time", () => {
    const w = proofWait(deposit("settled"), shortChains(120), SENT_AT + 150_000, own)!;
    expect(w).toMatchObject({ late: true, usual: "Still waiting.", progress: 0.95, minutes: null });
  });
});

describe("the wait before a claim opens", () => {
  it("names the proof and the chain, the usual time from the chain's measured one, the time so far and how far along it is", () => {
    const w = proofWait(deposit("certified"), chains, SENT_AT + 120_000, own)!;
    expect(w.button).toBe("Claim on Solana");
    expect(w.line).toBe("Waiting for the bridge proof. Your tokens are safe in the bridge.");
    expect(w.usual).toBe("About 6 min.");
    expect(w.elapsed).toBe("2:00");
    expect(w.progress).toBeCloseTo(120 / 360);
    expect(w.late).toBe(false);
  });
  it("says when it opens (the time of day) and how many minutes have passed of the usual ones", () => {
    const w = proofWait(deposit("certified"), chains, SENT_AT + 120_000, own)!;
    // The countdown, in minutes from now: "Claim opens in ~4 min".
    expect(w.opens).toBe("Claim opens in ~4 min");
    expect(w.minutes).toEqual({ so: 2, of: 6, unit: "min" });
    // The time never lies in the past: with the usual time nearly over, it counts the last minute (never 0), in minutes like the rest of the card.
    const near = proofWait(deposit("certified"), chains, SENT_AT + 350_000, own)!;
    expect(near.opens).toBe("Claim opens in ~1 min");
  });
  it("has no minutes and no time of day once the usual time is over or when none is measured", () => {
    const late = proofWait(deposit("settled"), chains, SENT_AT + 700_000, own)!;
    expect([late.minutes, late.opens]).toEqual([null, "Claim opens when the proof is ready"]);
    const none = proofWait(deposit("sent"), [chains[0]!, { ...chains[1]!, etaInSeconds: null, etaSeconds: null }], SENT_AT + 5_000, own)!;
    expect([none.minutes, none.opens]).toEqual([null, "Claim opens when the proof is ready"]);
  });
  it("never reaches the end of the bar and says only that it is still waiting once it takes longer than the usual time", () => {
    const w = proofWait(deposit("settled"), chains, SENT_AT + 700_000, own)!;
    expect(w.progress).toBe(0.95);
    expect(w).toMatchObject({ late: true, usual: "Still waiting." });
  });
  it("has no bar to fill and makes no time claim when no time is measured", () => {
    const w = proofWait(deposit("sent"), [chains[0]!, { ...chains[1]!, etaInSeconds: null, etaSeconds: null }], SENT_AT + 5_000, own)!;
    expect(w).toMatchObject({ progress: null, usual: "" });
  });
  it("uses the time out of Rome for a claim on Ethereum", () => {
    const w = proofWait(transfer("settled"), chains, SENT_AT + 60_000, own)!;
    expect([w.button, w.usual]).toEqual(["Claim on Ethereum Sepolia", "About 15 min."]);
    expect(w.line).toBe("Waiting for the bridge proof. Your tokens are safe in the bridge.");
  });
  it("is for a claim the person makes: not with Receive off into Solana, not once ready, not for a stopped token", () => {
    expect(proofWait(deposit("certified"), chains, SENT_AT, { receive: false, evm: null })).toBeNull();
    expect(proofWait(deposit("ready_to_claim"), chains, SENT_AT, own)).toBeNull();
    expect(proofWait(deposit("certified", { stopped: { reason: "x", url: null } }), chains, SENT_AT, own)).toBeNull();
    expect(proofWait(deposit("certified", { toSolanaWallet: false, recipient: "0xaa" }), chains, SENT_AT, own)).toBeNull();
    expect(proofWait(deposit("certified", { toSolanaWallet: false, recipient: "0xAA" }), chains, SENT_AT, { receive: true, evm: "0xaa" })).toMatchObject({ button: "Claim on Rome Hadrian" });
  });
});

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });
const mount = async (el: React.ReactElement) => { await act(async () => { root.render(el); }); };
/** The Receive button: the row's own, or the Arriving view's off one, which says when it opens. */
const isReceive = (b: HTMLButtonElement): boolean => b.textContent === "Claim on Solana" || b.textContent === "Claim" || b.textContent?.trim().startsWith("Claim opens") === true;
const claims = (over: Partial<ClaimControl> = {}): ClaimControl => ({ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), toActivity: undefined, receive: true, ...over });

describe("the Arriving view before the proof is ready", () => {
  it("shows the Receive button off, with the reason, a bar and the time so far", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(SENT_AT + 61_000);
    await mount(<Flight state={followed("certified", { direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, toSolanaWallet: true })} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims()} />);
    const button = [...host.querySelectorAll("button")].find(isReceive)!;
    expect(button.disabled).toBe(true);
    expect(host.textContent).toContain("Waiting for the bridge proof. Your tokens are safe in the bridge.");
    expect(button.textContent?.trim()).toMatch(/^Claim opens in ~\d+ min$/);
    expect(host.querySelector(".sg-eta")?.textContent).toContain("1 min of ≈ 6");
    expect(host.querySelector(".sg-su-elapsed")).toBeNull();
    const bar = host.querySelector('[role="progressbar"]')!;
    expect(bar.getAttribute("aria-valuenow")).toBe("17");
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(host.querySelector(".sg-eta")?.textContent).toContain("2 min of ≈ 6");
  });
  it("shows nothing of the kind once the claim is ready", async () => {
    await mount(<Flight state={followed("ready_to_claim", { direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, toSolanaWallet: true })} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims()} />);
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
  });
});

describe("the wait note's time line", () => {
  const noEta = [chains[0]!, { ...chains[1]!, etaInSeconds: null, etaSeconds: null }];
  const inbound = { direction: "in" as const, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, toSolanaWallet: true };
  it("renders no time line with no measured ETA", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(SENT_AT + 5_000);
    await mount(<Flight state={followed("sent", inbound)} chains={noEta} wallets={{ evm: null, solana: "S0" }} claims={claims()} />);
    expect(host.querySelector(".sg-wait")).not.toBeNull();
    expect(host.querySelector(".sg-wait .sg-flight-after")).toBeNull();
    expect(host.textContent).not.toContain("A few minutes");
  });
  it("keeps the bar the normal colour past the ETA and says only that it is still waiting", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(SENT_AT + 700_000);
    await mount(<Flight state={followed("certified", inbound)} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims()} />);
    expect(host.querySelector(".sg-bar")?.classList.contains("late")).toBe(false);
    expect(host.querySelector(".sg-wait .sg-flight-after")?.textContent).toBe("Still waiting.");
  });
});

describe("the wait for a proof the record says is ready", () => {
  const ready = { direction: "in" as const, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, toSolanaWallet: true, recipient: "0xaa" };
  const notReady = () => Promise.reject(new ClaimError(409, "proof_not_ready", "The proof for this transfer is not ready yet. Try again shortly."));
  const answer = { transfer: {}, steps: [{ id: "r", kind: "solana-receive", fee: null }] };
  const onSol = { evm: null, solana: "S0" };
  const buttons = () => [...host.querySelectorAll("button")].filter(isReceive);
  beforeEach(() => { forgetFees(); loadClaim.mockReset(); });
  it("says it waits for the proof, with the time so far and a bar, while the API answers proof_not_ready, and opens Receive when it answers", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(SENT_AT + 61_000);
    loadClaim.mockImplementationOnce(notReady).mockImplementationOnce(notReady).mockResolvedValue(answer);
    await mount(<Flight state={followed("ready_to_claim", ready)} chains={chains} wallets={onSol} claims={claims({ fee: true })} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(buttons()).toHaveLength(1);
    expect(buttons()[0]!.disabled).toBe(true);
    expect(host.textContent).toContain("Waiting for the bridge proof. Your tokens are safe in the bridge.");
    expect(host.textContent).not.toContain("Checking your wallet and the fee.");
    expect(host.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(host.querySelector(".sg-eta")?.textContent).toContain("1 min of ≈ 6");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(buttons()[0]!.disabled).toBe(true);
    expect(host.querySelector(".sg-eta")?.textContent).toContain("1 min of ≈ 6");
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(buttons()).toHaveLength(1);
    expect(buttons()[0]!.disabled).toBe(false);
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
    expect(host.textContent).not.toContain("Waiting for the bridge proof");
  });
  it("shows the wait for a second transfer whose proof is missing although an earlier transfer of the wallet already showed the fee", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(SENT_AT + 61_000);
    loadClaim.mockImplementation((id: string) => (id === "b" ? notReady() : Promise.resolve(answer)));
    const props = { chains, wallets: onSol, claims: claims({ fee: true }) };
    await mount(<Flight state={followed("ready_to_claim", { id: "a", ...ready })} {...props} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(buttons()[0]!.disabled).toBe(false);
    await mount(<Flight state={followed("ready_to_claim", { id: "b", ...ready })} {...props} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(buttons()[0]!.disabled).toBe(true);
    expect(host.textContent).toContain("Waiting for the bridge proof. Your tokens are safe in the bridge.");
    expect(host.querySelector('[role="progressbar"]')).not.toBeNull();
    await mount(<Flight state={followed("ready_to_claim", { id: "c", ...ready })} {...props} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(buttons()[0]!.disabled).toBe(false);
    expect(host.textContent).not.toContain("Waiting for the bridge proof");
  });
  it("keeps one Claim row's missing proof from holding another row of the same wallet", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(SENT_AT + 61_000);
    loadClaim.mockImplementation((id: string) => (id === "a" ? notReady() : Promise.resolve(answer)));
    const rows = [transfer("ready_to_claim", { id: "a", ...ready }), transfer("ready_to_claim", { id: "b", ...ready })];
    await mount(<NewLists tab="claim" history={{ kind: "ready", transfers: rows } as never} chains={chains} open activeId={null} onOpen={() => {}} claims={claims({ fee: true, solana: "S0" })} onMakeBridgeable={undefined} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    const [first, second] = [...host.querySelectorAll("li")];
    expect(first!.textContent).toContain("Waiting for the bridge proof");
    expect([...first!.querySelectorAll("button")].find(isReceive)!.disabled).toBe(true);
    expect(second!.textContent).not.toContain("Waiting for the bridge proof");
    expect([...second!.querySelectorAll("button")].find(isReceive)!.disabled).toBe(false);
  });
  it("keeps 'Checking your wallet and the fee' for a fee read that fails for another reason", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(SENT_AT + 61_000);
    loadClaim.mockRejectedValue(new ClaimError(500, "internal", "down"));
    await mount(<Flight state={followed("ready_to_claim", ready)} chains={chains} wallets={onSol} claims={claims({ fee: true })} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(buttons()[0]!.disabled).toBe(true);
    expect(host.textContent).toContain("Checking your wallet and the fee.");
    expect(host.textContent).not.toContain("Waiting for the bridge proof");
    expect(host.querySelector('[role="progressbar"]')).toBeNull();
  });
  it("is said in the Claim row too, with its button off", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    vi.setSystemTime(SENT_AT + 61_000);
    loadClaim.mockImplementation(notReady);
    const row = transfer("ready_to_claim", { id: "c1", ...ready });
    await mount(<NewLists tab="claim" history={{ kind: "ready", transfers: [row] } as never} chains={chains} open activeId={null} onOpen={() => {}} claims={claims({ fee: true, solana: "S0" })} onMakeBridgeable={undefined} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    const receive = [...host.querySelectorAll("button")].find(isReceive)!;
    expect(receive.disabled).toBe(true);
    expect(host.textContent).toContain("Waiting for the bridge proof. Your tokens are safe in the bridge.");
    expect(host.querySelector('[role="progressbar"]')).not.toBeNull();
  });
});

describe("the token's logo on the Arriving view", () => {
  const DAI: TokenEntry = { address: "0xa1", mint: "DaiMint11111111111111111111111111111111111", symbol: "DAI", name: "DAI (Rome)", decimals: 18, addedBy: "rome", originNetwork: 0, originToken: `0x${"d1".repeat(20)}`, adapter: "0xad", logo: "/v1/logos/dai" };
  const sent = (token: NonNullable<TransferView["token"]>) => followed("sent", { direction: "out", fromSolanaWallet: true, token });
  it("is found by where the token was born, as the record names it, not only by its address on Rome", async () => {
    await mount(<Flight state={sent({ symbol: "DAI", decimals: 18, originNetwork: 0, address: DAI.originToken! })} chains={chains} tokens={[DAI]} wallets={{ evm: null, solana: "S0" }} />);
    expect(host.querySelector(".sg-flight-sum img")?.getAttribute("src")).toBe("/v1/logos/dai");
  });
  it("is found by the token's address on Rome too, and a token the list does not hold keeps its letter", async () => {
    await mount(<Flight state={sent({ symbol: "DAI", decimals: 18, address: DAI.address })} chains={chains} tokens={[DAI]} wallets={{ evm: null, solana: "S0" }} />);
    expect(host.querySelector(".sg-flight-sum img")?.getAttribute("src")).toBe("/v1/logos/dai");
    await mount(<Flight state={sent({ symbol: "DAI", decimals: 18, originNetwork: 0, address: `0x${"ee".repeat(20)}` })} chains={chains} tokens={[DAI]} wallets={{ evm: null, solana: "S0" }} />);
    expect(host.querySelector(".sg-flight-sum img")).toBeNull();
  });
});

describe("the picker's Solana rows", () => {
  const SOLTOKEN: TokenEntry = { address: "0xaa", mint: NATIVE_SOL_MINT, symbol: "SOL", name: "Wrapped SOL (Rome)", decimals: 9, addedBy: "rome" };
  const DAIT: TokenEntry = { address: "0xbb", mint: "DaiMint22222222222222222222222222222222222", symbol: "DAI", name: "DAI (Rome)", decimals: 18, addedBy: "rome" };
  const [tokens] = [[SOLTOKEN, DAIT]];
  const balances = (holder: string, amount: string | null): BalancesView => ({ token: { symbol: "X", decimals: 9 }, balances: [{ networkId: null, chain: "Solana", holder: "solana", address: holder, amount, asOf: "x", ...(amount === null && { error: "unavailable" as const }) }] });
  const props = (over: Partial<TokenPickerProps> = {}): TokenPickerProps => ({
    title: "Send from.", side: { kind: "solana" }, romeSide: "solana", onRomeSide: () => {}, chains, onOther: () => {}, tokens, mint: DAIT.mint, onMint: () => {}, solana: TESTNET_SOLANA,
    wallets: { evm: null, solana: "S0" }, walletNames: { evm: null, solana: null }, ownSol: 2_000_000_000n, ethereumChainId: 11155111, onUseNew: () => {}, onAddToken: () => {}, onClose: () => {},
    readBalances: async (token) => (token === SOLTOKEN.address ? balances("S0", "500000000") : balances("S0", "3000000000000000000")), ...over,
  });
  const figures = () => [...document.body.querySelectorAll('.sg-trow')].map((o) => [o.querySelector("b")?.textContent, o.querySelector(".held")?.textContent]);
  const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); expect(done()).toBe(true); };

  it("shows wrapped SOL as the token account and the wallet's own SOL together, whichever token is selected, and the other token's figure", async () => {
    await mount(<TokenPicker {...props()} />);
    await until(() => figures().every(([, h]) => h !== undefined));
    expect(figures()).toEqual([["DAI", "3"], ["SOL", "2.5"]]); // what the wallet holds comes first, the largest balance first
  });
  it("shows a dash for a row whose read failed, never a blank that reads as nothing held", async () => {
    await mount(<TokenPicker {...props({ readBalances: async (token) => { if (token === DAIT.address) throw new Error("down"); return balances("S0", "0"); } })} />);
    await until(() => figures().every(([, h]) => h !== undefined));
    expect(figures()[1]).toEqual(["DAI", "—"]);
  });
});

describe("the short card's pay choice", () => {
  const alpha = view({ networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", chainId: 107 });
  const card = (other: typeof solanaShown | null, otherRead?: "loading" | "failed") => (
    <MakeCard meta={{ name: "Chainlink", symbol: "LINK", decimals: 18 }} address={ROME_TOKEN} rome={alpha} comesFrom="Ethereum Sepolia" answer={evmShown} other={other} otherRead={otherRead} lane="evm" wallets={{ evm: "0xabc", solana: "S0" }} walletNames={{ evm: "MetaMask", solana: "Phantom" }}
      logo file={null} fileError={null} short={null} onChoose={() => {}} onLane={() => {}} onStart={() => {}} onConnect={() => {}} />
  );
  const options = () => [...host.querySelectorAll<HTMLButtonElement>('.sg-payopt')];
  it("cannot take the other wallet's kind while its price is being read, and can once it is shown", async () => {
    await mount(card(null, "loading"));
    expect(options().map((o) => o.disabled)).toEqual([false, true]);
    expect(options()[1]!.textContent).toContain("Checking the price");
    await mount(card(solanaShown));
    expect(options().map((o) => o.disabled)).toEqual([false, false]);
  });
  it("leaves the other wallet's kind selectable when its price could not be read", async () => {
    await mount(card(null, "failed"));
    expect(options().map((o) => o.disabled)).toEqual([false, false]);
    expect(options()[1]!.textContent).toContain("Price not checked");
  });
});

describe("an EVM claim into Rome with Receive on, whose proof the API does not hold yet", () => {
  const into = { direction: "in" as const, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, toSolanaWallet: false, recipient: "0xaa" };
  const notReady = () => Promise.reject(new ClaimError(409, "proof_not_ready", "The proof for this transfer is not ready yet. Try again shortly."));
  const steps = { transfer: {}, steps: [{ id: "claim", kind: "evm-tx" }] };
  const mine = { evm: "0xaa", solana: null };
  const claimButton = (scope: ParentNode = host) => [...scope.querySelectorAll("button")].find((b) => b.textContent === "Claim on Rome Hadrian" || b.textContent === "Claim" || b.textContent?.trim().startsWith("Claim opens") === true)!;
  const fake = () => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); vi.setSystemTime(SENT_AT + 61_000); };
  beforeEach(() => { forgetFees(); loadClaim.mockReset(); });
  it("shows the proof wait on the Arriving view, with the button off, and opens it when the steps come", async () => {
    fake();
    loadClaim.mockImplementationOnce(notReady).mockResolvedValue(steps);
    await mount(<Flight state={followed("ready_to_claim", into)} chains={chains} wallets={mine} claims={claims({ evm: "0xaa" })} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(claimButton().disabled).toBe(true);
    expect(host.textContent).toContain("Waiting for the bridge proof. Your tokens are safe in the bridge.");
    expect(host.querySelector('[role="progressbar"]')).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(claimButton().disabled).toBe(false);
    expect(host.textContent).not.toContain("Waiting for the bridge proof");
  });
  it("shows it in the Claim row too, and shows nothing of it once the steps are there", async () => {
    fake();
    loadClaim.mockImplementation((id: string) => (id === "a" ? notReady() : Promise.resolve(steps)));
    const rows = [transfer("ready_to_claim", { id: "a", ...into }), transfer("ready_to_claim", { id: "b", ...into })];
    await mount(<NewLists tab="claim" history={{ kind: "ready", transfers: rows } as never} chains={chains} open activeId={null} onOpen={() => {}} claims={claims({ evm: "0xaa" })} onMakeBridgeable={undefined} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    const [first, second] = [...host.querySelectorAll("li")];
    expect(first!.textContent).toContain("Waiting for the bridge proof");
    expect(claimButton(first!).disabled).toBe(true);
    expect(second!.textContent).not.toContain("Waiting for the bridge proof");
    expect(claimButton(second!).disabled).toBe(false);
  });
  it("counts a click answered 'Not ready to claim yet' as the wait", async () => {
    fake();
    loadClaim.mockImplementation(() => new Promise(() => {}));
    const ui = { kind: "info" as const, line: "Waiting for the bridge proof. Your tokens are safe in the bridge.", view: buildView("B4", { chain: "Ethereum Sepolia" }) };
    await mount(<Flight state={followed("ready_to_claim", into)} chains={chains} wallets={mine} claims={claims({ evm: "0xaa", uiOf: () => ui })} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(host.textContent).toContain("Waiting for the bridge proof. Your tokens are safe in the bridge.");
    expect(host.textContent).not.toContain("Not ready to claim yet");
    expect(claimButton().disabled).toBe(true);
  });
  it("shows the wait, not the click's 'Not ready to claim yet' line, in the Claim row", async () => {
    fake();
    loadClaim.mockImplementation(() => new Promise(() => {}));
    const ui = { kind: "info" as const, line: "Waiting for the bridge proof. Your tokens are safe in the bridge.", view: buildView("B4", { chain: "Ethereum Sepolia" }) };
    await mount(<NewLists tab="claim" history={{ kind: "ready", transfers: [transfer("ready_to_claim", { id: "a", ...into })] } as never} chains={chains} open activeId={null} onOpen={() => {}} claims={claims({ evm: "0xaa", uiOf: () => ui })} onMakeBridgeable={undefined} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(host.textContent).toContain("Waiting for the bridge proof. Your tokens are safe in the bridge.");
    expect(host.textContent).not.toContain("Not ready to claim yet");
  });
  it("asks nothing for a claim by hand onto another chain, only for a claim into a Rome chain", async () => {
    fake();
    const out = { direction: "out" as const, source: { networkId: 1, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, fromSolanaWallet: false, recipient: "0xaa" };
    await mount(<NewLists tab="claim" history={{ kind: "ready", transfers: [transfer("ready_to_claim", { id: "h", ...out })] } as never} chains={chains} open activeId={null} onOpen={() => {}} claims={claims({ evm: "0xaa" })} onMakeBridgeable={undefined} />);
    await mount(<Flight state={followed("ready_to_claim", out)} chains={chains} wallets={mine} claims={claims({ evm: "0xaa" })} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(loadClaim).not.toHaveBeenCalled();
  });
  it("asks once for a row and the Arriving view of the same transfer together, and never again once the steps have come", async () => {
    fake();
    loadClaim.mockResolvedValue(steps);
    const t = transfer("ready_to_claim", { id: "same", ...into });
    const both = (
      <>
        <NewLists tab="claim" history={{ kind: "ready", transfers: [t] } as never} chains={chains} open activeId={null} onOpen={() => {}} claims={claims({ evm: "0xaa" })} onMakeBridgeable={undefined} />
        <Flight state={followed("ready_to_claim", { id: "same", ...into })} chains={chains} wallets={mine} claims={claims({ evm: "0xaa" })} />
      </>
    );
    await mount(both);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(loadClaim).toHaveBeenCalledTimes(1);
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount(both);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(loadClaim).toHaveBeenCalledTimes(1);
    expect(claimButton(host.querySelector("li")!).disabled).toBe(false);
  });
  it("asks nothing for a claim another wallet may make", async () => {
    fake();
    await mount(<Flight state={followed("ready_to_claim", into)} chains={chains} wallets={{ evm: "0xbb", solana: null }} claims={claims({ evm: "0xbb" })} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(loadClaim).not.toHaveBeenCalled();
  });
});

describe("a list that could not load", () => {
  it("has a Try again button that reads the lists again, and none when the page offers no way", async () => {
    const reload = vi.fn();
    await mount(<NewLists tab="claim" history={{ kind: "failed" }} chains={chains} open activeId={null} onOpen={() => {}} claims={claims({ reload })} onMakeBridgeable={undefined} />);
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent === "Try again")!;
    await act(async () => { button.click(); });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Solgate cannot load your transfers.");
    await mount(<NewLists tab="claim" history={{ kind: "failed" }} chains={chains} open activeId={null} onOpen={() => {}} claims={claims()} onMakeBridgeable={undefined} />);
    expect([...host.querySelectorAll("button")].some((b) => b.textContent === "Try again")).toBe(false);
    expect(host.textContent).toContain("Solgate cannot load your transfers. Existing transfers are unaffected.");
  });
});
