// "Rome" is whatever answers like a Rome proxy, not a list of chain ids; an undecided chain is treated as Rome for the creation rule (fail closed).
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createPublicClient, defineChain, http } from "viem";
import { ROME_PROBE_METHOD, probeRome, refuseGasLimitForRomeCreation, treatAsRome } from "../../src/rome-chain.ts";
import { fakeRequest } from "../helpers/rome.ts";

// A real viem client against a local server that answers the probe the way a node of each kind does, so the error shapes are viem's own.
type Mode = "rome" | "rome-result" | "anvil" | "geth" | "provider-refuses" | "http-500" | "garbage" | "hangs-up";
let server: Server | undefined;
afterEach(() => void server?.close());

async function node(mode: Mode, chainId: number) {
  const calls: string[] = [];
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (d: Buffer) => (body += d.toString()));
    req.on("end", () => {
      const { id, method } = JSON.parse(body) as { id: number; method: string };
      calls.push(method);
      const send = (o: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(o));
      if (method === "eth_chainId") return send({ jsonrpc: "2.0", id, result: `0x${chainId.toString(16)}` });
      if (method !== ROME_PROBE_METHOD) return send({ jsonrpc: "2.0", id, error: { code: -32601, message: "method not found" } });
      switch (mode) {
        case "rome": return send({ jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid params", data: "No more params" } });
        case "rome-result": return send({ jsonrpc: "2.0", id, result: { accounts: [] } });
        case "anvil": return send({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
        case "geth": return send({ jsonrpc: "2.0", id, error: { code: -32601, message: "the method rome_emulateCallAccounts does not exist/is not available" } });
        case "provider-refuses": return send({ jsonrpc: "2.0", id, error: { code: -32005, message: "method not allowed on this plan" } });
        case "http-500": return send({ error: "boom" }, 500);
        case "garbage": return res.writeHead(200).end("not json");
        case "hangs-up": return void req.socket.destroy();
      }
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const chain = defineChain({ id: chainId, name: "t", nativeCurrency: { name: "g", symbol: "G", decimals: 18 }, rpcUrls: { default: { http: [url] } } });
  return { pub: createPublicClient({ chain, transport: http(url, { retryCount: 0 }) }), calls };
}

describe("probeRome on a real client", () => {
  it.each([7531, 200010, 424242])("a Rome proxy (invalid params) is detected on chain %i, whatever its id", async (id) => {
    const n = await node("rome", id);
    expect(await probeRome(n.pub)).toBe("rome");
    expect(await treatAsRome(n.pub)).toBe(true);
  });

  it("a node that answers the Rome method with a result is Rome", async () => {
    expect(await probeRome((await node("rome-result", 7531)).pub)).toBe("rome");
  });

  it.each([31337, 1, 7531, 200010])("an anvil or geth style node (method not found) is not Rome on chain %i, even when it borrows a Rome chain's id", async (id) => {
    for (const mode of ["anvil", "geth"] as const) {
      const n = await node(mode, id);
      expect(await probeRome(n.pub)).toBe("not-rome");
      expect(await treatAsRome(n.pub)).toBe(false);
    }
  });

  it.each(["provider-refuses", "http-500", "garbage", "hangs-up"] as const)("a probe that fails (%s) is not decided, and is treated as Rome for the creation rule", async (mode) => {
    const n = await node(mode, 1);
    expect(await probeRome(n.pub)).toBe("unknown");
    expect(await treatAsRome(n.pub)).toBe(true);
  });

  it("a node that is down is not decided, and is treated as Rome", async () => {
    const n = await node("anvil", 1);
    server?.close();
    const down = createPublicClient({ transport: http(n.pub.transport.url as string, { retryCount: 0, timeout: 2000 }) });
    expect(await probeRome(down)).toBe("unknown");
    expect(await treatAsRome(down)).toBe(true);
  });

  it("asks once per client, with the Rome-only method and no parameters", async () => {
    const n = await node("rome", 7531);
    await probeRome(n.pub);
    await treatAsRome(n.pub);
    await probeRome(n.pub);
    expect(n.calls.filter((m) => m === ROME_PROBE_METHOD)).toHaveLength(1);
  });
});

describe("probeRome on the unit fakes", () => {
  it("a client with no request() is not decided and is treated as Rome", async () => {
    expect(await probeRome({})).toBe("unknown");
    expect(await treatAsRome({})).toBe(true);
  });
  it("answers per node kind", async () => {
    expect(await probeRome({ request: fakeRequest("rome") })).toBe("rome");
    expect(await probeRome({ request: fakeRequest("not-rome") })).toBe("not-rome");
    expect(await probeRome({ request: fakeRequest("refuses") })).toBe("unknown");
    expect(await probeRome({ request: fakeRequest("unreachable") })).toBe("unknown");
  });
});

describe("refuseGasLimitForRomeCreation", () => {
  it("refuses a --gas-limit on a Rome chain and says what to do", () => {
    expect(() => refuseGasLimitForRomeCreation("factory", 7531, 1_350_000n, true)).toThrow(/factory: --gas-limit is refused for a creation on a Rome chain \(chain 7531\).*Run without --gas-limit.*nothing sent/);
  });
  it("lets no --gas-limit and a non-Rome chain through", () => {
    expect(() => refuseGasLimitForRomeCreation("factory", 7531, undefined, true)).not.toThrow();
    expect(() => refuseGasLimitForRomeCreation("factory", 31337, 1_350_000n, false)).not.toThrow();
  });
});
