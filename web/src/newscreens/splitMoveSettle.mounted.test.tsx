// @vitest-environment jsdom
// A split Receive whose move failed: the page reads the transfer again and keeps reading until the worker writes claimed (Move then shows on the same view, with no tab switch or reload), the reads are bounded, and the Claim and Activity numbers count the row the page still reads "Ready to claim".
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TransferView } from "../app/api";
import { loadTransfer } from "../app/api";
import { inRome } from "../claim/model";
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
vi.mock("../app/api", async (orig) => ({ ...(await orig<typeof import("../app/api")>()), loadTransfer: vi.fn() }));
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
/** What the API says now; the page reads it through refresh, as BridgeApp does. */
let server: TransferView = ready;
let view: "claim" | "flight" = "flight";
function Page() {
  const [row, setRow] = useState<TransferView>(ready);
  control = useClaims({ signers: signers as never, wallets: () => ({ evm: null, solana: "SoLwallet" }), refresh: () => { setRow(server); }, receive: true, chains: () => chains });
  if (view === "flight") return <Flight state={{ id: row.id, transfer: row, problem: null }} chains={chains} wallets={{ evm: null, solana: "SoLwallet" }} claims={control} />;
  return <NewLists tab="claim" history={list(row)} chains={chains} open activeId={null} onOpen={() => {}} claims={control} onMakeBridgeable={undefined} />;
}
const buttons = () => [...host.querySelectorAll("button")].map((b) => b.textContent ?? "");
const wait = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const claimPart = { op: "rome-call" as const, role: "claim" as const, to: "0xb1" as const, data: "0xcafe" as const, value: "0" as const, accounts: "emulate" as const, feeFields: "proxy" as const };
const movePart = { op: "rome-call" as const, role: "move" as const, to: "0xb2" as const, data: "0xbeef" as const, value: "0" as const, accounts: [], feeFields: "proxy" as const };
const splitStep = { ...receiveStep, chain: "Solana", to: null, data: null, value: "0", oneTime: false, skipIf: null, receive: { parts: [claimPart, movePart] } };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  sessionStorage.clear();
  forgetFees();
  server = ready;
  vi.mocked(loadTransfer).mockReset();
  vi.mocked(loadTransfer).mockImplementation(async () => server);
  vi.mocked(loadClaim).mockReset();
  vi.mocked(loadClaim).mockResolvedValue({ transfer: ready, steps: [splitStep] } as never);
  signers.solanaReceive.mockReset();
  signers.solanaReceive.mockRejectedValueOnce(new TooBigForOne(4200, 40)).mockRejectedValueOnce(new WalletRefused("User rejected the request"));
  signers.romeCall.mockReset();
  signers.romeCall.mockResolvedValue("0xabc");
  host = document.createElement("div");
  document.body.append(host);
  await act(async () => { root = createRoot(host); root.render(<Page />); });
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });

async function failSplit() {
  await act(async () => { control.run(ready, "receive"); await vi.advanceTimersByTimeAsync(1); });
  expect(control.uiOf("x1")).toMatchObject({ kind: "error", inRome: true });
}

describe("after a split Receive's move failed, the page keeps reading the transfer", () => {
  for (const v of ["flight", "claim"] as const) {
    it(`${v}: no Claim button while the record reads ready_to_claim then recording; Move appears on the same view once the worker writes claimed, with no tab switch or reload`, async () => {
      view = v;
      await act(async () => { root.render(<Page />); });
      await failSplit();
      expect(buttons().filter((b) => /^Claim( on Solana)?$/.test(b))).toEqual([]);
      const reads = vi.mocked(loadTransfer).mock.calls.length;
      expect(reads).toBeGreaterThanOrEqual(1);
      // The API's 10 s cache still answers ready_to_claim: the reads go on.
      await wait(10_000);
      expect(vi.mocked(loadTransfer).mock.calls.length).toBeGreaterThan(reads);
      expect(buttons().filter((b) => /Claim|Move/.test(b))).toEqual([]);
      server = rec;
      await wait(10_000);
      expect(buttons().filter((b) => /Claim|Move/.test(b))).toEqual([]);
      expect(host.textContent).toContain("not yet in your wallet");
      server = claimedMove;
      await wait(10_000);
      expect(buttons()).toContain("Move to my wallet");
      // Settled: no more reads.
      const done = vi.mocked(loadTransfer).mock.calls.length;
      await wait(60_000);
      expect(vi.mocked(loadTransfer).mock.calls.length).toBe(done);
    });
  }

  it("the reads are bounded: a record that never leaves recording is read for about three minutes, then no more", async () => {
    await failSplit();
    server = rec;
    await wait(200_000);
    const n = vi.mocked(loadTransfer).mock.calls.length;
    expect(n).toBeLessThanOrEqual(20);
    await wait(120_000);
    expect(vi.mocked(loadTransfer).mock.calls.length).toBe(n);
  });
});

describe("the Claim and Activity numbers count the row the page reads Ready to claim", () => {
  it("a recording row whose split move failed here is counted on both tabs, equal to the section; once the page has no such state it is not", async () => {
    view = "claim";
    await act(async () => { root.render(<Page />); });
    await failSplit();
    server = rec;
    await wait(10_000);
    const held = (t: TransferView) => t.recording === true && inRome(control.uiOf(t.id));
    const count = host.querySelector('[aria-label="Ready to claim"] h2 b')?.textContent;
    expect(count).toBe("1");
    expect(pendingCounts(list(rec), list(rec), 0, held)).toMatchObject({ claim: 1, activity: 1 });
    expect(pendingCounts(list(rec), list(rec))).toMatchObject({ claim: 0, activity: 0 });
  });
});
