// @vitest-environment jsdom
// Receive and its status, mounted: a Receive the page signed is shown as arrived with its Solana transaction at once, whatever the record
// still says; the proof is probed for Receive whatever the fee switch says, so the button is off and nobody is told "ready" before Rubicon's root covers the deposit; a Receive click that finds the proof
// not ready never retries by itself; a stopped token's deposit says "Paused".
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { ClaimError } from "../claim/api";
import type { ClaimControl } from "../claim/control";
import type { ClaimUi } from "../claim/run";
import { followed, transfer } from "../status/fixtures";
import { statusWord } from "../status/model";
import { Flight } from "./Flight";
import { forgetFees } from "./flightFacts";
import { NewLists } from "./Lists";
import { flightSteps, flightTitle, statusTone } from "./model";
import type { NotifyControl } from "./useReadyNotice";

const loadClaim = vi.hoisted(() => vi.fn());
vi.mock("../claim/api", async (orig) => ({ ...(await orig<typeof import("../claim/api")>()), loadClaim }));
vi.mock("../claim/receiver", () => ({ isReceiver: async () => true }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const view = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const chains = [view({ networkId: 1, name: "Rome Hadrian", kind: "rome" }), view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", etaInSeconds: 360, etaOutSeconds: 900 })];
const SENT_AT = Date.parse("2026-10-30T08:00:00Z");
const deposit = { direction: "in" as const, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, toSolanaWallet: true, recipient: "0xaa" };
const onSol = { evm: null, solana: "S0" };
const SIG = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const LINK = `https://explorer.solana.com/tx/${SIG}`;
const inWalletUi: ClaimUi = { kind: "done", line: "Arrived.", inWallet: true, signature: SIG, link: LINK };
const claims = (over: Partial<ClaimControl> = {}): ClaimControl => ({ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), toActivity: undefined, receive: true, ...over });
const isReceive = (b: HTMLButtonElement): boolean => b.textContent === "Claim on Solana" || b.textContent === "Claim" || b.textContent?.trim().startsWith("Claim opens") === true;
const notReady = () => Promise.reject(new ClaimError(409, "proof_not_ready", "The proof for this transfer is not ready yet. Try again shortly."));
const open = { transfer: {}, steps: [{ id: "r", kind: "solana-receive", fee: null }] };

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); forgetFees(); loadClaim.mockReset(); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });
const mount = async (el: React.ReactElement) => { await act(async () => { root.render(el); }); };
const timers = () => { vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] }); vi.setSystemTime(SENT_AT + 61_000); };

describe("a Receive the page signed and saw confirmed is shown as arrived, with its transaction", () => {
  // The record is whatever the worker has so far: still ready to receive, or already claimed (which reads as "Ready to move" for a Solana receiver).
  for (const status of ["ready_to_claim", "claimed"] as const) {
    it(`the view says Arrived and the Solana transaction while the record is still ${status}, with no Ready to move and no button`, async () => {
      await mount(<Flight state={followed(status, deposit)} chains={chains} wallets={onSol} claims={claims({ uiOf: () => inWalletUi })} />);
      expect(host.querySelector("h2")?.textContent).toBe("Arrived.");
      expect(host.textContent).toContain("Arrived.");
      expect(host.textContent).not.toContain("Ready to move");
      expect(host.textContent).not.toContain("Your move");
      expect(host.textContent).not.toContain("Arriving.");
      expect([...host.querySelectorAll("button")].some((b) => b.className.includes("sg-cta") && /Claim on Solana|Move/.test(b.textContent ?? ""))).toBe(false);
      const links = [...host.querySelectorAll("a")].filter((a) => a.getAttribute("href") === LINK);
      expect(links.length).toBeGreaterThan(0);
      // the line names the transaction (short) and links it; step IV is checked with the same link
      expect(host.querySelector(".sg-flight-line a")?.textContent).toBe("5VER…kQUW ↗");
      expect(host.querySelector(".sg-steps li:last-child")?.className).toBe("done");
    });
  }
  it("a Move that came back confirmed reads Moved to your wallet, as arrived, with no Solana link it does not have", async () => {
    const moved: ClaimUi = { kind: "done", line: "Arrived.", inWallet: true };
    await mount(<Flight state={followed("claimed", deposit)} chains={chains} wallets={onSol} claims={claims({ uiOf: () => moved })} />);
    expect(host.querySelector("h2")?.textContent).toBe("Arrived.");
    expect(host.textContent).toContain("Arrived.");
    expect(host.textContent).not.toContain("Move sent");
    expect(host.textContent).not.toContain("Ready to move");
  });
  it("an idle row is unchanged: the record decides", async () => {
    await mount(<Flight state={followed("claimed", deposit)} chains={chains} wallets={onSol} claims={claims()} />);
    expect(host.querySelector("h2")?.textContent).toBe("Ready to move.");
  });
  it("Activity says Arrived for it, in the green tone, not Ready to move", async () => {
    const row = transfer("claimed", { id: "a1", ...deposit });
    await mount(<NewLists tab="activity" history={{ kind: "ready", transfers: [row] } as never} chains={chains} open activeId={null} onOpen={() => {}} claims={claims({ uiOf: () => inWalletUi })} onMakeBridgeable={undefined} />);
    const status = host.querySelector(".sg-status")!;
    expect(status.textContent).toBe("Arrived");
    expect(status.className).toContain("good");
  });
  it("the Claim row keeps its line with the Solana transaction and has no button", async () => {
    const row = transfer("ready_to_claim", { id: "c1", ...deposit });
    await mount(<NewLists tab="claim" history={{ kind: "ready", transfers: [row] } as never} chains={chains} open activeId={null} onOpen={() => {}} claims={claims({ uiOf: () => inWalletUi, solana: "S0" })} onMakeBridgeable={undefined} />);
    expect(host.textContent).toContain("Arrived.");
    expect(host.querySelector(`a[href="${LINK}"]`)).not.toBeNull();
    expect([...host.querySelectorAll("button")].some(isReceive)).toBe(false);
  });
});

describe("the proof is probed for Receive whatever the fee switch says", () => {
  const ready = { ...deposit };
  const buttons = () => [...host.querySelectorAll("button")].filter(isReceive);
  it("with the fee off, a proof the API does not have yet keeps Receive off, with the wait and no notice", async () => {
    timers();
    loadClaim.mockImplementation(notReady);
    const notify: NotifyControl = { on: true, toggle: vi.fn(), blocked: false, ready: vi.fn() };
    await mount(<Flight state={followed("ready_to_claim", ready)} chains={chains} wallets={onSol} claims={claims({ fee: false })} notify={notify} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(loadClaim).toHaveBeenCalled();
    expect(buttons()).toHaveLength(1);
    expect(buttons()[0]!.disabled).toBe(true);
    expect(buttons()[0]!.textContent?.trim()).toMatch(/^Claim opens/);
    expect(host.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(notify.ready).not.toHaveBeenCalled();
  });
  it("with the fee off, Receive opens, and Notify me fires once, only when the API answers with steps", async () => {
    timers();
    loadClaim.mockImplementationOnce(notReady).mockImplementationOnce(notReady).mockResolvedValue(open);
    const notify: NotifyControl = { on: true, toggle: vi.fn(), blocked: false, ready: vi.fn() };
    await mount(<Flight state={followed("ready_to_claim", ready)} chains={chains} wallets={onSol} claims={claims({ fee: false })} notify={notify} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(notify.ready).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(buttons()[0]!.disabled).toBe(true);
    expect(notify.ready).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(buttons()[0]!.disabled).toBe(false);
    expect(buttons()[0]!.textContent).toBe("Claim on Solana");
    expect(notify.ready).toHaveBeenCalledTimes(1);
  });
  it("the Claim row's Receive is off with the wait while the proof is not there, with the fee off too", async () => {
    timers();
    loadClaim.mockImplementation(notReady);
    const row = transfer("ready_to_claim", { id: "c1", ...ready });
    await mount(<NewLists tab="claim" history={{ kind: "ready", transfers: [row] } as never} chains={chains} open activeId={null} onOpen={() => {}} claims={claims({ fee: false, solana: "S0" })} onMakeBridgeable={undefined} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    const receive = [...host.querySelectorAll("button")].find(isReceive)!;
    expect(receive.disabled).toBe(true);
    expect(host.querySelector('[role="progressbar"]')).not.toBeNull();
  });
  it("a Receive click that finds the proof not ready shows the line once and never retries by itself (no wallet prompt nobody clicked)", async () => {
    timers();
    const row = transfer("ready_to_claim", { id: "c2", ...ready });
    const view = { row: "B4" as const, message: "Ethereum Sepolia is posting the proof. Your tokens are safe in the bridge.", details: null, retry: null, seconds: null, actions: [], reportable: false, params: {} };
    const run = vi.fn();
    loadClaim.mockResolvedValue(open);
    await mount(<NewLists tab="claim" history={{ kind: "ready", transfers: [row] } as never} chains={chains} open activeId={null} onOpen={() => {}} claims={claims({ fee: false, solana: "S0", run, uiOf: () => ({ kind: "info", line: view.message, view }) })} onMakeBridgeable={undefined} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(host.textContent).not.toContain("Trying again");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("the row waits at Confirmed until Rubicon's root covers it", () => {
  it("a Confirmed deposit to a Solana wallet shows the wait, not Your move, and no Receive button lit", async () => {
    timers();
    await mount(<Flight state={followed("settled", deposit)} chains={chains} wallets={onSol} claims={claims({ fee: false })} />);
    expect(host.querySelector("h2")?.textContent).toBe("Arriving.");
    expect(host.textContent).not.toContain("Your move");
    expect(buttons().every((b) => b.disabled)).toBe(true);
    function buttons() { return [...host.querySelectorAll("button")].filter(isReceive); }
    expect(statusWord(transfer("settled", deposit))).toBe("Confirmed");
  });
});

describe("a stopped token's deposit says Paused", () => {
  const stopped = { reason: "x", url: null };
  for (const status of ["sent", "certified", "settled", "ready_to_claim"] as const) {
    it(`at ${status}: Paused in Activity, Paused. as the title, no Your move, no countdown`, async () => {
      timers();
      const t = transfer(status, { ...deposit, stopped, token: { symbol: "TKN", decimals: 6 } });
      expect(statusWord(t)).toBe("Paused");
      expect(statusTone(t)).toBe("");
      expect(flightTitle(t, null)).toBe("Paused.");
      expect(flightSteps(t, chains).map((s) => s.state)).not.toContain("turn");
      expect(flightSteps(t, chains).some((s) => s.state === "paused")).toBe(true);
      await mount(<Flight state={{ id: t.id, transfer: t, problem: null }} chains={chains} wallets={onSol} claims={claims()} />);
      expect(host.querySelector("h2")?.textContent).toBe("Paused.");
      expect(host.textContent).not.toContain("Your move");
      expect(host.textContent).not.toContain("opens in");
      expect(host.querySelector('[role="progressbar"]')).toBeNull();
      expect(host.textContent).toContain("TKN is paused on Solgate");
      expect([...host.querySelectorAll("button")].some(isReceive)).toBe(false);
    });
  }
  it("a transfer that is not stopped is unchanged", () => {
    expect(statusWord(transfer("ready_to_claim", deposit))).toBe("Ready to claim");
    expect(flightTitle(transfer("sent", deposit), null)).toBe("Arriving.");
  });
});
