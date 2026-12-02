// @vitest-environment jsdom
// A page error or info on a claim that landed elsewhere gives way to the record's `recording` mark; only the failed move of a split Receive (inRome) outranks it.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TransferView } from "../app/api";
import { loadClaim } from "../claim/api";
import type { ClaimControl } from "../claim/control";
import { useClaims } from "../claim/useClaims";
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
const chains = [
  { networkId: 74, name: "Rome Hadrian", kind: "rome", solana: { cluster: "devnet", explorerUrl: "https://explorer.solana.com" }, nativeSymbol: null, etaSeconds: null, autoClaim: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: null, etaSeconds: null, autoClaim: null },
] as unknown as ChainView[];
const dep = { id: "x1", direction: "in" as const, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 74, name: "Rome Hadrian" }, toSolanaWallet: true, recipient: `0x${"31".repeat(20)}`, token: { symbol: "wSOL", decimals: 9 }, amount: "2000000000" };
const ready = transfer("ready_to_claim", dep);
const rec: TransferView = { ...ready, recording: true };
const claimedMove = transfer("claimed", dep);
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
  if (p.view === "flight") return <Flight state={{ id: p.flight!.id, transfer: p.flight!, problem: null }} chains={chains} wallets={{ evm: null, solana: "SoLwallet" }} claims={control} onClose={() => {}} />;
  return <NewLists tab={p.view} history={p.view === "claim" ? p.claim : p.activity} chains={chains} open activeId={null} onOpen={() => {}} claims={control} onMakeBridgeable={undefined} />;
}
const mount = async (p: V) => { await act(async () => { root = createRoot(host); root.render(<Page {...p} />); }); };
const show = async (p: V) => { await act(async () => { root.render(<Page {...p} />); }); };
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

import { RowError, TooBigForOne, WalletRefused } from "../wallet/errors";
import { isReceiver as isRecv } from "../claim/receiver";

const claimPart = { op: "rome-call" as const, role: "claim" as const, to: "0xb1" as const, data: "0xcafe" as const, value: "0" as const, accounts: "emulate" as const, feeFields: "proxy" as const };
const movePart = { op: "rome-call" as const, role: "move" as const, to: "0xb2" as const, data: "0xbeef" as const, value: "0" as const, accounts: [], feeFields: "proxy" as const };
const splitStep = { ...receiveStep, chain: "Solana", to: null, data: null, value: "0", oneTime: false, skipIf: null, receive: { parts: [claimPart, movePart] } };


/** The three views of a recording row while the page holds some state of its own. */
const views = async () => {
  await show({ view: "claim", claim: list(rec), activity: list(rec) });
  const tab = host.querySelector('[aria-label="Claim"]')?.textContent ?? "";
  const sections = [...host.querySelectorAll("section[aria-label]")].map((s) => s.getAttribute("aria-label"));
  const tabButtons = actionButtons();
  await show({ view: "flight", claim: list(rec), activity: list(rec), flight: rec });
  const h2 = host.querySelector("h2")?.textContent;
  const steps = [...host.querySelectorAll(".sg-steps li")].map((l) => l.className);
  const flight = host.textContent ?? "";
  const flightButtons = actionButtons();
  await show({ view: "activity", claim: list(rec), activity: list(rec) });
  const status = host.querySelector(".sg-status")?.textContent;
  return { tab, sections, tabButtons, h2, steps, flight, flightButtons, status };
};
const readsDone = (r: Awaited<ReturnType<typeof views>>) => {
  expect(r.sections).toContain("Arrived");
  expect(r.sections).not.toContain("Ready to claim");
  expect(r.tab).toContain("Arrived.");
  expect(r.tabButtons).toEqual([]);
  expect(r.h2).toBe("Arrived.");
  expect(r.steps).toEqual(["done", "done", "done", "done"]);
  expect(r.flightButtons).toEqual([]);
  expect(r.flight).not.toMatch(BAD);
  expect(r.status).toBe("Arrived");
};
const run = async () => { await act(async () => { control.run(ready, "receive"); for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); }); };

describe("a page error or info, then the record reads recording: done on every view", () => {
  it("Solana's answer was lost, the claim landed", async () => {
    signers.solanaReceive.mockRejectedValueOnce(new RowError("C25"));
    await mount({ view: "claim", claim: list(ready), activity: list(ready) });
    await run();
    expect(control.uiOf("x1").kind).toBe("error");
    readsDone(await views());
  });

  it("the prompt was cancelled here, the claim went through in another tab", async () => {
    signers.solanaReceive.mockRejectedValueOnce(new WalletRefused("User rejected the request"));
    await mount({ view: "claim", claim: list(ready), activity: list(ready) });
    await run();
    expect(control.uiOf("x1").kind).toBe("error");
    readsDone(await views());
  });

  it("the wrong Solana wallet was connected here, the claim went through elsewhere", async () => {
    vi.mocked(isRecv).mockResolvedValue(false);
    await mount({ view: "claim", claim: list(ready), activity: list(ready) });
    await run();
    expect(control.uiOf("x1").kind).toBe("info");
    readsDone(await views());
    vi.mocked(isRecv).mockResolvedValue(true);
  });
});

describe("the failed move of a split Receive outranks recording, and tells only what is so", () => {
  const split = async () => {
    vi.mocked(loadClaim).mockResolvedValue({ transfer: ready, steps: [splitStep] } as never);
    signers.solanaReceive.mockRejectedValueOnce(new TooBigForOne(4200, 40)).mockRejectedValueOnce(new WalletRefused("User rejected the request"));
    signers.romeCall.mockResolvedValue("0xabc");
    await mount({ view: "claim", claim: list(ready), activity: list(ready) });
    await run();
    expect(control.uiOf("x1")).toMatchObject({ kind: "error", inRome: true });
  };

  it("Claim tab and Flight show the error; Flight offers no Claim button and Activity does not say Arrived; the section counts its row", async () => {
    await split();
    await show({ view: "claim", claim: list(rec), activity: list(rec) });
    expect(host.querySelector('[aria-label="Arrived"]')).toBeNull();
    expect(host.querySelector('[aria-label="Ready to claim"]')?.textContent).toContain("not yet in your wallet");
    expect(sectionCount()).toBe("1");
    await show({ view: "flight", claim: list(rec), activity: list(rec), flight: rec });
    expect(host.textContent).toContain("not yet in your wallet");
    expect(host.querySelector("h2")?.textContent).not.toBe("Arrived.");
    expect(actionButtons()).toEqual([]);
    expect(host.textContent).not.toMatch(/Try again|Try now/);
    await show({ view: "activity", claim: list(rec), activity: list(rec) });
    expect(host.querySelector(".sg-status")?.textContent).not.toBe("Arrived");
  });

  it("once the record reads claimed, Move is offered on Flight", async () => {
    await split();
    await show({ view: "flight", claim: list(claimedMove), activity: list(claimedMove), flight: claimedMove });
    expect(actionButtons()).toContain("Move to my wallet");
  });
});

describe("Flight for a recording row with no page state", () => {
  it("ends with the finished button, New transfer", async () => {
    await mount({ view: "flight", claim: list(rec), activity: list(rec), flight: rec });
    const onClose = [...host.querySelectorAll("button")].map((b) => b.textContent);
    expect(onClose).toContain("New transfer");
    expect(onClose).not.toContain("Back to Bridge");
  });
});
