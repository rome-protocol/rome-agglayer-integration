import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StepView } from "../app/api";
import { transfer } from "../status/fixtures";
import { planFold } from "../steps/fold";
import type { StepFold } from "../steps/run";
import { createClaimer, type ClaimUi } from "./run";

const accountStep: StepView = { id: "create-token-account", kind: "solana-instructions", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: "Get your wallet ready", oneTime: true, skipIf: null, params: { op: "create-token-account" } };
const moveStep: StepView = { id: "move-to-wallet", kind: "rome-call-from-solana", chain: "Rome Hadrian", networkId: 1, to: "0xhelper", data: "0xbeef", value: "0", label: "Move wSOL to your wallet", oneTime: false, skipIf: null };
const arrived = transfer("claimed", { id: "m1", toSolanaWallet: true, recipient: "0x1234567890abcdef1234567890abcdef12345678", amount: "1500000000" });

function setup(fold: StepFold | undefined) {
  const ui: ClaimUi[] = [];
  const signers = { evmTx: vi.fn().mockResolvedValue("0xhash"), romeCall: vi.fn().mockResolvedValue("0xromehash"), solanaInstructions: vi.fn().mockResolvedValue(undefined), ...(fold ? { fold } : {}) };
  const deps = {
    load: vi.fn().mockResolvedValue({ transfer: arrived, steps: [accountStep, moveStep] }), shownFee: () => null, signers, connect: vi.fn(), refresh: vi.fn(), onUi: vi.fn((_id: string, u: ClaimUi) => { ui.push(u); }),
    wallets: () => ({ evm: "0xabc", solana: "SoLwallet" }), isReceiver: vi.fn().mockResolvedValue(true),
  };
  return { deps, ui, signers, claimer: createClaimer(deps) };
}
const busy = (ui: ClaimUi[]) => ui.filter((u) => u.kind === "busy").map((u) => (u as { line: string }).line);

beforeEach(() => vi.resetAllMocks());

describe("Move to my wallet with the Solana fold", () => {
  it("the first Move of a mint is one prompt: the token account and the transfer in one transaction", async () => {
    const run = vi.fn().mockResolvedValue({ folded: true, hash: "0xh" });
    const s = setup({ plan: async (steps) => planFold(steps), run });
    await s.claimer.run(arrived, "move");
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toEqual([accountStep, moveStep]);
    expect(run.mock.calls[0]![1]).toEqual({ amount: "1500000000" });
    expect(s.signers.solanaInstructions).not.toHaveBeenCalled();
    expect(s.signers.romeCall).not.toHaveBeenCalled();
    expect(busy(s.ui)).toEqual(["Preparing steps…", "Approve in your wallet · 1 of 1 · Move wSOL to your wallet"]);
    expect(s.ui.at(-1)).toMatchObject({ kind: "done" });
    expect(s.deps.refresh).toHaveBeenCalledWith("m1");
  });
  it("a fold refused before the wallet is asked is the two steps as before: token account, then the transfer, counted 1 of 2 and 2 of 2", async () => {
    const run = vi.fn().mockResolvedValue({ folded: false });
    const s = setup({ plan: async (steps) => planFold(steps), run });
    await s.claimer.run(arrived, "move");
    expect(s.signers.solanaInstructions).toHaveBeenCalledWith(accountStep, { amount: "1500000000" });
    expect(s.signers.romeCall).toHaveBeenCalledTimes(1);
    expect(s.signers.solanaInstructions.mock.invocationCallOrder[0]!).toBeLessThan(s.signers.romeCall.mock.invocationCallOrder[0]!);
    expect(busy(s.ui)).toEqual(["Preparing steps…", "Approve in your wallet · 1 of 1 · Move wSOL to your wallet", "Approve in your wallet · 1 of 2 · Get your wallet ready", "Approve in your wallet · 2 of 2 · Move wSOL to your wallet"]);
    expect(s.ui.at(-1)).toMatchObject({ kind: "done" });
  });
  it("with the fold off, or no fold at all, the steps are signed one by one with the old lines", async () => {
    const off = setup({ plan: async (steps) => steps.map((x) => [x]), run: vi.fn() });
    await off.claimer.run(arrived, "move");
    const plain = setup(undefined);
    await plain.claimer.run(arrived, "move");
    expect(busy(off.ui)).toEqual(busy(plain.ui));
    expect(busy(plain.ui)).toEqual(["Preparing steps…", "Approve in your wallet · 1 of 2 · Get your wallet ready", "Approve in your wallet · 2 of 2 · Move wSOL to your wallet"]);
    expect(off.signers.fold!.run).not.toHaveBeenCalled();
  });
  it("a failure of the group shows its error and signs nothing else", async () => {
    const run = vi.fn().mockRejectedValue(new Error("wallet standard: cannot sign"));
    const s = setup({ plan: async (steps) => planFold(steps), run });
    await s.claimer.run(arrived, "move");
    expect(s.signers.romeCall).not.toHaveBeenCalled();
    expect(s.ui.at(-1)!.kind).toBe("error");
  });
  it("a claim on the destination chain is not planned for the fold", async () => {
    const plan = vi.fn(async (steps: StepView[]) => planFold(steps));
    const claimStep: StepView = { id: "claim", kind: "evm-tx", chain: "Ethereum Sepolia", networkId: 0, to: "0xbridge", data: "0xcafe", value: "0", label: "Claim", oneTime: false, skipIf: null };
    const s = setup({ plan, run: vi.fn() });
    s.deps.load.mockResolvedValue({ transfer: transfer("ready_to_claim", { id: "r1" }), steps: [claimStep] });
    await s.claimer.run(transfer("ready_to_claim", { id: "r1" }), "claim");
    expect(plan).not.toHaveBeenCalled();
    expect(s.signers.evmTx).toHaveBeenCalledTimes(1);
  });
});
