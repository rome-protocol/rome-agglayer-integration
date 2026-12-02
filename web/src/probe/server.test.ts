import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { PROBE_USER_AGENT, createProbeServer } from "./server";
import type { Fetch } from "./net";

let server: Server | null = null;
afterEach(() => new Promise<void>((r) => { if (server) server.close(() => r()); else r(); server = null; }));

const upstream = () => {
  const calls: { url: string; method: string; body: string; ua: string | null }[] = [];
  const f: Fetch = (async (input: Parameters<Fetch>[0], init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", body: String(init?.body ?? ""), ua: new Headers(init?.headers).get("user-agent") });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
  }) as Fetch;
  return { calls, f };
};

async function start(o: { romeUrl?: string } = {}) {
  const up = upstream();
  server = createProbeServer({
    assets: { "/index.html": { type: "text/html", body: "<p>probe</p>" }, "/probe.js": { type: "text/javascript", body: "1" } },
    solanaUrl: "https://solana.example/key", apiUrl: "https://api.example", ...(o.romeUrl ? { romeUrl: o.romeUrl } : {}), fetchImpl: up.f,
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { ...up, base };
}
const post = (url: string, method: string) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }) });

describe("the probe server", () => {
  it("serves the page and its script, with a strict policy, and nothing else", async () => {
    const { base } = await start();
    const page = await fetch(`${base}/`);
    expect(await page.text()).toBe("<p>probe</p>");
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect((await fetch(`${base}/probe.js`)).status).toBe(200);
    expect((await fetch(`${base}/../../etc/passwd`)).status).toBe(404);
    expect((await fetch(`${base}/package.json`)).status).toBe(404);
  });

  it("forwards the blockhash read to the Solana endpoint, naming the project and not a person", async () => {
    const { base, calls } = await start();
    const res = await post(`${base}/rpc/solana`, "getLatestBlockhash");
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://solana.example/key");
    expect(calls[0]!.ua).toBe(PROBE_USER_AGENT);
    expect(PROBE_USER_AGENT).toContain("rome@romeprotocol.com");
  });

  it.each(["sendTransaction", "sendRawTransaction", "simulateTransaction", "getBalance", "requestAirdrop"])("refuses %s on the Solana forwarder and never calls the upstream", async (method) => {
    const { base, calls } = await start();
    expect((await post(`${base}/rpc/solana`, method)).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("refuses a batch that hides a send behind a read", async () => {
    const { base, calls } = await start();
    const res = await fetch(`${base}/rpc/solana`, { method: "POST", body: JSON.stringify([{ method: "getLatestBlockhash" }, { method: "sendTransaction" }]) });
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("a refusal names a fixed label, never the endpoint's host", async () => {
    const { base } = await start();
    const res = await fetch(`${base}/rpc/solana`, { method: "POST", body: JSON.stringify({ method: "sendTransaction" }) });
    const text = await res.text();
    expect(res.status).toBe(403);
    expect(text).toContain("the Solana endpoint");
    expect(text).not.toMatch(/example/);
  });

  it("forwards API reads under /v1/ as GET, and nothing else", async () => {
    const { base, calls } = await start();
    expect((await fetch(`${base}/v1/quote?amount=1&direction=out`)).status).toBe(200);
    expect(calls[0]!.url).toBe("https://api.example/v1/quote?amount=1&direction=out");
    expect(calls[0]!.method).toBe("GET");
    expect((await fetch(`${base}/v1/transfers`, { method: "POST", body: "{}" })).status).toBe(405);
    expect(calls).toHaveLength(1);
  });

  it("forwards the Rome proxy reads only when a proxy is set, and then only reads", async () => {
    const without = await start();
    expect((await post(`${without.base}/rpc/rome`, "eth_gasPrice")).status).toBe(405);
    expect(without.calls).toHaveLength(0);
    await new Promise<void>((r) => server!.close(() => r()));
    const { base, calls } = await start({ romeUrl: "https://rome.example/" });
    expect((await post(`${base}/rpc/rome`, "eth_gasPrice")).status).toBe(200);
    expect((await post(`${base}/rpc/rome`, "eth_sendRawTransaction")).status).toBe(403);
    expect(calls).toHaveLength(1);
    expect(await (await fetch(`${base}/probe/config`)).json()).toEqual({ rome: true });
  });

  it("refuses every other verb", async () => {
    const { base, calls } = await start();
    for (const method of ["PUT", "DELETE", "PATCH"]) expect((await fetch(`${base}/rpc/solana`, { method, body: "{}" })).status).toBe(405);
    expect(calls).toHaveLength(0);
  });
});
