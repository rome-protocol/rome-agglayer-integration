import { describe, expect, it, vi } from "vitest";
import { HttpError } from "../app/api";
import { loadCodeFacts, loadMessages } from "./api";
import { message } from "./fixtures";

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status, headers }));

describe("loadMessages", () => {
  it("asks for the messages sent from an address, 20 at a time, and reads the page and its cursor", async () => {
    const f = answer(200, { items: [message()], next: "abc" });
    const page = await loadMessages("sender", "0xaa", null, f);
    expect(f).toHaveBeenCalledTimes(1);
    expect(String(f.mock.calls[0]![0])).toBe("/v1/messages?sender=0xaa&limit=20");
    expect(f.mock.calls[0]![1]).toMatchObject({ cache: "no-store" });
    expect(page.items).toHaveLength(1);
    expect(page.next).toBe("abc");
  });
  it("asks for the messages sent to a contract, and for the page after a cursor; the last page has no cursor", async () => {
    const f = answer(200, { items: [], next: null });
    const page = await loadMessages("receiver", "0xbb", "CUR", f);
    expect(String(f.mock.calls[0]![0])).toBe("/v1/messages?receiver=0xbb&limit=20&cursor=CUR");
    expect(page).toEqual({ items: [], next: null });
  });
  it("asks only for the messages that are ready to claim when told to (status=claimable), after a cursor too", async () => {
    const first = answer(200, { items: [], next: null });
    await loadMessages("sender", "0xaa", null, first, "claimable");
    expect(String(first.mock.calls[0]![0])).toBe("/v1/messages?sender=0xaa&limit=20&status=claimable");
    const second = answer(200, { items: [], next: null });
    await loadMessages("sender", "0xaa", "CUR", second, "claimable");
    expect(String(second.mock.calls[0]![0])).toBe("/v1/messages?sender=0xaa&limit=20&cursor=CUR&status=claimable");
  });
  it("fails with the API's status and code", async () => {
    const f = answer(429, { error: "rate_limited", message: "Slow down." }, { "retry-after": "7" });
    const err = await loadMessages("sender", "0xaa", null, f).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect(err).toMatchObject({ status: 429, code: "rate_limited" });
  });
  it("fails on an answer that is not a list", async () => {
    await expect(loadMessages("sender", "0xaa", null, answer(200, { nope: 1 }))).rejects.toThrow(/not a list/);
  });
});

describe("loadCodeFacts", () => {
  it("asks what the code at an address on a network says, and reads the two answers", async () => {
    const f = answer(200, { hasCode: true, hasHandler: false });
    expect(await loadCodeFacts(0, "0xaa", f)).toEqual({ hasCode: true, hasHandler: false });
    expect(String(f.mock.calls[0]![0])).toBe("/v1/messages/code?network=0&address=0xaa");
    expect(f.mock.calls[0]![1]).toMatchObject({ cache: "no-store" });
  });
  it("reads a null, or anything that is not a yes or a no, as not known", async () => {
    expect(await loadCodeFacts(7, "0xaa", answer(200, { hasCode: null, hasHandler: null }))).toEqual({ hasCode: null, hasHandler: null });
    expect(await loadCodeFacts(7, "0xaa", answer(200, { hasCode: "yes" }))).toEqual({ hasCode: null, hasHandler: null });
  });
  it("fails when the API does not answer it (the route is off, a limit, a bad request)", async () => {
    for (const status of [404, 429, 400, 503]) await expect(loadCodeFacts(0, "0xaa", answer(status, { error: "x" }))).rejects.toMatchObject({ status });
  });
});
