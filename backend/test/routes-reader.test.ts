import { describe, expect, it } from "vitest";
import { USER_AGENT } from "../src/aggkit/client.js";
import { createRegistrySource } from "../src/api/registry.js";
import { patAuth } from "../src/api/registry-auth.js";
import { testConfig } from "./net-env.js";
import { CallReverted, FinalizedRefused, NoNode, NodeRefused, NodeTransient, createReceiptReads, createRouteReads, retried } from "../src/routes/reader.js";

const KEYED = "https://node.example/v2/secret-key-123";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const reads = (answer: () => Response | Promise<Response>, seen: { url: string; init: RequestInit }[] = []) =>
  createRouteReads({
    rpcFor: async (id) => (id === 7 ? KEYED : null), solanaRpc: async () => KEYED,
    fetch: (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return answer();
    }) as unknown as typeof fetch,
  });

describe("route reads", () => {
  it("calls eth_call on the chain's node with the project's user agent", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const out = await reads(() => json({ jsonrpc: "2.0", id: 1, result: "0x01" }), seen).evmCall(7, { to: "0xab", data: "0x1234", from: "0xcd" });
    expect(out).toBe("0x01");
    expect(seen[0]?.url).toBe(KEYED);
    expect((seen[0]?.init.headers as Record<string, string>)["user-agent"]).toBe(USER_AGENT);
    expect(JSON.parse(seen[0]?.init.body as string)).toMatchObject({ method: "eth_call", params: [{ to: "0xab", data: "0x1234", from: "0xcd" }, "latest"] });
  });

  it("reads one contract's logs in one range, the latest block, and says nothing of the node when it refuses", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const log = { topics: ["0x01"], data: "0x02", blockNumber: "0x1", logIndex: "0x3" };
    // The block and the index in it come with a log, so events of two kinds can be put in order.
    expect(await reads(() => json({ jsonrpc: "2.0", id: 1, result: [log, { topics: [], data: "0x" }] }), seen).logs?.(7, { address: "0xab", topics: ["0x01"], fromBlock: 10, toBlock: 255 })).toEqual([{ topics: ["0x01"], data: "0x02", block: 1, index: 3 }, { topics: [], data: "0x" }]);
    expect(JSON.parse(seen[0]?.init.body as string)).toMatchObject({ method: "eth_getLogs", params: [{ address: "0xab", topics: ["0x01"], fromBlock: "0xa", toBlock: "0xff" }] });
    const refused = await reads(() => json({ error: { message: `no ${KEYED}` } })).logs?.(7, { address: "0xab", topics: [], fromBlock: 0, toBlock: 1 }).catch((e: Error) => e);
    expect(String(refused)).toMatch(/refused/);
    expect(String(refused)).not.toContain("secret-key");
    expect(await reads(() => json({ jsonrpc: "2.0", id: 1, result: "0x2a" })).blockNumber?.(7)).toBe(42);
  });

  it("gives the transaction of a log when the node names one that is a hash, and leaves it out otherwise", async () => {
    const hash = `0x${"ab".repeat(32)}`;
    const got = await reads(() => json({ jsonrpc: "2.0", id: 1, result: [{ topics: [], data: "0x", transactionHash: hash }, { topics: [], data: "0x", transactionHash: "0x12" }, { topics: [], data: "0x" }] })).logs?.(7, { address: "0xab", topics: [], fromBlock: 0, toBlock: 1 });
    expect(got).toEqual([{ topics: [], data: "0x", tx: hash }, { topics: [], data: "0x" }, { topics: [], data: "0x" }]);
  });

  it("reads the finalized block by its tag, and a refusal or an answer with no block is a FinalizedRefused that says nothing of the node", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    expect(await reads(() => json({ jsonrpc: "2.0", id: 1, result: { number: "0x1f4", hash: "0xab" } }), seen).finalizedBlock?.(7)).toBe(500);
    expect(JSON.parse(seen[0]?.init.body as string)).toMatchObject({ method: "eth_getBlockByNumber", params: ["finalized", false] });
    const refused = reads(() => json({ error: { code: -32602, message: `invalid block tag ${KEYED}` } })).finalizedBlock?.(7);
    await expect(refused).rejects.toBeInstanceOf(FinalizedRefused);
    await expect(refused).rejects.not.toThrow(/secret-key/);
    await expect(reads(() => json({ jsonrpc: "2.0", id: 1, result: null })).finalizedBlock?.(7)).rejects.toBeInstanceOf(FinalizedRefused);
    await expect(reads(() => json({ jsonrpc: "2.0", id: 1, result: { number: "nope" } })).finalizedBlock?.(7)).rejects.toBeInstanceOf(FinalizedRefused);
    // An outage is not a refusal.
    const outage = reads(() => json({}, 502)).finalizedBlock?.(7);
    await expect(outage).rejects.toThrow(/502/);
    await expect(outage).rejects.not.toBeInstanceOf(FinalizedRefused);
    await expect(reads(() => json({})).finalizedBlock?.(8)).rejects.toThrow(/no node/);
  });

  it("asks a node for the gas of a call and for its gas price, and says nothing of the node when it refuses", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    expect(await reads(() => json({ jsonrpc: "2.0", id: 1, result: "0x2ac4af3" }), seen).estimateGas?.(7, { to: "0xab", data: "0x1234", from: "0xcd" })).toBe(44_845_811n);
    expect(JSON.parse(seen[0]?.init.body as string)).toMatchObject({ method: "eth_estimateGas", params: [{ to: "0xab", data: "0x1234", from: "0xcd" }] });
    expect((seen[0]?.init.headers as Record<string, string>)["user-agent"]).toBe(USER_AGENT);
    // A call that reverts is an answer (the estimate cannot run); any other error is an outage.
    await expect(reads(() => json({ error: { code: 3, message: "execution reverted: no pending setup" } })).estimateGas?.(7, { to: "0xab", data: "0x" })).rejects.toBeInstanceOf(CallReverted);
    const refused = reads(() => json({ error: { code: -32005, message: `rate limited ${KEYED}` } })).estimateGas?.(7, { to: "0xab", data: "0x" });
    await expect(refused).rejects.toThrow(/refused/);
    await expect(refused).rejects.not.toThrow(/secret-key/);
    seen.length = 0;
    expect(await reads(() => json({ jsonrpc: "2.0", id: 1, result: "0x1954fc400" }), seen).gasPrice?.(7)).toBe(6_800_000_000n);
    expect(JSON.parse(seen[0]?.init.body as string)).toMatchObject({ method: "eth_gasPrice", params: [] });
    await expect(reads(() => json({ error: { message: "no" } })).gasPrice?.(7)).rejects.toThrow(/refused/);
    await expect(reads(() => json({ jsonrpc: "2.0", id: 1, result: "nope" })).gasPrice?.(7)).rejects.toThrow(/refused/);
    await expect(reads(() => json({})).gasPrice?.(8)).rejects.toThrow(/no node/);
  });

  it("tells a call the node refuses (-32000, not a revert) from an outage: only -32000 is a refusal, in a call and in an estimate", async () => {
    const call = (code: number) => reads(() => json({ error: { code, message: "Rome-EVM SDK error: Too many CU for atomic transaction are needed: 1400000" } })).evmCall(7, { to: "0xab", data: "0x" }).catch((e: unknown) => e);
    const gas = (code: number) => reads(() => json({ error: { code, message: "Rome-EVM SDK error: Too many CU for atomic transaction are needed: 1400000" } })).estimateGas?.(7, { to: "0xab", data: "0x" }).catch((e: unknown) => e);
    for (const ask of [call, gas]) {
      const refused = await ask(-32000);
      expect(refused).toBeInstanceOf(NodeRefused);
      expect((refused as NodeRefused).nodeMessage).toContain("Too many CU");
      for (const code of [-32005, -32007, -32603]) {
        const outage = await ask(code);
        expect(outage).toBeInstanceOf(Error);
        expect(outage).not.toBeInstanceOf(NodeRefused);
        expect(outage).not.toBeInstanceOf(NodeTransient);
        expect(outage).not.toBeInstanceOf(CallReverted);
      }
    }
  });

  it("says whether an address holds code: no for 0x and for zeros only, yes for any other byte, and an error for a node that refuses", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const code = (result: unknown) => reads(() => json({ jsonrpc: "2.0", id: 1, result }), seen).hasCode?.(7, "0xab");
    expect(await code("0x")).toBe(false);
    expect(await code("0x0000")).toBe(false);
    expect(await code("0x6080")).toBe(true);
    expect(await code("0x0001")).toBe(true);
    expect(JSON.parse(seen[0]?.init.body as string)).toMatchObject({ method: "eth_getCode", params: ["0xab", "latest"] });
    await expect(reads(() => json({ error: { code: -32000, message: "no" } })).hasCode?.(7, "0xab")).rejects.toThrow(/refused/);
    await expect(code("nope")).rejects.toThrow(/refused/);
    await expect(reads(() => json({})).hasCode?.(8, "0xab")).rejects.toThrow(/no node/);
  });

  it("tells a revert from an outage", async () => {
    await expect(reads(() => json({ error: { code: 3, message: "execution reverted: Token exists" } })).evmCall(7, { to: "0xab", data: "0x" })).rejects.toBeInstanceOf(CallReverted);
    const outage = reads(() => json({ error: { code: -32005, message: "rate limited" } })).evmCall(7, { to: "0xab", data: "0x" });
    await expect(outage).rejects.toThrow(/refused/);
    await expect(outage).rejects.not.toBeInstanceOf(CallReverted);
    await expect(reads(() => json({}, 502)).evmCall(7, { to: "0xab", data: "0x" })).rejects.toThrow(/502/);
  });

  // Rome's node answers an upstream (Solana RPC, 503) failure under load with the revert's own code 3 (the proxy log of 2026-11-10 23:49-23:54Z: code=3 "emulator (inproc) error:... AccountNotFound... 503 Service Temporarily Unavailable").
  it("reads an error code 3 that is not a revert as the node failing for a moment, never as a revert", async () => {
    for (const message of ["upstream request failed; details are in the proxy log", "Signer not found, or more than one signer was found", "rpc client error Error { request: None, kind: RpcError(ForUser(\"AccountNotFound: 503 Service Temporarily Unavailable\")) }"]) {
      const err = await reads(() => json({ error: { code: 3, message } })).evmCall(7, { to: "0xab", data: "0x" }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(NodeTransient);
      expect(err).not.toBeInstanceOf(CallReverted);
      const gas = await reads(() => json({ error: { code: 3, message } })).estimateGas?.(7, { to: "0xab", data: "0x" }).catch((e: unknown) => e);
      expect(gas).toBeInstanceOf(NodeTransient);
    }
    // A revert is told by its words, and keeps its data. The node's upstream failures carry an Error(string) payload too (measured on Hadrian under load): data is no sign of a revert.
    await expect(reads(() => json({ error: { code: 3, message: "execution reverted", data: "0x" } })).evmCall(7, { to: "0xab", data: "0x" })).rejects.toBeInstanceOf(CallReverted);
    const custom = await reads(() => json({ error: { code: 3, message: "execution reverted: custom error", data: "0x5ead8eb5" } })).evmCall(7, { to: "0xab", data: "0x" }).catch((e: unknown) => e);
    expect(custom).toBeInstanceOf(CallReverted);
    expect((custom as CallReverted).data).toBe("0x5ead8eb5");
    const withPayload = await reads(() => json({ error: { code: 3, message: "upstream request failed; details are in the proxy log", data: "0x08c379a0" + "00".repeat(40) } })).evmCall(7, { to: "0xab", data: "0x" }).catch((e: unknown) => e);
    expect(withPayload).toBeInstanceOf(NodeTransient);
  });

  it("tries a read again unless it was a revert", async () => {
    let n = 0;
    expect(await retried(async () => { if (++n < 3) throw new NodeTransient("x"); return "ok"; }, { waitMs: 0 })).toBe("ok");
    expect(n).toBe(3);
    n = 0;
    await expect(retried(async () => { n++; throw new NodeTransient("always"); }, { waitMs: 0 })).rejects.toThrow("always");
    expect(n).toBe(4);
    n = 0;
    await expect(retried(async () => { n++; throw new CallReverted("execution reverted"); }, { waitMs: 0 })).rejects.toBeInstanceOf(CallReverted);
    expect(n).toBe(1);
  });

  it("never puts a node URL in an error, and has no node for a chain it was not given", async () => {
    const down = reads(() => Promise.reject(new Error(`connect failed ${KEYED}`)));
    const err = await down.evmCall(7, { to: "0xab", data: "0x" }).catch((e: Error) => e);
    expect(String(err)).not.toContain("secret-key");
    await expect(reads(() => json({})).evmCall(99, { to: "0xab", data: "0x" })).rejects.toThrow(/no node/);
    const sol = await down.solanaAccountExists("x").catch((e: Error) => e);
    expect(String(sol)).not.toContain("secret-key");
  });

  it("reads whether a Solana account exists", async () => {
    expect(await reads(() => json({ result: { value: null } })).solanaAccountExists("x")).toBe(false);
    expect(await reads(() => json({ result: { value: { lamports: 1 } } })).solanaAccountExists("x")).toBe(true);
  });
});

describe("registry source for the routes", () => {
  it("reads contracts.json and the AggLayer record by chain directory", async () => {
    const urls: string[] = [];
    const source = createRegistrySource({ ref: "main", chainDir: "200010-hadrian", auth: patAuth("pat-for-tests"), fetch: (async (u: string) => (urls.push(u), json(u.endsWith("contracts.json") ? [] : {}))) as unknown as typeof fetch });
    await source.contracts();
    await source.agglayer();
    expect(urls).toEqual(["https://raw.githubusercontent.com/rome-protocol/registry/main/chains/200010-hadrian/contracts.json", "https://raw.githubusercontent.com/rome-protocol/registry/main/apps/agglayer/200010-hadrian.json"]);
  });
});

describe("chain config for the routes", () => {
  it("takes a node and a bridge per chain, and checks them", () => {
    const [c] = testConfig({ AGGLAYER_CHAINS_JSON: '[{"networkId":9,"name":"x","rpcUrl":"https://n.example","bridge":"0x00000000000000000000000000000000000000AB"}]' }).chains;
    expect(c).toMatchObject({ rpcUrl: "https://n.example", bridge: "0x00000000000000000000000000000000000000ab" });
    expect(() => testConfig({ AGGLAYER_CHAINS_JSON: '[{"networkId":9,"name":"x","rpcUrl":"ftp://n"}]' })).toThrow(/rpcUrl/);
    expect(() => testConfig({ AGGLAYER_CHAINS_JSON: '[{"networkId":9,"name":"x","bridge":"nope"}]' })).toThrow(/bridge/);
  });

  it("never publishes a chain's node URL: only the public proxy of the Rome chain (its registry rpcUrl) is given out", async () => {
    const { REGISTRY_CHAIN, makeApi } = await import("./api-helpers.js");
    const body = JSON.stringify((await makeApi().get("/v1/chains")).body);
    expect(body).toContain(REGISTRY_CHAIN.rpcUrl);
    expect(body.replaceAll(REGISTRY_CHAIN.rpcUrl, "")).not.toMatch(/node\.example|rpcUrl/);
  });
});

describe("receipt reads", () => {
  const receipts = (answer: () => Response, seen: { url: string; init: RequestInit }[] = []) =>
    createReceiptReads({ rpcFor: async (id) => (id === 7 ? KEYED : null), fetch: (async (url: string, init: RequestInit) => (seen.push({ url, init }), answer())) as unknown as typeof fetch });

  it("asks the chain's node for the receipt with the project's user agent; no result is null", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    expect(await receipts(() => json({ result: null }), seen).receipt(7, "0xab")).toBeNull();
    expect(await receipts(() => json({ result: { transactionHash: "0xab", status: "0x1", from: "0xcd", logs: [] } })).receipt(7, "0xab")).toMatchObject({ status: "0x1" });
    expect(JSON.parse(seen[0]?.init.body as string)).toMatchObject({ method: "eth_getTransactionReceipt", params: ["0xab"] });
    expect((seen[0]?.init.headers as Record<string, string>)["user-agent"]).toBe(USER_AGENT);
  });

  it("reads a block's time from the node (the deposit's own time); a missing or unreadable time is null, a refusal throws", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const at = await receipts(() => json({ result: { timestamp: "0x6554a1c0" } }), seen).blockTime!(7, "0x10");
    expect(at?.toISOString()).toBe(new Date(0x6554a1c0 * 1000).toISOString());
    expect(JSON.parse(seen[0]?.init.body as string)).toMatchObject({ method: "eth_getBlockByNumber", params: ["0x10", false] });
    expect((seen[0]?.init.headers as Record<string, string>)["user-agent"]).toBe(USER_AGENT);
    expect(await receipts(() => json({ result: null })).blockTime!(7, "0x10")).toBeNull();
    expect(await receipts(() => json({ result: { timestamp: "soon" } })).blockTime!(7, "0x10")).toBeNull();
    await expect(receipts(() => json({ error: { message: "x" } })).blockTime!(7, "0x10")).rejects.toThrow(/refused/);
    await expect(receipts(() => json({})).blockTime!(8, "0x10")).rejects.toBeInstanceOf(NoNode);
  });

  it("names no URL in an error, and says when a chain has no node", async () => {
    await expect(receipts(() => json({ error: { message: "x" } })).receipt(7, "0xab")).rejects.toThrow(/refused/);
    await expect(receipts(() => json({}, 502)).receipt(7, "0xab")).rejects.not.toThrow(/secret-key/);
    await expect(receipts(() => json({})).receipt(8, "0xab")).rejects.toBeInstanceOf(NoNode);
  });
});
