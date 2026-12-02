// @vitest-environment jsdom
// A Receive whose answer carries no step to read the fee from (the claim already on the chain, an outage) is asked again with growing waits, so many mounted rows do not use up the claim route's limit.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetFees } from "./flightFacts";
import { FEE_RETRY_MAX_MS, FEE_RETRY_MS, useReceiveFee } from "./useFlightFacts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const loadClaim = vi.hoisted(() => vi.fn());
vi.mock("../claim/api", async (orig) => ({ ...(await orig<typeof import("../claim/api")>()), loadClaim }));

let host: HTMLElement;
let root: Root;
function Probe({ id }: { id: string }) {
  useReceiveFee(id, "SoLwallet", true);
  return null;
}

beforeEach(() => { forgetFees(); loadClaim.mockReset(); host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host); vi.useFakeTimers(); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

describe("asking again for a fee line that cannot be read", () => {
  it("waits 5 s, then 10 s, 20 s, 40 s, and never more than a minute", async () => {
    loadClaim.mockResolvedValue({ transfer: {}, steps: [], state: "recording" });
    await act(async () => root.render(<Probe id="t1" />));
    expect(loadClaim).toHaveBeenCalledTimes(1);
    const waits = [FEE_RETRY_MS, FEE_RETRY_MS * 2, FEE_RETRY_MS * 4, FEE_RETRY_MS * 8, FEE_RETRY_MAX_MS, FEE_RETRY_MAX_MS];
    let calls = 1;
    for (const wait of waits) {
      await act(async () => { await vi.advanceTimersByTimeAsync(wait - 1); });
      expect(loadClaim).toHaveBeenCalledTimes(calls);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      calls++;
      expect(loadClaim).toHaveBeenCalledTimes(calls);
    }
  });
  it("starts again at 5 s for another transfer", async () => {
    loadClaim.mockResolvedValue({ transfer: {}, steps: [] });
    await act(async () => root.render(<Probe id="t1" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(FEE_RETRY_MS); });
    await act(async () => { await vi.advanceTimersByTimeAsync(FEE_RETRY_MS * 2); });
    expect(loadClaim).toHaveBeenCalledTimes(3); // at 0, 5 s and 15 s
    loadClaim.mockClear();
    await act(async () => root.render(<Probe id="t2" />));
    expect(loadClaim).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(FEE_RETRY_MS); });
    expect(loadClaim).toHaveBeenCalledTimes(2);
  });
});
