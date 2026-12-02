import { describe, expect, it } from "vitest";
import { ProbeRefused, ROME_READ_METHODS, SOLANA_READ_METHODS, SEND_METHOD, guardedFetch, shapedFetch, type Fetch } from "./net";

const rpc = (method: string, params: unknown[] = []) => ({ method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
const recorder = (answer: unknown = { jsonrpc: "2.0", id: 1, result: "0x5" }) => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const inner: Fetch = (async (input: Parameters<Fetch>[0], init?: RequestInit) => {
    calls.push({ url: typeof input === "string" ? input : String(input), ...(init ? { init } : {}) });
    return new Response(JSON.stringify(answer), { status: 200, headers: { "content-type": "application/json" } });
  }) as Fetch;
  return { calls, inner };
};

describe("guardedFetch: reads only, and nothing that sends", () => {
  it("lets a listed read through", async () => {
    const { calls, inner } = recorder();
    await guardedFetch(inner, { methods: SOLANA_READ_METHODS })("https://solana.example/", rpc("getLatestBlockhash"));
    expect(calls).toHaveLength(1);
  });

  it.each(["sendTransaction", "sendRawTransaction", "eth_sendRawTransaction", "eth_sendTransaction", "sendBundle", "requestAirdrop", "relayTransaction", "submitTransaction", "SENDTRANSACTION"])("refuses %s before anything leaves", async (method) => {
    const { calls, inner } = recorder();
    await expect(guardedFetch(inner, { methods: [method] })("https://x.example/", rpc(method))).rejects.toBeInstanceOf(ProbeRefused);
    await expect(guardedFetch(inner, { methods: [...SOLANA_READ_METHODS, ...ROME_READ_METHODS] })("https://x.example/", rpc(method))).rejects.toBeInstanceOf(ProbeRefused);
    expect(calls).toHaveLength(0);
  });

  it("refuses a read that is not on the list, a batch with one bad method, a body that is not JSON-RPC and a verb other than GET and POST", async () => {
    const { calls, inner } = recorder();
    const f = guardedFetch(inner, { methods: SOLANA_READ_METHODS });
    await expect(f("https://x.example/", rpc("getBalance"))).rejects.toBeInstanceOf(ProbeRefused);
    await expect(f("https://x.example/", { method: "POST", body: JSON.stringify([{ method: "getLatestBlockhash" }, { method: "sendTransaction" }]) })).rejects.toBeInstanceOf(ProbeRefused);
    await expect(f("https://x.example/", { method: "POST", body: "not json" })).rejects.toBeInstanceOf(ProbeRefused);
    await expect(f("https://x.example/", { method: "PUT", body: "{}" })).rejects.toBeInstanceOf(ProbeRefused);
    await expect(f("https://x.example/", { method: "DELETE" })).rejects.toBeInstanceOf(ProbeRefused);
    expect(calls).toHaveLength(0);
  });

  it("allows a GET only under a listed path", async () => {
    const { calls, inner } = recorder();
    const f = guardedFetch(inner, { methods: [], allowGet: ["/v1/"] });
    await f("/v1/quote?x=1", { method: "GET" });
    await f("/v1/chains");
    await expect(f("/admin")).rejects.toBeInstanceOf(ProbeRefused);
    expect(calls).toHaveLength(2);
    await expect(guardedFetch(inner, { methods: [] })("/v1/chains")).rejects.toBeInstanceOf(ProbeRefused);
  });

  it("the read lists hold no sending method", () => {
    for (const m of [...SOLANA_READ_METHODS, ...ROME_READ_METHODS]) expect(m).not.toMatch(SEND_METHOD);
  });
});

describe("shapedFetch: the nonce Rome refuses and the funded address for discovery", () => {
  it("raises the account's next nonce so the call can never run", async () => {
    const { inner } = recorder({ jsonrpc: "2.0", id: 1, result: "0x5" });
    const res = await shapedFetch(inner, { nonceOffset: 1_000_000n })("https://rome.example/", rpc("eth_getTransactionCount", ["0xabc", "pending"]));
    expect(((await res.json()) as { result: string }).result).toBe(`0x${(1_000_005).toString(16)}`);
  });

  it("runs the account discovery as the funded address, leaving the call and the payer alone", async () => {
    const { calls, inner } = recorder();
    await shapedFetch(inner, { emulateFrom: "0xfunded" })("https://rome.example/", rpc("rome_emulateCallAccounts", [{ from: "0xsynthetic", to: "0xbridge", data: "0x01" }, "payer58"]));
    const sent = JSON.parse(String(calls[0]!.init!.body)) as { params: [Record<string, string>, string] };
    expect(sent.params[0]).toEqual({ from: "0xfunded", to: "0xbridge", data: "0x01" });
    expect(sent.params[1]).toBe("payer58");
  });

  it("runs the gas estimate as the funded address too, so the gas limit is the real send's", async () => {
    const { calls, inner } = recorder();
    await shapedFetch(inner, { emulateFrom: "0xfunded" })("https://rome.example/", rpc("eth_estimateGas", [{ from: "0xsynthetic", to: "0xbridge", data: "0x01" }]));
    const sent = JSON.parse(String(calls[0]!.init!.body)) as { params: [Record<string, string>] };
    expect(sent.params[0]).toEqual({ from: "0xfunded", to: "0xbridge", data: "0x01" });
  });

  it("changes nothing else, and nothing without a funded address", async () => {
    const { calls, inner } = recorder();
    const f = shapedFetch(inner, {});
    const body = rpc("rome_emulateCallAccounts", [{ from: "0xsynthetic" }, "p"]);
    await f("https://rome.example/", body);
    await f("https://rome.example/", rpc("eth_gasPrice"));
    await f("https://rome.example/", rpc("eth_estimateGas", [{ from: "0xsynthetic" }]));
    expect(calls[2]!.init!.body).toBe(rpc("eth_estimateGas", [{ from: "0xsynthetic" }]).body);
    expect(calls[0]!.init!.body).toBe(body.body);
    expect(calls[1]!.init!.body).toBe(rpc("eth_gasPrice").body);
  });
});
