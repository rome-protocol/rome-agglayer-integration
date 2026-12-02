// @vitest-environment jsdom
// The waiting views of a claim or move: the line says the person can leave and where to follow it, a button goes there, and Activity and the Claim row tell the same story.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { Flight } from "../newscreens/Flight";
import { NewLists } from "../newscreens/Lists";
import { followed, listed, transfer } from "../status/fixtures";
import type { ClaimControl } from "./control";
import { SAY } from "./model";
import type { ClaimUi } from "./run";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const view = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const chains = [view({ networkId: 1, name: "Rome Hadrian", kind: "rome" }), view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum" })];
const LINK = "https://sepolia.etherscan.io/tx/0xhash";
const WAIT: ClaimUi = { kind: "done", line: SAY.claimedOn("Ethereum Sepolia"), link: LINK, track: "waiting" };
const SLOW: ClaimUi = { kind: "done", line: SAY.claimedOn("Ethereum Sepolia"), link: LINK, track: "slow" };
const LANDED: ClaimUi = { kind: "done", line: SAY.claimedOn("Ethereum Sepolia"), link: LINK, track: "landed" };
const control = (ui: ClaimUi, toActivity: (() => void) | undefined = vi.fn()): ClaimControl => ({ uiOf: () => ui, busy: false, run: vi.fn(), toActivity });
const plain = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const mount = async (el: React.ReactElement) => { await act(async () => { root.render(el); }); };
const button = (label: string | RegExp) => [...host.querySelectorAll("button")].find((b) => (typeof label === "string" ? b.textContent === label : label.test(b.textContent ?? "")));

describe("the Claim row while a claim waits", () => {
  const rows = (claims: ClaimControl) => <NewLists tab="claim" history={listed(["ready_to_claim"])} chains={chains} open activeId={null} onOpen={() => {}} claims={claims} />;
  it("says the person can leave and where to follow it, with a button to Activity", async () => {
    const toActivity = vi.fn();
    await mount(rows(control(WAIT, toActivity)));
    expect(host.textContent).toContain("Arrived on Ethereum Sepolia.");
    expect(host.textContent).not.toContain("Waiting for confirmation");
    expect(host.textContent).not.toContain("Claim sent");
    expect(host.querySelector(`a[href="${LINK}"]`)).toBeTruthy();
    expect(host.textContent).toContain("You can leave. Follow it in Activity.");
    expect(button("Claim")).toBeUndefined();
    await act(async () => { button("Open Activity")!.click(); });
    expect(toActivity).toHaveBeenCalledTimes(1);
  });
  it("drops the lines that say the transfer waits for the person once the claim was signed", () => {
    for (const ui of [WAIT, SLOW, LANDED]) {
      const out = plain(renderToStaticMarkup(rows(control(ui))));
      expect(out).not.toContain("Ready to claim on");
      expect(out).not.toContain("You claim on");
    }
    // Idle, the row is its two lines (the amount, the route) and the button; the caveat is the route line's tooltip.
    expect(plain(renderToStaticMarkup(rows(control({ kind: "idle" }))))).toContain("Rome Hadrian → Sepolia Claim");
  });
  it("keeps the way out when the claim is slow to show", async () => {
    await mount(rows(control(SLOW)));
    expect(host.textContent).toContain("Arrived on Ethereum Sepolia.");
    expect(host.textContent).not.toContain("a few minutes");
    expect(host.querySelector(`a[href="${LINK}"]`)).toBeTruthy();
    expect(host.textContent).toContain("You can leave. Follow it in Activity.");
    expect(button("Open Activity")).toBeTruthy();
  });
  it("once it landed says Arrived on the chain and offers Activity, with no 'you can leave' line", async () => {
    await mount(rows(control(LANDED)));
    expect(host.textContent).toContain("Arrived on Ethereum Sepolia.");
    expect(host.textContent).not.toContain("You can leave this page");
    expect(host.textContent).not.toContain("Waiting for confirmation");
    expect(button("Open Activity")).toBeTruthy();
  });
  it("shows no way out for a row that has not been clicked, or without a place to go", () => {
    expect(renderToStaticMarkup(rows(control({ kind: "idle" })))).not.toContain("Open Activity");
    expect(renderToStaticMarkup(rows({ ...control(WAIT), toActivity: undefined }))).not.toContain("Open Activity");
  });
});

describe("Activity while a claim waits", () => {
  const list = (claims: ClaimControl) => <NewLists tab="activity" history={listed(["ready_to_claim"])} chains={chains} open activeId={null} onOpen={() => {}} claims={claims} />;
  it("says Arrived, not Ready to claim, for the transfer the person just claimed, in the good tone", () => {
    const html = renderToStaticMarkup(list(control(WAIT)));
    const out = plain(html);
    expect(out).toContain("Arrived");
    expect(out).not.toContain("Claimed");
    expect(out).not.toContain("Claim sent");
    expect(out).not.toContain("Ready to claim");
    expect(html).toMatch(/class="sg-status good"[^>]*>Arrived</);
  });
  it("says Arrived too, for a transfer to a Solana wallet whose Receive was signed", () => {
    const toWallet = { kind: "ready" as const, transfers: [transfer("ready_to_claim", { id: "s1", toSolanaWallet: true })], partial: false };
    const html = renderToStaticMarkup(<NewLists tab="activity" history={toWallet} chains={chains} open activeId={null} onOpen={() => {}} claims={control(WAIT)} />);
    expect(html).toMatch(/class="sg-status good"[^>]*>Arrived</);
    expect(plain(html)).not.toContain("Received");
    expect(plain(renderToStaticMarkup(<NewLists tab="activity" history={toWallet} chains={chains} open activeId={null} onOpen={() => {}} claims={control({ kind: "idle" })} />))).toContain("Ready to claim");
  });
  it("keeps the record's own word for any other transfer, and once the record moved on", () => {
    expect(plain(renderToStaticMarkup(list(control({ kind: "idle" }))))).toContain("Ready to claim");
    const moved = <NewLists tab="activity" history={listed(["claimed"])} chains={chains} open activeId={null} onOpen={() => {}} claims={control(LANDED)} />;
    expect(plain(renderToStaticMarkup(moved))).not.toContain("Claim sent");
    expect(plain(renderToStaticMarkup(list(control(LANDED))))).toContain("Ready to claim");
  });
});

describe("the arriving view while a claim waits", () => {
  const flight = (claims: ClaimControl, onClose: (() => void) | undefined = vi.fn()) => <Flight state={followed("ready_to_claim")} chains={chains} wallets={{ evm: "0xaa", solana: null }} claims={claims} onClose={onClose} />;
  it("says the person can leave, goes to Activity, and goes back to the bridge", async () => {
    const toActivity = vi.fn();
    const onClose = vi.fn();
    await mount(flight(control(WAIT, toActivity), onClose));
    expect(host.textContent).toContain("You can leave. Follow it in Activity.");
    expect(host.textContent).toContain("Arrived on Ethereum Sepolia.");
    expect(host.querySelector(`a[href="${LINK}"]`)).toBeTruthy();
    await act(async () => { button("Open Activity")!.click(); });
    expect(toActivity).toHaveBeenCalledTimes(1);
    await act(async () => { button("Back to Bridge")!.click(); });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it("says before a claim that the person need not wait, and says it once after one is signed", () => {
    expect(renderToStaticMarkup(flight(control({ kind: "idle" })))).toContain("You can leave this page.");
    expect(renderToStaticMarkup(flight(control(WAIT)))).not.toContain("You can leave this page");
  });
  it("no longer says it is the person's move: the step is in progress", () => {
    expect(renderToStaticMarkup(flight(control({ kind: "idle" })))).toContain("Your move");
    const out = renderToStaticMarkup(flight(control(WAIT)));
    expect(out).not.toContain("Your move");
    expect(out).toContain("In progress");
  });
});
