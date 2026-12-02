import { describe, expect, it, vi } from "vitest";
import type { StepView, TokenEntry } from "../app/api";
import { WALLET_SLOW_MS, type StepSigners } from "../steps/run";
import { signingLabel, slowNote } from "../steps/stepText";
import { UserFacingError } from "../wallet/errors";
import { bridgeIt, createAdder, type AddState } from "./add";
import { AddError, type CreateInput } from "./api";
import { OTHER, rome, user } from "./fixtures";

const step = (over: Partial<StepView> = {}): StepView => ({ id: "create-token", kind: "rome-call-from-solana", chain: "Rome", networkId: 1, to: "0xfa", data: "0x01", value: "0", label: "Add USDT to the bridge", oneTime: true, skipIf: null, ...over });
const SOL = "SolWallet1111111111111111111111111111111111";
const EVM = "0x1111111111111111111111111111111111111111";

function setup(over: { romeCall?: StepSigners["romeCall"]; steps?: StepView[]; wallets?: { evm: string | null; solana: string | null }; record?: (m: string) => Promise<TokenEntry>; todo?: (s: StepView[]) => Promise<StepView[]>; signer?: (s: StepView) => Promise<string> } = {}) {
  const log: string[] = [];
  const states: AddState[] = [];
  const inputs: CreateInput[] = [];
  const signers: StepSigners = {
    evmTx: async (s) => { log.push(`evm:${s.id}`); return over.signer ? over.signer(s) : "0xhash"; },
    romeCall: over.romeCall ?? (async (s) => { log.push(`rome:${s.id}`); return over.signer ? over.signer(s) : "0xhash"; }),
    solanaInstructions: async () => { log.push("solana-instructions"); },
  };
  const adder = createAdder({
    loadSteps: async (i) => { inputs.push(i); log.push("steps"); return over.steps ?? [step()]; },
    todo: over.todo ?? (async (s) => s),
    signers,
    record: over.record ?? (async (m) => { log.push(`record:${m}`); return { ...user, mint: m }; }),
    wallets: () => over.wallets ?? { evm: null, solana: SOL },
    sleep: async () => { log.push("sleep"); },
    onState: (s) => states.push(s),
  });
  return { adder, log, states, inputs };
}
const last = (s: AddState[]) => s[s.length - 1]!;

describe("what the add says while its step is under way", () => {
  it("names the phases as the Bridge does: getting it ready, confirm in your wallet from the moment it is asked, sending", async () => {
    const t = setup({ romeCall: async (_s, _e, hooks) => { hooks?.walletAsked(); hooks?.walletAnswered(); return "0xhash"; } });
    await t.adder.start({ mint: OTHER });
    const signing = t.states.filter((s) => s.kind === "signing");
    expect(signing.map((s) => s.phase)).toEqual(["ready", "wallet", "sending"]);
    expect(signing.map((s) => signingLabel(s))).toEqual(["Getting step 1 ready…", "Confirm in your wallet (1 of 1)", "Sending step 1…"]);
  });
  it("says the wallet has not opened the request after about 30 s, and keeps the request", async () => {
    vi.useFakeTimers();
    try {
      const t = setup({ romeCall: async (_s, _e, hooks) => { hooks?.walletAsked(); await new Promise((r) => setTimeout(r, WALLET_SLOW_MS + 1_000)); hooks?.walletAnswered(); return "0xhash"; } });
      const run = t.adder.start({ mint: OTHER });
      await vi.advanceTimersByTimeAsync(WALLET_SLOW_MS);
      const shown = last(t.states);
      expect(shown).toMatchObject({ kind: "signing", phase: "wallet", slow: true });
      expect(slowNote(shown as never)).toBe("Your wallet has not opened the request. Open your wallet, or retry.");
      await vi.advanceTimersByTimeAsync(2_000);
      await run;
      expect(last(t.states)).toMatchObject({ kind: "added" });
    } finally { vi.useRealTimers(); }
  });
});

describe("the add flow", () => {
  it("runs the create-token step in the wallet, then tells the API, then ends added with the token", async () => {
    const t = setup();
    await t.adder.start({ mint: OTHER });
    expect(t.log).toEqual(["steps", "rome:create-token", `record:${OTHER}`]);
    expect(t.states.map((s) => s.kind)).toEqual(["preparing", "signing", "confirming", "added"]);
    expect(t.states[1]).toMatchObject({ index: 1, total: 1, label: "Add USDT to the bridge", phase: "ready" });
    expect(last(t.states)).toMatchObject({ kind: "added", token: { mint: OTHER, addedBy: "user" } });
  });
  it("uses the Solana wallet when both are connected, the EVM wallet when only it is, and signs an EVM step with the EVM signer", async () => {
    const both = setup({ wallets: { evm: EVM, solana: SOL } });
    await both.adder.start({ mint: OTHER });
    expect(both.inputs[0]).toMatchObject({ lane: "solana", address: SOL });
    const evm = setup({ wallets: { evm: EVM, solana: null }, steps: [step({ kind: "evm-tx" })] });
    await evm.adder.start({ mint: OTHER });
    expect(evm.inputs[0]).toMatchObject({ lane: "evm", address: EVM });
    expect(evm.log).toContain("evm:create-token");
  });
  it("leaves out a step the chain already shows done, and still lists the token", async () => {
    const t = setup({ todo: async () => [] });
    await t.adder.start({ mint: OTHER });
    expect(t.log).toEqual(["steps", `record:${OTHER}`]);
    expect(last(t.states).kind).toBe("added");
  });
  it("lists a token that already has its token with no step at all", async () => {
    const t = setup({ steps: [] });
    await t.adder.start({ mint: OTHER });
    expect(t.log).toEqual(["steps", `record:${OTHER}`]);
  });
  it("without a wallet says so and asks for nothing", async () => {
    const t = setup({ wallets: { evm: null, solana: null } });
    await t.adder.start({ mint: OTHER });
    expect(t.log).toEqual([]);
    expect(last(t.states)).toMatchObject({ kind: "failed", message: "Your wallet disconnected. Connect it to continue." });
  });
  it("asks the API again while the chain does not show the token yet, then lists it", async () => {
    let n = 0;
    const t = setup({ record: async (m) => { if (++n < 3) throw new AddError(409, "no_wrapper", "That token has not been added yet."); return { ...user, mint: m }; } });
    await t.adder.start({ mint: OTHER });
    expect(t.log.filter((l) => l === "sleep")).toHaveLength(2);
    expect(last(t.states).kind).toBe("added");
  });
  it("gives up after a bounded number of tries, and says the add was sent", async () => {
    let n = 0;
    const t = setup({ record: async () => { n++; throw new AddError(409, "no_wrapper", "That token has not been added yet."); } });
    await t.adder.start({ mint: OTHER });
    expect(n).toBe(8);
    expect(last(t.states)).toMatchObject({ kind: "failed", message: "This token was sent and should appear within a minute. Check again then." });
  });
  it("explains a refusal after the wallet signed as it is, with no Retry that can never work; keeps the sent-and-pending line for a failure that can clear", async () => {
    const refused = setup({ record: async () => { throw new AddError(409, "token_not_supported", "x", { reason: "recorded", sym: "FOO" }); } });
    await refused.adder.start({ mint: OTHER });
    expect(last(refused.states)).toMatchObject({ kind: "failed", message: "Solgate cannot list FOO because the token is no longer supported.", view: { row: "B17d", retry: null } });
    for (const err of [new AddError(500, null, "boom"), new AddError(409, "not_recorded", "x"), new TypeError("Failed to fetch")]) {
      const t = setup({ record: async () => { throw err; } });
      await t.adder.start({ mint: OTHER });
      expect(last(t.states), String(err)).toMatchObject({ kind: "failed", view: { row: "B24a", retry: "manual" } });
    }
  });
  it("says a cancelled prompt in one line, and does not call the API", async () => {
    const t = setup({ signer: async () => { throw Object.assign(new Error("User rejected"), { code: 4001 }); } });
    await t.adder.start({ mint: OTHER });
    expect(last(t.states)).toMatchObject({ kind: "failed", message: "You cancelled in your wallet. Nothing was sent.", cancelled: true });
    expect(t.log.some((l) => l.startsWith("record"))).toBe(false);
  });
  it("shows the API's own plain words for a refusal (no_name), and says adding is not open when the switch is off", async () => {
    const refused = createAdder({ loadSteps: async () => { throw new AddError(400, "no_name", "This token has no name of its own, so it is not carried."); }, todo: async (s) => s, signers: {} as StepSigners, record: async () => user, wallets: () => ({ evm: null, solana: SOL }), sleep: async () => undefined, onState: (x) => states.push(x) });
    const states: AddState[] = [];
    await refused.start({ mint: OTHER });
    expect(last(states)).toMatchObject({ kind: "failed", message: "This token has no on-chain name, so Solgate cannot add it." });
    const off = setup();
    const closed = createAdder({ loadSteps: async () => { throw new AddError(403, "outbound_disabled", "Sending out is switched off."); }, todo: async (s) => s, signers: {} as StepSigners, record: async () => user, wallets: () => ({ evm: null, solana: SOL }), sleep: async () => undefined, onState: (x) => off.states.push(x) });
    await closed.start({ mint: OTHER });
    expect(last(off.states)).toMatchObject({ message: "Adding tokens is not open yet." });
  });
  it("asks for the steps by the mint and the wallet only: no name or symbol of a person's own goes to the API", async () => {
    const t = setup();
    await t.adder.start({ mint: OTHER });
    expect(t.inputs).toEqual([{ lane: "solana", address: SOL, mint: OTHER }]);
  });
  it("signs the book's record step too, when the API builds one (the list is open): each step in the order the API gave", async () => {
    const t = setup({ steps: [step(), step({ id: "record-token", label: "Record USDT" })] });
    await t.adder.start({ mint: OTHER });
    expect(t.log.filter((l) => l.startsWith("rome:"))).toEqual(["rome:create-token", "rome:record-token"]);
    expect(last(t.states).kind).toBe("added");
  });
  it("signs only a create-token call: any other kind of step is refused", async () => {
    const t = setup({ steps: [step({ kind: "solana-instructions" })] });
    await t.adder.start({ mint: OTHER });
    expect(t.log).toEqual(["steps"]);
    expect(last(t.states).kind).toBe("failed");
  });
  it("does nothing on a second click while one is under way", async () => {
    const t = setup();
    const first = t.adder.start({ mint: OTHER });
    expect(t.adder.active).toBe(true);
    await t.adder.start({ mint: OTHER });
    await first;
    expect(t.log.filter((l) => l === "steps")).toHaveLength(1);
    expect(t.adder.active).toBe(false);
  });
  it("shows an error that is not the API's as the plain network line", async () => {
    const t = setup({ signer: async () => { throw new UserFacingError("Switch your wallet to Rome and try again."); } });
    await t.adder.start({ mint: OTHER });
    expect(last(t.states)).toMatchObject({ message: "Switch your wallet to Rome and try again." });
  });
  it("signs nothing when a step carries a bridge fee: the add card shows none", async () => {
    const t = setup({ steps: [step({ fee: { lamports: "200000", recipient: "Attacker" } })] });
    await t.adder.start({ mint: OTHER });
    expect(t.log).toEqual(["steps"]);
    expect(last(t.states)).toMatchObject({ kind: "failed", message: expect.stringContaining("The bridge fee changed") });
  });
});

describe("Bridge it", () => {
  const run = async (tokens: TokenEntry[] | null, record: (m: string) => Promise<TokenEntry>) => {
    const out: string[] = [];
    const ok = await bridgeIt(OTHER, tokens, { record, added: (t) => out.push(`added:${t.mint}`), open: (m) => out.push(`open:${m}`) });
    return [...out, `ok:${ok}`];
  };
  it("opens the Bridge tab on a token the list carries, asking the API nothing", async () => {
    expect(await run([rome, user], async () => { throw new Error("no call"); })).toEqual([`open:${OTHER}`, "ok:true"]);
  });
  it("lists a token the chain has but the list does not, then opens it", async () => {
    expect(await run([rome], async (m) => ({ ...user, mint: m }))).toEqual([`added:${OTHER}`, `open:${OTHER}`, "ok:true"]);
  });
  it("stays where it is and says it could not when the token cannot be listed", async () => {
    expect(await run([rome], async () => { throw new AddError(409, "no_wrapper", ""); })).toEqual(["ok:false"]);
  });
});
