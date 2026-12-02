// Foreign tokens as SPL: the move with a migrate step, the Update for an EVM wallet, and which tokens are asked about. The API's switch off sends neither.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StepView, TokenEntry, TransferView } from "../app/api";
import { transfer } from "../status/fixtures";
import { createClaimer, type ClaimUi } from "./run";
import { findUpdates, NOTHING_TO_UPDATE_LINE, updateCandidates, updateId, UPDATE_ALL_LINE, UPDATE_SUB, UPDATED_LINE } from "./update";

const ROME = 1;
const rome = (over: Partial<StepView>): StepView => ({ id: "x", kind: "rome-call-from-solana", chain: "Rome Hadrian", networkId: ROME, to: "0xto", data: "0xdata", value: "0", label: "x", oneTime: false, skipIf: null, ...over });
const READ = { read: "evm-call", networkId: ROME, to: "0xwrapper", data: "0xbal", atLeast: "5" };
const migrate = rome({ id: "migrate-legacy", label: "Update your TKA", skipIf: READ });
const account = rome({ id: "create-token-account", kind: "solana-instructions", networkId: null, to: null, data: null, label: "Get your wallet ready to hold TKA", params: { op: "create-token-account" } });
const move = rome({ id: "move-to-wallet", label: "Move TKA to your wallet" });
const updateStep = (over: Partial<StepView> = {}): StepView => ({ ...migrate, kind: "evm-tx", ...over });

const TKA: TokenEntry = { address: "0xwrapper", mint: "MintA", symbol: "TKA", name: "Token A", decimals: 18, splDecimals: 9, addedBy: "rome", adapter: "0xadapter", originNetwork: 0, originToken: "0xAbC0000000000000000000000000000000000001" };
const SOLY: TokenEntry = { address: "0xaa", mint: "MintB", symbol: "wSOL", name: "Wrapped SOL", decimals: 9, addedBy: "rome" };
const inbound = (over: Partial<TransferView> = {}): TransferView => transfer("received", { id: "i1", direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: ROME, name: "Rome Hadrian" }, token: { symbol: null, decimals: null, originNetwork: 0, address: "0xabc0000000000000000000000000000000000001" }, toSolanaWallet: false, ...over });

const arrived = transfer("claimed", { id: "m1", toSolanaWallet: true, recipient: "0x1234567890abcdef1234567890abcdef12345678", amount: "1500000000000000000" });

function setup(over: { evm?: string | null; solana?: string | null } = {}) {
  const ui: Record<string, ClaimUi[]> = {};
  const signers = { evmTx: vi.fn().mockResolvedValue("0xhash"), romeCall: vi.fn().mockResolvedValue("0xromehash"), solanaInstructions: vi.fn().mockResolvedValue(undefined) };
  const deps = {
    load: vi.fn(), loadUpdate: vi.fn(), todo: vi.fn(), shownFee: () => null, signers, connect: vi.fn(), refresh: vi.fn(), isReceiver: vi.fn().mockResolvedValue(true),
    onUi: vi.fn((id: string, u: ClaimUi) => { (ui[id] ??= []).push(u); }),
    wallets: () => ({ evm: "0xabc", solana: "SoLwallet", ...over }),
  };
  deps.todo.mockImplementation(async (s: StepView[]) => s);
  return { deps, ui, signers, claimer: createClaimer(deps), last: (id: string) => ui[id]?.[ui[id]!.length - 1] };
}

beforeEach(() => vi.resetAllMocks());

describe("Move to my wallet with a migrate step", () => {
  it("runs every step the API returns, in order, once each, with the step's own label in the progress line", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [migrate, account, move] });
    await s.claimer.run(arrived, "move");
    expect(s.signers.romeCall.mock.calls.map((c) => (c[0] as StepView).id)).toEqual(["migrate-legacy", "move-to-wallet"]);
    expect(s.signers.solanaInstructions).toHaveBeenCalledTimes(1);
    const order = [s.signers.romeCall.mock.invocationCallOrder[0]!, s.signers.solanaInstructions.mock.invocationCallOrder[0]!, s.signers.romeCall.mock.invocationCallOrder[1]!];
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const lines = s.ui["m1"]!.filter((u) => u.kind === "busy").map((u) => u.line);
    expect(lines).toContain("Approve in your wallet · 1 of 3 · Update your TKA");
    expect(lines).toContain("Approve in your wallet · 3 of 3 · Move TKA to your wallet");
    expect(s.last("m1")).toEqual({ kind: "done", line: "Arrived.", inWallet: true });
  });
  it("hands the later Rome calls the steps whose effect they wait for (the one-signature path), and the first call none", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [migrate, move] });
    await s.claimer.run(arrived, "move");
    expect(s.signers.romeCall).toHaveBeenNthCalledWith(1, migrate);
    expect(s.signers.romeCall).toHaveBeenNthCalledWith(2, move, [migrate]);
  });
  it("leaves out a migrate that already went through on an earlier try, and signs the rest", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [migrate, move] });
    s.deps.todo.mockResolvedValue([move]);
    await s.claimer.run(arrived, "move");
    expect(s.deps.todo).toHaveBeenCalledWith([migrate, move]);
    expect(s.signers.romeCall.mock.calls.map((c) => (c[0] as StepView).id)).toEqual(["move-to-wallet"]);
  });
  it("stops at a migrate that fails and never moves", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [migrate, move] });
    s.signers.romeCall.mockRejectedValueOnce(new Error("insufficient funds"));
    await s.claimer.run(arrived, "move");
    expect(s.signers.romeCall).toHaveBeenCalledTimes(1);
    expect(s.last("m1")?.kind).toBe("error");
  });
  it("with no migrate step (the switch off, or nothing claimed early) makes no extra read and passes no earlier steps", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [account, move] });
    await s.claimer.run(arrived, "move");
    expect(s.deps.todo).not.toHaveBeenCalled();
    expect(s.signers.romeCall).toHaveBeenCalledWith(move);
  });
});

describe("Update for an EVM wallet", () => {
  it("asks the API for the wallet's steps for the token, signs them in the EVM wallet, and says it is done", async () => {
    const s = setup();
    s.deps.loadUpdate.mockResolvedValue([updateStep()]);
    await s.claimer.update(TKA);
    expect(s.deps.loadUpdate).toHaveBeenCalledWith("0xabc", "0xwrapper");
    expect(s.signers.evmTx).toHaveBeenCalledWith(updateStep());
    expect(s.signers.romeCall).not.toHaveBeenCalled();
    expect(s.ui[updateId(TKA)]!.some((u) => u.kind === "busy" && u.line === "Approve in your wallet · 1 of 1 · Update your TKA")).toBe(true);
    expect(s.last(updateId(TKA))).toEqual({ kind: "done", line: "Updated." });
  });
  it("says it is already up to date, and signs nothing, when the API lists no steps", async () => {
    const s = setup();
    s.deps.loadUpdate.mockResolvedValue([]);
    await s.claimer.update(TKA);
    expect(s.signers.evmTx).not.toHaveBeenCalled();
    expect(s.last(updateId(TKA))).toEqual({ kind: "done", line: "Already up to date." });
  });
  it("opens the chooser and asks the API nothing when no EVM wallet is connected", async () => {
    const s = setup({ evm: null });
    await s.claimer.update(TKA);
    expect(s.deps.connect).toHaveBeenCalledWith("evm");
    expect(s.deps.loadUpdate).not.toHaveBeenCalled();
    expect(s.last(updateId(TKA))?.kind).toBe("info");
  });
  it("never signs a Solana step, and says a cancelled signature plainly", async () => {
    const s = setup();
    s.deps.loadUpdate.mockResolvedValueOnce([migrate]);
    await s.claimer.update(TKA);
    expect(s.signers.romeCall).not.toHaveBeenCalled();
    expect(s.last(updateId(TKA))?.kind).toBe("error");
    s.deps.loadUpdate.mockResolvedValueOnce([updateStep()]);
    s.signers.evmTx.mockRejectedValueOnce(Object.assign(new Error("User rejected"), { code: 4001 }));
    await s.claimer.update(TKA);
    expect(s.last(updateId(TKA))).toMatchObject({ kind: "error", line: "You cancelled in your wallet. Nothing was sent." });
  });
  it("ignores a second click while one is under way", async () => {
    const s = setup();
    let release: (h: string) => void = () => {};
    s.deps.loadUpdate.mockResolvedValue([updateStep()]);
    s.signers.evmTx.mockReturnValue(new Promise<string>((r) => { release = r; }));
    const first = s.claimer.update(TKA);
    await s.claimer.update(TKA);
    release("0xhash");
    await first;
    expect(s.deps.loadUpdate).toHaveBeenCalledTimes(1);
    expect(s.signers.evmTx).toHaveBeenCalledTimes(1);
  });
  it("says in one plain line what it does, with no technical words", () => {
    expect(UPDATE_SUB).toBe("Solana wallet version");
    for (const text of [UPDATE_SUB, UPDATE_ALL_LINE, UPDATED_LINE, NOTHING_TO_UPDATE_LINE]) expect(text).not.toMatch(/adapter|wrapper|SPL|migrat|legacy|Rome account/i);
  });
});

describe("which tokens are asked about", () => {
  it("lists a token born elsewhere once, for inbound Rome transfers to an EVM wallet that arrived", () => {
    const rows = [inbound(), inbound({ id: "i2", status: "claimed" })];
    expect(updateCandidates(rows, [SOLY, TKA], ROME)).toEqual([TKA]);
  });
  it("leaves out a transfer out, a Solana receiver, one not yet arrived, another token, another chain's token, and a transfer to another chain", () => {
    const rows = [
      inbound({ id: "a", direction: "out" }), inbound({ id: "b", toSolanaWallet: true }), inbound({ id: "c", status: "ready_to_claim" }),
      inbound({ id: "d", token: { symbol: null, decimals: null, originNetwork: 0, address: "0xdef" } }),
      inbound({ id: "e", token: { symbol: null, decimals: null, originNetwork: 9, address: "0xabc0000000000000000000000000000000000001" } }),
      inbound({ id: "f", destination: { networkId: 0, name: "Ethereum Sepolia" } }),
    ];
    expect(updateCandidates(rows, [TKA], ROME)).toEqual([]);
  });
  it("makes no request at all when the list has no token born elsewhere (the switch off)", async () => {
    const d = { transfers: vi.fn(), steps: vi.fn() };
    expect(await findUpdates("0xabc", [SOLY], ROME, d)).toEqual([]);
    expect(d.transfers).not.toHaveBeenCalled();
    expect(d.steps).not.toHaveBeenCalled();
  });
  it("keeps only the tokens whose update route has steps, and a token it could not ask about is left out", async () => {
    const other: TokenEntry = { ...TKA, address: "0xother", originToken: "0xdef", mint: "MintC" };
    const bad: TokenEntry = { ...TKA, address: "0xbad", originToken: "0x0bad", mint: "MintD" };
    const rows = [inbound(), inbound({ id: "i2", token: { symbol: null, decimals: null, originNetwork: 0, address: "0xdef" } }), inbound({ id: "i3", token: { symbol: null, decimals: null, originNetwork: 0, address: "0x0bad" } })];
    const d = {
      transfers: vi.fn().mockResolvedValue(rows),
      steps: vi.fn(async (_a: string, t: string) => { if (t === "0xbad") throw new Error("down"); return t === "0xwrapper" ? [updateStep()] : []; }),
    };
    expect(await findUpdates("0xabc", [TKA, other, bad], ROME, d)).toEqual([TKA]);
    expect(d.steps).toHaveBeenCalledWith("0xabc", "0xwrapper");
  });
});
