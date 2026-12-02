import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QuoteView, StepView, TransferView } from "../app/api";
import { PossiblySent, UserFacingError } from "../wallet/errors";
import { createRunner, planSteps, type GroupResult, type RunDeps, type RunState, type StepFold, type StepSigners } from "./run";
import { isPlanOf, planFold, singly } from "./fold";

// The wallet modules are loaded by the signers on demand; the fold's own send is replaced, so no wallet, SDK or network is touched.
const lane = vi.hoisted(() => ({ buildLaneCtx: vi.fn(), sendRomeCall: vi.fn(), runSolanaStep: vi.fn() }));
const fold = vi.hoisted(() => ({ sendFoldedGroup: vi.fn() }));
vi.mock("../wallet/solanaLane", () => lane);
vi.mock("../wallet/fold", () => fold);
import { browserSigners } from "./signers";
import type { WaitDeps } from "./earlier";

const rome = (id: string, over: Partial<StepView> = {}): StepView => ({ id, kind: "rome-call-from-solana", chain: "Rome", networkId: 7, to: "0xaa", data: "0x01", value: "0", label: `label ${id}`, oneTime: false, skipIf: null, relayOnRefusal: false, ...over });
const fundMove = (): StepView => ({ id: "fund-move", kind: "solana-instructions", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: "label fund-move", oneTime: false, skipIf: { read: "evm-call", networkId: 7, to: "0xaa01", data: "0xdd", atLeast: "1000" }, params: { op: "fund-move" } });
const tokenAccount = (): StepView => ({ id: "create-token-account", kind: "solana-instructions", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: "label create-token-account", oneTime: true, skipIf: null, params: { op: "create-token-account" } });
const grantToken = () => rome("grant-token", { oneTime: true, skipIf: { read: "evm-call", networkId: 7, to: "0xaa02", data: "0xdd", atLeast: "1000" } });
const grantBridge = () => rome("grant-bridge", { oneTime: true, skipIf: { read: "evm-call", networkId: 7, to: "0xaa03", data: "0xdd", atLeast: "1000" } });
const send = () => rome("send");
const move = () => rome("move-to-wallet");
const ids = (plan: StepView[][]) => plan.map((g) => g.map((s) => s.id).join("+"));

describe("which steps one transaction can carry", () => {
  it("the fund move rides ahead of the send", () => {
    expect(ids(planFold([fundMove(), send()]))).toEqual(["fund-move+send"]);
  });
  it("the fund move and both grants are one transaction; the send, whose discovery needs their effect, is its own", () => {
    expect(ids(planFold([fundMove(), grantToken(), grantBridge(), send()]))).toEqual(["fund-move+grant-token+grant-bridge", "send"]);
  });
  it("with the tokens already on Rome, both grants are one transaction and the send is its own: 3 prompts become 2", () => {
    expect(ids(planFold([grantToken(), grantBridge(), send()]))).toEqual(["grant-token+grant-bridge", "send"]);
  });
  it("one grant alone is not a fold; with the fund move ahead of it, it is", () => {
    expect(ids(planFold([grantBridge(), send()]))).toEqual(["grant-bridge", "send"]);
    expect(ids(planFold([fundMove(), grantBridge(), send()]))).toEqual(["fund-move+grant-bridge", "send"]);
  });
  it("a Move's token account rides ahead of its transfer", () => {
    expect(ids(planFold([tokenAccount(), move()]))).toEqual(["create-token-account+move-to-wallet"]);
    expect(ids(planFold([move()]))).toEqual(["move-to-wallet"]);
  });
  it("a send alone, an EVM wallet's steps and any other shape stay as they are", () => {
    const evm = (id: string): StepView => ({ ...rome(id), kind: "evm-tx" });
    expect(ids(planFold([send()]))).toEqual(["send"]);
    expect(ids(planFold([evm("grant-bridge"), evm("grant-token"), evm("send")]))).toEqual(["grant-bridge", "grant-token", "send"]);
    expect(ids(planFold([rome("create-token"), rome("record-token")]))).toEqual(["create-token", "record-token"]);
    expect(ids(planFold([rome("migrate-legacy"), tokenAccount(), move()]))).toEqual(["migrate-legacy", "create-token-account+move-to-wallet"]);
    expect(planFold([])).toEqual([]);
  });
  it("keeps every step, once, in order", () => {
    const steps = [fundMove(), grantToken(), grantBridge(), send()];
    expect(isPlanOf(planFold(steps), steps)).toBe(true);
    expect(isPlanOf(singly(steps), steps)).toBe(true);
    expect(isPlanOf([steps], steps)).toBe(true);
    expect(isPlanOf([steps.slice(1)], steps)).toBe(false);
    expect(isPlanOf([[steps[1]!], [steps[0]!], ...steps.slice(2).map((s) => [s])], steps)).toBe(false);
    expect(isPlanOf([[], ...steps.map((s) => [s])], steps)).toBe(false);
  });
});

const quote = (steps: StepView[]): QuoteView => ({
  direction: "out", amount: "100", token: { address: "0xaa", symbol: "wSOL", decimals: 9, originNetwork: 7, originToken: "0xaa" },
  source: { networkId: 7, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, sourceGas: null, claimCost: null, unavailable: {}, steps, etaSeconds: null, stale: false,
});
const transfer: TransferView = { id: "t-1", status: "sent" };

function runner(steps: StepView[], foldImpl: StepFold | undefined, over: Partial<StepSigners> = {}) {
  const log: string[] = [];
  const states: RunState[] = [];
  const signers: StepSigners = {
    evmTx: vi.fn(async (s) => { log.push(`evm:${s.id}`); return `0xhash-${s.id}`; }),
    romeCall: vi.fn(async (s) => { log.push(`rome:${s.id}`); return `0xhash-${s.id}`; }),
    solanaInstructions: vi.fn(async (s) => { log.push(`sol:${s.id}`); }),
    ...(foldImpl ? { fold: foldImpl } : {}),
    ...over,
  };
  const record = vi.fn(async () => transfer);
  const deps: RunDeps = { requote: async () => quote(steps), shownFee: () => null, todo: async (s) => s, signers, record, wallets: () => ({ evm: null, solana: "SoLaNa" }), onState: (s) => states.push(s) };
  return { run: createRunner(deps), log, states, signers, record };
}
const folding = (run: StepFold["run"]): StepFold => ({ plan: async (steps) => planFold(steps), run });
const first4 = () => [fundMove(), grantToken(), grantBridge(), send()];

describe("the runner with the fold", () => {
  it("signs a folded group as one prompt: a first send is 2 prompts, not 4, and the send's hash is the one recorded", async () => {
    const groupRun = vi.fn(async (group: StepView[]): Promise<GroupResult> => ({ folded: true, hash: group.some((s) => s.id === "send") ? "0xfolded" : "0xgrants" }));
    const r = runner(first4(), folding(groupRun));
    await r.run.start();
    expect(groupRun).toHaveBeenCalledTimes(1);
    expect(groupRun.mock.calls[0]![0].map((s) => s.id)).toEqual(["fund-move", "grant-token", "grant-bridge"]);
    // the send is its own prompt, signed after the group, with every step before it as `earlier`
    expect(r.log).toEqual(["rome:send"]);
    expect((r.signers.romeCall as ReturnType<typeof vi.fn>).mock.calls[0]![1].map((s: StepView) => s.id)).toEqual(["fund-move", "grant-token", "grant-bridge"]);
    expect(r.record).toHaveBeenCalledWith({ networkId: 7, txHash: "0xhash-send", wallets: { evm: null, solana: "SoLaNa" } });
    const signing = r.states.filter((s) => s.kind === "signing" && s.phase === "ready") as Extract<RunState, { kind: "signing" }>[];
    expect(signing.map((s) => `${s.index}/${s.total} ${s.label}`)).toEqual(["1/2 label grant-bridge", "2/2 label send"]);
    expect(r.states.at(-1)).toEqual({ kind: "sent", transfer });
  });
  it("a steady send is one prompt: the top-up and the send in one transaction, and its hash is what is recorded", async () => {
    const groupRun = vi.fn(async (): Promise<GroupResult> => ({ folded: true, hash: "0xfolded" }));
    const r = runner([fundMove(), send()], folding(groupRun));
    await r.run.start();
    expect(r.log).toEqual([]);
    expect(groupRun).toHaveBeenCalledWith([expect.objectContaining({ id: "fund-move" }), expect.objectContaining({ id: "send" })], expect.anything(), [], expect.anything());
    expect(r.record).toHaveBeenCalledWith({ networkId: 7, txHash: "0xfolded", wallets: { evm: null, solana: "SoLaNa" } });
    expect(r.states.filter((s) => s.kind === "signing" && s.phase === "ready")).toHaveLength(1);
  });
  it("a group refused before the wallet is asked is signed step by step, exactly as without the fold, and the count follows", async () => {
    const refused = vi.fn(async (): Promise<GroupResult> => ({ folded: false }));
    const r = runner([fundMove(), send()], folding(refused));
    await r.run.start();
    expect(r.log).toEqual(["sol:fund-move", "rome:send"]);
    expect((r.signers.romeCall as ReturnType<typeof vi.fn>).mock.calls[0]![1].map((s: StepView) => s.id)).toEqual(["fund-move"]);
    const signing = r.states.filter((s) => s.kind === "signing" && s.phase === "ready") as Extract<RunState, { kind: "signing" }>[];
    expect(signing.map((s) => `${s.index}/${s.total}`)).toEqual(["1/1", "1/2", "2/2"]);
    expect(r.states.at(-1)).toEqual({ kind: "sent", transfer });
  });
  it("with no fold on the signers, or a plan that every step is on its own, the run is the old run", async () => {
    const plain = runner(first4(), undefined);
    await plain.run.start();
    const off = runner(first4(), { plan: async (s) => singly(s), run: vi.fn() });
    await off.run.start();
    expect(plain.log).toEqual(["sol:fund-move", "rome:grant-token", "rome:grant-bridge", "rome:send"]);
    expect(off.log).toEqual(plain.log);
    expect(off.states).toEqual(plain.states);
    expect((off.signers.fold!.run as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });
  it("a plan that throws or does not hold the steps is not used", async () => {
    const bad: StepFold = { plan: async () => { throw new Error("boom"); }, run: vi.fn() };
    const wrong: StepFold = { plan: async (s) => [s.slice(1)], run: vi.fn() };
    for (const f of [bad, wrong]) {
      const r = runner(first4(), f);
      await r.run.start();
      expect(r.log).toEqual(["sol:fund-move", "rome:grant-token", "rome:grant-bridge", "rome:send"]);
      expect(f.run).not.toHaveBeenCalled();
    }
    expect(await planSteps({ evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn() }, first4())).toHaveLength(4);
  });
  it("a folded send that may have landed is not offered again: the hash is recorded and the line says it is on its way", async () => {
    const r = runner([fundMove(), send()], folding(async () => { throw new PossiblySent("0xmaybe"); }));
    await r.run.start();
    expect(r.record).toHaveBeenCalledWith(expect.objectContaining({ txHash: "0xmaybe" }));
    const last = r.states.at(-1)!;
    expect(last.kind).toBe("sent");
  });
  it("a folded send that may have landed with no hash is told as on its way, and the form does not offer it again", async () => {
    const r = runner([fundMove(), send()], folding(async () => { throw new PossiblySent(null); }));
    await r.run.start();
    expect(r.record).not.toHaveBeenCalled();
    expect(r.states.at(-1)).toMatchObject({ kind: "failed", sent: true });
    expect((r.states.at(-1) as { message: string }).message).toMatch(/may still be processing/);
  });
  it("a failure after the wallet is asked stops the run; a PossiblySent of the grants group is a plain failure", async () => {
    const r = runner(first4(), folding(async () => { throw new PossiblySent("0xx"); }));
    await r.run.start();
    expect(r.log).toEqual([]);
    expect(r.record).not.toHaveBeenCalled();
    expect(r.states.at(-1)!.kind).toBe("failed");
    const u = runner([fundMove(), send()], folding(async () => { throw new UserFacingError("The wallet said no."); }));
    await u.run.start();
    expect(u.states.at(-1)).toMatchObject({ kind: "failed", message: "The wallet said no." });
  });
});

describe("the signers' fold", () => {
  const add = { chainId: 200010, name: "Rome Hadrian", symbol: "USDC", decimals: 18, rpcUrl: "https://proxy.example" };
  const signers = (o: { path?: "one-signature" | "two-signature"; on?: boolean | (() => Promise<boolean>); wait?: WaitDeps } = {}) => {
    const on = o.on;
    const foldOn = typeof on === "function" ? on : async () => on ?? true;
    return browserSigners({ chainIdFor: () => 200010, addNetwork: () => add, mint: () => "Mint", callPath: async () => o.path ?? "one-signature", foldOn, ...(o.wait ? { wait: o.wait } : {}) });
  };
  beforeEach(() => {
    vi.resetAllMocks();
    lane.buildLaneCtx.mockResolvedValue({ ctx: true });
    fold.sendFoldedGroup.mockResolvedValue({ folded: true, hash: "0xh" });
  });

  it("groups only with the switch on AND the one-signature path; any other answer leaves every step on its own", async () => {
    const steps = first4();
    expect(ids(await signers().fold!.plan(steps))).toEqual(["fund-move+grant-token+grant-bridge", "send"]);
    expect(ids(await signers({ on: false }).fold!.plan(steps))).toEqual(["fund-move", "grant-token", "grant-bridge", "send"]);
    expect(ids(await signers({ path: "two-signature" }).fold!.plan(steps))).toEqual(["fund-move", "grant-token", "grant-bridge", "send"]);
    expect(ids(await signers({ on: async () => { throw new Error("down"); } }).fold!.plan(steps))).toEqual(["fund-move", "grant-token", "grant-bridge", "send"]);
  });
  it("reads no switch when there is nothing to group", async () => {
    const callPath = vi.fn(async () => "one-signature" as const);
    const foldOn = vi.fn(async () => true);
    const s = browserSigners({ chainIdFor: () => 200010, addNetwork: () => add, mint: () => "Mint", callPath, foldOn });
    await s.fold!.plan([send()]);
    await s.fold!.plan([grantBridge(), send()]);
    expect(callPath).not.toHaveBeenCalled();
    expect(foldOn).not.toHaveBeenCalled();
  });
  it("reads the API's solanaFold switch when the page gives no choice: on only for true exactly, off when it cannot be read", async () => {
    const answer = (body: unknown, ok = true) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: ok ? 200 : 500 })));
    const s = browserSigners({ chainIdFor: () => 200010, addNetwork: () => add, mint: () => "Mint" });
    const plans: string[][] = [];
    answer({ solanaCallPath: "one-signature", solanaFold: true });
    plans.push(ids(await s.fold!.plan([fundMove(), send()])));
    for (const body of [{ solanaCallPath: "one-signature", solanaFold: "true" }, { solanaCallPath: "one-signature" }, { solanaCallPath: "one-signature", solanaFold: false }]) {
      answer(body);
      plans.push(ids(await s.fold!.plan([fundMove(), send()])));
    }
    answer({}, false);
    plans.push(ids(await s.fold!.plan([fundMove(), send()])));
    vi.unstubAllGlobals();
    expect(plans).toEqual([["fund-move+send"], ["fund-move", "send"], ["fund-move", "send"], ["fund-move", "send"], ["fund-move", "send"]]);
  });
  it("sends a group through the lane with the chosen mint and the quote's amount, and waits for the steps ahead of the group, not for its own", async () => {
    const wait: WaitDeps = { rome: vi.fn(async () => 1000n), sleep: vi.fn(async () => undefined), now: () => 0 };
    const ahead = [rome("grant-token", { skipIf: { read: "evm-call", networkId: 7, to: "0xaa02", data: "0xdd", atLeast: "1000" } })];
    const group = [fundMove(), send()];
    expect(await signers({ wait }).fold!.run(group, { amount: "99" }, ahead)).toEqual({ folded: true, hash: "0xh" });
    expect(fold.sendFoldedGroup).toHaveBeenCalledWith({ ctx: true }, group, { mint: "Mint", amount: "99" }, expect.any(Function));
    const before = fold.sendFoldedGroup.mock.calls[0]![3] as () => Promise<void>;
    expect(wait.rome).not.toHaveBeenCalled();
    await before();
    expect(wait.rome).toHaveBeenCalledTimes(1);
    expect(wait.rome).toHaveBeenCalledWith("0xaa02", "0xdd");
  });
  it("passes a refusal through, and the wallet code is not asked for anything else", async () => {
    fold.sendFoldedGroup.mockResolvedValue({ folded: false });
    expect(await signers().fold!.run([fundMove(), send()], { amount: "1" }, [])).toEqual({ folded: false });
    expect(lane.sendRomeCall).not.toHaveBeenCalled();
    expect(lane.runSolanaStep).not.toHaveBeenCalled();
  });
});
