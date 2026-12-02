// GET /v1/tokens/info: the name, symbol and decimals of the token at an address on an AggLayer chain, read through the backend's own node for that chain and kept, so the page needs no wallet and no network of its own to show a pasted token.
import { decodeFunctionData, encodeFunctionResult, parseAbi, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { createTokenInfoService, TOKEN_INFO_LIMIT } from "../src/api/tokeninfo.js";
import { CallReverted, type RouteReads } from "../src/routes/reader.js";
import { BOKUTO_ENV, XLAYER_ENV, fakeRegistry, makeApi, multiChainEnv } from "./api-helpers.js";

const TOKEN = "0x00000000000000000000000000000000000000E1";
const URL = (network: string, address: string) => `/v1/tokens/info?network=${network}&address=${address}`;
const stringAbi = parseAbi(["function name() view returns (string)", "function symbol() view returns (string)", "function decimals() view returns (uint8)"]);
const bytes32Abi = parseAbi(["function name() view returns (bytes32)", "function symbol() view returns (bytes32)"]);
const b32 = (s: string): Hex => `0x${Buffer.from(s).toString("hex").padEnd(64, "0")}`;

type Facts = { name: Hex | string; symbol: Hex | string; decimals: number | "revert" | "empty"; /** The token answers name and symbol as bytes32, like old tokens. */ bytes32?: boolean; down?: boolean };
/** A node whose token answers to name, symbol and decimals; every call is logged with the chain it went to. */
function node(facts: Facts) {
  const asked: { networkId: number; to: string; fn: string }[] = [];
  const reads: RouteReads = {
    async evmCall(networkId, call) {
      if (facts.down) throw new Error("the node did not answer");
      const fn = decodeFunctionData({ abi: stringAbi, data: call.data }).functionName;
      asked.push({ networkId, to: call.to, fn });
      if (fn === "decimals") {
        if (facts.decimals === "revert") throw new CallReverted("execution reverted");
        if (facts.decimals === "empty") return "0x";
        return encodeFunctionResult({ abi: stringAbi, functionName: "decimals", result: facts.decimals });
      }
      if (facts.bytes32) return encodeFunctionResult({ abi: bytes32Abi, functionName: fn as "name", result: (fn === "name" ? facts.name : facts.symbol) as Hex });
      return encodeFunctionResult({ abi: stringAbi, functionName: fn as "name", result: (fn === "name" ? facts.name : facts.symbol) as string });
    },
    async solanaAccountExists() { return false; },
  };
  return { reads, asked };
}
const setup = (facts: Facts, extra: Parameters<typeof makeApi>[0] = {}) => {
  const n = node(facts);
  return { ...makeApi({ reads: n.reads, warmRoutes: true, ...extra }), n };
};
const LINK: Facts = { name: "ChainLink Token", symbol: "LINK", decimals: 18 };

describe("the facts of a pasted token", () => {
  it("gives the name, symbol and decimals as the token's own chain says them, read through the node of that chain", async () => {
    const t = setup(LINK);
    const { status, body } = await t.get(URL("0", TOKEN));
    expect(status).toBe(200);
    expect(body).toEqual({ network: 0, address: TOKEN.toLowerCase(), name: "ChainLink Token", symbol: "LINK", decimals: 18 });
    expect(t.n.asked.map((c) => c.fn).sort()).toEqual(["decimals", "name", "symbol"]);
    expect(t.n.asked.every((c) => c.networkId === 0 && c.to === TOKEN.toLowerCase())).toBe(true);
  });

  it("is kept with the other reads: the same address again, in any letter case, asks no chain; a browser may keep it five minutes", async () => {
    const t = setup(LINK);
    await t.get(URL("0", TOKEN));
    const asked = t.n.asked.length;
    const again = await t.app.inject({ method: "GET", url: URL("0", TOKEN.toLowerCase()) });
    expect(again.statusCode).toBe(200);
    expect(again.headers["cache-control"]).toBe("public, max-age=300");
    expect(t.n.asked.length).toBe(asked);
  });

  it("asks the node of the chain it was pasted on: another chain's token is read there", async () => {
    const multi = setup(LINK, { registry: fakeRegistry(), env: multiChainEnv(XLAYER_ENV, BOKUTO_ENV) });
    const { status, body } = await multi.get(URL("39", TOKEN));
    expect(status).toBe(200);
    expect(body.network).toBe(39);
    expect(multi.n.asked.every((c) => c.networkId === 39)).toBe(true);
  });

  it("reads an old token that answers its name and symbol as bytes32 (MKR style)", async () => {
    const t = setup({ name: b32("Maker"), symbol: b32("MKR"), decimals: 18, bytes32: true });
    // The string read fails to decode on these answers; the bytes32 read is tried next.
    const { body } = await t.get(URL("0", TOKEN));
    expect(body).toMatchObject({ name: "Maker", symbol: "MKR", decimals: 18 });
  });

  it("names the token by its symbol when it gives no name, and leaves control characters and a long name out", async () => {
    const t = setup({ name: "", symbol: "ABC\u0000‮", decimals: 6 });
    expect((await t.get(URL("0", TOKEN))).body).toMatchObject({ name: "ABC", symbol: "ABC" });
    const long = setup({ name: "N".repeat(300), symbol: "S", decimals: 6 });
    expect((await long.get(URL("0", TOKEN))).body.name).toHaveLength(128);
  });

  it("says it is not a token when the address answers nothing, reverts, has no symbol or gives absurd places, and keeps that answer too", async () => {
    for (const facts of [{ name: "", symbol: "", decimals: "empty" }, { name: "X", symbol: "X", decimals: "revert" }, { name: "X", symbol: "", decimals: 6 }, { name: "X", symbol: "X", decimals: 200 }] as Facts[]) {
      const t = setup(facts);
      const first = await t.get(URL("0", TOKEN));
      expect(first.status).toBe(404);
      expect(first.body.error).toBe("not_a_token");
      const asked = t.n.asked.length;
      expect((await t.get(URL("0", TOKEN))).status).toBe(404);
      expect(t.n.asked.length).toBe(asked);
    }
  });

  it("makes no read for the zero address", async () => {
    const t = setup(LINK);
    expect((await t.get(URL("0", "0x0000000000000000000000000000000000000000"))).body.error).toBe("not_a_token");
    expect(t.n.asked).toEqual([]);
  });

  it("answers 503 when the chain's node cannot be asked (never 'not a token')", async () => {
    const t = setup({ ...LINK, down: true });
    const { status, body } = await t.get(URL("0", TOKEN));
    expect(status).toBe(503);
    expect(body.error).toBe("upstream_unavailable");
  });

  it("never lets a browser or a cache keep an error answer: only the success carries a cache life", async () => {
    const down = setup({ ...LINK, down: true });
    for (const url of [URL("0", TOKEN), URL("x", TOKEN), URL("0", "0x12"), URL("7", TOKEN)]) {
      const res = await down.app.inject({ method: "GET", url });
      expect(res.statusCode, url).toBeGreaterThanOrEqual(400);
      expect(res.headers["cache-control"], url).toBeUndefined();
    }
    const none = setup({ name: "", symbol: "", decimals: "empty" });
    const res = await none.app.inject({ method: "GET", url: URL("0", TOKEN) });
    expect(res.statusCode).toBe(404);
    expect(res.headers["cache-control"]).toBeUndefined();
  });

  it("refuses what is not a network, an address or an AggLayer chain we serve, reading nothing", async () => {
    const t = setup(LINK);
    expect((await t.get(URL("x", TOKEN))).body.error).toBe("bad_network");
    expect((await t.get(URL("0", "0x12"))).body.error).toBe("bad_address");
    expect((await t.get("/v1/tokens/info")).status).toBe(400);
    expect((await t.get(URL("7", TOKEN))).body.error).toBe("unknown_chain"); // Rome itself
    expect((await t.get(URL("4242", TOKEN))).body.error).toBe("unknown_chain");
    expect(t.n.asked).toEqual([]);
  });
});

describe("the limit on asking for a token's facts", () => {
  it("is the same as for where a token was born, and a client past it gets 429", async () => {
    expect(TOKEN_INFO_LIMIT).toEqual({ max: 120, windowMs: 60_000 });
    const svc = createTokenInfoService({ chains: {} as never, read: (async () => undefined) as never, cache: {} as never, romeNetworkId: 7, rateLimit: { max: 2, windowMs: 60_000, now: () => 0 } });
    expect([svc.allow("1.2.3.4"), svc.allow("1.2.3.4"), svc.allow("1.2.3.4"), svc.allow("5.6.7.8")]).toEqual([true, true, false, true]);
  });
});

describe("nameOf: the own name of a token on a Rome chain, for a transfer row the token list cannot name", () => {
  it("reads the symbol and decimals through the Rome node, kept like the facts of a pasted token", async () => {
    const t = setup({ name: "Born On Rome", symbol: "BOR", decimals: 6 });
    expect(await t.api.tokenInfo.nameOf(7, TOKEN)).toEqual({ symbol: "BOR", decimals: 6 });
    const asked = t.n.asked.length;
    expect(t.n.asked.every((c) => c.networkId === 7 && c.to === TOKEN.toLowerCase())).toBe(true);
    expect(await t.api.tokenInfo.nameOf(7, TOKEN.toLowerCase())).toEqual({ symbol: "BOR", decimals: 6 });
    expect(t.n.asked.length).toBe(asked);
  });
  it("is null, never an error, for a token that does not say or a node that does not answer", async () => {
    expect(await setup({ name: "x", symbol: "", decimals: 6 }).api.tokenInfo.nameOf(7, TOKEN)).toBeNull();
    expect(await setup({ name: "x", symbol: "X", decimals: 6, down: true }).api.tokenInfo.nameOf(7, TOKEN)).toBeNull();
  });
});
