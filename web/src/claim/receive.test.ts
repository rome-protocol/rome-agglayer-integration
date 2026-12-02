import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, StepView } from "../app/api";
import { transfer } from "../status/fixtures";
import { NotPrepared, TooBigForOne, WalletRefused } from "../wallet/errors";
import { ClaimError } from "./api";
import { claimKind, claimLabel, SAY } from "./model";
import { feeLamportsOf, splitReceive } from "./receive";
import { createClaimer, type ClaimUi } from "./run";

const chains: ChainView[] = [{ networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null }];
const arrived = transfer("ready_to_claim", { id: "r1", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, recipient: "0xaa", amount: "25000000" });

const claimPart = { op: "rome-call" as const, role: "claim" as const, to: "0xb1" as const, data: "0xcafe" as const, value: "0" as const, accounts: "emulate" as const, feeFields: "proxy" as const };
const movePart = { op: "rome-call" as const, role: "move" as const, to: "0xb2" as const, data: "0xbeef" as const, value: "0" as const, accounts: [], feeFields: "proxy" as const };
const accountPart = { op: "create-token-account" as const, mint: "M", wallet: "W", tokenProgram: "T" };
const fee = { lamports: "200000", recipient: "Rcpt" };
const receiveStep: StepView = { id: "receive", kind: "solana-receive", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: "Claim USDT on Solana", oneTime: false, skipIf: null, receive: { parts: [accountPart, claimPart, movePart] }, fee };
const fallbackSteps: StepView[] = [
  { id: "claim", kind: "rome-call-from-solana", chain: "Rome Hadrian", networkId: 1, to: "0xb1", data: "0xcafe", value: "0", label: "Claim USDT", oneTime: false, skipIf: null },
  { id: "move-to-wallet", kind: "rome-call-from-solana", chain: "Rome Hadrian", networkId: 1, to: "0xhelper", data: "0xbeef", value: "0", label: "Move USDT to your wallet", oneTime: false, skipIf: null },
];

function setup(over: { solana?: string | null; receiver?: boolean } = {}) {
  const ui: ClaimUi[] = [];
  const signers = { evmTx: vi.fn(), romeCall: vi.fn().mockResolvedValue("0xh"), solanaInstructions: vi.fn(), solanaReceive: vi.fn().mockResolvedValue(undefined) };
  const deps = {
    load: vi.fn(), shownFee: () => fee, signers, connect: vi.fn(), refresh: vi.fn(), report: vi.fn(), callPath: vi.fn().mockResolvedValue("one-signature"), onUi: vi.fn((_id: string, u: ClaimUi) => { ui.push(u); }),
    wallets: () => ({ evm: "0xabc", solana: "SoLwallet", ...over }), isReceiver: vi.fn().mockResolvedValue(over.receiver ?? true),
  };
  return { deps, ui, signers, claimer: createClaimer(deps), last: () => ui[ui.length - 1] };
}

beforeEach(() => vi.resetAllMocks());

/** The prompts' lines, in order. */
const lines = (s: { ui: ClaimUi[] }) => s.ui.flatMap((u) => (u.kind === "busy" && u.line.startsWith("Approve") ? [u.line] : []));

describe("what a transfer to a Solana wallet offers", () => {
  it("is Receive when the switch is on and the transfer has arrived for a Solana wallet", () => {
    expect(claimKind(arrived, chains, true)).toBe("receive");
    expect(claimLabel(arrived, "receive")).toBe("Claim on Solana");
  });
  it("is nothing while the switch is off: today's flow, unchanged (no button for an arrived transfer until the worker has claimed it; Move after)", () => {
    expect(claimKind(arrived, chains)).toBeNull();
    expect(claimKind(arrived, chains, false)).toBeNull();
    const claimed = transfer("claimed", { id: "m", toSolanaWallet: true });
    expect(claimKind(claimed, chains, false)).toBe("move");
    expect(claimKind(claimed, chains, true)).toBe("move");
    expect(claimLabel(claimed, "move")).toBe("Move to my wallet");
  });
  it("is not Receive for a transfer to an EVM wallet (that one is the Claim button, romeclaim.test.tsx) or one that has not arrived", () => {
    expect(claimKind({ ...arrived, toSolanaWallet: false }, chains, true, "0xaa")).toBe("claim");
    expect(claimKind(transfer("settled", { toSolanaWallet: true }), chains, true)).toBeNull();
  });
});

describe("Receive in the claimer", () => {
  it("asks for the Solana wallet first, and checks that it is the receiver", async () => {
    const none = setup({ solana: null });
    await none.claimer.run(arrived, "receive");
    expect(none.deps.connect).toHaveBeenCalledWith("solana");
    expect(none.last()).toMatchObject({ kind: "info", line: "Connect your Solana wallet to claim." });
    expect(none.deps.load).not.toHaveBeenCalled();
    const other = setup({ receiver: false });
    await other.claimer.run(arrived, "receive");
    expect(other.deps.load).not.toHaveBeenCalled();
    expect(other.last()).toMatchObject({ kind: "info", view: { row: "B11a" } });
  });
  it("is ONE approval when the page's real message fits", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    await s.claimer.run(arrived, "receive");
    expect(s.deps.load).toHaveBeenCalledWith("r1", "SoLwallet");
    expect(s.signers.solanaReceive).toHaveBeenCalledTimes(1);
    expect(s.signers.solanaReceive).toHaveBeenCalledWith(receiveStep);
    expect(s.signers.romeCall).not.toHaveBeenCalled();
    expect(s.deps.report).not.toHaveBeenCalled();
    expect(s.last()).toEqual({ kind: "done", line: SAY.received, inWallet: true });
    expect(SAY.received).toBe("Arrived.");
    expect(s.ui.some((u) => "noFee" in u)).toBe(false);
    expect(s.deps.refresh).toHaveBeenCalledWith("r1");
  });
  it("signs nothing when the Receive's fee is not the one the page displayed (another amount or recipient, or none displayed yet)", async () => {
    for (const shown of [{ ...fee, lamports: "200001" }, { ...fee, recipient: "Attacker" }, null, undefined]) {
      const s = setup();
      s.deps.shownFee = () => shown as never;
      const claimer = createClaimer(s.deps);
      s.deps.callPath.mockResolvedValue("one-signature");
      s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
      await claimer.run(arrived, "receive");
      expect(s.signers.solanaReceive).not.toHaveBeenCalled();
      expect(s.signers.romeCall).not.toHaveBeenCalled();
      expect(s.ui.at(-1)).toMatchObject({ kind: "error", line: expect.stringContaining("The bridge fee changed") });
    }
  });
  it("signs nothing when a Receive answer carries the displayed fee on more than one step: the backend puts the fee on one step only", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep, { ...receiveStep, id: "receive-2" }], fallback: fallbackSteps });
    await createClaimer(s.deps).run(arrived, "receive");
    expect(s.signers.solanaReceive).not.toHaveBeenCalled();
    expect(s.signers.romeCall).not.toHaveBeenCalled();
    expect(s.ui.at(-1)).toMatchObject({ kind: "error", line: expect.stringContaining("The bridge fee changed") });
  });
  it("signs nothing when a Move step carries the fee a Receive displayed: a Move shows no bridge fee", async () => {
    const s = setup();
    s.deps.shownFee = () => fee; // a Receive fee is seeded for this wallet
    const claimer = createClaimer(s.deps);
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [{ ...fallbackSteps[1]!, fee }] });
    await claimer.run(arrived, "move");
    expect(s.signers.romeCall).not.toHaveBeenCalled();
    expect(s.signers.solanaReceive).not.toHaveBeenCalled();
    expect(s.ui.at(-1)).toMatchObject({ kind: "error", line: expect.stringContaining("The bridge fee changed") });
    // A Move with no fee is signed as before.
    const t = setup();
    t.deps.shownFee = () => fee;
    t.deps.load.mockResolvedValue({ transfer: arrived, steps: [fallbackSteps[1]!] });
    await createClaimer(t.deps).run(arrived, "move");
    expect(t.signers.romeCall).toHaveBeenCalledTimes(1);
  });
  it("signs nothing when the API's fallback carries a fee: the screen says none, up front (two-signature) or after NotPrepared", async () => {
    const feeFallback = [{ ...fallbackSteps[0]!, fee }, fallbackSteps[1]!];
    for (const path of ["one-signature", "two-signature"] as const) {
      const s = setup();
      s.deps.callPath.mockResolvedValue(path);
      s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: feeFallback });
      await s.claimer.run(arrived, "receive");
      expect(s.signers.solanaReceive).not.toHaveBeenCalled();
      expect(s.signers.romeCall).not.toHaveBeenCalled();
      expect(s.ui.at(-1)).toMatchObject({ kind: "error", line: expect.stringContaining("The bridge fee changed") });
    }
  });
  it("keeps the count on the one-signature path, where it is exact: the line says 1 of 1", async () => {
    const s = setup();
    s.deps.callPath.mockResolvedValue("one-signature");
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    await s.claimer.run(arrived, "receive");
    expect(lines(s)).toEqual(["Approve in your wallet · 1 of 1 · Claim USDT on Solana"]);
  });
  it("keeps the count when the real message does not fit and it becomes two approvals on the one-signature path", async () => {
    const s = setup();
    s.deps.callPath.mockResolvedValue("one-signature");
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    s.signers.solanaReceive.mockRejectedValueOnce(new TooBigForOne(4200, 40)).mockResolvedValueOnce(undefined);
    await s.claimer.run(arrived, "receive");
    expect(lines(s)).toEqual(["Approve in your wallet · 1 of 1 · Claim USDT on Solana", "Approve in your wallet · 1 of 2 · Claim USDT", "Approve in your wallet · 2 of 2 · Claim USDT on Solana"]);
  });
  it("shows no count when the API's call path is two-signature, not even before the fallback's first prompt", async () => {
    const s = setup();
    s.deps.callPath.mockResolvedValue("two-signature");
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    s.signers.solanaReceive.mockRejectedValueOnce(new NotPrepared(new Error("the Solana call path is two-signature")));
    await s.claimer.run(arrived, "receive");
    expect(lines(s)).toEqual(["Approve in your wallet · Claim USDT · Bridge fee: none", "Approve in your wallet · Move USDT to your wallet · Bridge fee: none"]);
    expect(lines(s).some((l) => / of \d/.test(l))).toBe(false);
    expect(s.signers.solanaReceive).not.toHaveBeenCalled();
  });
  it("shows no count when the API itself answers with the two calls and no Receive step", async () => {
    const s = setup();
    s.deps.callPath.mockResolvedValue("two-signature");
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: fallbackSteps });
    await s.claimer.run(arrived, "receive");
    expect(lines(s).some((l) => / of \d/.test(l))).toBe(false);
    expect(s.signers.romeCall).toHaveBeenCalledTimes(2);
  });
  it("keeps the count when the claim already landed and the API answers the Receive click with the move alone, on the one-signature path", async () => {
    const s = setup();
    s.deps.callPath.mockResolvedValue("one-signature");
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [fallbackSteps[1]] });
    await s.claimer.run(arrived, "receive");
    expect(lines(s)).toEqual(["Approve in your wallet · 1 of 1 · Move USDT to your wallet"]);
  });
  it("shows no count from the point the API's fallback is taken, however the one-signature preparation failed", async () => {
    const s = setup();
    s.deps.callPath.mockResolvedValue("one-signature");
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    s.signers.solanaReceive.mockRejectedValueOnce(new NotPrepared(new Error("emulation refused")));
    await s.claimer.run(arrived, "receive");
    expect(lines(s)).toEqual(["Approve in your wallet · 1 of 1 · Claim USDT on Solana", "Approve in your wallet · Claim USDT · Bridge fee: none", "Approve in your wallet · Move USDT to your wallet · Bridge fee: none"]);
  });
  it("falls back to two approvals when the real message does not fit: the claim, then the token account, the move and the fee; and reports it", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    s.signers.solanaReceive.mockRejectedValueOnce(new TooBigForOne(4200, 40)).mockResolvedValueOnce(undefined);
    await s.claimer.run(arrived, "receive");
    expect(s.signers.romeCall).toHaveBeenCalledTimes(1);
    expect(s.signers.romeCall.mock.calls[0]![0]).toMatchObject({ id: "claim", kind: "rome-call-from-solana", to: "0xb1", data: "0xcafe" });
    const second = s.signers.solanaReceive.mock.calls[1]![0] as StepView;
    expect(second.receive!.parts).toEqual([accountPart, movePart]);
    expect(second.fee).toEqual(fee);
    expect(s.signers.solanaReceive).toHaveBeenCalledTimes(2);
    expect(s.signers.romeCall.mock.invocationCallOrder[0]!).toBeLessThan(s.signers.solanaReceive.mock.invocationCallOrder[1]!);
    expect(s.deps.report).toHaveBeenCalledWith("two-approvals");
    expect(s.last()).toEqual({ kind: "done", line: SAY.received, inWallet: true });
  });
  it("says the token is claimed to the Rome account, not yet in the wallet, when the second approval of a split Receive is cancelled", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    s.signers.solanaReceive.mockRejectedValueOnce(new TooBigForOne(4200, 40)).mockRejectedValueOnce(new WalletRefused("User rejected the request"));
    await s.claimer.run(arrived, "receive");
    const last = s.last()!;
    expect(last.kind).toBe("error");
    expect((last as { line: string }).line).toContain("Your wSOL is claimed to your Rome account, not yet in your wallet. Move it from this transfer.");
    expect((last as { line: string }).line).not.toContain("Nothing was sent");
  });
  it("after the split Receive's move failed, the record is read again and kept read (settle) until the worker writes claimed, then read once more", async () => {
    const s = setup();
    const settle = vi.fn().mockResolvedValue(transfer("claimed", { id: "r1", toSolanaWallet: true }));
    const claimer = createClaimer({ ...s.deps, settle });
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    s.signers.solanaReceive.mockRejectedValueOnce(new TooBigForOne(4200, 40)).mockRejectedValueOnce(new WalletRefused("User rejected the request"));
    await claimer.run(arrived, "receive");
    expect(s.last()).toMatchObject({ kind: "error", inRome: true });
    expect(settle).toHaveBeenCalledWith("r1");
    expect(s.deps.refresh).toHaveBeenCalledTimes(2);
  });
  it("a failure before the claim landed settles nothing: no record is followed", async () => {
    const s = setup();
    const settle = vi.fn();
    const claimer = createClaimer({ ...s.deps, settle });
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    s.signers.solanaReceive.mockRejectedValueOnce(new TooBigForOne(4200, 40));
    s.signers.romeCall.mockRejectedValueOnce(new WalletRefused("User rejected the request"));
    await claimer.run(arrived, "receive");
    expect(settle).not.toHaveBeenCalled();
    expect(s.deps.refresh).not.toHaveBeenCalled();
  });
  it("keeps 'Nothing was sent' when the claim itself is the approval cancelled: nothing moved yet", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    s.signers.solanaReceive.mockRejectedValueOnce(new TooBigForOne(4200, 40));
    s.signers.romeCall.mockRejectedValueOnce(new WalletRefused("User rejected the request"));
    await s.claimer.run(arrived, "receive");
    expect((s.last() as { line: string }).line).toContain("Nothing was sent");
  });
  it("says Claim when it resumes, as for an EVM claim, while the bridge is paused", async () => {
    const s = setup();
    s.deps.load.mockRejectedValueOnce(new ClaimError(409, "bridge_paused", "paused", { chain: "Rome Hadrian" }));
    await s.claimer.run(arrived, "receive");
    expect((s.last() as { line: string }).line).toBe("Rome Hadrian's bridge is paused. Your tokens are safe in the bridge. Claim when it resumes.");
  });
  it("takes the API's own two approvals as they come, with no fallback and no report", async () => {
    const s = setup();
    const rest: StepView = { ...receiveStep, receive: { parts: [accountPart, movePart] } };
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [fallbackSteps[0]!, rest], fallback: fallbackSteps });
    await s.claimer.run(arrived, "receive");
    expect(s.signers.romeCall).toHaveBeenCalledWith(fallbackSteps[0]);
    expect(s.signers.solanaReceive).toHaveBeenCalledWith(rest);
    expect(s.deps.report).not.toHaveBeenCalled();
  });
  it("uses the API's two-signature fallback when the one-signature preparation fails, and reports it", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    s.signers.solanaReceive.mockRejectedValueOnce(new NotPrepared(new Error("emulation refused")));
    await s.claimer.run(arrived, "receive");
    expect(s.signers.romeCall.mock.calls.map((c) => (c[0] as StepView).id)).toEqual(["claim", "move-to-wallet"]);
    expect(s.deps.report).toHaveBeenCalledWith("two-signature");
    expect(s.last()).toEqual({ kind: "done", line: SAY.received, noFee: true, inWallet: true });
    // the API's fallback carries no fee: the next prompt says so, and the screen drops the amount
    const busy = s.ui.filter((u) => u.kind === "busy" && u.line.startsWith("Approve"));
    expect(busy.map((u) => u.kind === "busy" && u.line)).toEqual(["Approve in your wallet · 1 of 1 · Claim USDT on Solana", "Approve in your wallet · Claim USDT · Bridge fee: none", "Approve in your wallet · Move USDT to your wallet · Bridge fee: none"]);
    expect(busy[1]).toMatchObject({ noFee: true });
  });
  it("does not claim twice when the preparation of the second approval fails after the claim landed", async () => {
    const s = setup();
    const rest: StepView = { ...receiveStep, receive: { parts: [accountPart, movePart] } };
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [fallbackSteps[0]!, rest], fallback: fallbackSteps });
    s.signers.solanaReceive.mockRejectedValueOnce(new NotPrepared(new Error("emulation refused")));
    await s.claimer.run(arrived, "receive");
    expect(s.signers.romeCall.mock.calls.map((c) => (c[0] as StepView).id)).toEqual(["claim", "move-to-wallet"]);
  });
  it("shows a cancelled or failed signature as the error it is, and does not fall back", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    s.signers.solanaReceive.mockRejectedValue(new Error("wallet standard: cannot sign"));
    await s.claimer.run(arrived, "receive");
    expect(s.last()?.kind).toBe("error");
    expect(s.signers.romeCall).not.toHaveBeenCalled();
    expect(s.deps.report).not.toHaveBeenCalled();
  });
  it("shows the wallet's own reason and the next step when the wallet refuses (the wallet-fixes switch), and the next click asks the wallet again", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    s.signers.solanaReceive.mockRejectedValueOnce(new WalletRefused("Network mismatch")).mockResolvedValueOnce(undefined);
    await s.claimer.run(arrived, "receive");
    expect(s.last()).toMatchObject({ kind: "error", line: "Your wallet refused this transaction. Nothing was sent. Retry or choose another wallet." });
    // nothing is left in flight: the very next click is not ignored and asks the wallet again
    expect(s.claimer.active).toBe(false);
    await s.claimer.run(arrived, "receive");
    expect(s.signers.solanaReceive).toHaveBeenCalledTimes(2);
    expect(s.last()).toEqual({ kind: "done", line: SAY.received, inWallet: true });
  });
  it("a refusal that is the visitor's own no stays a cancel", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep], fallback: fallbackSteps });
    s.signers.solanaReceive.mockRejectedValueOnce(new WalletRefused("User rejected the request."));
    await s.claimer.run(arrived, "receive");
    expect(s.last()).toMatchObject({ kind: "error", line: "You cancelled in your wallet. Nothing was sent." });
  });
});

describe("the pieces of a Receive step", () => {
  it("splits one Receive into the claim alone and the rest, with the fee on the rest", () => {
    const [claim, rest] = splitReceive(receiveStep)!;
    expect(claim).toMatchObject({ id: "claim", kind: "rome-call-from-solana", to: "0xb1", data: "0xcafe", value: "0", label: "Claim USDT" });
    expect(rest!.receive!.parts).toEqual([accountPart, movePart]);
    expect(rest!.fee).toEqual(fee);
    expect(splitReceive({ ...receiveStep, receive: { parts: [accountPart, movePart] } })).toBeNull();
  });
  it("reads the fee off the Receive step: its lamports, or null when the step carries none", () => {
    expect(feeLamportsOf([receiveStep])).toBe("200000");
    expect(feeLamportsOf([fallbackSteps[0]!, { ...receiveStep, fee: undefined } as unknown as StepView])).toBeNull();
    expect(feeLamportsOf(fallbackSteps)).toBeUndefined();
  });
});
