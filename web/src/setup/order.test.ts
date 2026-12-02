// In book mode the setup's rows follow factory v2's order. v2 names only an adapter that is mapped, so the rows are begin, the bridge path (finish), then the name; the API lists
// the steps in that order and the page follows it. A setup someone else finished first has its name left to do. The same with SETUP_BY_SOLGATE off and on.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StepView } from "../app/api";
import { evmEligible, evmPending, solanaEligible } from "./fixtures";
import { rowsOf, signaturesOf, solgateSends } from "./model";
import { doRow, type RowDeps, type SetupCtx } from "./run";
import type { SetupAnswer } from "./api";

type Open = Extract<SetupAnswer, { open: true }>;
const step = (a: Open, id: "begin" | "metadata" | "finish" | "verify") => a.steps.find((s) => s.id === id)!;
const order = (a: Open, ids: ("begin" | "metadata" | "finish" | "verify")[], by?: "solgate"): Open => ({ ...a, steps: ids.map((id) => ({ ...step(a, id), ...(by && id !== "begin" && { by }) })) });

/** The answers factory v2 gives, for an EVM wallet: new (begin, finish, metadata), begun (finish, metadata), finished by someone and not named (metadata only, state set_up) and done. */
const v2New = order(evmEligible, ["begin", "finish", "metadata"]);
const v2Begun: Open = { ...order(evmPending, ["finish", "metadata"]) };
const v2Mapped: Open = { ...order(evmPending, ["metadata"]), state: "set_up" };
const v2Done: Open = { ...evmPending, state: "set_up", steps: [] };
const bySolgate = (a: Open): Open => order(a, a.steps.map((s) => s.id), "solgate");

const calls = (c: { signers: { evmTx: ReturnType<typeof vi.fn>; romeCall: ReturnType<typeof vi.fn> } }) => [...c.signers.evmTx.mock.calls, ...c.signers.romeCall.mock.calls].map((x) => (x[0] as StepView).id);
const ctx = (answer: Open): SetupCtx & { signers: { evmTx: ReturnType<typeof vi.fn>; romeCall: ReturnType<typeof vi.fn>; solanaInstructions: ReturnType<typeof vi.fn> } } => ({
  answer, wallet: `0x${"11".repeat(20)}`, token: { network: 0, address: `0x${"71".repeat(20)}` }, rome: { networkId: 1, name: "Rome Alpha", chainId: 100 },
  signers: { evmTx: vi.fn().mockResolvedValue("0xhash"), romeCall: vi.fn().mockResolvedValue("0xrome"), solanaInstructions: vi.fn() }, random: (n: number) => new Uint8Array(n).fill(7),
}) as never;
const deps = (c: ReturnType<typeof ctx>, reads: unknown[], again: unknown): RowDeps => ({ ctx: () => c, reload: vi.fn(async () => (reads.length ? reads.shift() : again) as never), sleep: async () => {}, alive: () => true, pollMs: 0, signed: new Set() });
beforeEach(() => vi.clearAllMocks());

describe("the rows follow the order the API lists the steps in", () => {
  it("is begin, the bridge path, then the name for a new setup in book mode; begin, the name, the bridge path as it always was", () => {
    expect(rowsOf(v2New).map((r) => r.id)).toEqual(["begin", "finish", "name"]);
    expect(rowsOf(evmEligible).map((r) => r.id)).toEqual(["begin", "name", "finish"]);
    expect(rowsOf(solanaEligible).map((r) => r.id)).toEqual(["begin", "finish", "name"]);
  });

  it("is the bridge path, then the name for a begun setup, and the name alone for one someone else finished", () => {
    expect(rowsOf(v2Begun).map((r) => r.id)).toEqual(["finish", "name"]);
    expect(rowsOf(v2Mapped).map((r) => r.id)).toEqual(["name"]);
  });

  it("keeps ending with the bridge path when the API lists no step for it, as before, and for a setup that is done", () => {
    expect(rowsOf({ ...evmEligible, steps: [] }).map((r) => r.id)).toEqual(["finish"]);
    expect(rowsOf(v2Done).map((r) => r.id)).toEqual(["finish"]);
    expect(rowsOf(evmPending).map((r) => r.id)).toEqual(["name", "finish"]);
  });

  it("counts a wallet's signatures by the rows it signs, in either order", () => {
    expect(signaturesOf(v2New, false)).toBe(3);
    expect(signaturesOf(bySolgate(v2New), false)).toBe(1);
    expect(solgateSends(bySolgate(v2New), "metadata")).toBe(true);
  });
});

describe("with SETUP_BY_SOLGATE off, an EVM wallet signs the bridge path first and then the name", () => {
  it("signs finish while the setup is pending, then metadata once the API shows the adapter mapped and not named", async () => {
    const c = ctx(v2Begun);
    await doRow("finish", deps(c, [], v2Begun), v2Begun);
    expect(calls(c)).toEqual(["setup-finish"]);
    await doRow("name", deps(c, [], v2Mapped), v2Begun);
    expect(calls(c)).toEqual(["setup-finish", "setup-metadata"]);
  });

  it("does not stop at a setup that reads set_up while its name is still a step: the name row signs it (a setup someone else finished first)", async () => {
    const c = ctx(v2Mapped);
    const d = deps(c, [], v2Mapped);
    expect(await doRow("name", d, v2Mapped)).toEqual(v2Mapped);
    expect(calls(c)).toEqual(["setup-metadata"]);
  });

  it("signs the name only once: Try again, or the API still showing the step, never signs it twice", async () => {
    const c = ctx(v2Mapped);
    const d = deps(c, [], v2Mapped);
    await doRow("name", d, v2Mapped);
    await doRow("name", d, v2Mapped);
    expect(calls(c)).toEqual(["setup-metadata"]);
  });

  it("the finish row of a setup that is already mapped signs nothing", async () => {
    const c = ctx(v2Begun);
    expect(await doRow("finish", deps(c, [], v2Mapped), v2Begun)).toEqual(v2Mapped);
    expect(calls(c)).toEqual([]);
  });

  it("a setup that is mapped and named is done for both rows: nothing is signed", async () => {
    const c = ctx(v2Done);
    await doRow("name", deps(c, [], v2Done), v2Done);
    await doRow("finish", deps(c, [], v2Done), v2Done);
    expect(calls(c)).toEqual([]);
  });
});

describe("with SETUP_BY_SOLGATE on, the name row waits for the name, not for the mapping", () => {
  const begun = bySolgate(v2Begun);
  const mapped = bySolgate(v2Mapped);

  it("the bridge path row waits until the setup is set up, and signs nothing", async () => {
    const c = ctx(begun);
    expect(await doRow("finish", deps(c, [begun, begun, mapped], mapped), begun)).toEqual(mapped);
    expect(calls(c)).toEqual([]);
  });

  it("the name row does not end at a setup that is mapped and not named yet: it waits until the metadata leaves the steps", async () => {
    const c = ctx(mapped);
    const reload = [mapped, mapped, v2Done];
    const d = deps(c, reload, v2Done);
    expect(await doRow("name", d, mapped)).toEqual(v2Done);
    expect(vi.mocked(d.reload).mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(calls(c)).toEqual([]);
  });
});
