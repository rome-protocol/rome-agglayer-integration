import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadChains, loadSwitches, loadTokens, loadTransfer, loadWalletTransfers, resetApiCache } from "./api";

function jsonFetch(body: unknown, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

beforeEach(() => resetApiCache());

describe("session fetches", () => {
  it("fetches the token list once per session, however many screens ask", async () => {
    const f = jsonFetch({ tokens: [{ symbol: "TKN" }], stale: false });
    const [a, b] = await Promise.all([loadTokens(f as never), loadTokens(f as never)]);
    await loadTokens(f as never);
    expect(f).toHaveBeenCalledTimes(1);
    expect(a).toEqual([{ symbol: "TKN" }]);
    expect(b).toBe(a);
  });

  it("fetches the chain config once per session", async () => {
    const f = jsonFetch({ chains: [{ networkId: 0, name: "Ethereum" }], stale: false });
    await loadChains(f as never);
    await loadChains(f as never);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("leaves the browser's HTTP cache in charge: no cache override on the token list or chain config", async () => {
    const f = jsonFetch({ tokens: [], chains: [] });
    await loadTokens(f as never);
    await loadChains(f as never);
    for (const call of f.mock.calls as unknown as [string, RequestInit | undefined][]) {
      expect(call[1]?.cache).toBeUndefined();
    }
    expect((f.mock.calls as unknown as [string][])[0]?.[0]).toBe("/v1/tokens");
    expect((f.mock.calls as unknown as [string][])[1]?.[0]).toBe("/v1/chains");
  });

  it("does not remember a failure: the next ask tries again", async () => {
    const bad = jsonFetch({ error: "x" }, 503);
    await expect(loadTokens(bad as never)).rejects.toThrow(/503/);
    const good = jsonFetch({ tokens: [{ symbol: "TKN" }] });
    expect(await loadTokens(good as never)).toEqual([{ symbol: "TKN" }]);
  });

  it("reads the Solana call path: one-signature only when the answer says so exactly", async () => {
    expect((await loadSwitches(jsonFetch({ outbound: true, inbound: true, solanaCallPath: "one-signature" }) as never)).solanaCallPath).toBe("one-signature");
    for (const v of ["two-signature", "One-Signature", true, 1, undefined]) expect(await loadSwitches(jsonFetch({ outbound: true, inbound: true, solanaCallPath: v }) as never)).not.toHaveProperty("solanaCallPath");
    // bridgeLinks passes through only as the boolean true
    expect(await loadSwitches(jsonFetch({ outbound: true, inbound: true, bridgeLinks: true }) as never)).toHaveProperty("bridgeLinks", true);
    for (const v of ["true", 1, false, null, undefined]) expect(await loadSwitches(jsonFetch({ outbound: true, inbound: true, bridgeLinks: v }) as never), String(v)).not.toHaveProperty("bridgeLinks");
  });
  it("reads the switches fresh every time, never from a cache", async () => {
    const f = jsonFetch({ outbound: false, inbound: true });
    expect(await loadSwitches(f as never)).toEqual({ outbound: false, inbound: true });
    await loadSwitches(f as never);
    expect(f).toHaveBeenCalledTimes(2);
    for (const call of f.mock.calls as unknown as [string, RequestInit][]) expect(call[1].cache).toBe("no-store");
  });

  it("carries the theme switch only when it is on or a list of wallet hashes: off, missing or malformed is left out", async () => {
    expect(await loadSwitches(jsonFetch({ outbound: true, inbound: true, theme: "on" }) as never)).toEqual({ outbound: true, inbound: true, theme: "on" });
    expect(await loadSwitches(jsonFetch({ outbound: true, inbound: true, theme: { wallets: ["ab", "cd"] } }) as never)).toEqual({ outbound: true, inbound: true, theme: { wallets: ["ab", "cd"] } });
    for (const theme of ["off", undefined, null, true, "yes", { wallets: [1] }, { wallets: "ab" }, []]) expect(await loadSwitches(jsonFetch({ outbound: true, inbound: true, theme }) as never)).toEqual({ outbound: true, inbound: true });
  });

  it("rejects a switches answer that is not two yes/no values", async () => {
    await expect(loadSwitches(jsonFetch({ outbound: "yes" }) as never)).rejects.toThrow(/switches/);
  });
});

describe("transfer reads", () => {
  it("reads one transfer by id, fresh, and checks it is a transfer", async () => {
    const f = jsonFetch({ transfer: { id: "t/1", status: "certified" } });
    expect(await loadTransfer("t/1", f as never)).toEqual({ id: "t/1", status: "certified" });
    const [url, init] = (f.mock.calls as unknown as [string, RequestInit][])[0]!;
    expect(url).toBe("/v1/transfers/t%2F1");
    expect(init.cache).toBe("no-store");
    await expect(loadTransfer("x", jsonFetch({ transfer: { id: "x", status: "bogus" } }) as never)).rejects.toThrow(/not a transfer/);
  });
  it("tells a missing transfer from a fault by the status", async () => {
    await expect(loadTransfer("x", jsonFetch({ error: "no" }, 404) as never)).rejects.toMatchObject({ status: 404 });
    await expect(loadTransfer("x", jsonFetch({ error: "no" }, 503) as never)).rejects.toMatchObject({ status: 503 });
  });
  it("lists a wallet's transfers, 20 by default", async () => {
    const f = jsonFetch({ transfers: [{ id: "a", status: "sent" }, { nope: 1 }] });
    expect(await loadWalletTransfers("0xAb", 20, f as never)).toEqual([{ id: "a", status: "sent" }]);
    expect((f.mock.calls as unknown as [string][])[0]![0]).toBe("/v1/transfers?wallet=0xAb&limit=20");
    await expect(loadWalletTransfers("0xAb", 20, jsonFetch({}) as never)).rejects.toThrow(/list/);
  });
  it("asks only for the transfers that wait for the person with status=claimable", async () => {
    const f = jsonFetch({ transfers: [] });
    await loadWalletTransfers("0xAb", 20, f as never, "claimable");
    expect((f.mock.calls as unknown as [string][])[0]![0]).toBe("/v1/transfers?wallet=0xAb&limit=20&status=claimable");
  });
});
