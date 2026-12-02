import { describe, expect, it } from "vitest";
import { transfer } from "../status/fixtures";
import { countLabel, HISTORY_LIMIT, inFlight, pendingCounts, withMessages } from "./counts";
import type { HistoryState } from "./list";

const ready = (transfers: ReturnType<typeof transfer>[]): HistoryState => ({ kind: "ready", transfers, partial: false });
const move = transfer("claimed", { id: "m", direction: "in", toSolanaWallet: true });
const byHand = transfer("ready_to_claim", { id: "b" });
const sent = transfer("sent", { id: "s" });
const settled = transfer("settled", { id: "x" });
const claimed = transfer("claimed", { id: "c" });
const received = transfer("received", { id: "r" });

describe("the numbers on the Claim and Activity tabs", () => {
  it("Claim counts the transfers waiting for the person: ready to claim, or arrived and waiting to be moved", () => {
    const claim = ready([byHand, move, transfer("in_rome_account", { id: "i" })]);
    expect(pendingCounts(claim, ready([])).claim).toBe(3);
  });
  it("Claim never counts a transfer the record shows as done, even when the list still holds it", () => {
    expect(pendingCounts(ready([byHand, claimed, received]), ready([])).claim).toBe(1);
  });
  it("Activity counts the transfers not finished: sent, settling, ready, claimed but not yet in the wallet", () => {
    const activity = ready([sent, settled, byHand, move, claimed, received]);
    expect(pendingCounts(ready([]), activity).activity).toBe(4);
  });
  it("a ready transfer counts in both tabs", () => {
    expect(pendingCounts(ready([byHand]), ready([byHand]))).toMatchObject({ claim: 1, activity: 1 });
  });
  it("a list that is loading, failed or absent counts nothing, so no number shows", () => {
    for (const s of [{ kind: "none" }, { kind: "loading" }, { kind: "failed" }] as HistoryState[]) {
      expect(pendingCounts(s, s)).toMatchObject({ claim: 0, activity: 0 });
    }
  });
  it("a number is shown from 1; 0 shows none", () => {
    expect(countLabel(0, false)).toBeNull();
    expect(countLabel(1, false)).toBe("1");
    expect(countLabel(12, false)).toBe("12");
  });
  it("a full newest list with finished rows in it counts what it holds, with no plus", () => {
    const rows = [...Array.from({ length: 12 }, (_, i) => transfer("sent", { id: `u${i}` })), ...Array.from({ length: 8 }, (_, i) => transfer("received", { id: `r${i}` }))];
    const c = pendingCounts(ready([]), ready(rows));
    expect(c).toMatchObject({ activity: 12, activityMore: false });
    expect(countLabel(c.activity, c.activityMore)).toBe("12");
  });
  it("a list read at its cap says 'n+': more may wait past what was read", () => {
    const full = ready(Array.from({ length: HISTORY_LIMIT }, (_, i) => transfer("sent", { id: `f${i}` })));
    const c = pendingCounts(full, full);
    expect(c).toMatchObject({ activity: HISTORY_LIMIT, activityMore: true });
    expect(countLabel(c.activity, c.activityMore)).toBe("20+");
    expect(pendingCounts(ready([byHand]), ready([byHand])).activityMore).toBe(false);
  });
});

describe("'+' follows the list's next cursor", () => {
  const some = (n: number) => Array.from({ length: n }, (_, i) => transfer("sent", { id: `n${i}` }));
  it("a list the API says goes on counts 'n+', even when it holds fewer rows than the cap", () => {
    const c = pendingCounts(ready([]), { kind: "ready", transfers: some(12), partial: false, next: { a: "c1" } });
    expect(c).toMatchObject({ activity: 12, activityMore: true });
  });
  it("a full list the API says has ended counts exactly, with no plus", () => {
    const c = pendingCounts({ kind: "ready", transfers: some(HISTORY_LIMIT), partial: false, ended: true }, { kind: "ready", transfers: some(HISTORY_LIMIT), partial: false, ended: true });
    expect(c).toMatchObject({ activity: HISTORY_LIMIT, activityMore: false });
  });
  it("the row count is the fallback only when the list says nothing either way", () => {
    expect(pendingCounts(ready([]), ready(some(HISTORY_LIMIT))).activityMore).toBe(true);
    expect(pendingCounts(ready([]), ready(some(HISTORY_LIMIT - 1))).activityMore).toBe(false);
  });
});

describe("when the lists are read again", () => {
  it("while a transfer is on the network: sent, certified or settled", () => {
    for (const status of ["sent", "certified", "settled"] as const) expect(inFlight(ready([transfer(status, { id: status })])), status).toBe(true);
  });
  it("not while every row waits for the person or is done: ready to claim, ready to move, claimed, received", () => {
    const waitingOrDone = ready([byHand, move, transfer("in_rome_account", { id: "i" }), claimed, received]);
    expect(inFlight(waitingOrDone)).toBe(false);
    expect(inFlight(ready([]))).toBe(false);
  });
  it("again as soon as one row is on the network, whatever else is listed", () => {
    expect(inFlight(ready([byHand, move, sent]))).toBe(true);
  });
  it("not for a list that is not read", () => {
    for (const s of [{ kind: "none" }, { kind: "loading" }, { kind: "failed" }] as HistoryState[]) expect(inFlight(s)).toBe(false);
  });
});

describe("a row the page holds still to move (a split Receive's move failed here)", () => {
  const rec = { ...transfer("ready_to_claim", { id: "h" }), recording: true as const };
  const held = (t: { id: string }) => t.id === "h";
  it("counts on both tabs, like the row the page lists under Ready to claim, and a recording row not held still does not", () => {
    const c = pendingCounts(ready([rec, byHand]), ready([rec, byHand]), 0, held);
    expect(c).toMatchObject({ claim: 2, activity: 2 });
    expect(pendingCounts(ready([rec]), ready([rec]))).toMatchObject({ claim: 0, activity: 0 });
    expect(pendingCounts(ready([rec]), ready([rec]), 0, () => false)).toMatchObject({ claim: 0, activity: 0 });
  });
});

describe("the messages the wallet sent, in the Claim list (messagesScreens)", () => {
  const msg = (id: string, createdAt: string) => transfer("ready_to_claim", { id, createdAt, message: { origin: { networkId: 0, name: "Ethereum Sepolia", address: "0x1" }, dataHash: "0x" } });
  it("withMessages adds the rows the list does not hold, newest first, each once: the list's own copy of a row wins", () => {
    const own = { ...msg("both", "2026-11-02T00:00:00Z"), recipient: "0xlist" };
    const list = ready([own, transfer("ready_to_claim", { id: "t", createdAt: "2026-11-01T00:00:00Z" })]);
    const out = withMessages(list, [msg("both", "2026-11-02T00:00:00Z"), msg("in", "2026-11-03T00:00:00Z")]);
    expect(out.kind === "ready" && out.transfers.map((t) => t.id)).toEqual(["in", "both", "t"]);
    expect(out.kind === "ready" && out.transfers.find((t) => t.id === "both")?.recipient).toBe("0xlist");
  });
  it("keeps the list's own state: its cursor, and a list that is not read stays as it is", () => {
    const list: HistoryState = { kind: "ready", transfers: [], partial: false, next: { "0xaa": "C" } };
    expect(withMessages(list, [msg("in", "2026-11-03T00:00:00Z")])).toMatchObject({ next: { "0xaa": "C" } });
    for (const s of [{ kind: "none" }, { kind: "loading" }, { kind: "failed" }] as HistoryState[]) expect(withMessages(s, [msg("in", "2026-11-03T00:00:00Z")])).toEqual(s);
  });
  it("with no rows the list is returned as it was", () => {
    const list = ready([byHand]);
    expect(withMessages(list, [])).toBe(list);
  });
  it("the number counts each message once: an outbound one in both reads is one, an inbound one adds one", () => {
    const outbound = msg("out", "2026-11-02T00:00:00Z");
    const merged = withMessages(ready([outbound, byHand]), [msg("out", "2026-11-02T00:00:00Z"), msg("in", "2026-11-03T00:00:00Z")]);
    expect(pendingCounts(merged, ready([])).claim).toBe(3);
  });
  it("says 20+ when the messages read was at its cap", () => {
    expect(pendingCounts(ready([]), ready([]), 0, undefined, true).claimMore).toBe(true);
    expect(pendingCounts(ready([]), ready([]), 0, undefined, false).claimMore).toBe(false);
  });
});
