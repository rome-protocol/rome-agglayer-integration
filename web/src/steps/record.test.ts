import { afterEach, describe, expect, it, vi } from "vitest";
import { RETRY_BUDGET_MS, recordTransfer, showTransferInAddressBar, transferInAddressBar } from "./record";

const HASH = `0x${"ab".repeat(32)}`;
const input = { networkId: 7, txHash: HASH, wallets: { evm: "0xevm", solana: null } };
const row = { id: "t-1", status: "sent" };
const answer = (status: number, body: unknown) => ({ status, ok: status < 300, json: async () => body }) as unknown as Response;

/** A fetch that answers from a list, one answer per call, and the last one for every call after. */
const replies = (...list: (Response | Error)[]) => {
  let n = 0;
  return vi.fn(async () => { const r = list[Math.min(n++, list.length - 1)]!; if (r instanceof Error) throw r; return r; });
};

describe("telling the API about the send", () => {
  it("posts the source network, the hash and the wallets that are connected, and returns the created transfer", async () => {
    const f = replies(answer(201, { transfer: row }));
    const t = await recordTransfer(input, { fetch: f as never, sleep: async () => {} });
    expect(t).toEqual(row);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/v1/transfers");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ networkId: 7, txHash: HASH, wallets: { evm: "0xevm" } });
  });
  it("sends both wallets when both are connected, and none when neither is", async () => {
    const f = replies(answer(200, { transfer: row }));
    await recordTransfer({ ...input, wallets: { evm: "0xevm", solana: "Sol111" } }, { fetch: f as never, sleep: async () => {} });
    await recordTransfer({ ...input, wallets: { evm: null, solana: null } }, { fetch: f as never, sleep: async () => {} });
    const bodies = f.mock.calls.map((c) => JSON.parse((c as unknown as [string, RequestInit])[1].body as string));
    expect(bodies[0].wallets).toEqual({ evm: "0xevm", solana: "Sol111" });
    expect(bodies[1]).not.toHaveProperty("wallets");
  });
  it("takes a transfer that already existed (200) as done", async () => {
    expect(await recordTransfer(input, { fetch: replies(answer(200, { transfer: row })) as never, sleep: async () => {} })).toEqual(row);
  });
  it("tries again on 404 tx_not_found, waiting longer each time, until the transaction shows", async () => {
    const waits: number[] = [];
    const f = replies(answer(404, { error: "tx_not_found" }), answer(404, { error: "tx_not_found" }), answer(404, { error: "tx_not_found" }), answer(201, { transfer: row }));
    expect(await recordTransfer(input, { fetch: f as never, sleep: async (ms) => { waits.push(ms); } })).toEqual(row);
    expect(f).toHaveBeenCalledTimes(4);
    expect(waits).toEqual([1000, 2000, 3000]);
  });
  it("gives up after about a minute of 404s, with a line that says the tokens were sent", async () => {
    const waits: number[] = [];
    const f = replies(answer(404, { error: "tx_not_found" }));
    await expect(recordTransfer(input, { fetch: f as never, sleep: async (ms) => { waits.push(ms); } })).rejects.toThrow(/^Sent\./);
    const total = waits.reduce((a, b) => a + b, 0);
    expect(total).toBeLessThanOrEqual(RETRY_BUDGET_MS);
    expect(total).toBeGreaterThan(RETRY_BUDGET_MS - 6000);
    expect(f.mock.calls.length).toBe(waits.length + 1);
  });
  it("also tries again after a rate limit, a server fault and a network failure", async () => {
    const f = replies(answer(429, { error: "rate_limited" }), answer(503, {}), new Error("network down"), answer(201, { transfer: row }));
    expect(await recordTransfer(input, { fetch: f as never, sleep: async () => {} })).toEqual(row);
    expect(f).toHaveBeenCalledTimes(4);
  });
  it("stops at once on 400 bad_tx, and says the tokens were sent: it is only asked after the send landed", async () => {
    const f = replies(answer(400, { error: "bad_tx" }));
    const e = await recordTransfer(input, { fetch: f as never, sleep: async () => {} }).catch((x: unknown) => x as Error);
    expect((e as Error).message).toMatch(/^Sent\./);
    expect((e as Error).message).not.toMatch(/not a bridge send/);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("does not take an answer that is not a transfer as one", async () => {
    const f = replies(answer(201, { nope: true }), answer(201, { transfer: row }));
    expect(await recordTransfer(input, { fetch: f as never, sleep: async () => {} })).toEqual(row);
    expect(f).toHaveBeenCalledTimes(2);
  });
});

describe("the address bar", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (href: string) => {
    const replaceState = vi.fn();
    vi.stubGlobal("window", { location: { href }, history: { replaceState } });
    return replaceState;
  };
  it("gets ?transfer=<id>, keeping the path and what else is there", () => {
    const rs = stub("https://bridge.example/app?x=1#top");
    showTransferInAddressBar("t-1");
    expect(rs).toHaveBeenCalledWith(null, "", "/app?x=1&transfer=t-1#top");
  });
  it("replaces an earlier transfer id instead of adding a second", () => {
    const rs = stub("https://bridge.example/?transfer=old");
    showTransferInAddressBar("t-2");
    expect(rs).toHaveBeenCalledWith(null, "", "/?transfer=t-2");
  });
  it("is not a failure when the address bar cannot be changed", () => {
    vi.stubGlobal("window", { location: { href: "https://bridge.example/" }, history: { replaceState: () => { throw new Error("sandboxed"); } } });
    expect(() => showTransferInAddressBar("t-3")).not.toThrow();
  });
});

describe("the transfer named in the address bar", () => {
  const at = (href: string) => vi.stubGlobal("window", { location: { href } });
  afterEach(() => vi.unstubAllGlobals());
  it("is the ?transfer= id", () => {
    at("https://bridge.example/?transfer=7f3a-bc");
    expect(transferInAddressBar()).toBe("7f3a-bc");
  });
  it("is none when the link names none, or names something that is not an id", () => {
    at("https://bridge.example/");
    expect(transferInAddressBar()).toBeNull();
    at("https://bridge.example/?transfer=");
    expect(transferInAddressBar()).toBeNull();
    at("https://bridge.example/?transfer=" + encodeURIComponent("<script>"));
    expect(transferInAddressBar()).toBeNull();
    at("https://bridge.example/?transfer=" + "a".repeat(81));
    expect(transferInAddressBar()).toBeNull();
  });
});
