import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StepView } from "../app/api";
import { transfer } from "../status/fixtures";
import { CANCELLED } from "../steps/run";
import { ClaimError } from "./api";
import { SAY } from "./model";
import { createClaimer, type ClaimUi } from "./run";

const claimStep: StepView = { id: "claim", kind: "evm-tx", chain: "Ethereum Sepolia", networkId: 0, to: "0xbridge", data: "0xcafe", value: "0", label: "Claim on Ethereum Sepolia", oneTime: false, skipIf: null };
const accountStep: StepView = { id: "create-token-account", kind: "solana-instructions", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: "Get your wallet ready", oneTime: true, skipIf: null, params: { op: "create-token-account" } };
const moveStep: StepView = { id: "move-to-wallet", kind: "rome-call-from-solana", chain: "Rome Hadrian", networkId: 1, to: "0xhelper", data: "0xbeef", value: "0", label: "Move wSOL to your wallet", oneTime: false, skipIf: null };

const ready = transfer("ready_to_claim", { id: "r1" });
const arrived = transfer("claimed", { id: "m1", toSolanaWallet: true, recipient: "0x1234567890abcdef1234567890abcdef12345678", amount: "1500000000" });

function setup(over: { evm?: string | null; solana?: string | null; receiver?: boolean } = {}) {
  const ui: ClaimUi[] = [];
  const signers = { evmTx: vi.fn().mockResolvedValue("0xhash"), romeCall: vi.fn().mockResolvedValue("0xromehash"), solanaInstructions: vi.fn().mockResolvedValue(undefined) };
  const deps = {
    load: vi.fn(), shownFee: () => null, signers, connect: vi.fn(), refresh: vi.fn(), onUi: vi.fn((_id: string, u: ClaimUi) => { ui.push(u); }),
    wallets: () => ({ evm: "0xabc", solana: "SoLwallet", ...over }),
    isReceiver: vi.fn().mockResolvedValue(over.receiver ?? true),
  };
  return { deps, ui, signers, claimer: createClaimer(deps), last: () => ui[ui.length - 1] };
}

beforeEach(() => vi.resetAllMocks());

describe("Claim on the destination chain", () => {
  it("with no EVM wallet and no steps, shows the API's message and does not open the chooser", async () => {
    const s = setup({ evm: null });
    s.deps.load.mockResolvedValue({ transfer: ready, steps: [], state: "claimed", message: "Already claimed on Ethereum Sepolia." });
    await s.claimer.run(ready, "claim");
    expect(s.deps.connect).not.toHaveBeenCalled();
    expect(s.last()).toEqual({ kind: "done", line: "Already arrived on Ethereum Sepolia." });
    expect(s.deps.refresh).toHaveBeenCalledWith("r1");
  });
  it("with no EVM wallet and an evm-tx step, opens the chooser and signs nothing", async () => {
    const s = setup({ evm: null });
    s.deps.load.mockResolvedValue({ transfer: ready, steps: [claimStep] });
    await s.claimer.run(ready, "claim");
    expect(s.deps.load).toHaveBeenCalledTimes(1);
    expect(s.deps.connect).toHaveBeenCalledWith("evm");
    expect(s.signers.evmTx).not.toHaveBeenCalled();
    expect(s.last()).toMatchObject({ kind: "info", line: "Connect your EVM wallet to claim." });
  });
  it("signs the one evm-tx step, then refreshes the record", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: ready, steps: [claimStep] });
    await s.claimer.run(ready, "claim");
    expect(s.deps.load).toHaveBeenCalledTimes(1);
    expect(s.deps.load).toHaveBeenCalledWith("r1", undefined);
    expect(s.signers.evmTx).toHaveBeenCalledWith(claimStep);
    expect(s.last()).toEqual({ kind: "done", line: SAY.claimedOn("Ethereum Sepolia") });
    expect(s.deps.refresh).toHaveBeenCalledWith("r1");
  });
  it("with a follower, says Claimed on the chain with its transaction at the receipt, keeps that line when the record shows it, and reads the list only then", async () => {
    const s = setup();
    const claimed = transfer("claimed", { id: "r1" });
    let landedNow: (t: typeof claimed) => void = () => {};
    const follow = vi.fn().mockImplementation(() => new Promise<typeof claimed>((r) => { landedNow = r; }));
    const landed = vi.fn();
    const txLink = vi.fn((_t: unknown, h: string) => `https://x/tx/${h}`);
    const claimer = createClaimer({ ...s.deps, follow, landed, txLink });
    s.deps.load.mockResolvedValue({ transfer: ready, steps: [claimStep] });
    const run = claimer.run(ready, "claim");
    // The receipt came back with status 1: the claim is claimed, with its transaction in the explorer, and the record catches up.
    await vi.waitFor(() => expect(s.last()).toEqual({ kind: "done", line: SAY.claimedOn("Ethereum Sepolia"), link: "https://x/tx/0xhash", track: "waiting" }));
    expect(follow).toHaveBeenCalledWith("r1", "claim");
    expect(s.deps.refresh).not.toHaveBeenCalled();
    // The claim is not busy while it is followed: the page is free.
    expect(claimer.active).toBe(false);
    landedNow(claimed);
    await run;
    expect(s.last()).toEqual({ kind: "done", line: SAY.claimedOn("Ethereum Sepolia"), link: "https://x/tx/0xhash", track: "landed" });
    expect(landed).toHaveBeenCalledWith("r1");
  });
  it("with a follower that gives up, keeps the Claimed line and its link, and the way out", async () => {
    const s = setup();
    const claimer = createClaimer({ ...s.deps, follow: vi.fn().mockResolvedValue(null), landed: vi.fn(), txLink: (_t, h) => `https://x/tx/${h}` });
    s.deps.load.mockResolvedValue({ transfer: ready, steps: [claimStep] });
    await claimer.run(ready, "claim");
    expect(s.last()).toEqual({ kind: "done", line: SAY.claimedOn("Ethereum Sepolia"), link: "https://x/tx/0xhash", track: "slow" });
    // Nothing showed it, but balances may have moved: the page reads again once.
    expect(s.deps.refresh).toHaveBeenCalledWith("r1");
  });
  it("a chain with no explorer gives the Claimed line with no link", async () => {
    const s = setup();
    const claimer = createClaimer({ ...s.deps, follow: vi.fn().mockResolvedValue(null), landed: vi.fn(), txLink: () => null });
    s.deps.load.mockResolvedValue({ transfer: ready, steps: [claimStep] });
    await claimer.run(ready, "claim");
    expect(s.last()).toEqual({ kind: "done", line: SAY.claimedOn("Ethereum Sepolia"), track: "slow" });
  });
  it("a move that came back confirmed says Moved to your wallet at once, with no link and nothing followed, even when the record never shows it", async () => {
    const s = setup();
    const follow = vi.fn().mockResolvedValue(null);
    const claimer = createClaimer({ ...s.deps, follow, landed: vi.fn(), txLink: (_t, h) => `https://x/tx/${h}` });
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [moveStep] });
    await claimer.run(arrived, "move");
    expect(s.last()).toEqual({ kind: "done", line: SAY.moved, inWallet: true });
    expect(SAY.moved).toBe("Arrived.");
    expect(s.ui.some((u) => u.kind === "done" && u.track !== undefined)).toBe(false);
  });
  it("a claim that fails in the wallet is not followed", async () => {
    const s = setup();
    s.signers.evmTx.mockRejectedValue(Object.assign(new Error("no"), { code: 4001 }));
    const follow = vi.fn();
    const claimer = createClaimer({ ...s.deps, follow, landed: vi.fn() });
    s.deps.load.mockResolvedValue({ transfer: ready, steps: [claimStep] });
    await claimer.run(ready, "claim");
    expect(s.last()!.kind).toBe("error");
    expect(follow).not.toHaveBeenCalled();
  });
  it("with no steps shows the API's message and refreshes the record, signing nothing", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: ready, steps: [], state: "claimed", message: "Already claimed on Ethereum Sepolia." });
    await s.claimer.run(ready, "claim");
    expect(s.signers.evmTx).not.toHaveBeenCalled();
    expect(s.last()).toEqual({ kind: "done", line: "Already arrived on Ethereum Sepolia." });
    expect(s.deps.refresh).toHaveBeenCalledWith("r1");
  });
  it("a Receive the API says has landed (nothing to sign) is done: its line shows, the button gives way, nothing is signed, the record is refreshed", async () => {
    const s = setup();
    const landed = transfer("ready_to_claim", { id: "r2", toSolanaWallet: true, recipient: "0x1234567890abcdef1234567890abcdef12345678", amount: "1000000000000000000" });
    s.deps.load.mockResolvedValue({ transfer: landed, steps: [], state: "complete", message: "This transfer is already in your wallet." });
    await s.claimer.run(landed, "receive");
    expect(s.last()).toEqual({ kind: "done", line: "Arrived.", inWallet: true });
    expect(s.signers.solanaInstructions).not.toHaveBeenCalled();
    expect(s.deps.refresh).toHaveBeenCalledWith("r2");
  });
  it("says in one plain line that the proof is not ready, and signs nothing", async () => {
    const s = setup();
    s.deps.load.mockRejectedValue(new ClaimError(409, "proof_not_ready", "Not ready to claim yet. Try again."));
    await s.claimer.run(ready, "claim");
    expect(s.last()).toMatchObject({ kind: "info", line: "Waiting for the bridge proof. Your tokens are safe in the bridge.", view: { row: "B4", retry: "auto" } });
    expect(s.signers.evmTx).not.toHaveBeenCalled();
    expect(s.deps.refresh).not.toHaveBeenCalled();
  });
  it("shows any other error in the error style: the API's words for a client error, a plain line for the rest", async () => {
    const s = setup();
    s.deps.load.mockRejectedValueOnce(new ClaimError(429, "rate_limited", "Too many requests. Try again in a minute."));
    await s.claimer.run(ready, "claim");
    expect(s.last()).toMatchObject({ kind: "error", line: "Solgate is busy. Try again in a minute.", view: { retry: "auto" } });
    s.deps.load.mockRejectedValueOnce(new Error("fetch failed"));
    await s.claimer.run(ready, "claim");
    expect(s.last()).toMatchObject({ kind: "error", line: "Solgate cannot prepare your steps right now. Nothing was sent. Try again in a minute." });
  });
  it("says a cancelled signature plainly, and a failed one in the error style; neither refreshes", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: ready, steps: [claimStep] });
    s.signers.evmTx.mockRejectedValueOnce(Object.assign(new Error("User rejected"), { code: 4001 }));
    await s.claimer.run(ready, "claim");
    expect(s.last()).toMatchObject({ kind: "error", line: CANCELLED });
    s.signers.evmTx.mockRejectedValueOnce(new Error("insufficient funds"));
    await s.claimer.run(ready, "claim");
    expect(s.last()).toMatchObject({ kind: "error", line: expect.stringContaining("gas coin") });
    expect(s.deps.refresh).not.toHaveBeenCalled();
  });
  it("signs only the step it was made for: a claim never runs a Solana step", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: ready, steps: [moveStep] });
    await s.claimer.run(ready, "claim");
    expect(s.signers.romeCall).not.toHaveBeenCalled();
    expect(s.last()).toMatchObject({ kind: "error", line: "Solgate could not prepare this step. Nothing was sent. Reload." });
  });
  it("ignores a second click while the first is under way: one request, one signature", async () => {
    const s = setup();
    let release: (h: string) => void = () => {};
    s.deps.load.mockResolvedValue({ transfer: ready, steps: [claimStep] });
    s.signers.evmTx.mockReturnValue(new Promise<string>((r) => { release = r; }));
    const first = s.claimer.run(ready, "claim");
    const second = s.claimer.run(ready, "claim");
    await second;
    expect(s.claimer.active).toBe(true);
    release("0xhash");
    await first;
    expect(s.deps.load).toHaveBeenCalledTimes(1);
    expect(s.signers.evmTx).toHaveBeenCalledTimes(1);
    expect(s.claimer.active).toBe(false);
  });
});

describe("Move to my wallet", () => {
  it("asks for the Solana wallet first, and asks the API for nothing", async () => {
    const s = setup({ solana: null });
    await s.claimer.run(arrived, "move");
    expect(s.deps.connect).toHaveBeenCalledWith("solana");
    expect(s.deps.load).not.toHaveBeenCalled();
    expect(s.last()).toMatchObject({ kind: "info", line: "Connect your Solana wallet to move it." });
  });
  it("runs only with the receiver's wallet: another wallet gets a plain line, and no request", async () => {
    const s = setup({ receiver: false });
    await s.claimer.run(arrived, "move");
    expect(s.deps.isReceiver).toHaveBeenCalledWith("SoLwallet", arrived.recipient);
    expect(s.deps.load).not.toHaveBeenCalled();
    expect(s.last()).toMatchObject({ kind: "info", view: { row: "B11a" } });
  });
  it("names the wallet in the request and runs the steps the API returns, in its order, once each", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [accountStep, moveStep] });
    await s.claimer.run(arrived, "move");
    expect(s.deps.load).toHaveBeenCalledWith("m1", "SoLwallet");
    expect(s.signers.solanaInstructions).toHaveBeenCalledWith(accountStep, { amount: "1500000000" });
    expect(s.signers.romeCall).toHaveBeenCalledWith(moveStep);
    expect(s.signers.solanaInstructions.mock.invocationCallOrder[0]!).toBeLessThan(s.signers.romeCall.mock.invocationCallOrder[0]!);
    expect(s.signers.evmTx).not.toHaveBeenCalled();
    expect(s.last()).toEqual({ kind: "done", line: SAY.moved, inWallet: true });
    expect(s.deps.refresh).toHaveBeenCalledWith("m1");
  });
  it("with a follower, a move says Moved to your wallet at the receipt, and the record is read in the background until it shows it", async () => {
    const s = setup();
    const follow = vi.fn().mockResolvedValue(transfer("received", { id: "m1", toSolanaWallet: true }));
    const landed = vi.fn();
    const claimer = createClaimer({ ...s.deps, follow, landed });
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [accountStep, moveStep] });
    await claimer.run(arrived, "move");
    expect(follow).toHaveBeenCalledWith("m1", "move");
    expect(s.ui.map((u) => u.kind === "done" ? u.line : u.kind)).toEqual(["busy", "busy", "busy", SAY.moved]);
    expect(s.last()).toEqual({ kind: "done", line: SAY.moved, inWallet: true });
    expect(landed).toHaveBeenCalledWith("m1");
  });
  it("a Receive is a fact once signed: its line carries no follow, and the record is read until it shows the tokens in the wallet, then the page reads again", async () => {
    const s = setup();
    const follow = vi.fn().mockResolvedValue({ ...arrived, status: "received" });
    const landed = vi.fn();
    const claimer = createClaimer({ ...s.deps, follow, landed });
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [moveStep] });
    await claimer.run(arrived, "receive");
    expect(follow).toHaveBeenCalledWith(arrived.id, "receive");
    expect(landed).toHaveBeenCalledWith(arrived.id);
    expect(s.last()).toEqual({ kind: "done", line: SAY.received, inWallet: true });
  });
  it("stops at the first step that fails, and does not run the next", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [accountStep, moveStep] });
    s.signers.solanaInstructions.mockRejectedValue(new Error("wallet standard: cannot sign"));
    await s.claimer.run(arrived, "move");
    expect(s.signers.romeCall).not.toHaveBeenCalled();
    expect(s.last()?.kind).toBe("error");
  });
  it("treats the API's bad_wallet like another wallet, and shows its message when there are no steps", async () => {
    const s = setup();
    s.deps.load.mockRejectedValueOnce(new ClaimError(400, "bad_wallet", "Give solanaWallet."));
    await s.claimer.run(arrived, "move");
    expect(s.last()).toMatchObject({ kind: "info", view: { row: "B11a" } });
    s.deps.load.mockResolvedValueOnce({ transfer: arrived, steps: [] });
    await s.claimer.run(arrived, "move");
    expect(s.last()).toMatchObject({ kind: "info", line: "Nothing for you to do yet." });
  });
});

describe("with the page's own signers", () => {
  it("switches the wallet to the destination chain, then signs the claim step there", async () => {
    vi.resetModules();
    const evm = { readEvmChainId: vi.fn().mockResolvedValueOnce(5).mockResolvedValueOnce(11155111), switchEvmNetwork: vi.fn().mockResolvedValue(undefined), sendEvmTransaction: vi.fn().mockResolvedValue("0xhash") };
    vi.doMock("../wallet/evm", () => evm);
    const { browserSigners } = await import("../steps/signers");
    const signers = browserSigners({ chainIdFor: () => 11155111, addNetwork: () => null, mint: () => null });
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: ready, steps: [claimStep] });
    await createClaimer({ ...s.deps, signers }).run(ready, "claim");
    expect(evm.switchEvmNetwork).toHaveBeenCalledWith(11155111, null);
    expect(evm.sendEvmTransaction).toHaveBeenCalledWith({ to: "0xbridge", data: "0xcafe", value: 0n }, { chainId: 11155111, mayHaveLanded: false });
    expect(evm.switchEvmNetwork.mock.invocationCallOrder[0]!).toBeLessThan(evm.sendEvmTransaction.mock.invocationCallOrder[0]!);
    expect(s.last()).toEqual({ kind: "done", line: SAY.claimedOn("Ethereum Sepolia") });
    vi.doUnmock("../wallet/evm");
  });
});

describe("a deposit below one Solana unit", () => {
  const tiny = transfer("ready_to_claim", { id: "tiny", direction: "in", toSolanaWallet: true, recipient: "0xaa", amount: "999999999", token: { symbol: "USDT", decimals: 18 }, arrives: { amount: "0", remainder: "999999999" } });
  it("is refused by Receive and by Move before the steps are asked for or anything is signed: one plain line", async () => {
    for (const kind of ["receive", "move"] as const) {
      const s = setup();
      await s.claimer.run(tiny, kind);
      expect(s.deps.load).not.toHaveBeenCalled();
      expect(s.deps.isReceiver).not.toHaveBeenCalled();
      expect(s.signers.romeCall).not.toHaveBeenCalled();
      expect(s.signers.solanaInstructions).not.toHaveBeenCalled();
      expect(s.last()).toEqual({ kind: "error", line: "Too small to arrive on Solana." });
    }
  });
  it("is refused by the Claim of an EVM address on a Rome chain too, before the steps are asked for or anything is signed, naming that chain", async () => {
    const s = setup();
    await s.claimer.run({ ...tiny, toSolanaWallet: false, recipient: "0xabc", destination: { networkId: 7, name: "Rome Alpha" } }, "claim");
    expect(s.deps.load).not.toHaveBeenCalled();
    expect(s.signers.evmTx).not.toHaveBeenCalled();
    expect(s.last()).toEqual({ kind: "error", line: "Too small to arrive on Rome Alpha." });
  });
  it("does not stop a deposit with dust that has a whole unit to arrive, nor a claim that carries no figures of what arrives", async () => {
    const dust = transfer("ready_to_claim", { id: "dust", direction: "in", toSolanaWallet: true, recipient: "0xaa", amount: "1500000000500000000", arrives: { amount: "1500000000000000000", remainder: "500000000" } });
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: dust, steps: [] });
    await s.claimer.run(dust, "receive");
    expect(s.deps.load).toHaveBeenCalledTimes(1);
    const evm = setup();
    evm.deps.load.mockResolvedValue({ transfer: ready, steps: [claimStep] });
    await evm.claimer.run({ ...dust, toSolanaWallet: false, recipient: "0xabc" }, "claim");
    expect(evm.deps.load).toHaveBeenCalledTimes(1);
    const bare = setup();
    bare.deps.load.mockResolvedValue({ transfer: ready, steps: [claimStep] });
    await bare.claimer.run({ ...ready }, "claim");
    expect(bare.deps.load).toHaveBeenCalledTimes(1);
  });
});
