// GET /v1/messages/code (tier 2): what the chain's own code says about an address, for the Look up card. Read-only; no state, no database; behind messagesScreens (on top of messages).
import { toFunctionSelector, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { HANDLER_SELECTOR, codeFactsOf } from "../src/api/codefacts.js";
import type { RouteReads } from "../src/routes/reader.js";
import type { TransferStore } from "../src/transfers/store.js";
import { makeApi } from "./api-helpers.js";

const ADDRESS = "0x00000000000000000000000000000000000000d1";
const WITH_HANDLER = `0x6080604052${HANDLER_SELECTOR}14610020578063deadbeef` as Hex;
const WITHOUT = "0x608060405260043610610020578063deadbeef14" as Hex;
const ON = { AGGLAYER_MESSAGES: "true", AGGLAYER_MESSAGES_SCREENS: "true" };

/** A message API with the code read faked: `codes` answers by "network:address", a missing key is a read that fails, and a network not in `nodes` has no node. */
function setup(codes: Record<string, Hex>, o: { env?: Record<string, string>; nodes?: number[]; limit?: { max: number; windowMs: number } } = {}) {
  const codeOf = vi.fn(async (networkId: number, address: string): Promise<string> => {
    if (!(o.nodes ?? [0, 7]).includes(networkId)) throw new Error(`no node for network ${networkId}`);
    const c = codes[`${networkId}:${address.toLowerCase()}`];
    if (c === undefined) throw new Error("eth_getCode: the node refused the call");
    return c;
  });
  const reads = { evmCall: async () => "0x", solanaAccountExists: async () => false, codeOf } as unknown as RouteReads;
  const api = makeApi({ store: { get: async () => null } as unknown as TransferStore, reads, env: o.env ?? ON, ...(o.limit && { transferLimit: o.limit }) });
  return { ...api, codeOf };
}

describe("the selector", () => {
  it("is onMessageReceived(address,uint32,bytes)", () => {
    expect(`0x${HANDLER_SELECTOR}`).toBe(toFunctionSelector("onMessageReceived(address,uint32,bytes)"));
  });
});

describe("codeFactsOf", () => {
  it("reads a contract with the selector, one without it, a wallet, an empty code and a code shorter than 4 bytes", () => {
    expect(codeFactsOf(WITH_HANDLER)).toEqual({ hasCode: true, hasHandler: true });
    expect(codeFactsOf(WITHOUT)).toEqual({ hasCode: true, hasHandler: false });
    expect(codeFactsOf("0x")).toEqual({ hasCode: false, hasHandler: false });
    expect(codeFactsOf("0x0000")).toEqual({ hasCode: false, hasHandler: false });
    expect(codeFactsOf("0x6001")).toEqual({ hasCode: true, hasHandler: false });
    expect(codeFactsOf("0x1806b5")).toEqual({ hasCode: true, hasHandler: false });
  });

  it("finds the selector in upper case, and only at a whole byte", () => {
    expect(codeFactsOf(`0x60${HANDLER_SELECTOR.toUpperCase()}`).hasHandler).toBe(true);
    // the same eight digits across two bytes (an odd offset) are not the selector
    expect(codeFactsOf(`0x6${HANDLER_SELECTOR}0`).hasHandler).toBe(false);
  });
});

describe("GET /v1/messages/code", () => {
  it("answers hasCode and hasHandler for a contract with the selector, one without, and a wallet", async () => {
    const t = setup({ [`0:${ADDRESS}`]: WITH_HANDLER, [`7:${ADDRESS}`]: WITHOUT, [`0:0x00000000000000000000000000000000000000d2`]: "0x" });
    expect(await t.get(`/v1/messages/code?network=0&address=${ADDRESS}`)).toMatchObject({ status: 200, body: { hasCode: true, hasHandler: true } });
    expect(await t.get(`/v1/messages/code?network=7&address=${ADDRESS}`)).toMatchObject({ status: 200, body: { hasCode: true, hasHandler: false } });
    expect(await t.get("/v1/messages/code?network=0&address=0x00000000000000000000000000000000000000d2")).toMatchObject({ status: 200, body: { hasCode: false, hasHandler: false } });
  });

  it("answers null for a network with no node and for a failed read, and does not keep either", async () => {
    const t = setup({}, { nodes: [7] });
    expect(await t.get(`/v1/messages/code?network=0&address=${ADDRESS}`)).toMatchObject({ status: 200, body: { hasCode: null, hasHandler: null } });
    expect(await t.get(`/v1/messages/code?network=7&address=${ADDRESS}`)).toMatchObject({ status: 200, body: { hasCode: null, hasHandler: null } });
    await t.get(`/v1/messages/code?network=7&address=${ADDRESS}`);
    expect(t.codeOf).toHaveBeenCalledTimes(3);
  });

  it("keeps an answer for a few minutes, per network and address", async () => {
    const t = setup({ [`0:${ADDRESS}`]: WITH_HANDLER, [`7:${ADDRESS}`]: WITHOUT });
    for (let i = 0; i < 3; i++) await t.get(`/v1/messages/code?network=0&address=${ADDRESS}`);
    // an upper-case spelling of the same address is the same answer
    await t.get(`/v1/messages/code?network=0&address=${ADDRESS.toUpperCase().replace("0X", "0x")}`);
    expect(t.codeOf).toHaveBeenCalledTimes(1);
    await t.get(`/v1/messages/code?network=7&address=${ADDRESS}`);
    expect(t.codeOf).toHaveBeenCalledTimes(2);
    const ttls = [...t.redis.ttls.entries()].filter(([k]) => k.includes("code-facts"));
    expect(ttls).toHaveLength(2);
    for (const [, ttl] of ttls) expect(ttl).toBeGreaterThanOrEqual(60);
    for (const [, ttl] of ttls) expect(ttl).toBeLessThanOrEqual(600);
  });

  it("refuses an address that is not an address, a network that is not a network, a missing or repeated parameter", async () => {
    const t = setup({});
    for (const q of ["network=0&address=0x1234", "network=0&address=hello", `network=x&address=${ADDRESS}`, `network=-1&address=${ADDRESS}`, `address=${ADDRESS}`, "network=0", `network=0&network=7&address=${ADDRESS}`, `network=0&address=${ADDRESS}&address=${ADDRESS}`]) {
      const res = await t.get(`/v1/messages/code?${q}`);
      expect([q, res.status, res.body.error]).toEqual([q, 400, "bad_request"]);
    }
    expect(t.codeOf).not.toHaveBeenCalled();
  });

  it("is under the read limit of the message routes", async () => {
    const t = setup({ [`0:${ADDRESS}`]: WITH_HANDLER }, { limit: { max: 2, windowMs: 60_000 } });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await t.get(`/v1/messages/code?network=0&address=${ADDRESS}`)).status);
    expect(statuses).toEqual([200, 200, 429]);
  });

  it("is not a route with messagesScreens off or messages off: the path is read as a message id, as before, or is unknown", async () => {
    const off = await setup({ [`0:${ADDRESS}`]: WITH_HANDLER }, { env: { AGGLAYER_MESSAGES: "true" } }).get(`/v1/messages/code?network=0&address=${ADDRESS}`);
    expect([off.status, off.body.error, off.body.message]).toEqual([404, "not_found", "No message has that id."]);
    for (const env of [{ AGGLAYER_MESSAGES_SCREENS: "true" }, {}]) {
      const res = await setup({ [`0:${ADDRESS}`]: WITH_HANDLER }, { env }).get(`/v1/messages/code?network=0&address=${ADDRESS}`);
      expect(res.status, JSON.stringify(env)).toBe(404);
    }
  });
});
