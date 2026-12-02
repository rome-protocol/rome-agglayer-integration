// @vitest-environment jsdom
// A split Receive whose move failed (its claim is in the Rome account) while the page still holds the record it read before the click (ready_to_claim): no Claim button on Flight or the Claim tab, no Try again, no fee line; a later claimed read offers Move on both.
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
import { TooBigForOne, WalletRefused } from "../wallet/errors";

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
const sectionCount = () => host.querySelector('[aria-label="Ready to claim"] h2 b')?.textContent ?? null;

beforeEach(() => {
  sessionStorage.clear();
  forgetFees();
  vi.mocked(loadClaim).mockReset();
  signers.solanaReceive.mockReset();
  signers.romeCall.mockReset();
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

const claimPart = { op: "rome-call" as const, role: "claim" as const, to: "0xb1" as const, data: "0xcafe" as const, value: "0" as const, accounts: "emulate" as const, feeFields: "proxy" as const };
const movePart = { op: "rome-call" as const, role: "move" as const, to: "0xb2" as const, data: "0xbeef" as const, value: "0" as const, accounts: [], feeFields: "proxy" as const };
const splitStep = { ...receiveStep, chain: "Solana", to: null, data: null, value: "0", oneTime: false, skipIf: null, receive: { parts: [claimPart, movePart] } };
const tick = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
const run = async (t: TransferView = ready) => { await act(async () => { control.run(t, "receive"); await tick(); }); };

async function splitFail(moveErr: unknown = new WalletRefused("User rejected the request")) {
  vi.mocked(loadClaim).mockResolvedValue({ transfer: ready, steps: [splitStep] } as never);
  signers.solanaReceive.mockRejectedValueOnce(new TooBigForOne(4200, 40)).mockRejectedValueOnce(moveErr);
  signers.romeCall.mockResolvedValue("0xabc");
  await mount({ view: "claim", claim: list(ready), activity: list(ready) });
  await run();
  expect(control.uiOf("x1")).toMatchObject({ kind: "error", inRome: true });
}

/** What the three views show for one read of the record: buttons, text and the section count. */
const views = async (row: TransferView) => {
  await show({ view: "claim", claim: list(row), activity: list(row) });
  const tab = host.textContent ?? "";
  const tabBtns = [...host.querySelectorAll("button")].map((b) => b.textContent ?? "");
  const count = sectionCount();
  await show({ view: "flight", claim: list(row), activity: list(row), flight: row });
  const fl = host.textContent ?? "";
  const fBtns = [...host.querySelectorAll("button")].map((b) => b.textContent ?? "");
  await show({ view: "activity", claim: list(row), activity: list(row) });
  return { tab, tabBtns, count, fl, fBtns, status: host.querySelector(".sg-status")?.textContent };
};
const claimBtn = (b: string) => /^Claim( on Solana)?$/.test(b);

describe("a split Receive's move failed: no Claim button, whatever the record the page holds", () => {
  it("right after the failure, while the page still holds the ready_to_claim read: no Claim or Claim on Solana on either view, no Try again, no fee line", async () => {
    await splitFail();
    const r = await views(ready);
    expect(r.tab).toContain("not yet in your wallet");
    expect(r.fl).toContain("not yet in your wallet");
    expect(r.tabBtns.filter(claimBtn)).toEqual([]);
    expect(r.fBtns.filter(claimBtn)).toEqual([]);
    expect(r.tabBtns.filter((b) => /Move/.test(b))).toEqual([]);
    expect(r.fBtns.filter((b) => /Move/.test(b))).toEqual([]);
    expect(r.tab).not.toMatch(/Try again|Try now/);
    expect(r.fl).not.toMatch(/Try again|Try now/);
    expect(r.fl).not.toMatch(/Usually one approval|Solana fee from your wallet|Bridge fee/);
    expect(r.status).not.toBe("Arrived");
  });

  it("the same once the record reads recording", async () => {
    await splitFail();
    const r = await views(rec);
    expect(r.tabBtns.filter(claimBtn)).toEqual([]);
    expect(r.fBtns.filter(claimBtn)).toEqual([]);
    expect(r.tab).not.toMatch(/Try again|Try now/);
    expect(r.fl).not.toMatch(/Usually one approval|Solana fee from your wallet|Bridge fee/);
    expect(r.status).not.toBe("Arrived");
  });

  it("a later claimed read offers Move on the Claim tab and on Flight, and the section count equals the badge", async () => {
    await splitFail();
    await views(ready);
    const r = await views(claimedMove);
    expect(r.tabBtns).toContain("Move to my wallet");
    expect(r.fBtns).toContain("Move to my wallet");
    expect(r.count).toBe(String(pendingCounts(list(claimedMove), list(claimedMove)).claim));
  });

  it("a Receive that failed before its claim landed keeps its Claim button (nothing is in the Rome account)", async () => {
    vi.mocked(loadClaim).mockResolvedValue({ transfer: ready, steps: [splitStep] } as never);
    signers.solanaReceive.mockRejectedValueOnce(new WalletRefused("User rejected the request"));
    await mount({ view: "claim", claim: list(ready), activity: list(ready) });
    await run();
    expect(control.uiOf("x1")).toMatchObject({ kind: "error" });
    expect(control.uiOf("x1")).not.toHaveProperty("inRome");
    const r = await views(ready);
    expect(r.tabBtns.filter(claimBtn)).toHaveLength(1);
    expect(r.fBtns.filter(claimBtn)).toHaveLength(1);
  });
});
