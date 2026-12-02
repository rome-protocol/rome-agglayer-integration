import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StepView } from "../app/api";
import { solanaTxUrl } from "../newscreens/model";
import { transfer } from "../status/fixtures";
import { ClaimError } from "./api";
import { arrivedHere, inWallet, SAY } from "./model";
import { createClaimer, type ClaimUi } from "./run";

// a Receive that came back confirmed is finished and says so with its Solana transaction; the API's state is passed on in the page's words; a Receive that finds the proof not ready never retries by itself.

const SIG = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const receiveStep: StepView = { id: "receive", kind: "solana-receive", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: "Claim USDT on Solana", oneTime: false, skipIf: null, receive: { parts: [] } };
const arrived = transfer("ready_to_claim", { id: "r1", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, recipient: "0xaa", amount: "25000000" });

function setup(over: { solanaTxLink?: (s: string) => string | null; signature?: string | undefined } = {}) {
  const ui: ClaimUi[] = [];
  const signers = { evmTx: vi.fn(), romeCall: vi.fn().mockResolvedValue("0xh"), solanaInstructions: vi.fn(), solanaReceive: vi.fn().mockResolvedValue("signature" in over ? over.signature : SIG) };
  const deps = {
    load: vi.fn(), shownFee: () => null, signers, connect: vi.fn(), refresh: vi.fn(), report: vi.fn(), callPath: vi.fn().mockResolvedValue("one-signature"), onUi: vi.fn((_id: string, u: ClaimUi) => { ui.push(u); }),
    wallets: () => ({ evm: null, solana: "SoLwallet" }), isReceiver: vi.fn().mockResolvedValue(true), ...(over.solanaTxLink ? { solanaTxLink: over.solanaTxLink } : {}),
  };
  return { deps, ui, signers, claimer: createClaimer(deps), last: () => ui[ui.length - 1] };
}
beforeEach(() => vi.resetAllMocks());

describe("a confirmed Receive", () => {
  it("is done at once with its Solana signature and the explorer link, before the record shows anything", async () => {
    const s = setup({ solanaTxLink: (sig) => `https://explorer.solana.com/tx/${sig}` });
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep] });
    await s.claimer.run(arrived, "receive");
    expect(s.last()).toEqual({ kind: "done", line: "Arrived.", inWallet: true, signature: SIG, link: `https://explorer.solana.com/tx/${SIG}` });
    expect(s.ui.some((u) => u.kind === "done" && u.track !== undefined)).toBe(false);
  });
  it("keeps the signature and drops the link when the page does not know the explorer", async () => {
    const s = setup({ solanaTxLink: () => null });
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [receiveStep] });
    await s.claimer.run(arrived, "receive");
    expect(s.last()).toEqual({ kind: "done", line: "Arrived.", inWallet: true, signature: SIG });
  });
  it("says Arrived with no signature when the Receive went as separate calls (there is no one Solana transaction to show)", async () => {
    const s = setup({ solanaTxLink: (sig) => `https://x/${sig}` });
    const call = (id: string): StepView => ({ id, kind: "rome-call-from-solana", chain: "Rome Hadrian", networkId: 1, to: "0xb1", data: "0xcafe", value: "0", label: id, oneTime: false, skipIf: null });
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [call("claim"), call("move-to-wallet")] });
    await s.claimer.run(arrived, "receive");
    expect(s.last()).toEqual({ kind: "done", line: "Arrived.", inWallet: true });
  });
  it("is never Move sent: a Move that came back confirmed says Moved to your wallet", () => {
    expect(SAY.moved).toBe("Arrived.");
    expect(Object.values(SAY).filter((v) => typeof v === "string")).not.toContain("Move sent.");
  });
});

describe("what the API says when there is nothing to sign", () => {
  it("complete reads Arrived and the transfer as arrived; claimed reads Ready to move for a Solana wallet's transfer; neither is Nothing to do", async () => {
    const done = setup();
    done.deps.load.mockResolvedValue({ transfer: arrived, steps: [], state: "complete", message: "This transfer is already in your wallet." });
    await done.claimer.run(arrived, "move");
    expect(done.last()).toEqual({ kind: "done", line: "Arrived.", inWallet: true });
    const claimed = setup();
    claimed.deps.load.mockResolvedValue({ transfer: arrived, steps: [], state: "claimed", message: "This transfer was already claimed on Rome Hadrian." });
    await claimed.claimer.run(arrived, "claim");
    expect(claimed.last()).toEqual({ kind: "done", line: "Ready to move." });
    for (const u of [...done.ui, ...claimed.ui]) expect(JSON.stringify(u)).not.toMatch(/Nothing to do|will finish/);
  });
  it("an error answer that says the transfer is complete reads Arrived; one that says claimed reads Ready to move", async () => {
    const complete = setup();
    complete.deps.load.mockRejectedValue(new ClaimError(409, "not_claimable", "This transfer is already complete.", { reason: "complete" }));
    await complete.claimer.run(arrived, "receive");
    expect(complete.last()).toEqual({ kind: "done", line: "Arrived.", inWallet: true });
    const claimed = setup();
    claimed.deps.load.mockRejectedValue(new ClaimError(409, "not_claimable", "This message is already claimed.", { reason: "already_claimed" }));
    await claimed.claimer.run(arrived, "receive");
    expect(claimed.last()).toEqual({ kind: "done", line: "Ready to move." });
  });
  it("a state-less empty answer is no longer 'Solgate will finish this transfer'", async () => {
    const s = setup();
    s.deps.load.mockResolvedValue({ transfer: arrived, steps: [] });
    await s.claimer.run(arrived, "receive");
    expect(s.last()).toMatchObject({ kind: "info", line: "Nothing for you to do yet." });
    expect(JSON.stringify(s.last())).not.toContain("Solgate will finish");
  });
});

describe("a Receive that finds the proof not ready", () => {
  const notReady = new ClaimError(409, "proof_not_ready", "The proof for this transfer is not ready yet. Try again shortly.");
  it("shows the line with no automatic retry, so no wallet prompt opens by itself", async () => {
    const s = setup();
    s.deps.load.mockRejectedValue(notReady);
    await s.claimer.run(arrived, "receive");
    expect(s.last()).toMatchObject({ kind: "info", view: { row: "B4", retry: null, seconds: null } });
  });
  it("the same for a Move; a claim on a chain keeps its own wait", async () => {
    const move = setup();
    move.deps.load.mockRejectedValue(notReady);
    await move.claimer.run(transfer("claimed", { id: "m1", toSolanaWallet: true, recipient: "0xaa" }), "move");
    expect(move.last()).toMatchObject({ kind: "info", view: { retry: null } });
    const claim = setup();
    claim.deps.load.mockRejectedValue(notReady);
    await claim.claimer.run(transfer("ready_to_claim", { id: "c1" }), "claim");
    expect(claim.last()).toMatchObject({ kind: "info", view: { row: "B4", retry: "auto" } });
  });
});

describe("the transfer as shown once the page's own Receive is confirmed", () => {
  const ui: ClaimUi = { kind: "done", line: "Arrived.", inWallet: true, signature: SIG, link: "https://explorer.solana.com/tx/x" };
  it("is received, whatever status the record has, with the signed transaction as its last stage", () => {
    for (const status of ["settled", "ready_to_claim", "claimed", "in_rome_account"] as const) {
      const shown = arrivedHere(transfer(status, { toSolanaWallet: true, needsAttention: true }), ui, Date.parse("2026-11-19T10:00:00Z"));
      expect(shown.status).toBe("received");
      expect(shown.needsAttention).toBe(false);
      expect(shown.stages?.at(-1)).toEqual({ status: "received", txHash: SIG, at: "2026-11-19T10:00:00.000Z", explorerUrl: "https://explorer.solana.com/tx/x" });
    }
  });
  it("keeps the worker's own time for the received stage once the record has it, and takes the link only from https", () => {
    const rec = transfer("received", { toSolanaWallet: true });
    const shown = arrivedHere(rec, { ...ui, link: "http://insecure" });
    expect(shown.stages?.filter((s) => s.status === "received")).toHaveLength(1);
    expect(shown.stages?.at(-1)?.at).toBe(rec.stages?.find((s) => s.status === "received")?.at);
    expect(shown.stages?.at(-1)?.explorerUrl).toBe(rec.stages?.find((s) => s.status === "received")?.explorerUrl);
  });
  it("leaves the record alone for any other state of the click", () => {
    const rec = transfer("ready_to_claim", { toSolanaWallet: true });
    expect(arrivedHere(rec, { kind: "idle" })).toBe(rec);
    expect(arrivedHere(rec, { kind: "done" })).toBe(rec);
    expect(inWallet({ kind: "busy" })).toBe(false);
  });
});

describe("the Solana transaction's explorer link", () => {
  it("is the explorer's tx page, with the cluster named off mainnet", () => {
    expect(solanaTxUrl(SIG, { cluster: "mainnet-beta", explorerUrl: "https://explorer.solana.com" })).toBe(`https://explorer.solana.com/tx/${SIG}`);
    expect(solanaTxUrl(SIG, { cluster: "devnet", explorerUrl: "https://explorer.solana.com" })).toBe(`https://explorer.solana.com/tx/${SIG}?cluster=devnet`);
  });
});

describe("a claim on the chain that the record has not caught up to", () => {
  it("recording is a line, never a step and never a Move: the page signs nothing, says where things stand, and asks for the record again", async () => {
    for (const kind of ["receive", "move"] as const) {
      const s = setup();
      s.deps.load.mockResolvedValue({ transfer: arrived, steps: [], state: "recording", message: SAY.recording });
      await s.claimer.run(arrived, kind);
      expect(s.last()).toEqual({ kind: "done", line: "Arrived.", inWallet: true, recorded: true });
      expect(s.signers.solanaReceive).not.toHaveBeenCalled();
      expect(s.signers.romeCall).not.toHaveBeenCalled();
      expect(s.signers.solanaInstructions).not.toHaveBeenCalled();
      expect(s.deps.refresh).toHaveBeenCalledWith("r1");
    }
  });
  it("the line is done wording: no pending, no Solgate acting, no later", () => {
    expect(SAY.recording).toBe("Arrived.");
    expect(SAY.recording).not.toMatch(/pending|Solgate|minute|arriving|later/i);
  });
});
