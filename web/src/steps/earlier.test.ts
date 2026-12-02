import { describe, expect, it, vi } from "vitest";
import type { StepView } from "../app/api";
import { waitForEarlierSteps, type WaitDeps } from "./earlier";

const step = (id: string, over: Partial<StepView> = {}): StepView => ({
  id, kind: "rome-call-from-solana", chain: "Rome Hadrian", networkId: 7, to: "0xaa", data: "0x01", value: "0", label: id, oneTime: false, skipIf: null, ...over,
});
const reads = (to: string, atLeast: string, networkId = 7) => ({ read: "evm-call", networkId, to, data: "0xdd", atLeast });
const fund = step("fund-move", { kind: "solana-instructions", to: null, data: null, skipIf: reads("0xaa01", "1000") });
const grant = step("grant-bridge", { skipIf: reads("0xaa01", "1000") });
const send = step("send");

/** A clock the test drives: each sleep moves it on. */
function clock(read: (to: string, data: string, n: number) => Promise<bigint>) {
  let t = 0;
  let n = 0;
  const deps: WaitDeps = { rome: vi.fn((to, data) => read(to, data, n++)), sleep: vi.fn(async (ms) => { t += ms; }), now: () => t };
  return { deps, time: () => t };
}

describe("waiting for the proxy to show the earlier steps", () => {
  it("returns at once, reading nothing, when no earlier step has a read on Rome", async () => {
    const { deps } = clock(async () => 0n);
    await waitForEarlierSteps(send, [], deps);
    await waitForEarlierSteps(send, [step("create-token", { skipIf: null }), step("elsewhere", { skipIf: reads("0xaa01", "5", 9) }), step("acct", { skipIf: { read: "solana-account-exists", account: "A" } })], deps);
    expect(deps.rome).not.toHaveBeenCalled();
    expect(deps.sleep).not.toHaveBeenCalled();
  });
  it("returns as soon as the proxy shows each earlier step's effect: balanceOf after the fund move, allowance after a grant, at least the amount", async () => {
    const { deps } = clock(async () => 1000n);
    await waitForEarlierSteps(send, [fund, grant], deps);
    expect(deps.rome).toHaveBeenCalledWith("0xaa01", "0xdd");
    expect(deps.sleep).not.toHaveBeenCalled();
  });
  it("keeps reading until the effect shows (a proxy a moment behind), and not past it", async () => {
    const { deps } = clock(async (_to, _data, n) => (n < 6 ? 999n : 1000n));
    await waitForEarlierSteps(send, [fund], deps);
    expect(deps.rome).toHaveBeenCalledTimes(7);
    expect(deps.sleep).toHaveBeenCalledTimes(6);
  });
  it("waits for every earlier step, not the first one that shows", async () => {
    const seen = { fund: 0, grant: 0 };
    const deps: WaitDeps = {
      rome: vi.fn(async (to: string) => (to === "0xbb01" ? (++seen.fund, 5n) : ++seen.grant < 3 ? 0n : 5n)),
      sleep: vi.fn(async () => undefined), now: () => 0,
    };
    await waitForEarlierSteps(send, [step("fund-move", { skipIf: reads("0xbb01", "5") }), step("grant-bridge", { skipIf: reads("0xcc01", "5") })], deps);
    expect(seen.grant).toBe(3);
  });
  it("counts a read that fails as not yet, and goes on reading", async () => {
    const { deps } = clock(async (_to, _data, n) => { if (n < 2) throw new Error("fetch failed"); return 1000n; });
    await waitForEarlierSteps(send, [fund], deps);
    expect(deps.rome).toHaveBeenCalledTimes(3);
  });
  it("gives up after about 30 seconds with an error, so the caller can take the other way before anything is signed", async () => {
    const { deps, time } = clock(async () => 0n);
    await expect(waitForEarlierSteps(send, [fund], deps)).rejects.toThrow(/does not show the earlier step/);
    expect(time()).toBeGreaterThanOrEqual(30_000);
    expect(time()).toBeLessThan(32_000);
  });
  it("reads only what the API gave: a read that is not an evm-call on the step's own network with a whole-number amount is not read", async () => {
    const { deps } = clock(async () => 0n);
    await waitForEarlierSteps(send, [step("a", { skipIf: { read: "evm-call", networkId: 7, to: "nothex", data: "0xdd", atLeast: "5" } }), step("b", { skipIf: { read: "evm-call", networkId: 7, to: "0xaa", data: "0xdd", atLeast: "5.5" } }), step("c", { skipIf: { read: "evm-call", networkId: 7, to: "0xaa", data: "0xdd" } })], deps);
    expect(deps.rome).not.toHaveBeenCalled();
  });
});
