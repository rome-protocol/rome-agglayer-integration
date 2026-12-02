// @vitest-environment jsdom
// A Solana wallet's claim signed on this page and the record's `recording` / worker shapes (no tx hash): the kept signature survives every read and a reload, a failed split move is never "Arrived.", and the badge, Flight leave line and Claim lede follow the same story.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TransferView } from "../app/api";
import { loadClaim } from "../claim/api";
import type { ClaimControl } from "../claim/control";
import { useClaims } from "../claim/useClaims";
import { pendingCounts } from "../history/counts";
import { transfer } from "../status/fixtures";
import { Flight } from "./Flight";
import { forgetFees } from "./flightFacts";
import { NewLists } from "./Lists";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("../claim/api", async (orig) => ({ ...(await orig<typeof import("../claim/api")>()), loadClaim: vi.fn(), reportFallback: vi.fn() }));
vi.mock("../claim/receiver", () => ({ isReceiver: vi.fn(async () => true) }));
vi.mock("../claim/follow", async (orig) => ({ ...(await orig<typeof import("../claim/follow")>()), followRecord: vi.fn(async () => null) }));
vi.mock("../steps/signers", async (orig) => ({ ...(await orig<typeof import("../steps/signers")>()), readCallPath: vi.fn(async () => "one-signature") }));

const SIG = "3xQmPZ7kq2ZQd1oXgN8b4w9cYtH6vR5sLfJ2aE7uKpMnBvC1dW8yT3rS9gF4hJ6kL2mN5pQ8sT1vW4xZ7aB3cD";
const SHORT = "3xQm…B3cD";
const chains = [
  { networkId: 74, name: "Rome Hadrian", kind: "rome", solana: { cluster: "devnet", explorerUrl: "https://explorer.solana.com" }, nativeSymbol: null, etaSeconds: null, autoClaim: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: null, etaSeconds: null, autoClaim: null },
] as unknown as ChainView[];
const dep = { id: "x1", direction: "in" as const, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 74, name: "Rome Hadrian" }, toSolanaWallet: true, recipient: `0x${"31".repeat(20)}`, token: { symbol: "wSOL", decimals: 9 }, amount: "2000000000" };
const ready = transfer("ready_to_claim", dep);
const rec: TransferView = { ...ready, recording: true };
const claimedMove = transfer("claimed", dep);
const received = transfer("received", dep);
const other = transfer("ready_to_claim", { ...dep, id: "x2" });
const toMoveRow = transfer("claimed", { ...dep, id: "x3" });
const evmOut = transfer("ready_to_claim", { id: "e1", direction: "out", source: { networkId: 74, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, recipient: `0x${"42".repeat(20)}` });
const list = (...t: TransferView[]) => ({ kind: "ready", partial: false, transfers: t }) as never;
const receiveStep = { id: "r", kind: "solana-receive", fee: null, label: "Claim on Solana", chain: "solana", networkId: null };
const signers = { evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn(), solanaReceive: vi.fn(async () => SIG) };
const actionButtons = () => [...host.querySelectorAll("button")].map((b) => b.textContent ?? "").filter((b) => /Claim|Move|Receive/.test(b));
const BAD = /Arriving|in a minute|minute|pending|Ready to move|Your move|Receive|shows here|catch/i;

let host: HTMLElement;
let root: Root;
let control: ClaimControl;
type V = { view: "claim" | "activity" | "flight"; claim: ReturnType<typeof list>; activity: ReturnType<typeof list>; flight?: TransferView };
function Page(p: V) {
  control = useClaims({ signers: signers as never, wallets: () => ({ evm: null, solana: "SoLwallet" }), refresh: vi.fn(), receive: true, chains: () => chains });
  if (p.view === "flight") return <Flight state={{ id: p.flight!.id, transfer: p.flight!, problem: null }} chains={chains} wallets={{ evm: null, solana: "SoLwallet" }} claims={control} />;
  return <NewLists tab={p.view} history={p.view === "claim" ? p.claim : p.activity} chains={chains} open activeId={null} onOpen={() => {}} claims={control} onMakeBridgeable={undefined} />;
}
const mount = async (p: V) => { await act(async () => { root = createRoot(host); root.render(<Page {...p} />); }); };
const show = async (p: V) => { await act(async () => { root.render(<Page {...p} />); }); };
const reload = async (p: V) => { act(() => root.unmount()); await mount(p); };
const badge = (c: ReturnType<typeof list>, a: ReturnType<typeof list>) => pendingCounts(c, a).claim;
const sectionCount = () => host.querySelector('[aria-label="Ready to claim"] h2 b')?.textContent ?? null;

beforeEach(() => {
  sessionStorage.clear();
  forgetFees();
  vi.mocked(loadClaim).mockReset();
  vi.mocked(loadClaim).mockResolvedValue({ transfer: ready, steps: [receiveStep] } as never);
  signers.solanaReceive.mockClear();
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

async function signHere() {
  await mount({ view: "claim", claim: list(ready), activity: list(ready) });
  await act(async () => { control.run(ready, "receive"); for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
  expect(signers.solanaReceive).toHaveBeenCalledTimes(1);
  expect(control.uiOf("x1")).toMatchObject({ kind: "done", line: "Arrived.", inWallet: true, signature: SIG });
}

function claimTabDone(withTx: boolean) {
  expect(host.querySelector('[aria-label="Arrived"]')?.textContent).toContain("Arrived.");
  if (withTx) {
    expect(host.textContent).toContain(SHORT);
    expect(host.querySelector(`a[href*="${SIG}"]`)).not.toBeNull();
  } else expect(host.textContent).not.toContain(SHORT);
  expect(host.querySelector('[aria-label="Arrived"]')?.textContent?.match(/Arrived\./g)).toHaveLength(1);
  expect(actionButtons()).toEqual([]);
  expect(host.querySelector('[aria-label="Ready to claim"]')).toBeNull();
  expect(host.querySelector('[aria-label="Claim"] section')?.textContent ?? "").not.toMatch(BAD);
}

describe("page-signed Receive, then the record reads recording", () => {
  it("same page and after a reload: Claim tab, Activity and Flight show done with the tx; counts match the badge", async () => {
    await signHere();
    // same page, the refresh reads recording
    await show({ view: "claim", claim: list(rec), activity: list(rec) });
    claimTabDone(true);
    expect(badge(list(rec), list(rec))).toBe(0);
    await show({ view: "activity", claim: list(rec), activity: list(rec) });
    expect(host.querySelector(".sg-status")?.textContent).toBe("Arrived");
    expect(host.querySelector(".sg-status")?.className).toContain("good");
    await show({ view: "flight", claim: list(rec), activity: list(rec), flight: rec });
    expect(host.querySelector("h2")?.textContent).toBe("Arrived.");
    expect(host.querySelector(`a[href*="${SIG}"]`)).not.toBeNull();
    expect(actionButtons()).toEqual([]);
    expect(host.textContent).not.toMatch(BAD);
    // reload (same tab, sessionStorage kept)
    for (const view of ["claim", "activity", "flight"] as const) {
      await reload({ view, claim: list(rec), activity: list(rec), flight: rec });
      if (view === "claim") claimTabDone(true);
      if (view === "activity") { expect(host.querySelector(".sg-status")?.textContent).toBe("Arrived"); expect(host.querySelector(".sg-status")?.className).toContain("good"); }
      if (view === "flight") { expect(host.querySelector("h2")?.textContent).toBe("Arrived."); expect(host.querySelector(`a[href*="${SIG}"]`)).not.toBeNull(); expect(host.textContent).not.toMatch(BAD); }
    }
  });

  it("the worker's claimed-before-received read never takes back a page-signed Receive; a received read keeps the entry (the only place the signature is)", async () => {
    await signHere();
    await show({ view: "claim", claim: list(claimedMove), activity: list(claimedMove) });
    expect(control.uiOf("x1").kind).toBe("done");
    expect(actionButtons()).toEqual([]);
    expect(host.textContent).toContain(SHORT);
    await show({ view: "flight", claim: list(claimedMove), activity: list(claimedMove), flight: claimedMove });
    expect(host.querySelector("h2")?.textContent).toBe("Arrived.");
    expect(actionButtons()).toEqual([]);
    expect(JSON.parse(sessionStorage.getItem("sg.claimed") ?? "{}")).toHaveProperty("x1");
    await show({ view: "activity", claim: list(), activity: list(received) });
    expect(JSON.parse(sessionStorage.getItem("sg.claimed") ?? "{}")).toHaveProperty("x1");
    expect(host.querySelector(".sg-status")?.textContent).toBe("Arrived");
  });

  it("counts: Ready to claim section count equals the badge with waiting, to-move, recording and EVM rows", async () => {
    sessionStorage.setItem("sg.claimed", JSON.stringify({ x1: { signature: SIG } }));
    const c = list(other, rec, toMoveRow, evmOut);
    await mount({ view: "claim", claim: c, activity: c });
    expect(sectionCount()).toBe(String(badge(c, c)));
    expect(badge(c, c)).toBe(3);
    expect(host.querySelectorAll('[aria-label="Arrived"] li')).toHaveLength(1);
    expect(actionButtons().sort()).toEqual(["Claim", "Claim", "Move to my wallet"].sort());
  });
});

describe("no kept state, damaged storage, stale clicks", () => {
  it("other browser/tab: recording row reads done on all three views, no tx, no button", async () => {
    await mount({ view: "claim", claim: list(rec), activity: list(rec) });
    claimTabDone(false);
    await show({ view: "activity", claim: list(rec), activity: list(rec) });
    expect(host.querySelector(".sg-status")?.textContent).toBe("Arrived");
    await show({ view: "flight", claim: list(rec), activity: list(rec), flight: rec });
    expect(host.querySelector("h2")?.textContent).toBe("Arrived.");
    expect([...host.querySelectorAll(".sg-steps li")].map((l) => l.className)).toEqual(["done", "done", "done", "done"]);
    expect(actionButtons()).toEqual([]);
    // no page state: finished, so no "You can leave this page" line and no Back to Bridge branch
    expect(host.textContent).not.toMatch(/You can leave this page|stays in Activity|Switch tabs freely/);
  });

  for (const raw of ["{not json", "[1,2]", "\"x\"", "null", JSON.stringify({ x1: { signature: 5 } }), JSON.stringify({ x1: null }), JSON.stringify({ x1: "s" })]) {
    it(`damaged sg.claimed ${raw}: no crash, recording row reads done without tx; seen() of a received row does not throw`, async () => {
      sessionStorage.setItem("sg.claimed", raw);
      await mount({ view: "claim", claim: list(rec), activity: list(rec) });
      claimTabDone(false);
      await show({ view: "activity", claim: list(), activity: list(received) });
      expect(host.querySelector(".sg-status")?.textContent).toBe("Arrived");
    });
  }

  it("storage that throws on every call: no crash", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied"); });
    await signHere();
    await show({ view: "claim", claim: list(rec), activity: list(rec) });
    claimTabDone(true);
    await show({ view: "activity", claim: list(), activity: list(received) });
    await reload({ view: "claim", claim: list(rec), activity: list(rec) });
    claimTabDone(false);
  });

  it("stale click answered recording, then claimed (split, move not done): Move comes back on Flight; a Move click then signs", async () => {
    vi.mocked(loadClaim).mockResolvedValue({ transfer: rec, steps: [], state: "recording", message: "Arrived." } as never);
    await mount({ view: "flight", claim: list(ready), activity: list(ready), flight: ready });
    await act(async () => { control.run(ready, "receive"); for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
    expect(control.uiOf("x1")).toMatchObject({ kind: "done", recorded: true });
    expect(signers.solanaReceive).not.toHaveBeenCalled();
    await show({ view: "flight", claim: list(rec), activity: list(rec), flight: rec });
    expect(actionButtons()).toEqual([]);
    expect(host.textContent).not.toMatch(BAD);
    // nothing kept for a recording answer (no signature)
    expect(sessionStorage.getItem("sg.claimed")).toBeNull();
    await show({ view: "flight", claim: list(claimedMove), activity: list(claimedMove), flight: claimedMove });
    expect(control.uiOf("x1")).toEqual({ kind: "idle" });
    expect(host.querySelector("h2")?.textContent).toBe("Ready to move.");
    expect(actionButtons()).toContain("Move to my wallet");
  });

  it("a split claim whose move failed: the page's own error stays visible on the Claim tab and Flight, never Arrived.", async () => {
    const err = { kind: "error" as const, inRome: true as const, line: "The move did not go through. Your tokens are in your Rome account." };
    const stub: ClaimControl = { uiOf: (id) => (id === "x1" ? err : { kind: "idle" }), busy: false, run: vi.fn(), toActivity: undefined, receive: true, solana: "SoLwallet" };
    await act(async () => { root = createRoot(host); root.render(<NewLists tab="claim" history={list(rec)} chains={chains} open activeId={null} onOpen={() => {}} claims={stub} onMakeBridgeable={undefined} />); });
    const tab = host.querySelector('[aria-label="Claim"]')?.textContent ?? "";
    expect(tab).toContain("in your Rome account");
    expect(tab).not.toContain("Arrived");
    expect(host.querySelector('[aria-label="Arrived"]')).toBeNull();
    expect(tab).toContain("Waiting for you.");
    await act(async () => { root.render(<Flight state={{ id: "x1", transfer: rec, problem: null }} chains={chains} wallets={{ evm: null, solana: "SoLwallet" }} claims={stub} />); });
    expect(host.textContent).toContain("in your Rome account");
    // "Arrived" is also step IV's name: the title and the done marks are what must not say it.
    expect(host.querySelector("h2")?.textContent).toBe("Ready to claim.");
    expect(host.querySelector(".sg-steps li:last-child")?.className).not.toContain("done");
    expect(host.textContent).not.toContain("Arrived.");
  });

  it("the Claim tab lede is not Waiting for you. when the only section is Arrived; it is when a row waits", async () => {
    await mount({ view: "claim", claim: list(rec), activity: list(rec) });
    expect(host.textContent).toContain("Nothing waiting for you.");
    expect(host.textContent).not.toContain("Waiting for you.");
    await show({ view: "claim", claim: list(rec, other), activity: list(rec, other) });
    expect(host.textContent).toContain("Waiting for you.");
  });

  it("the Activity badge does not count a recording row as unfinished", () => {
    expect(pendingCounts(list(), list(rec)).activity).toBe(0);
    expect(pendingCounts(list(), list(rec, other)).activity).toBe(1);
    expect(pendingCounts(list(), list(rec)).activityMore).toBe(false);
  });

  it("EVM rows unchanged: a ready EVM claim is in Ready to claim with its button, counted", async () => {
    await mount({ view: "claim", claim: list(evmOut), activity: list(evmOut) });
    expect(sectionCount()).toBe("1");
    expect(host.querySelector('[aria-label="Arrived"]')).toBeNull();
  });
});

describe("prune vs reload", () => {
  it("after the record reads received (prune), a reload of the transfer view still shows the signed Solana transaction", async () => {
    // what the worker writes for a Solana wallet's own claim: claimed and received stages with no tx hash
    const rx: TransferView = { ...received, stages: (received.stages ?? []).map((s) => (s.status === "claimed" || s.status === "received" || s.status === "ready_to_claim" ? { ...s, txHash: null, explorerUrl: null } : s)) };
    await signHere();
    await show({ view: "activity", claim: list(), activity: list(rx) });
    await show({ view: "flight", claim: list(), activity: list(rx), flight: rx });
    expect(host.querySelector(`a[href*="${SIG}"]`)).not.toBeNull();
    await reload({ view: "flight", claim: list(), activity: list(rx), flight: rx });
    expect(host.querySelector("h2")?.textContent).toBe("Arrived.");
    expect(host.querySelector(`a[href*="${SIG}"]`)).not.toBeNull();
  });
});
