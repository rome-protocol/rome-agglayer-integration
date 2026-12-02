import { readFileSync } from "node:fs";
import { decodeFunctionData, toFunctionSelector, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { bridgeMessageAbi, encodeBridgeMessage, encodeBridgeMessageWETH, fetchMessage, fetchMessageClaim, listMessages, recordMessage, SolgateError } from "../examples/messages-client.js";

// The example client (backend/examples/messages-client.ts): the calldata of a send, and the /v1/messages API's message and claim step.
const RECEIVER = "0x0000000000000000000000000000000000000011" as Hex;
const TX = `0x${"ab".repeat(32)}` as Hex;
const API = "https://solgate.example";

const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
const row = { id: "r1", status: "ready_to_claim", source: { networkId: 7, name: "Rome" }, destination: { networkId: 0, name: "Sepolia" }, sender: { networkId: 7, address: RECEIVER, solanaWallet: false }, receiver: RECEIVER, value: "0", dataHash: `0x${"9".repeat(64)}`, claimAfter: null, sourceTxHash: TX, claimTxHash: null };

describe("the send calldata", () => {
  it("bridgeMessage has the bridge's selector and decodes back to what was given (no force update by default)", () => {
    const data = encodeBridgeMessage({ destinationNetwork: 0, destinationAddress: RECEIVER, data: "0xdeadbeef" });
    expect(data.slice(0, 10)).toBe(toFunctionSelector("bridgeMessage(uint32,address,bool,bytes)"));
    expect(decodeFunctionData({ abi: bridgeMessageAbi, data })).toEqual({ functionName: "bridgeMessage", args: [0, RECEIVER, false, "0xdeadbeef"] });
  });

  it("bridgeMessageWETH carries the amount in the third place and the force flag when asked", () => {
    const data = encodeBridgeMessageWETH({ destinationNetwork: 9, destinationAddress: RECEIVER, data: "0x", amountWETH: 5n, forceUpdateGlobalExitRoot: true });
    expect(data.slice(0, 10)).toBe(toFunctionSelector("bridgeMessageWETH(uint32,address,uint256,bool,bytes)"));
    expect(decodeFunctionData({ abi: bridgeMessageAbi, data })).toEqual({ functionName: "bridgeMessageWETH", args: [9, RECEIVER, 5n, true, "0x"] });
  });
});

describe("the API calls", () => {
  it("records a send, lists messages, reads one message and its claim step, all on /v1/messages", async () => {
    const f = vi.fn(async (url: string) => {
      if (url.endsWith("/v1/messages")) return reply(201, { created: true, messages: [row] });
      if (url.includes("/v1/messages?")) return reply(200, { items: [row], next: null });
      if (url.endsWith("/claim")) return reply(200, { steps: [{ id: "claim", kind: "evm-tx", chain: "Sepolia", networkId: 0, to: RECEIVER, data: "0x01", value: "0", label: "Claim on Sepolia", oneTime: false, skipIf: null }], cost: { networkId: 0, gas: "446636", gasPrice: "1", fee: "446636" } });
      return reply(200, row);
    });
    expect(await recordMessage(f, API, 7, TX)).toEqual([row]);
    expect(f).toHaveBeenCalledWith(`${API}/v1/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ networkId: 7, txHash: TX }) });
    expect(await listMessages(f, API, { sender: RECEIVER })).toEqual({ items: [row], next: null });
    expect(f).toHaveBeenLastCalledWith(`${API}/v1/messages?sender=${RECEIVER}`, undefined);
    await listMessages(f, API, { receiver: RECEIVER });
    expect(f).toHaveBeenLastCalledWith(`${API}/v1/messages?receiver=${RECEIVER}`, undefined);
    await listMessages(f, API, { wallet: RECEIVER });
    expect(f).toHaveBeenLastCalledWith(`${API}/v1/messages?wallet=${RECEIVER}`, undefined);
    expect((await fetchMessage(f, API, "r1")).status).toBe("ready_to_claim");
    expect(f).toHaveBeenLastCalledWith(`${API}/v1/messages/r1`, undefined);
    const claim = await fetchMessageClaim(f, API, "r1");
    expect(f).toHaveBeenLastCalledWith(`${API}/v1/messages/r1/claim`, undefined);
    expect(claim.steps).toHaveLength(1);
    expect(claim.steps[0]).toMatchObject({ kind: "evm-tx", networkId: 0, value: "0" });
  });

  it("a send with a token and a message answers the message rows only", async () => {
    const f = async () => reply(201, { created: true, messages: [row, { ...row, id: "r2" }] });
    expect((await recordMessage(f, API, 7, TX)).map((r) => r.id)).toEqual(["r1", "r2"]);
  });

  it("no route of the example is a /v1/transfers route", () => {
    expect(readFileSync(new URL("../examples/messages-client.ts", import.meta.url), "utf8")).not.toContain("/v1/transfers");
  });

  it("a refusal is a SolgateError with the API's code, words and extra fields", async () => {
    const f = async () => reply(409, { error: "message_would_fail", message: "The claim would fail, so nothing was sent. execution reverted", data: "0x08c379a0" });
    const e = await fetchMessageClaim(f, API, "r1").then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(SolgateError);
    expect(e).toMatchObject({ status: 409, code: "message_would_fail", extra: { data: "0x08c379a0" } });
    expect((e as SolgateError).message).toContain("The claim would fail");
    // the switch off (the route does not exist), and a body that is not JSON
    expect(await fetchMessageClaim(async () => reply(404, { message: "Route GET:/v1/messages/r1/claim not found", error: "Not Found", statusCode: 404 }), API, "r1").then(() => null, (x: unknown) => x)).toMatchObject({ status: 404, code: "Not Found" });
    const broken = { ok: false, status: 502, json: async () => { throw new Error("not json"); } };
    expect(await fetchMessage(async () => broken, API, "r1").then(() => null, (x: unknown) => x)).toMatchObject({ status: 502, code: "error" });
  });
});

describe("a zero destination", () => {
  const ZERO = `0x${"0".repeat(40)}` as const;
  it("neither encoder builds a send to address 0, whatever the case of the digits or the other fields", () => {
    expect(() => encodeBridgeMessage({ destinationNetwork: 0, destinationAddress: ZERO, data: "0xdeadbeef" })).toThrow(/zero address/);
    expect(() => encodeBridgeMessage({ destinationNetwork: 9, destinationAddress: ZERO, data: "0x", forceUpdateGlobalExitRoot: true })).toThrow(/zero address/);
    expect(() => encodeBridgeMessageWETH({ destinationNetwork: 9, destinationAddress: ZERO, data: "0x", amountWETH: 5n })).toThrow(/zero address/);
    expect(() => encodeBridgeMessage({ destinationNetwork: 0, destinationAddress: "0X0000000000000000000000000000000000000000" as `0x${string}`, data: "0x" })).toThrow(/zero address/);
  });

  it("an address that only starts or ends with zeros is still sent", () => {
    expect(() => encodeBridgeMessage({ destinationNetwork: 0, destinationAddress: `0x${"0".repeat(39)}1`, data: "0x" })).not.toThrow();
    expect(() => encodeBridgeMessage({ destinationNetwork: 0, destinationAddress: `0x1${"0".repeat(39)}`, data: "0x" })).not.toThrow();
  });
});
