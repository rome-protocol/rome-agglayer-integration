// @vitest-environment jsdom
// a Solana wallet's claim on the chain (the API's `recording`) is DONE on every view, the Claim tab and Activity included, with the signed transaction when the page knows it,
// on the same page and after a reload (the kept state). Never pending, never Arriving, never counted as waiting. A later read that shows the move still to do takes back a state held
// from the `recording` answer, so Move is offered again; a finished row keeps its kept entry.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TransferView } from "../app/api";
import { loadClaim } from "../claim/api";
import type { ClaimControl } from "../claim/control";
import { SAY, takesBack } from "../claim/model";
import { useClaims } from "../claim/useClaims";
import { pendingCounts } from "../history/counts";
import { transfer } from "../status/fixtures";
import { forgetFees } from "./flightFacts";
import { NewLists } from "./Lists";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("../claim/api", async (orig) => ({ ...(await orig<typeof import("../claim/api")>()), loadClaim: vi.fn(), reportFallback: vi.fn() }));
vi.mock("../claim/receiver", () => ({ isReceiver: vi.fn(async () => true) }));
vi.mock("../steps/signers", async (orig) => ({ ...(await orig<typeof import("../steps/signers")>()), readCallPath: vi.fn(async () => "one-signature") }));

const SIG = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const SHORT = "5VER…kQUW";
const chains = [
  { networkId: 74, name: "Rome Hadrian", kind: "rome", solana: { cluster: "devnet", explorerUrl: "https://explorer.solana.com" }, nativeSymbol: null, etaSeconds: null, autoClaim: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: null, etaSeconds: null, autoClaim: null },
] as unknown as ChainView[];
const deposit = { id: "r1", direction: "in" as const, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 74, name: "Rome Hadrian" }, toSolanaWallet: true, recipient: "0xaa", token: { symbol: "wSOL", decimals: 9 }, amount: "1500000000" };
const recording: TransferView = { ...transfer("ready_to_claim", deposit), recording: true };
const waitingRow = transfer("ready_to_claim", { ...deposit, id: "w1" });
const claimedRow = transfer("claimed", deposit);
const receivedRow = transfer("received", deposit);
const list = (...transfers: TransferView[]) => ({ kind: "ready", partial: false, transfers }) as never;
const signers = { evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn(), solanaReceive: vi.fn(async () => SIG) };
const buttons = () => [...host.querySelectorAll("button")].map((b) => b.textContent ?? "");
const keptRaw = () => sessionStorage.getItem("sg.claimed");
const seed = () => sessionStorage.setItem("sg.claimed", JSON.stringify({ r1: { signature: SIG, link: `https://explorer.solana.com/tx/${SIG}?cluster=devnet` } }));

let host: HTMLElement;
let root: Root;
let claims: ClaimControl;
function Page({ tab, history }: { tab: "claim" | "activity"; history: ReturnType<typeof list> }) {
  claims = useClaims({ signers, wallets: () => ({ evm: null, solana: "SoLwallet" }), refresh: vi.fn(), receive: true, chains: () => chains });
  return <NewLists tab={tab} history={history} chains={chains} open activeId={null} onOpen={() => {}} claims={claims} onMakeBridgeable={undefined} />;
}
const mount = async (tab: "claim" | "activity", history: ReturnType<typeof list>) => { await act(async () => { root = createRoot(host); root.render(<Page tab={tab} history={history} />); }); };
const render = async (tab: "claim" | "activity", history: ReturnType<typeof list>) => { await act(async () => { root.render(<Page tab={tab} history={history} />); }); };
const remount = async (tab: "claim" | "activity", history: ReturnType<typeof list>) => { act(() => root.unmount()); await mount(tab, history); };

beforeEach(() => {
  sessionStorage.clear();
  forgetFees();
  vi.mocked(loadClaim).mockReset();
  vi.mocked(loadClaim).mockResolvedValue({ transfer: recording, steps: [], state: "recording", message: SAY.recording });
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); });

describe("Claim tab: a recording row is done, with the signed transaction, after a remount", () => {
  it("the kept state: Arrived. with the transaction, no button, not under Ready to claim, not counted", async () => {
    seed();
    await mount("claim", list(recording));
    expect(host.textContent).toContain("Arrived.");
    expect(host.textContent).toContain(SHORT);
    expect(host.querySelector(`a[href*="${SIG}"]`)).not.toBeNull();
    expect(buttons().filter((b) => /Claim|Move|Receive/.test(b))).toEqual([]);
    expect(host.querySelector('[aria-label="Ready to claim"]')).toBeNull();
    expect(host.querySelector('[aria-label="Arrived"]')).not.toBeNull();
    expect(host.textContent).not.toMatch(/Arriving|Ready to move|Your move|minute|pending/i);
    expect(pendingCounts(list(recording), list(recording)).claim).toBe(0);
    // a reload of the same tab keeps it again
    await remount("claim", list(recording));
    expect(host.textContent).toContain(SHORT);
    expect(host.textContent).toContain("Arrived.");
  });
  it("no kept state (a claim from another tab): the same line, no transaction, no button", async () => {
    await mount("claim", list(recording));
    expect(host.textContent).toContain("Arrived.");
    expect(host.textContent).not.toContain(SHORT);
    expect(buttons().filter((b) => /Claim|Move|Receive/.test(b))).toEqual([]);
    expect(host.querySelector('[aria-label="Ready to claim"]')).toBeNull();
  });
  it("beside a row that waits: Ready to claim counts only the waiting one, as the badge does", async () => {
    await mount("claim", list(waitingRow, recording));
    expect(host.querySelector('[aria-label="Ready to claim"] h2')?.textContent).toBe("Ready to claim1");
    expect(host.querySelectorAll('[aria-label="Ready to claim"] li')).toHaveLength(1);
    expect(host.querySelectorAll('[aria-label="Arrived"] li')).toHaveLength(1);
    expect(pendingCounts(list(waitingRow, recording), list(waitingRow, recording)).claim).toBe(1);
  });
});

describe("Activity: a recording row reads Arrived in the good tone, on the same page and after a remount", () => {
  it("with the kept state and with none", async () => {
    seed();
    await mount("activity", list(recording));
    const status = () => host.querySelector(".sg-status");
    expect(status()?.textContent).toBe("Arrived");
    expect(status()?.className).toContain("good");
    await remount("activity", list(recording));
    expect(status()?.textContent).toBe("Arrived");
    expect(status()?.className).toContain("good");
    sessionStorage.clear();
    await remount("activity", list(recording));
    expect(status()?.textContent).toBe("Arrived");
    expect(status()?.className).toContain("good");
    expect(host.textContent).not.toContain("Arriving");
  });
});

describe("a later read that shows the move still to do takes back the done state of a recording answer", () => {
  it("claimed with no recording: Move is offered again; a read that still says recording keeps it done", async () => {
    await mount("claim", list({ ...waitingRow, id: "r1" }));
    await act(async () => { claims.run({ ...waitingRow, id: "r1" }, "receive"); await new Promise((r) => setTimeout(r, 0)); });
    expect(claims.uiOf("r1")).toMatchObject({ kind: "done", line: "Arrived.", inWallet: true, recorded: true });
    expect(buttons()).not.toContain("Move to my wallet");
    await render("claim", list(recording));
    expect(claims.uiOf("r1").kind).toBe("done");
    expect(buttons()).not.toContain("Move to my wallet");
    await render("claim", list(claimedRow));
    expect(claims.uiOf("r1")).toEqual({ kind: "idle" });
    expect(buttons()).toContain("Move to my wallet");
  });
  it("a Move or Receive the page signed itself is never taken back by a claimed read", () => {
    expect(takesBack(claimedRow, { kind: "done", inWallet: true })).toBe(false);
    expect(takesBack(claimedRow, { kind: "done", recorded: true })).toBe(true);
    expect(takesBack(recording, { kind: "done", recorded: true })).toBe(false);
    expect(takesBack(receivedRow, { kind: "done", recorded: true })).toBe(false);
  });
});

describe("kept entries stay once the row reads finished (the record never carries a Solana wallet's own signature)", () => {
  it("a received row and a recording row both keep their entries", async () => {
    sessionStorage.setItem("sg.claimed", JSON.stringify({ r1: { signature: SIG }, other: { signature: SIG } }));
    await mount("claim", list(recording));
    expect(Object.keys(JSON.parse(keptRaw() ?? "{}")).sort()).toEqual(["other", "r1"]);
    await render("activity", list(receivedRow));
    expect(Object.keys(JSON.parse(keptRaw() ?? "{}")).sort()).toEqual(["other", "r1"]);
  });
});
