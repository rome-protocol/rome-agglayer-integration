// The Report button's pieces: the body a report holds (and so what the sheet shows), and the call to the API.
import { describe, expect, it, vi } from "vitest";
import { buildView } from "../errors/view";
import { explain } from "../errors/explain";
import { ApiFailure, RowError } from "../errors/classes";
import { sendReport } from "./api";
import { NOTE_MAX, reportBody, reportRows } from "./model";

const TX = `0x${"ab".repeat(32)}`;

describe("the report body", () => {
  it("holds the row's code, the page and the Rome chain, and nothing else without a cause, a transaction or a note", () => {
    expect(reportBody(buildView("E4", {}), { chain: 7531, page: "abc123" }, "")).toEqual({ code: "E4", chain: "7531", page: "abc123" });
  });

  it("adds the cause id and the transaction only when they have the right shape, and the note cut to its limit on one line", () => {
    const view = { ...buildView("E1", {}), causeId: "nonce_too_low", tx: TX };
    expect(reportBody(view, { chain: 74, page: "v1" }, "  it\n failed  ")).toEqual({ code: "E1", cause: "nonce_too_low", chain: "74", page: "v1", tx: TX, note: "it failed" });
    expect(reportBody({ ...view, causeId: "has space", tx: "0x12" }, { chain: null, page: "" }, "")).toEqual({ code: "E1" });
    expect(Array.from(reportBody(view, { chain: 1, page: "p" }, "x".repeat(500)).note ?? "")).toHaveLength(NOTE_MAX);
  });

  it("never carries an address, a wallet or a browser detail: the body has only the six named fields, whatever the view holds", () => {
    const view = { ...buildView("E1", { wallet: "MetaMask", account: "0xabc", sym: "SOL" }, ["code -32603", "0x" + "11".repeat(20)]), causeId: "x", tx: TX };
    const body = reportBody(view, { chain: 1, page: "p" }, "n");
    expect(Object.keys(body).sort()).toEqual(["cause", "chain", "code", "note", "page", "tx"]);
    expect(JSON.stringify(body)).not.toMatch(/MetaMask|0xabc|-32603|1111111111/);
  });

  it("is shown in the sheet exactly: one row for each field it sends, and the time the server adds", () => {
    const body = reportBody({ ...buildView("E1", {}), causeId: "c1", tx: TX }, { chain: 7531, page: "p1" }, "");
    expect(reportRows(body)).toEqual([
      { label: "Problem", value: "E1" }, { label: "Cause", value: "c1" }, { label: "Chain", value: "7531" }, { label: "Page", value: "p1" }, { label: "Transaction", value: TX }, { label: "Time", value: "Added when it arrives" },
    ]);
  });
});

describe("the cause id", () => {
  it("is the API's code, a contract error's name or the wallet's own code, and absent for a row the page raised itself", () => {
    expect(explain(new ApiFailure(500, "upstream_unavailable", "x")).causeId).toBe("upstream_unavailable");
    expect(explain(Object.assign(new Error("rejected"), { code: 4100 })).causeId).toBe("code_4100");
    expect(explain(new RowError("A2")).causeId).toBeUndefined();
    expect(explain(new Error("kaboom")).causeId).toBeUndefined();
    expect(explain(new ApiFailure(500, "bad code!!", "x")).causeId).toBe("bad_code__");
  });
});

describe("sending", () => {
  const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it("posts the body as JSON to the API and reads sent and saved", async () => {
    const f = answer(200, { status: "sent", id: "x", seen: 1 });
    expect(await sendReport({ code: "E1", chain: "7531" }, f)).toBe("sent");
    const [url, init] = (f as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0]!;
    expect(url).toBe("/v1/reports");
    expect([init.method, init.headers, init.body]).toEqual(["POST", { "content-type": "application/json" }, '{"code":"E1","chain":"7531"}']);
    expect(await sendReport({ code: "E1" }, answer(200, { status: "saved" }))).toBe("saved");
  });
  it("reads a 429 as limited, and any other failure, or no answer, as failed", async () => {
    expect(await sendReport({ code: "E1" }, answer(429, {}))).toBe("limited");
    expect(await sendReport({ code: "E1" }, answer(500, {}))).toBe("failed");
    expect(await sendReport({ code: "E1" }, answer(404, {}))).toBe("failed");
    expect(await sendReport({ code: "E1" }, vi.fn(async () => { throw new Error("offline"); }) as unknown as typeof fetch)).toBe("failed");
  });
});
