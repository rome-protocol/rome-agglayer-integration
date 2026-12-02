import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";
import { READ_BURST, SEND_BURST, SIMULATE_BURST } from "./gate";

const JSON_TYPE = { "content-type": "application/json" };
const call = (body: unknown, headers: Record<string, string> = {}) => POST(new Request("http://localhost/rpc/solana", { method: "POST", headers: { ...JSON_TYPE, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }));
const rpc = (method: string) => ({ jsonrpc: "2.0", id: 1, method, params: [] });

describe("the Solana forwarder", () => {
  // The clock only moves forward between tests: the server keeps the switch for a few seconds across calls.
  let clock = Date.now();
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime((clock += 1_000_000));
    process.env["SOLANA_RPC_URL"] = "https://rpc.example.invalid/key";
  });
  afterEach(() => { delete process.env["SOLANA_RPC_URL"]; delete process.env["API_INTERNAL_URL"]; vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("forwards an allowed method to our endpoint, identified with the project contact", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 7 }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", f);
    const res = await call(rpc("getLatestBlockhash"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ result: 7 });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://rpc.example.invalid/key");
    expect((init.headers as Record<string, string>)["user-agent"]).toBe("solgate (rome@romeprotocol.com)");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a method the wallet flow does not use, so the endpoint is not an open relay", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    for (const method of ["requestAirdrop", "getProgramAccounts", "sendBundle"]) expect((await call(rpc(method))).status).toBe(403);
    expect(f).not.toHaveBeenCalled();
  });

  /** A fetch that answers the API's switch list for the server's reader and everything else as the Solana endpoint. */
  const withSwitches = (switches: unknown, status = 200) => {
    const upstream = vi.fn();
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith("/v1/switches")) return new Response(JSON.stringify(switches), { status });
      upstream(url, init);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: true } }), { status: 200 });
    });
    vi.stubGlobal("fetch", f);
    return upstream;
  };
  const callFrom = (ip: string, method: string) => POST(new Request("http://localhost/rpc/solana", { method: "POST", headers: { ...JSON_TYPE, "x-real-ip": ip }, body: JSON.stringify(rpc(method)) }));

  it("forwards the two read-only methods the wallet lane's compute sizing and blockhash check use, only while the wallet-fixes switch is on (with the guards)", async () => {
    process.env["API_INTERNAL_URL"] = "http://api.invalid:8080";
    await vi.advanceTimersByTimeAsync(10_000);
    const upstream = withSwitches({ solanaWalletGuards: true, solanaWalletFixes: true });
    for (const method of ["simulateTransaction", "isBlockhashValid", "getSignatureStatuses"]) expect((await call(rpc(method))).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(3);
  });

  it("switch OFF (or the guards off, or the API not answering, or no address for it): the list is exactly what it was, simulateTransaction and isBlockhashValid are refused and never reach the endpoint", async () => {
    process.env["API_INTERNAL_URL"] = "http://api.invalid:8080";
    for (const switches of [{ solanaWalletGuards: true, solanaWalletFixes: false }, { solanaWalletGuards: false, solanaWalletFixes: true }, { solanaWalletFixes: "true" }, {}]) {
      await vi.advanceTimersByTimeAsync(10_000);
      const upstream = withSwitches(switches);
      for (const method of ["simulateTransaction", "isBlockhashValid"]) expect((await call(rpc(method))).status).toBe(403);
      expect((await call(rpc("getSlot"))).status).toBe(200);
      expect(upstream).toHaveBeenCalledTimes(1);
    }
    await vi.advanceTimersByTimeAsync(10_000);
    const down = withSwitches({ solanaWalletGuards: true, solanaWalletFixes: true }, 500);
    expect((await call(rpc("simulateTransaction"))).status).toBe(403);
    expect(down).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    delete process.env["API_INTERNAL_URL"];
    const unset = withSwitches({ solanaWalletGuards: true, solanaWalletFixes: true });
    expect((await call(rpc("simulateTransaction"))).status).toBe(403);
    expect(unset).not.toHaveBeenCalled();
  });

  it("limits simulateTransaction per client address (X-Real-IP from the proxy): over the burst it answers 429 and does not reach the endpoint, another client is not affected, and the other methods are not counted", async () => {
    process.env["API_INTERNAL_URL"] = "http://api.invalid:8080";
    await vi.advanceTimersByTimeAsync(10_000);
    const upstream = withSwitches({ solanaWalletGuards: true, solanaWalletFixes: true });
    const statuses: number[] = [];
    for (let i = 0; i < SIMULATE_BURST + 2; i++) statuses.push((await callFrom("203.0.113.9", "simulateTransaction")).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(SIMULATE_BURST);
    expect(statuses.slice(SIMULATE_BURST)).toEqual([429, 429]);
    expect((await callFrom("203.0.113.10", "simulateTransaction")).status).toBe(200);
    expect((await callFrom("203.0.113.9", "getLatestBlockhash")).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(SIMULATE_BURST + 2);
  });

  it("takes only JSON: a plain-text or form post (what another site can send with no preflight) is refused and never reaches the endpoint", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    for (const type of ["text/plain;charset=UTF-8", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", ""]) {
      const res = await POST(new Request("http://localhost/rpc/solana", { method: "POST", headers: type ? { "content-type": type } : {}, body: JSON.stringify(rpc("getSlot")) }));
      expect(res.status, type).toBe(415);
    }
    expect(f).not.toHaveBeenCalled();
  });

  it("refuses a page of another site: Sec-Fetch-Site cross-site or same-site, or a foreign Origin; the app's own page, and a call with neither header, go through", async () => {
    process.env["AGGLAYER_PUBLIC_API_URL"] = "https://solgate.example";
    const f = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 7 }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    for (const h of [{ "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: "https://evil.example" }, { origin: "evil.example" }, { origin: "null" }]) expect((await call(rpc("getSlot"), h)).status, JSON.stringify(h)).toBe(403);
    expect(f).not.toHaveBeenCalled();
    for (const h of [{ "sec-fetch-site": "same-origin", origin: "https://solgate.example" }, { origin: "https://solgate.example" }, {}]) expect((await call(rpc("getSlot"), h)).status, JSON.stringify(h)).toBe(200);
    delete process.env["AGGLAYER_PUBLIC_API_URL"];
  });

  it("limits every method per client, not only simulations: over the burst it answers 429 without reaching the endpoint, and an IPv6 client counts by its /64", async () => {
    const upstream = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }), { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    const statuses: number[] = [];
    for (let i = 0; i < READ_BURST + 3; i++) statuses.push((await callFrom(`2001:db8:1:2:${i.toString(16)}::${i + 1}`, "getBlockHeight")).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(READ_BURST);
    expect(statuses.slice(READ_BURST)).toEqual([429, 429, 429]);
    expect(upstream).toHaveBeenCalledTimes(READ_BURST);
    expect((await callFrom("2001:db8:1:3::1", "getBlockHeight")).status).toBe(200);
    expect((await callFrom("203.0.113.77", "getBlockHeight")).status).toBe(200);
  });

  it("leaves a signed transaction out of the read limit: sendTransaction goes through with the reads used up, and takes nothing from them", async () => {
    const upstream = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }), { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    for (let i = 0; i < READ_BURST; i++) expect((await callFrom("198.51.100.5", "getBlockHeight")).status).toBe(200);
    expect((await callFrom("198.51.100.5", "getBlockHeight")).status).toBe(429);
    expect((await callFrom("198.51.100.5", "sendTransaction")).status).toBe(200);
    expect((await callFrom("198.51.100.5", "sendTransaction")).status).toBe(200);
    expect(upstream).toHaveBeenCalledTimes(READ_BURST + 2);
  });

  it("counts a signed transaction in a send bucket of its own: past SEND_BURST sends a client gets 429 and nothing more reaches the endpoint; the reads and another client are untouched", async () => {
    const upstream = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }), { status: 200 }));
    vi.stubGlobal("fetch", upstream);
    for (let i = 0; i < SEND_BURST; i++) expect((await callFrom("198.51.100.20", "sendTransaction")).status).toBe(200);
    expect((await callFrom("198.51.100.20", "sendTransaction")).status).toBe(429);
    expect(upstream).toHaveBeenCalledTimes(SEND_BURST);
    expect((await callFrom("198.51.100.20", "getBlockHeight")).status).toBe(200);
    expect((await callFrom("198.51.100.21", "sendTransaction")).status).toBe(200);
    await vi.advanceTimersByTimeAsync(6_000);
    expect((await callFrom("198.51.100.20", "sendTransaction")).status).toBe(200);
  });

  it("forwards to its own endpoint (SOLANA_RPC_PROXY_URL) when one is set, and to the shared one (SOLANA_RPC_URL) when it is not", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 1 }), { status: 200 }));
    vi.stubGlobal("fetch", f);
    await call(rpc("getSlot"));
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe("https://rpc.example.invalid/key");
    process.env["SOLANA_RPC_PROXY_URL"] = "https://proxy.example.invalid/own";
    try {
      await call(rpc("getSlot"));
      expect((f.mock.calls[1] as unknown as [string])[0]).toBe("https://proxy.example.invalid/own");
      delete process.env["SOLANA_RPC_URL"];
      await call(rpc("getSlot"));
      expect((f.mock.calls[2] as unknown as [string])[0]).toBe("https://proxy.example.invalid/own");
    } finally {
      delete process.env["SOLANA_RPC_PROXY_URL"];
    }
  });

  it("spends a simulation only once the read limit has passed: a read refused for the limit leaves the simulations as they were", async () => {
    process.env["API_INTERNAL_URL"] = "http://api.invalid:8080";
    await vi.advanceTimersByTimeAsync(10_000);
    const upstream = withSwitches({ solanaWalletGuards: true, solanaWalletFixes: true });
    for (let i = 0; i < READ_BURST; i++) expect((await callFrom("198.51.100.6", "getBlockHeight")).status).toBe(200);
    for (let i = 0; i < SIMULATE_BURST + 2; i++) expect((await callFrom("198.51.100.6", "simulateTransaction")).status).toBe(429);
    expect(upstream).toHaveBeenCalledTimes(READ_BURST);
    // Reads come back at two a second (simulations at one in six seconds): a simulation then goes through, as none was spent by the refused calls.
    await vi.advanceTimersByTimeAsync(1000);
    expect((await callFrom("198.51.100.6", "simulateTransaction")).status).toBe(200);
  });

  it("refuses a batch, bad JSON and a body with no method", async () => {
    vi.stubGlobal("fetch", vi.fn());
    expect((await call([rpc("getBlockHeight")])).status).toBe(400);
    expect((await call("{")).status).toBe(400);
    expect((await call({ jsonrpc: "2.0", id: 1 })).status).toBe(400);
  });

  it("refuses a body far larger than any transaction", async () => {
    vi.stubGlobal("fetch", vi.fn());
    expect((await call({ ...rpc("sendTransaction"), params: ["x".repeat(40_000)] })).status).toBe(413);
  });

  it("says it is not configured when no endpoint is set", async () => {
    delete process.env["SOLANA_RPC_URL"];
    expect((await call(rpc("getBlockHeight"))).status).toBe(503);
  });

  it("answers 502 when the endpoint cannot be reached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    expect((await call(rpc("getBlockHeight"))).status).toBe(502);
  });

  it("refuses a declared size over the cap without reading the body", async () => {
    const req = { headers: new Headers({ ...JSON_TYPE, "content-length": "100000" }), text: () => { throw new Error("the body was read"); }, body: null } as unknown as Request;
    expect((await POST(req)).status).toBe(413);
  });

  it("stops reading a body with no declared size once it passes the cap", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const chunk = new TextEncoder().encode("x".repeat(16_384));
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(c) { pulled++; c.enqueue(chunk); if (pulled > 50) c.close(); } });
    const req = new Request("http://localhost/rpc/solana", { method: "POST", headers: JSON_TYPE, body: stream, duplex: "half" } as RequestInit);
    expect((await POST(req)).status).toBe(413);
    expect(pulled).toBeLessThan(10); // it did not drain the stream
  });
});
