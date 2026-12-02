import { describe, expect, it } from "vitest";
import { chainsSeen, codeLines, lastSeen, newestOf, readyCount, toAsk } from "./contractModel";
import { message } from "./fixtures";

const NOW = Date.parse("2026-11-24T12:00:00.000Z");
const at = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString();

describe("chainsSeen", () => {
  it("names the source network of the rows sent from the address and the destination network of the rows sent to it, each once, in the order met", () => {
    const from = [message({ id: "a", source: { networkId: 74, name: "Rome Hadrian" } }), message({ id: "b", source: { networkId: 74, name: "Rome Hadrian" } })];
    const to = [message({ id: "c", destination: { networkId: 0, name: "Ethereum Sepolia" } }), message({ id: "d", destination: { networkId: 74, name: "Rome Hadrian" } })];
    expect(chainsSeen(from, to)).toEqual([{ networkId: 74, name: "Rome Hadrian" }, { networkId: 0, name: "Ethereum Sepolia" }]);
  });
  it("is empty when there are no rows", () => { expect(chainsSeen([], [])).toEqual([]); });
});

describe("readyCount and newestOf", () => {
  it("counts the rows sent to the address that are ready to claim", () => {
    expect(readyCount([message({ id: "a", status: "ready_to_claim" }), message({ id: "b", status: "claimed" }), message({ id: "c", status: "ready_to_claim" })])).toBe(2);
    expect(readyCount([])).toBe(0);
  });
  it("gives the newest time of both lists, or null", () => {
    expect(newestOf([message({ createdAt: at(30) })], [message({ createdAt: at(5) }), message({ createdAt: at(90) })])).toBe(at(5));
    expect(newestOf([], [])).toBeNull();
  });
});

describe("lastSeen", () => {
  it("is now under a minute, minutes up to an hour, then the app's own hours and days", () => {
    expect(lastSeen(at(0), NOW)).toBe("now");
    expect(lastSeen(at(3), NOW)).toBe("3 min ago");
    expect(lastSeen(at(59), NOW)).toBe("59 min ago");
    expect(lastSeen(at(120), NOW)).toBe("2 h ago");
    expect(lastSeen(at(60 * 48), NOW)).toBe("2 d ago");
    expect(lastSeen("nonsense", NOW)).toBe("");
  });
});

describe("codeLines", () => {
  it("says contract and handler as facts about the bytes", () => {
    expect(codeLines({ hasCode: true, hasHandler: true })).toEqual({ contract: "Contract", handler: "Has a message handler" });
    expect(codeLines({ hasCode: true, hasHandler: false })).toEqual({ contract: "Contract", handler: "No message handler in its code" });
    expect(codeLines({ hasCode: false, hasHandler: false })).toEqual({ contract: "No contract", handler: null });
  });
  it("says nothing for a null answer or none", () => {
    expect(codeLines({ hasCode: null, hasHandler: null })).toEqual({ contract: null, handler: null });
    expect(codeLines(null)).toEqual({ contract: null, handler: null });
    expect(codeLines(undefined)).toEqual({ contract: null, handler: null });
  });
});

describe("toAsk", () => {
  it("is the chains the address was seen on; none seen: the chains the form offers, at most 4", () => {
    expect(toAsk([{ networkId: 5, name: "x" }], [0, 1, 2])).toEqual([5]);
    expect(toAsk([], [0, 1, 2, 3, 4, 5])).toEqual([0, 1, 2, 3]);
    expect(toAsk([], [])).toEqual([]);
  });
});
