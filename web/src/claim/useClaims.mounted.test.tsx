// @vitest-environment jsdom
// The page's claim wiring: after the wallet's receipt the record is read until it shows the claim, the page is free meanwhile, and the list is read again only then.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, StepView } from "../app/api";
import { transfer } from "../status/fixtures";
import type { ClaimControl } from "./control";
import { SAY } from "./model";
import { useClaims } from "./useClaims";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const step: StepView = { id: "claim", kind: "evm-tx", chain: "Ethereum Sepolia", networkId: 0, to: "0xbridge", data: "0xcafe", value: "0", label: "Claim on Ethereum Sepolia", oneTime: false, skipIf: null };
const ready = transfer("ready_to_claim", { id: "r1", recipient: "0xabc" });
const reads = vi.hoisted(() => ({ loadTransfer: vi.fn() }));

vi.mock("./api", async (orig) => ({ ...(await orig<typeof import("./api")>()), loadClaim: vi.fn(async () => ({ transfer: ready, steps: [step] })), reportFallback: vi.fn() }));
vi.mock("../app/api", async (orig) => ({ ...(await orig<typeof import("../app/api")>()), loadTransfer: reads.loadTransfer }));

let host: HTMLElement;
let root: Root;
let claims: ClaimControl;
const refresh = vi.fn();
const landed = vi.fn();
const signers = { evmTx: vi.fn(async () => "0xhash"), romeCall: vi.fn(), solanaInstructions: vi.fn() };
function Probe() {
  claims = useClaims({ signers, wallets: () => ({ evm: "0xabc", solana: null }), refresh, landed, chains: () => [{ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", explorerUrl: "https://sepolia.etherscan.io/" } as ChainView] });
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  reads.loadTransfer.mockReset();
  refresh.mockReset();
  landed.mockReset();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

describe("useClaims after a claim was signed", () => {
  it("shows the wait, follows the record every few seconds, then says Claimed and reads the list once", async () => {
    reads.loadTransfer.mockResolvedValueOnce(ready).mockResolvedValueOnce(ready).mockResolvedValue(transfer("claimed", { id: "r1" }));
    await act(async () => { root.render(<Probe />); });
    await act(async () => { claims.run(ready, "claim"); await vi.advanceTimersByTimeAsync(0); });
    expect(claims.uiOf("r1")).toEqual({ kind: "done", line: SAY.claimedOn("Ethereum Sepolia"), link: "https://sepolia.etherscan.io/tx/0xhash", track: "waiting" });
    expect(claims.busy).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    expect(landed).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(claims.uiOf("r1")).toMatchObject({ track: "waiting" });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(claims.uiOf("r1")).toEqual({ kind: "done", line: "Arrived on Ethereum Sepolia.", link: "https://sepolia.etherscan.io/tx/0xhash", track: "landed" });
    expect(landed).toHaveBeenCalledWith("r1");
    expect(refresh).not.toHaveBeenCalled();
    expect(reads.loadTransfer).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(reads.loadTransfer).toHaveBeenCalledTimes(3);
  });
  it("gives up after three minutes with the slow line, and stops reading", async () => {
    reads.loadTransfer.mockResolvedValue(ready);
    await act(async () => { root.render(<Probe />); });
    await act(async () => { claims.run(ready, "claim"); await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(181_000); });
    expect(claims.uiOf("r1")).toEqual({ kind: "done", line: SAY.claimedOn("Ethereum Sepolia"), link: "https://sepolia.etherscan.io/tx/0xhash", track: "slow" });
    const n = reads.loadTransfer.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(reads.loadTransfer).toHaveBeenCalledTimes(n);
    expect(landed).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
