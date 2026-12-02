import { describe, expect, it } from "vitest";
import type { ChainView } from "../app/api";
import { message } from "./fixtures";
import { buildView } from "../errors/view";
import { ROW_IDS } from "../errors/rows";
import { SHARED } from "../errors/table";
import { asTransfer, groupMessages, isContract, merged, messageView, walletsOf } from "./model";

const chain = (networkId: number, kind: ChainView["kind"], name: string): ChainView => ({ networkId, name, kind, nativeSymbol: "ETH", etaSeconds: null, autoClaim: null });
const CHAINS = [chain(74, "rome", "Rome Hadrian"), chain(0, "ethereum", "Ethereum Sepolia")];

describe("isContract", () => {
  it("takes a 0x address of 40 hex digits, trimmed, in any letter case", () => {
    expect(isContract("0x67326ebaf507ac3990e0206f094fee20f2eebc1c")).toBe(true);
    expect(isContract("  0x67326EBAF507AC3990E0206F094FEE20F2EEBC1C ")).toBe(true);
  });
  it("refuses anything else: too short, no 0x, a Solana key, a word", () => {
    for (const s of ["", "0x1234", "67326ebaf507ac3990e0206f094fee20f2eebc1c", "znCKWdP8vzVyGxTpEzUpskTBbWif9xxzTMKWNiLx8g", "0xzz326ebaf507ac3990e0206f094fee20f2eebc1c"]) expect(isContract(s), s).toBe(false);
  });
});

describe("walletsOf", () => {
  it("lists each connected wallet, EVM first, and nothing when none is connected", () => {
    expect(walletsOf({ evm: "0xaa", solana: "Sol1" })).toEqual(["0xaa", "Sol1"]);
    expect(walletsOf({ evm: null, solana: "Sol1" })).toEqual(["Sol1"]);
    expect(walletsOf({ evm: null, solana: null })).toEqual([]);
  });
});

describe("merged", () => {
  it("is each message once, newest first", () => {
    const a = message({ id: "a", createdAt: "2026-11-01T00:00:00Z" });
    const b = message({ id: "b", createdAt: "2026-11-03T00:00:00Z" });
    const c = message({ id: "c", createdAt: "2026-11-02T00:00:00Z" });
    expect(merged([[a, b], [c, b]]).map((m) => m.id)).toEqual(["b", "c", "a"]);
    expect(merged([])).toEqual([]);
  });
});

describe("asTransfer", () => {
  it("reads as a message row of the record the claim button knows: no token, the value as the amount, the origin and the data hash", () => {
    const t = asTransfer(message({ value: "1000", claimAfter: 4 }), CHAINS);
    expect(t.token).toBeUndefined();
    expect(t).toMatchObject({ id: "m-1", status: "ready_to_claim", amount: "1000", recipient: "0x67326ebaf507ac3990e0206f094fee20f2eebc1c", direction: "in" });
    expect(t.message).toEqual({ origin: { networkId: 0, name: "Ethereum Sepolia", address: "0x5667b3700b4a021cc475157cbf3de2d756fae597" }, dataHash: `0x${"ab".repeat(32)}`, claimAfter: 4 });
  });
  it("has no claimAfter when the message waits for no token, and goes out when its destination is not the Rome chain", () => {
    const t = asTransfer(message({ source: { networkId: 74, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" } }), CHAINS);
    expect(t.direction).toBe("out");
    expect(t.message).not.toHaveProperty("claimAfter");
  });
});

describe("messageView: a failed message claim in the page's own words", () => {
  const params = { chain: "Rome Hadrian", sym: "USDC", short: "0x12…ab", step: "Claim" };
  it("words the refusals of the receiver and the chain for a message: the contract, what was not done, no tokens sentence", () => {
    expect(messageView(buildView("B7a", params)).message).toBe("The contract on Rome Hadrian would reject this message. Nothing was sent.");
    expect(messageView(buildView("B7b", params)).message).toBe("This message would fail on Rome Hadrian. Nothing was sent.");
    expect(messageView(buildView("B7c", params)).message).toBe("Rome Hadrian refuses this message right now.");
    expect(messageView(buildView("B7d", params)).message).toBe("This claim needs more than one Rome Hadrian transaction can carry, so it cannot be claimed as sent. Nothing was sent.");
    expect(messageView(buildView("C18b", params)).message).toBe("The contract on Rome Hadrian rejected this message.");
  });
  it("for a message with value into Rome, a MessageFailed refusal does not say the receiver rejects it (the cause may be Rome's one-track rule): the claim would fail, nothing was sent", () => {
    const value = { valueIntoRome: true };
    expect(messageView(buildView("B7a", params), value).message).toBe("The claim on Rome Hadrian would fail. Nothing was sent.");
    expect(messageView(buildView("C18b", params), value).message).toBe("The claim on Rome Hadrian failed.");
    for (const row of ["B7a", "C18b"] as const) expect(messageView(buildView(row, params), value).message, row).not.toMatch(/reject|refus|receiv|contract/i);
    // a message with no value, or one going anywhere else, keeps the receiver's words
    expect(messageView(buildView("B7a", params), { valueIntoRome: false }).message).toBe("The contract on Rome Hadrian would reject this message. Nothing was sent.");
    expect(messageView(buildView("B7a", params)).message).toBe("The contract on Rome Hadrian would reject this message. Nothing was sent.");
  });
  it("a B7b refusal reads as it always did, whatever its reason and with a message with value into Rome or not: the API has no escrow_short reason", () => {
    const line = "This message would fail on Rome Hadrian. Nothing was sent.";
    for (const reason of ["would_fail", "escrow_short", undefined]) {
      const p = { ...params, ...(reason && { reason }) };
      expect(messageView(buildView("B7b", p)).message, String(reason)).toBe(line);
      expect(messageView(buildView("B7b", p), { valueIntoRome: true }).message, String(reason)).toBe(line);
    }
  });
  it("the too-large refusal of a message has no Report action: the compute ceiling is a known limit, not a defect to report", () => {
    const view = messageView(buildView("B7d", params));
    expect(view.actions).not.toContain("report");
    expect(view.reportable).toBe(false);
    expect(buildView("B7d", params).reportable).toBe(true);
  });
  it("keeps what the table says about the row (retry, actions) and only changes the line", () => {
    const view = buildView("B7c", params);
    expect(messageView(view)).toEqual({ ...view, message: "Rome Hadrian refuses this message right now." });
  });
  it("no row reads 'Your tokens are safe in the bridge' through it, and the refusals say neither 'receiving' nor tokens", () => {
    for (const row of ROW_IDS) {
      const line = messageView(buildView(row, params)).message;
      expect(line, row).not.toContain(SHARED.SAFE_IN_BRIDGE);
    }
    for (const row of ["B7a", "B7b", "B7c", "B7d", "C18b"] as const) expect(messageView(buildView(row, params)).message, row).not.toMatch(/receiv|tokens/i);
  });
  it("leaves a row without the tokens sentence as the table has it", () => {
    const view = buildView("B9", params);
    expect(messageView(view)).toBe(view);
  });
});

describe("groupMessages", () => {
  const at = (id: string, status: ReturnType<typeof message>["status"], day: number) => message({ id, status, createdAt: `2026-11-0${day}T00:00:00Z` });
  it("puts the ready ones first, then the ones on the way, then the arrived, each newest first", () => {
    const ready = [at("r1", "ready_to_claim", 3), at("r2", "ready_to_claim", 5)];
    const all = [at("s1", "sent", 4), at("a1", "claimed", 1), at("c1", "certified", 2), at("a2", "received", 6), at("r1", "ready_to_claim", 3)];
    const g = groupMessages(all, ready);
    expect(g.ready.map((m) => m.id)).toEqual(["r2", "r1"]);
    expect(g.onTheWay.map((m) => m.id)).toEqual(["s1", "c1"]);
    expect(g.arrived.map((m) => m.id)).toEqual(["a2", "a1"]);
  });
  it("leaves a row that is in the ready read out of the other two groups, whatever the other read says of it", () => {
    const g = groupMessages([at("x", "sent", 1), at("y", "claimed", 2)], [at("x", "ready_to_claim", 1), at("y", "ready_to_claim", 2)]);
    expect(g.ready.map((m) => m.id)).toEqual(["y", "x"]);
    expect(g.onTheWay).toEqual([]);
    expect(g.arrived).toEqual([]);
  });
  it("keeps a ready row the ready read did not list (past its cap) among the ones on the way", () => {
    const g = groupMessages([at("late", "ready_to_claim", 1)], []);
    expect(g.onTheWay.map((m) => m.id)).toEqual(["late"]);
  });
  it("has three empty groups for nothing", () => {
    expect(groupMessages([], [])).toEqual({ ready: [], onTheWay: [], arrived: [] });
  });
});
