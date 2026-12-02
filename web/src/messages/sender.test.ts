import { describe, expect, it, vi } from "vitest";
import type { StepView } from "../app/api";
import { ClaimError } from "../claim/api";
import type { ClaimUi } from "../claim/run";
import { ApiFailure } from "../errors/classes";
import type { StepSigners } from "../steps/run";
import { PossiblySent, RowError } from "../wallet/errors";
import { message } from "./fixtures";
import { createMessageSender, createSolanaClaimer, type SendInput, type SendState } from "./sender";
import type { SendAnswer } from "./send";

const EVM = "0x5667b3700b4a021cc475157cbf3de2d756fae597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const RECEIVER = "0x67326ebaf507ac3990e0206f094fee20f2eebc1c";
const ROME = { networkId: 74, name: "Rome Hadrian" };
const SEPOLIA = { networkId: 0, name: "Ethereum Sepolia" };

const step = (over: Partial<StepView> = {}): StepView => ({ id: "send", kind: "evm-tx", chain: "Ethereum Sepolia", networkId: 0, to: "0xb1", data: "0x01", value: "0", label: "Send a message to Rome Hadrian", oneTime: false, skipIf: null, ...over });
const input = (over: Partial<SendInput> = {}): SendInput => ({ wallet: EVM, solana: false, from: SEPOLIA, to: ROME, contract: RECEIVER, data: "0x1234", ...over });

function setup(o: { answer?: SendAnswer | Error; evmTx?: StepSigners["evmTx"]; romeCall?: StepSigners["romeCall"]; record?: (i: { networkId: number; txHash: string; solanaWallet?: string | null }) => Promise<ReturnType<typeof message>[] | null> } = {}) {
  const states: SendState[] = [];
  const bodies: unknown[] = [];
  const recorded: unknown[] = [];
  const noted: string[][] = [];
  const signers: StepSigners = {
    evmTx: o.evmTx ?? (async () => "0xhash"),
    romeCall: o.romeCall ?? (async () => "0xrome"),
    solanaInstructions: vi.fn(),
  };
  const sender = createMessageSender({
    load: async (b) => { bodies.push(b); if (o.answer instanceof Error) throw o.answer; return o.answer ?? { steps: [step()], origin: EVM }; },
    signers,
    record: async (i) => { recorded.push(i); return o.record ? o.record(i) : [message()]; },
    txLink: (n, h) => `https://scan.example/${n}/tx/${h}`,
    note: (w) => noted.push([...w]),
    onState: (s) => states.push(s),
  });
  return { sender, states, bodies, recorded, noted, last: () => states[states.length - 1]! };
}

describe("a send from an EVM wallet", () => {
  it("asks the API for the steps, signs the one send step with the wallet, records it under the source network and says it is sent", async () => {
    const evmTx = vi.fn<StepSigners["evmTx"]>(async () => "0xhash");
    const t = setup({ evmTx });
    await t.sender.start(input());
    expect(t.bodies).toEqual([{ from: 0, to: 74, receiver: RECEIVER, data: "0x1234", wallet: EVM }]);
    expect(evmTx).toHaveBeenCalledTimes(1);
    expect(evmTx.mock.calls[0]![2]).toBe(EVM);
    expect(t.recorded).toEqual([{ networkId: 0, txHash: "0xhash" }]);
    expect(t.states.map((s) => s.kind)).toEqual(["preparing", "signing", "recording", "sent"]);
    expect(t.last()).toMatchObject({ kind: "sent", recorded: true, link: "https://scan.example/0/tx/0xhash" });
  });
  it("a send out of Rome by an EVM wallet is recorded under the Rome network", async () => {
    const t = setup({ answer: { steps: [step({ chain: "Rome Hadrian", networkId: 74 })], origin: EVM } });
    await t.sender.start(input({ from: ROME, to: SEPOLIA }));
    expect(t.recorded).toEqual([{ networkId: 74, txHash: "0xhash" }]);
  });
  it("the API's fact that the receiver has no code is handed to the page, and the send goes on", async () => {
    const t = setup({ answer: { steps: [step()], origin: EVM, warnings: ["receiver_has_no_code"] } });
    await t.sender.start(input());
    expect(t.noted).toEqual([["receiver_has_no_code"]]);
    expect(t.last().kind).toBe("sent");
  });
  it("the API has no row yet: sent, not recorded, never an error after the send landed", async () => {
    const t = setup({ record: async () => null });
    await t.sender.start(input());
    expect(t.last()).toMatchObject({ kind: "sent", recorded: false });
  });
  it("a second click while one is under way does nothing", async () => {
    let release: (h: string) => void = () => {};
    const evmTx = vi.fn(() => new Promise<string>((r) => { release = r; }));
    const t = setup({ evmTx });
    const first = t.sender.start(input());
    await t.sender.start(input());
    expect(t.bodies).toHaveLength(1);
    release("0xhash");
    await first;
  });
});

describe("a send from a Solana wallet", () => {
  it("is the same call through the Solana path, recorded with the wallet that sent it", async () => {
    const romeCall = vi.fn(async () => "0xrome");
    const t = setup({ romeCall, answer: { steps: [step({ kind: "rome-call-from-solana", chain: "Rome Hadrian", networkId: 74 })], origin: EVM } });
    await t.sender.start(input({ wallet: SOL, solana: true, from: ROME, to: SEPOLIA }));
    expect(t.bodies).toEqual([{ from: 74, to: 0, receiver: RECEIVER, data: "0x1234", wallet: SOL }]);
    expect(romeCall).toHaveBeenCalledTimes(1);
    expect(t.recorded).toEqual([{ networkId: 74, txHash: "0xrome", solanaWallet: SOL }]);
  });
});

describe("what goes wrong", () => {
  it("the wallet's refusal is a cancel: nothing was sent, and the form is offered again", async () => {
    const t = setup({ evmTx: async () => { throw new RowError("A1"); } });
    await t.sender.start(input());
    expect(t.last()).toMatchObject({ kind: "failed", cancelled: true, sent: false });
    expect(t.recorded).toEqual([]);
  });
  it("a step the API gives that is not one call from the wallet is refused before the wallet is asked", async () => {
    const evmTx = vi.fn(async () => "0xhash");
    const t = setup({ evmTx, answer: { steps: [step({ kind: "solana-instructions" })], origin: EVM } });
    await t.sender.start(input());
    expect(evmTx).not.toHaveBeenCalled();
    expect(t.last()).toMatchObject({ kind: "failed", sent: false });
  });
  it("an EVM wallet is never given a call to sign through the Solana path: the step is refused (E6b) and nothing is signed", async () => {
    const evmTx = vi.fn(async () => "0xhash");
    const romeCall = vi.fn(async () => "0xrome");
    const t = setup({ evmTx, romeCall, answer: { steps: [step({ kind: "rome-call-from-solana", chain: "Rome Hadrian", networkId: 74 })], origin: EVM } });
    await t.sender.start(input({ from: ROME, to: SEPOLIA }));
    expect(evmTx).not.toHaveBeenCalled();
    expect(romeCall).not.toHaveBeenCalled();
    expect(t.recorded).toEqual([]);
    expect(t.last()).toMatchObject({ kind: "failed", sent: false, view: { row: "E6b" } });
  });
  it("a Solana wallet is never given an EVM transaction to sign: the step is refused (E6b) and nothing is signed", async () => {
    const evmTx = vi.fn(async () => "0xhash");
    const romeCall = vi.fn(async () => "0xrome");
    const t = setup({ evmTx, romeCall, answer: { steps: [step({ kind: "evm-tx", chain: "Rome Hadrian", networkId: 74 })], origin: EVM } });
    await t.sender.start(input({ wallet: SOL, solana: true, from: ROME, to: SEPOLIA }));
    expect(evmTx).not.toHaveBeenCalled();
    expect(romeCall).not.toHaveBeenCalled();
    expect(t.recorded).toEqual([]);
    expect(t.last()).toMatchObject({ kind: "failed", sent: false, view: { row: "E6b" } });
  });
  it("a step that carries a bridge fee is refused: a message send has none", async () => {
    const evmTx = vi.fn(async () => "0xhash");
    const t = setup({ evmTx, answer: { steps: [step({ fee: { lamports: "1000", recipient: "Fee1111" } })], origin: EVM } });
    await t.sender.start(input());
    expect(evmTx).not.toHaveBeenCalled();
    expect(t.last().kind).toBe("failed");
  });
  it("a send the API refuses: the zero address reads as the page's own line, nothing is signed", async () => {
    const evmTx = vi.fn(async () => "0xhash");
    const t = setup({ evmTx, answer: new ApiFailure(400, "bad_receiver", "receiver must not be the zero address") });
    await t.sender.start(input());
    expect(evmTx).not.toHaveBeenCalled();
    expect(t.last()).toMatchObject({ kind: "failed", message: "Pick a contract. The zero address won't work." });
  });
  it("a send the node would refuse (send_would_fail) says the message would fail and that nothing was sent, without 'tokens'", async () => {
    const t = setup({ answer: new ApiFailure(409, "send_would_fail", "The send would fail, so nothing was sent. execution reverted") });
    await t.sender.start(input());
    const s = t.last();
    expect(s.kind).toBe("failed");
    if (s.kind === "failed") {
      expect(s.message).toBe("This message would fail on Ethereum Sepolia. Nothing was sent.");
      expect(s.view.details).toContain("execution reverted");
    }
  });
  it("a paused bridge is said in the API's own words", async () => {
    const words = "Ethereum Sepolia's bridge is paused. Try again when it reopens.";
    const t = setup({ answer: new ApiFailure(409, "bridge_paused", words) });
    await t.sender.start(input());
    expect(t.last()).toMatchObject({ kind: "failed", message: words });
  });
  it("a Solana wallet's send that is too large for one transaction says the message needs an EVM wallet: no Report, nothing about a fault in the page, nothing is signed", async () => {
    const romeCall = vi.fn(async () => "0xrome");
    const t = setup({ romeCall, answer: new ApiFailure(400, "message_too_large_for_solana_wallet", "This message's data is too large for a Solana wallet to send or claim in one transaction. Use an EVM wallet.") });
    await t.sender.start(input({ wallet: SOL, solana: true, from: ROME, to: SEPOLIA }));
    expect(romeCall).not.toHaveBeenCalled();
    const s = t.last();
    expect(s.kind).toBe("failed");
    if (s.kind === "failed") {
      expect(s.message).toBe("This message is too big for a Solana wallet to send. It needs an EVM wallet. Nothing was sent.");
      expect(s.view.actions).toEqual([]);
      expect(s.view.reportable).toBe(false);
      expect(s.view.retry).toBeNull();
      expect(s.message).not.toMatch(/reload|report|prepare/i);
    }
  });
  it("an expected refusal of the API is not logged as an error", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const e of [new ApiFailure(409, "send_would_fail", "x"), new ApiFailure(400, "bad_receiver", "x"), new ApiFailure(400, "message_too_large_for_solana_wallet", "x")]) {
        await setup({ answer: e }).sender.start(input());
      }
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
  it("a send the wallet hashed that may have landed is recorded all the same, and a failure after it never invites a second send", async () => {
    const t = setup({ evmTx: async () => { throw new PossiblySent("0xmaybe"); }, record: async () => { throw new Error("down"); } });
    await t.sender.start(input());
    expect(t.recorded).toEqual([{ networkId: 0, txHash: "0xmaybe" }]);
    expect(t.last()).toMatchObject({ kind: "failed", sent: true });
  });
  it("a send the wallet hashed whose receipt never came, and the API has no record of it, is never 'Sent.': it ends failed with sent true and its link, as the Bridge's A13", async () => {
    const t = setup({ evmTx: async () => { throw new PossiblySent("0xmaybe"); }, record: async () => null });
    await t.sender.start(input());
    expect(t.recorded).toEqual([{ networkId: 0, txHash: "0xmaybe" }]);
    expect(t.states.map((s) => s.kind)).not.toContain("sent");
    const s = t.last();
    expect(s.kind).toBe("failed");
    if (s.kind === "failed") {
      expect(s.sent).toBe(true);
      expect(s.cancelled).toBe(false);
      expect(s.view.row).toBe("A13");
      expect(s.message).toMatch(/before sending again/);
      expect(s.message).not.toMatch(/^Sent/);
      expect(s.link).toBe("https://scan.example/0/tx/0xmaybe");
    }
  });
  it("a send the wallet confirmed and the API has no record of yet still reads as sent: only a send that may not have landed says to check the wallet", async () => {
    const t = setup({ record: async () => null });
    await t.sender.start(input());
    expect(t.last()).toMatchObject({ kind: "sent", recorded: false });
  });
  it("a send that may have landed and is then recorded reads as sent", async () => {
    const t = setup({ evmTx: async () => { throw new PossiblySent("0xmaybe"); } });
    await t.sender.start(input());
    expect(t.last()).toMatchObject({ kind: "sent", recorded: true });
  });
});

describe("a Solana wallet's claim", () => {
  const dest = { id: "m-1", destination: ROME };
  const claimStep = step({ id: "claim:m-1", kind: "rome-call-from-solana", chain: "Rome Hadrian", networkId: 74, label: "Claim on Rome Hadrian" });
  function claimer(o: { load?: (id: string, w: string) => Promise<{ steps: StepView[]; message?: string }>; romeCall?: StepSigners["romeCall"]; solana?: string | null } = {}) {
    const uis: ClaimUi[] = [];
    const asked: string[] = [];
    const run = createSolanaClaimer({
      load: async (id, w) => { asked.push(`${id}:${w}`); return o.load ? o.load(id, w) : { steps: [claimStep] }; },
      signers: { evmTx: vi.fn(), romeCall: o.romeCall ?? (async () => "0xclaim"), solanaInstructions: vi.fn() },
      wallets: () => ({ evm: null, solana: o.solana === undefined ? SOL : o.solana }),
      txLink: (n, h) => `https://scan.example/${n}/tx/${h}`,
      onUi: (_id, ui) => uis.push(ui),
    });
    return { run, uis, asked, last: () => uis[uis.length - 1]! };
  }
  it("asks for the message's claim step with the Solana wallet, signs it once and says it arrived, with its transaction", async () => {
    const c = claimer();
    await c.run.run(dest);
    expect(c.asked).toEqual([`m-1:${SOL}`]);
    expect(c.uis.map((u) => u.kind)).toEqual(["busy", "busy", "done"]);
    expect(c.last()).toMatchObject({ kind: "done", line: "Arrived on Rome Hadrian.", track: "waiting", link: "https://scan.example/74/tx/0xclaim" });
  });
  it("a claim the chain already has needs nothing signed", async () => {
    const romeCall = vi.fn(async () => "0x");
    const c = claimer({ romeCall, load: async () => ({ steps: [], message: "This message was already claimed on Rome Hadrian." }) });
    await c.run.run(dest);
    expect(romeCall).not.toHaveBeenCalled();
    expect(c.last()).toMatchObject({ kind: "done", line: "Already arrived on Rome Hadrian." });
  });
  it("the receiver refusing it (message_would_fail) is an error row of the claim's table and nothing is signed", async () => {
    const romeCall = vi.fn(async () => "0x");
    const c = claimer({ romeCall, load: async () => { throw new ClaimError(409, "message_would_fail", "x", { reason: "receiver_rejects", chain: "Rome Hadrian" }); } });
    await c.run.run(dest);
    expect(romeCall).not.toHaveBeenCalled();
    expect(c.last()).toMatchObject({ kind: "error", view: { row: "B7a" } });
  });
  it("a claim too large for one Solana-wallet transaction says it needs an EVM wallet: no Report, no fault in the page, nothing is signed", async () => {
    const romeCall = vi.fn(async () => "0x");
    const c = claimer({ romeCall, load: async () => { throw new ClaimError(400, "message_too_large_for_solana_wallet", "Use an EVM wallet."); } });
    await c.run.run(dest);
    expect(romeCall).not.toHaveBeenCalled();
    const u = c.last();
    expect(u.kind).toBe("error");
    if (u.kind === "error") {
      expect(u.line).toBe("Claim on Rome Hadrian needs an EVM wallet.");
      expect(u.view?.actions).toEqual([]);
      expect(u.view?.reportable).toBe(false);
      expect(u.line).not.toMatch(/reload|report|prepare/i);
    }
  });
  it("a step that is not a call from the Solana wallet is refused", async () => {
    const romeCall = vi.fn(async () => "0x");
    const c = claimer({ romeCall, load: async () => ({ steps: [step({ id: "claim:m-1", kind: "evm-tx" })] }) });
    await c.run.run(dest);
    expect(romeCall).not.toHaveBeenCalled();
    expect(c.last().kind).toBe("error");
  });
  it("no Solana wallet connected: asks for one and signs nothing", async () => {
    const c = claimer({ solana: null });
    await c.run.run(dest);
    expect(c.asked).toEqual([]);
    expect(c.last().kind).toBe("error");
  });
  it("a cancel in the wallet is the cancel line", async () => {
    const c = claimer({ romeCall: async () => { throw new RowError("A1"); } });
    await c.run.run(dest);
    expect(c.last()).toMatchObject({ kind: "error", view: { row: "A1" } });
  });
});
