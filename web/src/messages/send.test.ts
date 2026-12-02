import { describe, expect, it, vi } from "vitest";
import { ApiFailure } from "../errors/classes";
import { ClaimError } from "../claim/api";
import { loadMessageClaim, loadSend, recordMessage } from "./send";
import { message } from "./fixtures";

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
/** A fetch that answers every call with a fresh response (a body is read once). */
const always = (status: number, body: unknown) => vi.fn(async () => reply(status, body));
const BODY = { from: 0, to: 74, receiver: "0x67326ebaf507ac3990e0206f094fee20f2eebc1c", data: "0x12", wallet: "0x5667b3700b4a021cc475157cbf3de2d756fae597" };

describe("loadSend", () => {
  it("posts the send to /v1/messages/send and reads the steps, the origin and the warnings", async () => {
    const f = vi.fn().mockResolvedValue(reply(200, { steps: [{ id: "send" }], origin: "0xorigin", warnings: ["receiver_has_no_code"] }));
    const a = await loadSend(BODY, f);
    expect(String(f.mock.calls[0]![0])).toBe("/v1/messages/send");
    expect(f.mock.calls[0]![1]).toMatchObject({ method: "POST", cache: "no-store" });
    expect(JSON.parse(f.mock.calls[0]![1].body)).toEqual(BODY);
    expect(a).toMatchObject({ origin: "0xorigin", warnings: ["receiver_has_no_code"] });
    expect(a.steps).toHaveLength(1);
  });
  it("an error answer is an ApiFailure with its code and fields", async () => {
    const f = always(409, { error: "send_would_fail", message: "no" });
    await expect(loadSend(BODY, f)).rejects.toMatchObject({ status: 409, code: "send_would_fail" });
    await expect(loadSend(BODY, f)).rejects.toBeInstanceOf(ApiFailure);
  });
  it("an answer with no steps is an error", async () => {
    await expect(loadSend(BODY, vi.fn().mockResolvedValue(reply(200, { steps: [], origin: "0x" })))).rejects.toThrow(/no steps/);
  });
});

describe("recordMessage", () => {
  const sleeps: number[] = [];
  const sleep = async (ms: number) => { sleeps.push(ms); };
  it("posts the network and the transaction (and the Solana wallet when there is one) and gives the rows", async () => {
    const f = vi.fn().mockResolvedValue(reply(201, { created: true, messages: [message()] }));
    const rows = await recordMessage({ networkId: 0, txHash: "0xab", solanaWallet: "SolW" }, { fetch: f, sleep });
    expect(String(f.mock.calls[0]![0])).toBe("/v1/messages");
    expect(JSON.parse(f.mock.calls[0]![1].body)).toEqual({ networkId: 0, txHash: "0xab", solanaWallet: "SolW" });
    expect(rows).toHaveLength(1);
  });
  it("asks again while the chain does not show the transaction yet", async () => {
    sleeps.length = 0;
    const f = vi.fn().mockResolvedValueOnce(reply(404, { error: "tx_not_found", message: "" })).mockResolvedValueOnce(reply(503, {})).mockResolvedValue(reply(200, { messages: [message()] }));
    const rows = await recordMessage({ networkId: 74, txHash: "0xab" }, { fetch: f, sleep });
    expect(f).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([1000, 2000]);
    expect(rows).toHaveLength(1);
  });
  it("gives null for a refusal asking again cannot change (400, 403) and after about a minute of misses", async () => {
    expect(await recordMessage({ networkId: 0, txHash: "0xab" }, { fetch: vi.fn().mockResolvedValue(reply(400, { error: "bad_tx" })), sleep })).toBeNull();
    expect(await recordMessage({ networkId: 0, txHash: "0xab" }, { fetch: vi.fn().mockResolvedValue(reply(403, { error: "inbound_disabled" })), sleep })).toBeNull();
    sleeps.length = 0;
    const f = vi.fn().mockResolvedValue(reply(404, {}));
    expect(await recordMessage({ networkId: 0, txHash: "0xab" }, { fetch: f, sleep })).toBeNull();
    expect(sleeps.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(60_000);
  });
  it("a network error is asked again too", async () => {
    const f = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(reply(200, { messages: [message()] }));
    expect(await recordMessage({ networkId: 0, txHash: "0xab" }, { fetch: f, sleep })).toHaveLength(1);
  });
});

describe("loadMessageClaim", () => {
  it("asks for the claim of a message with the Solana wallet", async () => {
    const f = vi.fn().mockResolvedValue(reply(200, { steps: [{ id: "claim:m-1" }] }));
    const a = await loadMessageClaim("m-1", "SolW", f);
    expect(String(f.mock.calls[0]![0])).toBe("/v1/messages/m-1/claim?solanaWallet=SolW");
    expect(a.steps).toHaveLength(1);
  });
  it("gives the words when there is nothing to sign", async () => {
    const f = vi.fn().mockResolvedValue(reply(200, { steps: [], message: "This message was already claimed on Rome." }));
    expect(await loadMessageClaim("m-1", "SolW", f)).toEqual({ steps: [], message: "This message was already claimed on Rome." });
  });
  it("an error is a ClaimError with the API's code", async () => {
    const f = always(409, { error: "claim_token_first", message: "x" });
    await expect(loadMessageClaim("m-1", "SolW", f)).rejects.toBeInstanceOf(ClaimError);
    await expect(loadMessageClaim("m-1", "SolW", f)).rejects.toMatchObject({ code: "claim_token_first", status: 409 });
  });
});
