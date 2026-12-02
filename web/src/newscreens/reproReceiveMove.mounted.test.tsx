// @vitest-environment jsdom
// Transfer aa7b9c74 on Hadrian (2026-11-19). The Receive was confirmed (~15:46:45Z) and the page showed "Arrived." with the signature; the page then loaded again
// (15:46:58Z), so the click's in-memory state was gone, while the worker's record was still ready_to_claim (recorded at 15:47:41Z). After the fix the API marks the row
// `recording` (it used to present it as `claimed`, which read as "Ready to move" with a Move button whose click answered `recording`: a line and the button stayed).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TransferView } from "../app/api";
import type { ClaimControl } from "../claim/control";
import { claimKind, SAY } from "../claim/model";
import { createClaimer, type ClaimUi } from "../claim/run";
import { inFlight, pendingCounts } from "../history/counts";
import { transfer } from "../status/fixtures";
import { statusWord } from "../status/model";
import { startPolling } from "../status/poll";
import { Flight } from "./Flight";
import { forgetFees } from "./flightFacts";
import { NewLists } from "./Lists";
import { flightSteps, flightTitle, statusTone } from "./model";

vi.mock("../claim/receiver", () => ({ isReceiver: async () => true }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const view = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const chains = [view({ networkId: 74, name: "Rome Hadrian", kind: "rome" }), view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum" })];
const deposit = { direction: "in" as const, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 74, name: "Rome Hadrian" }, toSolanaWallet: true, recipient: `0x${"57".repeat(20)}` };
// What GET /v1/transfers/:id and the lists answer between the Receive and the worker's record, after the fix.
const recording: TransferView = { ...transfer("ready_to_claim", { id: "aa7b9c74", ...deposit }), recording: true };
const claims = (over: Partial<ClaimControl> = {}): ClaimControl => ({ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), toActivity: undefined, receive: true, solana: "S0", ...over });
const actionButtons = () => [...host.querySelectorAll("button")].filter((b) => /Receive|Move|Claim/.test(b.textContent ?? ""));

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); forgetFees(); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const mount = async (el: React.ReactElement) => { await act(async () => { root.render(el); }); };

describe("a Receive on the chain whose record has not caught up offers no Receive and no Move, on any view, after a page load too", () => {
  it("model: no claim kind, reads done (Arrived, good tone), no Your move, not counted as waiting, still read", () => {
    expect(claimKind(recording, chains, true, null)).toBeNull();
    expect(statusWord(recording)).toBe("Arrived");
    expect(statusTone(recording)).toBe("good");
    expect(flightTitle(recording, null)).toBe("Arrived.");
    expect(flightSteps(recording, chains).map((s) => s.state)).toEqual(["done", "done", "done", "done"]);
    const lists = { kind: "ready", partial: false, transfers: [recording] } as never;
    expect(inFlight(lists)).toBe(true);
    expect(pendingCounts(lists, lists).claim).toBe(0);
  });
  it("the Claim tab and the Flight view show no action button for it (fresh page: the click's state is idle)", async () => {
    await mount(<NewLists tab="claim" history={{ kind: "ready", transfers: [recording] } as never} chains={chains} open activeId={null} onOpen={() => {}} claims={claims()} onMakeBridgeable={undefined} />);
    expect(actionButtons()).toEqual([]);
    await mount(<Flight state={{ id: recording.id, transfer: recording, problem: null }} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims()} />);
    expect(host.querySelector("h2")?.textContent).toBe("Arrived.");
    expect(host.textContent).not.toContain("Ready to move");
    expect(host.textContent).not.toContain("Your move");
    expect(actionButtons()).toEqual([]);
  });
  it("the same page keeps Arrived with the Solana transaction while the record is recording", async () => {
    const SIG = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
    const done: ClaimUi = { kind: "done", line: "Arrived.", inWallet: true, signature: SIG, link: `https://explorer.solana.com/tx/${SIG}` };
    await mount(<Flight state={{ id: recording.id, transfer: recording, problem: null }} chains={chains} wallets={{ evm: null, solana: "S0" }} claims={claims({ uiOf: () => done })} />);
    expect(host.querySelector("h2")?.textContent).toBe("Arrived.");
    expect(host.textContent).toContain("Arrived.");
    expect(actionButtons()).toEqual([]);
  });
  it("a button from an older read that gets the API's recording answer gives way to the line (no button left to click)", async () => {
    const ui: ClaimUi[] = [];
    const claimer = createClaimer({
      load: vi.fn().mockResolvedValue({ transfer: recording, steps: [], state: "recording", message: SAY.recording }), shownFee: () => null,
      signers: {} as never, connect: vi.fn(), refresh: vi.fn(), onUi: (_id, u) => { ui.push(u); }, wallets: () => ({ evm: null, solana: "S0" }), isReceiver: vi.fn().mockResolvedValue(true),
    });
    const older = { ...transfer("ready_to_claim", { id: "aa7b9c74", ...deposit }) };
    await claimer.run(older, "receive");
    expect(ui[ui.length - 1]).toEqual({ kind: "done", line: SAY.recording, inWallet: true, recorded: true });
    await mount(<NewLists tab="claim" history={{ kind: "ready", transfers: [older] } as never} chains={chains} open activeId={null} onOpen={() => {}} claims={claims({ uiOf: () => ui[ui.length - 1]! })} onMakeBridgeable={undefined} />);
    expect(actionButtons()).toEqual([]);
    expect(host.textContent).toContain(SAY.recording);
  });
  it("the transfer view keeps reading a recording row until the record shows where the tokens are", async () => {
    vi.useFakeTimers();
    const load = vi.fn().mockResolvedValueOnce(recording).mockResolvedValueOnce({ ...transfer("received", { id: "aa7b9c74", ...deposit }) });
    const stop = startPolling("aa7b9c74", { load, onEvent: () => {}, hidden: () => false });
    await vi.advanceTimersByTimeAsync(10_001);
    expect(load).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(load).toHaveBeenCalledTimes(2);
    stop();
    vi.useRealTimers();
  });
});
