import { beforeEach, describe, expect, it } from "vitest";
import { AddError, forgetMintFacts, loadCreateSteps, loadMintFacts, recordAdded, resetMintFacts } from "./api";
import { OTHER, facts, user } from "./fixtures";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const spy = (answer: (url: string, init?: RequestInit) => Response) => {
  const calls: { url: string; init?: RequestInit | undefined }[] = [];
  const f = (async (url: string, init?: RequestInit) => { calls.push({ url, init }); return answer(url, init); }) as unknown as typeof fetch;
  return { f, calls };
};
beforeEach(() => resetMintFacts());

describe("mint facts", () => {
  it("asks once per mint and keeps the answer for the page", async () => {
    const { f, calls } = spy(() => json(facts()));
    const [a, b] = await Promise.all([loadMintFacts(OTHER, f), loadMintFacts(OTHER, f)]);
    await loadMintFacts(OTHER, f);
    expect(a).toBe(b);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`/v1/tokens/mint?mint=${OTHER}`);
  });
  it("asks again after an add forgets the mint, and after a failure", async () => {
    let fail = true;
    const { f, calls } = spy(() => (fail ? json({ error: "upstream_unavailable", message: "x" }, 503) : json(facts())));
    await expect(loadMintFacts(OTHER, f)).rejects.toBeInstanceOf(AddError);
    fail = false;
    await loadMintFacts(OTHER, f);
    forgetMintFacts(OTHER);
    await loadMintFacts(OTHER, f);
    expect(calls).toHaveLength(3);
  });
  it("refuses an answer that is not a mint", async () => {
    await expect(loadMintFacts(OTHER, spy(() => json({ nope: 1 })).f)).rejects.toThrow(/not a mint/);
  });
});

describe("recording an add", () => {
  it("posts the mint and gives back the listed token", async () => {
    const { f, calls } = spy(() => json({ created: true, token: user }, 201));
    expect(await recordAdded(OTHER, f)).toEqual(user);
    expect(calls[0]!.url).toBe("/v1/tokens/added");
    expect(calls[0]!.init).toMatchObject({ method: "POST", body: JSON.stringify({ mint: OTHER }) });
  });
  it("carries the API's code and words in the error", async () => {
    const { f } = spy(() => json({ error: "no_wrapper", message: "That token has not been added yet." }, 409));
    await expect(recordAdded(OTHER, f)).rejects.toMatchObject({ status: 409, code: "no_wrapper", message: "That token has not been added yet." });
  });
});

describe("the create-token steps", () => {
  const steps = [{ id: "create-token" }];
  it("asks the wrapper-create route with the Solana wallet", async () => {
    const { f, calls } = spy(() => json({ kind: "wrapper-create", steps }));
    expect(await loadCreateSteps({ lane: "solana", address: "SolW", mint: OTHER }, f)).toEqual(steps);
    expect(calls[0]!.url).toBe(`/v1/route?kind=wrapper-create&mint=${OTHER}&solanaWallet=SolW`);
  });
  it("asks with the EVM account, and never with a name or symbol: E1 takes both from the mint", async () => {
    const { f, calls } = spy(() => json({ kind: "wrapper-create", steps }));
    await loadCreateSteps({ lane: "evm", address: "0xabc", mint: OTHER }, f);
    expect(calls[0]!.url).toBe(`/v1/route?kind=wrapper-create&mint=${OTHER}&account=0xabc`);
    expect(calls[0]!.url).not.toMatch(/name=|symbol=/);
  });
});
