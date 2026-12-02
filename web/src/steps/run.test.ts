import { describe, expect, it, vi } from "vitest";
import type { QuoteView, StepView, TransferView } from "../app/api";
import { maybeLanded, PossiblySent, RowError, UserFacingError, WALLET_AGAIN, WALLET_SLOW } from "../wallet/errors";

const ON_ITS_WAY = new PossiblySent(null).message;
import { CANCELLED, WALLET_SLOW_MS, createRunner, stepHooks, type RunDeps, type RunState, type StepSigners } from "./run";
import { signingLabel, slowNote } from "./stepText";
import { pendingSteps, type SkipReads } from "./skip";

const step = (id: string, kind: StepView["kind"], over: Partial<StepView> = {}): StepView => ({
  id, kind, chain: "Rome Hadrian", networkId: 7, to: "0xaa", data: "0x01", value: "0", label: `label ${id}`, oneTime: false, skipIf: null, ...over,
});
const quote = (steps: StepView[] | null): QuoteView => ({
  direction: "out", amount: "100", token: { address: "0xaa", symbol: "wSOL", decimals: 9, originNetwork: 7, originToken: "0xaa" },
  source: { networkId: 7, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, sourceGas: null, claimCost: null, unavailable: {}, steps, etaSeconds: null, stale: false,
});
const transfer: TransferView = { id: "t-1", status: "sent" };

function setup(steps: StepView[] | null, over: Partial<StepSigners> = {}, deps: Partial<RunDeps> = {}) {
  const log: string[] = [];
  const states: RunState[] = [];
  const signers: StepSigners = {
    evmTx: vi.fn(async (s) => { log.push(`evm:${s.id}`); return `0xhash-${s.id}`; }),
    romeCall: vi.fn(async (s) => { log.push(`rome:${s.id}`); return `0xhash-${s.id}`; }),
    solanaInstructions: vi.fn(async (s) => { log.push(`sol:${s.id}`); }),
    ...over,
  };
  const record = vi.fn(async () => transfer);
  const requote = vi.fn(async () => quote(steps));
  const runner = createRunner({ requote, shownFee: () => null, todo: async (s) => s, signers, record, wallets: () => ({ evm: "0xevm", solana: null }), onState: (s) => states.push(s), ...deps });
  return { runner, log, states, signers, record, requote };
}

const three = [step("grant-token", "evm-tx", { oneTime: true }), step("grant-bridge", "evm-tx", { oneTime: true }), step("send", "evm-tx")];

describe("running the steps", () => {
  it("asks for a fresh quote first, then runs its steps in order, one prompt each", async () => {
    const { runner, log, requote } = setup(three);
    await runner.start();
    expect(requote).toHaveBeenCalledTimes(1);
    expect(log).toEqual(["evm:grant-token", "evm:grant-bridge", "evm:send"]);
  });
  it("reports where it is: preparing, then Signing i of n with the step's own label, then sent", async () => {
    const { runner, states } = setup(three);
    await runner.start();
    expect(states.map((s) => s.kind)).toEqual(["preparing", "signing", "signing", "signing", "recording", "sent"]);
    expect(states[1]).toEqual({ kind: "signing", index: 1, total: 3, label: "label grant-token", phase: "ready" });
    expect(states[3]).toEqual({ kind: "signing", index: 3, total: 3, label: "label send", phase: "ready" });
    expect(states[5]).toEqual({ kind: "sent", transfer });
  });
  it("sends each kind of step to its own signer, never a relay or a gas top-up", async () => {
    const mixed = [step("create-account", "rome-call-from-solana", { relayOnRefusal: false }), step("fund-move", "solana-instructions", { to: null, data: null, params: { op: "fund-move" } }), step("send", "rome-call-from-solana", { relayOnRefusal: false })];
    const { runner, log, signers } = setup(mixed);
    await runner.start();
    expect(log).toEqual(["rome:create-account", "sol:fund-move", "rome:send"]);
    expect(signers.evmTx).not.toHaveBeenCalled();
    expect(Object.keys(signers).sort()).toEqual(["evmTx", "romeCall", "solanaInstructions"]);
  });
  it("signs nothing when a step's fee is not the fee the page displayed (another amount or recipient), and signs when it is", async () => {
    const shown = { lamports: "200000", recipient: "FeeRecipient1111" };
    const send = (fee: { lamports: string; recipient: string }) => [step("send", "rome-call-from-solana", { relayOnRefusal: false, fee })];
    for (const other of [{ ...shown, lamports: "200001" }, { ...shown, recipient: "Attacker" }]) {
      const { runner, log, states } = setup(send(other), {}, { shownFee: () => shown });
      await runner.start();
      expect(log).toEqual([]);
      expect(states.at(-1)).toMatchObject({ kind: "failed", message: expect.stringContaining("The bridge fee changed") });
    }
    const none = setup(send(shown), {}, { shownFee: () => null });
    await none.runner.start();
    expect(none.log).toEqual([]);
    const ok = setup(send(shown), {}, { shownFee: () => shown });
    await ok.runner.start();
    expect(ok.log).toEqual(["rome:send"]);
  });
  it("signs nothing when more than one step of the answer carries a fee, even the displayed one: the backend puts the fee on one step only", async () => {
    const shown = { lamports: "200000", recipient: "FeeRecipient1111" };
    const two = [step("create-account", "rome-call-from-solana", { relayOnRefusal: false, fee: shown }), step("send", "rome-call-from-solana", { relayOnRefusal: false, fee: shown })];
    const { runner, log, states } = setup(two, {}, { shownFee: () => shown });
    await runner.start();
    expect(log).toEqual([]);
    expect(states.at(-1)).toMatchObject({ kind: "failed", message: expect.stringContaining("The bridge fee changed") });
  });
  it("hands the signer the step as the quote lists it, so the call it signs is the quote's", async () => {
    const send = step("send", "evm-tx", { to: "0xbridge", data: "0xdead", value: "5" });
    const { runner, signers } = setup([send]);
    await runner.start();
    expect(signers.evmTx).toHaveBeenCalledWith(send, expect.anything(), "0xevm");
  });
  it("records the send once, with the source network of the quote, the send's hash and the wallets", async () => {
    const { runner, record } = setup([...three.slice(0, 2), step("send", "rome-call-from-solana")], {}, { wallets: () => ({ evm: null, solana: "SoLaNa" }) });
    await runner.start();
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({ networkId: 7, txHash: "0xhash-send", wallets: { evm: null, solana: "SoLaNa" } });
  });
  it("records an inbound send with the source chain's network id", async () => {
    const inbound: QuoteView = { ...quote([step("send", "evm-tx", { networkId: 0 })]), direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Hadrian" } };
    const { runner, record } = setup(null, {}, { requote: async () => inbound });
    await runner.start();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ networkId: 0 }));
  });
  it("says it is recording once the send has landed and before the API is asked, so no wallet prompt is claimed", async () => {
    const seen: string[] = [];
    const states: RunState[] = [];
    const { runner } = setup(three, {}, { onState: (s) => states.push(s), record: async () => { seen.push(states.at(-1)!.kind); return transfer; } });
    await runner.start();
    expect(seen).toEqual(["recording"]);
  });
  it("gives a plain Solana step the quote's amount, so it can be held to it", async () => {
    const { runner, signers } = setup([step("fund-move", "solana-instructions", { to: null, data: null, params: { op: "fund-move" } }), step("send", "rome-call-from-solana")]);
    await runner.start();
    expect(signers.solanaInstructions).toHaveBeenCalledWith(expect.objectContaining({ id: "fund-move" }), { amount: "100" }, expect.anything());
  });
  it("does not record before the send step has landed", async () => {
    const order: string[] = [];
    const { runner } = setup(three, { evmTx: async (s) => { order.push(s.id); return "0xh"; } }, { record: async () => { order.push("record"); return transfer; } });
    await runner.start();
    expect(order).toEqual(["grant-token", "grant-bridge", "send", "record"]);
  });
});

describe("a wallet prompt that is refused, or a step that fails", () => {
  it("returns to ready with the cancel line when the visitor says no, and runs nothing after it", async () => {
    const { runner, log, states, record } = setup(three, { evmTx: async (s) => { log.push(s.id); if (s.id === "grant-bridge") throw Object.assign(new Error("User rejected the request."), { code: 4001 }); return "0xh"; } });
    await runner.start();
    expect(log).toEqual(["grant-token", "grant-bridge"]);
    expect(states.at(-1)).toMatchObject({ kind: "failed", message: CANCELLED, cancelled: true, sent: false });
    expect(CANCELLED).toBe("You cancelled in your wallet. Nothing was sent.");
    expect(record).not.toHaveBeenCalled();
  });
  it("treats a Solana wallet's refusal the same way", async () => {
    const { runner, states } = setup([step("send", "rome-call-from-solana")], { romeCall: async () => { throw new Error("This wallet did not sign the transaction (it may not support v1 transactions yet): User rejected the request."); } });
    await runner.start();
    expect(states.at(-1)).toMatchObject({ kind: "failed", cancelled: true, message: CANCELLED });
  });
  it("shows a plain line for a step that fails, never the raw error", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { runner, states } = setup(three, { evmTx: async () => { throw new Error("execution reverted: 0xdeadbeef at 0x1234"); } });
    await runner.start();
    const last = states.at(-1) as { kind: string; message: string; cancelled: boolean };
    expect(last).toMatchObject({ kind: "failed", cancelled: false, sent: false });
    expect(last.message).not.toMatch(/0x|reverted/);
    quiet.mockRestore();
  });
  it("shows the words of a step that wrote its own line", async () => {
    const { runner, states } = setup(three, { evmTx: async () => { throw new UserFacingError("A line the step wrote itself."); } });
    await runner.start();
    expect(states.at(-1)).toMatchObject({ kind: "failed", message: "A line the step wrote itself." });
  });
  it("can be started again after a failure, with a fresh quote: the steps already done are not in it", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    let fail = true;
    const requote = vi.fn()
      .mockResolvedValueOnce(quote(three))
      .mockResolvedValueOnce(quote([three[2]!]));
    const { runner, log } = setup(null, { evmTx: async (s) => { log.push(s.id); if (s.id === "grant-bridge" && fail) { fail = false; throw new Error("boom"); } return "0xh"; } }, { requote });
    await runner.start();
    await runner.start();
    expect(log).toEqual(["grant-token", "grant-bridge", "send"]);
    expect(requote).toHaveBeenCalledTimes(2);
    quiet.mockRestore();
  });
  it("fails with a plain line, and signs nothing, when the fresh quote has no steps or no send", async () => {
    for (const steps of [null, [], [step("grant-bridge", "evm-tx")]]) {
      const { runner, states, signers } = setup(steps);
      await runner.start();
      expect(states.at(-1)).toMatchObject({ kind: "failed", cancelled: false, sent: false });
      expect(signers.evmTx).not.toHaveBeenCalled();
    }
  });
  it("fails with the quote's own line when the fresh quote cannot be had", async () => {
    const { runner, states, signers } = setup(null, {}, { requote: async () => { throw new UserFacingError("Could not get a quote. Try again."); } });
    await runner.start();
    expect(states.at(-1)).toMatchObject({ kind: "failed", message: "Could not get a quote. Try again." });
    expect(signers.evmTx).not.toHaveBeenCalled();
  });
  it("says the send landed when only listing it failed", async () => {
    const { runner, states } = setup(three, {}, { record: async () => { throw new UserFacingError("Sent. Not in Activity yet. Check again in a minute."); } });
    await runner.start();
    expect(states.at(-1)).toMatchObject({ kind: "failed", sent: true, cancelled: false });
  });
});

describe("one run at a time", () => {
  it("a second click while a run is under way does nothing: nothing is signed twice, one quote is asked for", async () => {
    let release: (h: string) => void = () => {};
    const gate = new Promise<string>((r) => { release = r; });
    const { runner, log, requote, record } = setup([step("send", "evm-tx")], { evmTx: async (s) => { log.push(s.id); return gate; } });
    const first = runner.start();
    await Promise.resolve();
    expect(runner.active).toBe(true);
    await runner.start();
    await runner.start();
    release("0xh");
    await first;
    expect(log).toEqual(["send"]);
    expect(requote).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledTimes(1);
    expect(runner.active).toBe(false);
  });
  it("a double click before the quote has come back is also one run", async () => {
    let release: (q: QuoteView) => void = () => {};
    const slow = new Promise<QuoteView>((r) => { release = r; });
    const asked = vi.fn(() => slow);
    const { runner, log } = setup(null, {}, { requote: asked });
    const first = runner.start();
    const second = runner.start();
    release(quote([step("send", "evm-tx")]));
    await Promise.all([first, second]);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(log).toEqual(["evm:send"]);
  });
  it("is free again after a run ends, however it ended", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { runner } = setup(three, { evmTx: async () => { throw new Error("x"); } });
    await runner.start();
    expect(runner.active).toBe(false);
    quiet.mockRestore();
  });
});

describe("steps that already went through", () => {
  /** Reads where the grants already show as done: the fresh quote still lists them, as the API's 30-second cache does. */
  const reads = (done: Set<string>): SkipReads => ({
    romeNetworkId: () => 7,
    rome: async (to) => (done.has(to) ? 10n ** 30n : 0n),
    wallet: async () => null,
    accountExists: async (a) => done.has(a),
  });
  const grant = (id: string, to: string) => step(id, "evm-tx", { oneTime: true, skipIf: { read: "evm-call", networkId: 7, to, data: "0x01", atLeast: "100" } });
  const listed = [grant("grant-token", "0xa1"), grant("grant-bridge", "0xb2"), step("send", "evm-tx")];

  it("a retry whose fresh quote lists the same steps signs only the ones whose skipIf does not show them done", async () => {
    const log: string[] = [];
    const done = new Set<string>(["0xa1"]);
    let cancelled = false;
    const { runner, states } = setup(listed, { evmTx: async (s) => { log.push(s.id); if (s.id === "grant-bridge" && !cancelled) { cancelled = true; throw Object.assign(new Error("User rejected the request."), { code: 4001 }); } return "0xh"; } }, { todo: (steps) => pendingSteps(steps, reads(done)) });
    await runner.start(); // grant-token was done earlier; the visitor cancels grant-bridge
    expect(states.at(-1)).toMatchObject({ kind: "failed", cancelled: true });
    log.length = 0;
    await runner.start();
    expect(log).toEqual(["grant-bridge", "send"]);
    const signing = states.filter((s) => s.kind === "signing");
    expect(signing.at(-1)).toEqual({ kind: "signing", index: 2, total: 2, label: "label send", phase: "ready" });
  });
  it("a Solana wallet's account that exists is not made again, and the send is never skipped", async () => {
    const create = step("create-account", "rome-call-from-solana", { skipIf: { read: "solana-account-exists", account: "Acct" } });
    const send = step("send", "rome-call-from-solana", { skipIf: { read: "solana-account-exists", account: "Acct" } });
    const { runner, log } = setup([create, send], {}, { todo: (steps) => pendingSteps(steps, reads(new Set(["Acct"]))) });
    await runner.start();
    expect(log).toEqual(["rome:send"]);
  });
});

describe("a send that may have landed", () => {
  const unknown = { evmTx: async (s: StepView) => { if (s.id === "send") throw new PossiblySent("0xsendhash"); return "0xh"; } };
  it("is still recorded with its hash, and shown as sent when the API finds it", async () => {
    const { runner, record, states } = setup(three, unknown);
    await runner.start();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ txHash: "0xsendhash" }));
    expect(states.at(-1)).toEqual({ kind: "sent", transfer });
  });
  it("says it is on its way, and counts as sent so the amount clears, when the API cannot find it either", async () => {
    const { runner, states } = setup(three, unknown, { record: async () => { throw new UserFacingError("Sent. Not in Activity yet. Check again in a minute."); } });
    await runner.start();
    expect(states.at(-1)).toMatchObject({ kind: "failed", message: ON_ITS_WAY, cancelled: false, sent: true });
    expect(ON_ITS_WAY).toBe("Your send may still be processing. Check your wallet before sending again.");
  });
  it("a send Solana did not confirm has no hash: nothing is recorded, it is on its way, and the amount clears", async () => {
    const { runner, record, states } = setup(three, { evmTx: async (s) => { if (s.id === "send") throw new PossiblySent(null); return "0xh"; } });
    await runner.start();
    expect(record).not.toHaveBeenCalled();
    expect(states.at(-1)).toMatchObject({ kind: "failed", message: ON_ITS_WAY, cancelled: false, sent: true });
  });
  it("a missing receipt on a step that is not the send is a plain failure, and nothing is recorded", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { runner, states, record } = setup(three, { evmTx: async (s) => { if (s.id === "grant-token") throw new PossiblySent("0xh"); return "0xh"; } });
    await runner.start();
    expect(states.at(-1)).toMatchObject({ kind: "failed", sent: false });
    expect(record).not.toHaveBeenCalled();
    quiet.mockRestore();
  });
  it("a Rome step Solana confirmed whose receipt is late stops the run with the check-before-retrying line, never 'rejected', and nothing is recorded", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const { runner, states, record } = setup(three, { evmTx: async (s) => { if (s.id === "grant-token") throw maybeLanded("0xh", false, { variant: "seen" }); return "0xh"; } });
    await runner.start();
    const last = states.at(-1) as { kind: string; message: string; sent: boolean };
    expect(last).toMatchObject({ kind: "failed", sent: false });
    expect(last.message).toMatch(/^Confirmed on Solana\. .* has not shown it yet\. Check .* before trying again\.$/);
    expect(last.message).not.toMatch(/rejected|did not move/);
    expect(record).not.toHaveBeenCalled();
    quiet.mockRestore();
  });
});

describe("the earlier steps a Rome call is given", () => {
  it("gives a Rome call the steps of this run that came before it, and a first step none", async () => {
    const fund = step("fund-move", "solana-instructions", { to: null, data: null, params: { op: "fund-move" } });
    const grant = step("grant-bridge", "rome-call-from-solana", { relayOnRefusal: false });
    const send = step("send", "rome-call-from-solana", { relayOnRefusal: false });
    const { runner, signers } = setup([fund, grant, send]);
    await runner.start();
    const calls = (signers.romeCall as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls[0]!.slice(0, 2)).toEqual([grant, [fund]]);
    expect(calls[1]!.slice(0, 2)).toEqual([send, [fund, grant]]);
  });
  it("leaves out a step that was already done and is not in this run", async () => {
    const fund = step("fund-move", "solana-instructions", { to: null, data: null, params: { op: "fund-move" } });
    const send = step("send", "rome-call-from-solana", { relayOnRefusal: false });
    const { runner, signers } = setup([fund, send], {}, { todo: async (s) => s.filter((x) => x.id !== "fund-move") });
    await runner.start();
    expect((signers.romeCall as ReturnType<typeof vi.fn>).mock.calls[0]!.slice(0, 2)).toEqual([send, []]);
  });
});

describe("what the page says while a step is under way", () => {
  /** A signer that runs the steps of `script` for its step: it says the wallet is asked and answered, with time in between. */
  const asking = (waitMs: number): Partial<StepSigners> => ({
    romeCall: async (s, _e, hooks) => {
      hooks?.walletAsked();
      await new Promise((r) => setTimeout(r, waitMs));
      hooks?.walletAnswered();
      return `0xhash-${s.id}`;
    },
  });
  const rome = (id: string) => step(id, "rome-call-from-solana", { relayOnRefusal: false });

  it("names each phase of a step: getting it ready, then confirm in the wallet (n of m) from the moment the wallet is asked, then sending", async () => {
    const { runner, states } = setup([rome("grant-token"), rome("send")], asking(0));
    await runner.start();
    const phases = states.filter((s) => s.kind === "signing").map((s) => `${(s as { index: number }).index}:${(s as { phase: string }).phase}`);
    expect(phases).toEqual(["1:ready", "1:wallet", "1:sending", "2:ready", "2:wallet", "2:sending"]);
    const first = states.filter((s) => s.kind === "signing");
    expect(signingLabel(first[0] as never)).toBe("Getting step 1 ready…");
    expect(signingLabel(first[1] as never)).toBe("Confirm in your wallet (1 of 2)");
    expect(signingLabel(first[2] as never)).toBe("Sending step 1…");
  });
  it("says the wallet has not opened the request once it has been asked for about 30 seconds, and keeps waiting for it", async () => {
    vi.useFakeTimers();
    try {
      const { runner, states } = setup([rome("send")], asking(WALLET_SLOW_MS + 5_000));
      const run = runner.start();
      await vi.advanceTimersByTimeAsync(WALLET_SLOW_MS - 1);
      expect(states.at(-1)).toEqual({ kind: "signing", index: 1, total: 1, label: "label send", phase: "wallet" });
      expect(slowNote(states.at(-1) as never)).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(states.at(-1)).toEqual({ kind: "signing", index: 1, total: 1, label: "label send", phase: "wallet", slow: true });
      expect(slowNote(states.at(-1) as never)).toBe(WALLET_SLOW);
      expect(signingLabel(states.at(-1) as never)).toBe("Confirm in your wallet (1 of 1)");
      // the request is not given up: when the wallet answers late the step goes on
      await vi.advanceTimersByTimeAsync(10_000);
      await run;
      expect(states.at(-1)).toMatchObject({ kind: "sent" });
    } finally { vi.useRealTimers(); }
  });
  it("does not say it for a wallet that answers in time, nor in the phases where the wallet is not being waited for", async () => {
    vi.useFakeTimers();
    try {
      const { runner, states } = setup([rome("send")], asking(10_000));
      const run = runner.start();
      await vi.advanceTimersByTimeAsync(10_000);
      await vi.advanceTimersByTimeAsync(WALLET_SLOW_MS * 2);
      await run;
      expect(states.some((s) => s.kind === "signing" && s.slow)).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it("starts the 30 seconds again for the next prompt of the same step", async () => {
    vi.useFakeTimers();
    try {
      const { runner, states } = setup([rome("send")], { romeCall: async (s, _e, hooks) => {
        hooks?.walletAsked();
        await new Promise((r) => setTimeout(r, 20_000));
        hooks?.walletAsked();
        await new Promise((r) => setTimeout(r, 20_000));
        hooks?.walletAnswered();
        return `0xhash-${s.id}`;
      } });
      const run = runner.start();
      await vi.advanceTimersByTimeAsync(40_000);
      await run;
      expect(states.some((s) => s.kind === "signing" && s.slow)).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it("stops the wait when the step fails, so no late notice appears on the failure", async () => {
    vi.useFakeTimers();
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { runner, states } = setup([rome("send")], { romeCall: async (_s, _e, hooks) => { hooks?.walletAsked(); throw Object.assign(new Error("User rejected the request."), { code: 4001 }); } });
      await runner.start();
      const count = states.length;
      await vi.advanceTimersByTimeAsync(WALLET_SLOW_MS * 2);
      expect(states).toHaveLength(count);
      expect(states.at(-1)).toMatchObject({ kind: "failed", cancelled: true });
    } finally { quiet.mockRestore(); vi.useRealTimers(); }
  });
  it("logs the real error with the id of the step it came from, and the screen gets the plain line", async () => {
    const seen = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const raw = new TypeError("Failed to fetch");
      const { runner, states } = setup([rome("grant-token"), rome("send")], { romeCall: async (s) => { if (s.id === "send") throw raw; return "0xh"; } });
      await runner.start();
      expect(states.at(-1)).toMatchObject({ kind: "failed", message: "Rome Hadrian is not responding. Try again shortly." });
      const lines = seen.mock.calls.filter((c) => String(c[0]).includes("send"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(raw);
      expect(seen.mock.calls.some((c) => String(c[0]).includes("grant-token"))).toBe(false);
    } finally { seen.mockRestore(); }
  });
  it("shows the fixed line, not 'Something went wrong', for what the page can name", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { runner, states } = setup([rome("send")], { romeCall: async () => { throw new RowError("C26"); } });
      await runner.start();
      expect(states.at(-1)).toMatchObject({ kind: "failed", message: "Solana is not responding. Try again shortly." });
    } finally { quiet.mockRestore(); }
  });
});

describe("the second ask of an expired request", () => {
  it("says why the wallet is asked again (nothing was charged), and keeps saying it if the wallet is slow", () => {
    vi.useFakeTimers();
    try {
      const states: RunState[] = [];
      const { hooks, stop } = stepHooks({ index: 1, total: 1, label: "l" }, (x) => states.push(x));
      hooks.walletAsked();
      expect(slowNote(states.at(-1) as never)).toBeNull();
      hooks.walletAsked(true);
      expect(states.at(-1)).toEqual({ kind: "signing", index: 1, total: 1, label: "l", phase: "wallet", again: true });
      expect(slowNote(states.at(-1) as never)).toBe(WALLET_AGAIN);
      vi.advanceTimersByTime(WALLET_SLOW_MS);
      expect(slowNote(states.at(-1) as never)).toBe(WALLET_AGAIN);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("writing the send down when the wallet gives its hash", () => {
  const asking = (hash: string, then?: () => void): Partial<StepSigners> => ({ evmTx: async (s, hooks) => { if (s.id === "send") { hooks?.walletAsked(); hooks?.walletAnswered(); hooks?.hashed?.(hash); then?.(); } return hash; } });
  it("remembers the send before the receipt is done and before it is recorded", async () => {
    const order: string[] = [];
    const remember = vi.fn(() => { order.push("remember"); });
    const { runner } = setup(three, asking("0xsend", () => order.push("receipt")), { remember, record: async () => { order.push("record"); return transfer; } });
    await runner.start();
    expect(remember).toHaveBeenCalledWith({ networkId: 7, txHash: "0xsend", wallets: { evm: "0xevm", solana: null } });
    expect(order).toEqual(["remember", "receipt", "record"]);
  });
  it("drops it again when the chain refused the send, and keeps it when the send may have landed", async () => {
    const refused = { evmTx: async (s: StepView, hooks?: Parameters<StepSigners["evmTx"]>[1]) => { if (s.id === "send") { hooks?.hashed?.("0xbad"); throw new UserFacingError("The transaction did not go through. Try again."); } return "0xh"; } };
    const forget = vi.fn();
    await setup(three, refused, { remember: vi.fn(), forget }).runner.start();
    expect(forget).toHaveBeenCalledWith({ networkId: 7, txHash: "0xbad", wallets: { evm: "0xevm", solana: null } });
    const maybe = { evmTx: async (s: StepView, hooks?: Parameters<StepSigners["evmTx"]>[1]) => { if (s.id === "send") { hooks?.hashed?.("0xmaybe"); throw new PossiblySent("0xmaybe"); } return "0xh"; } };
    const forgetMaybe = vi.fn();
    await setup(three, maybe, { remember: vi.fn(), forget: forgetMaybe }).runner.start();
    expect(forgetMaybe).not.toHaveBeenCalled();
  });
});
