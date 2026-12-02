import { describe, expect, it } from "vitest";
import { isNodeTrouble, romeRpc } from "../src/worker/env.js";

const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
const failure = async (doFetch: typeof fetch) => romeRpc("https://rome.example", doFetch)("eth_sendRawTransaction", ["0x"]).then(() => null, (e: unknown) => e);

describe("romeRpc names a node's bad moment so the setup relay does not count it as a try", () => {
  it("an upstream failure (error code 3 with no revert in the message) reads like the node not answering", async () => {
    const e = await failure(answer({ error: { code: 3, message: "upstream request failed" } }));
    expect(isNodeTrouble(e)).toBe(true);
    expect((e as Error).message).toContain("upstream request failed");
  });

  it("a revert is an answer, whatever the code", async () => {
    for (const error of [{ code: 3, message: "execution reverted" }, { code: 3, message: "Emulation reverted: 0x08c379a0" }, { code: -32000, message: "execution reverted" }]) {
      expect(isNodeTrouble(await failure(answer({ error })))).toBe(false);
    }
  });

  it("an error answer with another code is an answer", async () => {
    expect(isNodeTrouble(await failure(answer({ error: { code: -32000, message: "nonce too low" } })))).toBe(false);
  });

  it("a failed status and a call that does not answer are node trouble", async () => {
    expect(isNodeTrouble(await failure(answer({}, 503)))).toBe(true);
    expect(isNodeTrouble(await failure((async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch))).toBe(true);
  });

  it("a revert's data (the only place the proxy puts a custom error's selector) goes on in the message; the message holds the arguments alone", async () => {
    const args = "0".repeat(64);
    const e = (await failure(answer({ error: { code: 3, message: `execution reverted: ${args}`, data: `0x94935887${args}` } }))) as Error;
    expect(e.message).toBe(`eth_sendRawTransaction: execution reverted: ${args}, data: 0x94935887${args}`);
    expect(isNodeTrouble(e)).toBe(false);
    // Data that is not hex is left out.
    expect(((await failure(answer({ error: { code: 3, message: "execution reverted", data: "not hex" } }))) as Error).message).toBe("eth_sendRawTransaction: execution reverted");
  });

  it("a good answer is the result", async () => {
    await expect(romeRpc("https://rome.example", answer({ result: "0x1" }))("eth_chainId")).resolves.toBe("0x1");
  });
});
