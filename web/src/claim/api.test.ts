import { describe, expect, it, vi } from "vitest";
import { ClaimError, loadClaim, reportFallback } from "./api";

const answer = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
const urlOf = (f: ReturnType<typeof answer>) => (f.mock.calls as unknown as [string, RequestInit][])[0]!;

describe("the claim steps request", () => {
  it("asks once, fresh, for the transfer's steps", async () => {
    const f = answer({ transfer: { id: "t/1", status: "ready_to_claim" }, steps: [{ id: "claim" }] });
    expect((await loadClaim("t/1", undefined, f as never)).steps).toEqual([{ id: "claim" }]);
    expect(f).toHaveBeenCalledTimes(1);
    expect(urlOf(f)[0]).toBe("/v1/transfers/t%2F1/claim");
    expect(urlOf(f)[1].cache).toBe("no-store");
  });
  it("names the Solana wallet for a move", async () => {
    const f = answer({ transfer: {}, steps: [] });
    await loadClaim("m1", "So11111111111111111111111111111111111111112", f as never);
    expect(urlOf(f)[0]).toBe("/v1/transfers/m1/claim?solanaWallet=So11111111111111111111111111111111111111112");
  });
  it("keeps the message of an answer with no steps", async () => {
    expect(await loadClaim("a", undefined, answer({ transfer: {}, steps: [], message: "Already claimed on Ethereum Sepolia." }) as never)).toMatchObject({ steps: [], message: "Already claimed on Ethereum Sepolia." });
  });
  it("throws the API's status, code and words for an error answer", async () => {
    await expect(loadClaim("a", undefined, answer({ error: "proof_not_ready", message: "Not ready." }, 409) as never)).rejects.toMatchObject({ status: 409, code: "proof_not_ready", message: "Not ready." });
    await expect(loadClaim("a", undefined, answer({ error: "rate_limited", message: "Slow down." }, 429) as never)).rejects.toBeInstanceOf(ClaimError);
    await expect(loadClaim("a", undefined, vi.fn(async () => new Response("<html>", { status: 502 })) as never)).rejects.toMatchObject({ status: 502, code: null });
  });
  it("rejects an answer that has no steps list", async () => {
    await expect(loadClaim("a", undefined, answer({ transfer: {} }) as never)).rejects.toThrow(/no steps/);
  });
});

describe("the two-approval report", () => {
  it("posts the kind, and only the kind, to the API", async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    await reportFallback("two-approvals", f as never);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = urlOf(f as never);
    expect(url).toBe("/v1/receive/fallback");
    expect(init.method).toBe("POST");
    expect(init.keepalive).toBe(true);
    expect(JSON.parse(init.body as string)).toEqual({ kind: "two-approvals" });
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    await reportFallback("two-signature", f as never);
    expect(JSON.parse((f.mock.calls[1] as unknown as [string, RequestInit])[1].body as string)).toEqual({ kind: "two-signature" });
  });
  it("never throws or waits on anything: a network failure, a refusal and a rate limit all end quietly", async () => {
    await expect(reportFallback("two-approvals", vi.fn(async () => { throw new TypeError("offline"); }) as never)).resolves.toBeUndefined();
    await expect(reportFallback("two-approvals", vi.fn(async () => new Response("{}", { status: 429 })) as never)).resolves.toBeUndefined();
    await expect(reportFallback("two-signature", vi.fn(() => { throw new Error("no fetch"); }) as never)).resolves.toBeUndefined();
  });
});
