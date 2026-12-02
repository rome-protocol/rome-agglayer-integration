// @vitest-environment jsdom
// A claim whose record says ready but whose proof the API does not hold yet: the hook says so (and asks again every 5 s) until the steps come.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClaimError } from "./api";
import { forgetClaimProofs, PROOF_PROBE_MS, useClaimProofNotReady } from "./useClaimProof";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
beforeEach(() => { forgetClaimProofs(); vi.useFakeTimers(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

const NOT_READY = new ClaimError(409, "proof_not_ready", "");
const flush = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };

function Probe({ enabled, read, clicked = false }: { enabled: boolean; read: () => Promise<never>; clicked?: boolean }) {
  return <span>{String(useClaimProofNotReady("c1", enabled, clicked, read as never))}</span>;
}
const shown = () => host.textContent;

describe("useClaimProofNotReady", () => {
  it("says the proof is not ready on a 409 proof_not_ready, asks again every 5 s, and stops once the steps come", async () => {
    const read = vi.fn().mockRejectedValueOnce(NOT_READY).mockRejectedValueOnce(NOT_READY).mockResolvedValue({ steps: [] });
    await act(async () => root.render(<Probe enabled read={read} />));
    await flush();
    expect(shown()).toBe("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(PROOF_PROBE_MS); });
    expect(shown()).toBe("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(PROOF_PROBE_MS); });
    expect(shown()).toBe("false");
    await act(async () => { await vi.advanceTimersByTimeAsync(PROOF_PROBE_MS * 3); });
    expect(read).toHaveBeenCalledTimes(3);
  });
  it("asks nothing while disabled", async () => {
    const read = vi.fn();
    await act(async () => root.render(<Probe enabled={false} read={read} />));
    await flush();
    expect(read).not.toHaveBeenCalled();
    expect(shown()).toBe("false");
  });
  it("is not the wait for any other answer: a click shows that one in its own words", async () => {
    const read = vi.fn().mockRejectedValue(new ClaimError(500, null, "x"));
    await act(async () => root.render(<Probe enabled read={read} />));
    await flush();
    expect(shown()).toBe("false");
    await act(async () => { await vi.advanceTimersByTimeAsync(PROOF_PROBE_MS * 2); });
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("keeps its state and asks again in 5 s on a 429, and does not take it for the proof being there", async () => {
    const read = vi.fn().mockRejectedValueOnce(NOT_READY).mockRejectedValueOnce(new ClaimError(429, "rate_limited", "")).mockResolvedValue({ steps: [] });
    await act(async () => root.render(<Probe enabled read={read} />));
    await flush();
    expect(shown()).toBe("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(PROOF_PROBE_MS); });
    expect(shown()).toBe("true");
    await act(async () => { await vi.advanceTimersByTimeAsync(PROOF_PROBE_MS); });
    expect(shown()).toBe("false");
    expect(read).toHaveBeenCalledTimes(3);
  });
  it("does not ask again, on a remount, for a transfer that already answered with its steps", async () => {
    const read = vi.fn().mockResolvedValue({ steps: [] });
    await act(async () => root.render(<Probe enabled read={read} />));
    await flush();
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(<Probe enabled read={read} />));
    await flush();
    expect(read).toHaveBeenCalledTimes(1);
    expect(shown()).toBe("false");
  });
  it("counts a click answered 'proof not ready' at once", async () => {
    const read = vi.fn(() => new Promise<never>(() => {}));
    await act(async () => root.render(<Probe enabled read={read} clicked />));
    await flush();
    expect(shown()).toBe("true");
  });
});
