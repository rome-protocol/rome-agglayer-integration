import { describe, expect, it, vi } from "vitest";
import type { StepView } from "../app/api";
import { browserSkipReads, pendingSteps, stepIsDone, type SkipReads } from "./skip";

const step = (id: string, skipIf: StepView["skipIf"]): StepView => ({ id, kind: "evm-tx", chain: "c", networkId: 7, to: "0xaa", data: "0x01", value: "0", label: id, oneTime: true, skipIf });
const evmRead = (over: Record<string, unknown> = {}) => ({ read: "evm-call", networkId: 7, to: "0xa1", data: "0xd1", atLeast: "100", ...over });
function reads(o: Partial<SkipReads> = {}): SkipReads {
  return { romeNetworkId: () => 7, rome: vi.fn(async () => 100n), wallet: vi.fn(async () => 100n), accountExists: vi.fn(async () => true), ...o };
}

describe("is a step already done", () => {
  it("a step with no skipIf is never done", async () => expect(await stepIsDone(step("grant", null), reads())).toBe(false));
  it("reads through Rome's proxy for Rome's network, and is done when the answer is at least atLeast", async () => {
    const r = reads({ rome: vi.fn(async () => 100n) });
    expect(await stepIsDone(step("grant", evmRead()), r)).toBe(true);
    expect(r.rome).toHaveBeenCalledWith("0xa1", "0xd1");
    expect(r.wallet).not.toHaveBeenCalled();
    expect(await stepIsDone(step("grant", evmRead()), reads({ rome: async () => 99n }))).toBe(false);
  });
  it("reads through the wallet for any other chain, and is not done when the wallet is not on that chain", async () => {
    const r = reads({ wallet: vi.fn(async () => 5n) });
    expect(await stepIsDone(step("grant", evmRead({ networkId: 0, atLeast: "5" })), r)).toBe(true);
    expect(r.wallet).toHaveBeenCalledWith(0, "0xa1", "0xd1");
    expect(r.rome).not.toHaveBeenCalled();
    expect(await stepIsDone(step("grant", evmRead({ networkId: 0 })), reads({ wallet: async () => null }))).toBe(false);
  });
  it("checks that a Solana account exists", async () => {
    const r = reads({ accountExists: vi.fn(async () => true) });
    expect(await stepIsDone(step("create-account", { read: "solana-account-exists", account: "Acct" }), r)).toBe(true);
    expect(r.accountExists).toHaveBeenCalledWith("Acct");
    expect(await stepIsDone(step("create-account", { read: "solana-account-exists", account: "Acct" }), reads({ accountExists: async () => false }))).toBe(false);
  });
  it("counts a read that fails, or a skipIf that is malformed, as not done: the step is signed as the quote said", async () => {
    expect(await stepIsDone(step("grant", evmRead()), reads({ rome: async () => { throw new Error("down"); } }))).toBe(false);
    expect(await stepIsDone(step("grant", evmRead({ atLeast: "-1" })), reads())).toBe(false);
    expect(await stepIsDone(step("grant", evmRead({ to: "not hex" })), reads())).toBe(false);
    expect(await stepIsDone(step("grant", { read: "something-new" } as never), reads())).toBe(false);
  });
  it("never skips the send", async () => expect(await stepIsDone(step("send", evmRead()), reads())).toBe(false));
});

describe("the steps still to do", () => {
  it("keeps the order and drops the ones that are done", async () => {
    const r = reads({ rome: async (to) => (to === "0xa1" ? 100n : 0n) });
    const steps = [step("a", evmRead({ to: "0xa1" })), step("b", evmRead({ to: "0xb2" })), step("send", null)];
    expect((await pendingSteps(steps, r)).map((s) => s.id)).toEqual(["b", "send"]);
  });
});

describe("the real reads of Rome", () => {
  it("go to the proxy of the chosen Rome chain, as the chain list gives it, at each read", async () => {
    const urls: string[] = [];
    const f = vi.fn(async (u: string) => { urls.push(String(u)); return new Response(JSON.stringify({ result: "0x10" }), { status: 200 }); });
    let proxyUrl = "https://alpha.example/";
    const r = browserSkipReads({ romeNetworkId: () => 7, evmChainIdOf: () => null, node: async () => ({ proxyUrl, programId: "P" }), fetch: f as never });
    expect(await r.rome("0xaa", "0x01")).toBe(16n);
    proxyUrl = "https://beta.example/";
    expect(await r.rome("0xaa", "0x01")).toBe(16n);
    expect(urls).toEqual(["https://alpha.example/", "https://beta.example/"]);
  });
});
