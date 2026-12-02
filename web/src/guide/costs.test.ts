import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { evmBySolgate, noSteps, solanaBySolgate } from "../setup/fixtures";
import { costFigures, GUIDE_COSTS_TTL_MS, loadGuideCosts, resetGuideCosts } from "./costs";

const rome: ChainView = { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "GAS", etaSeconds: null, autoClaim: null };
const token = (state: string) => ({ address: `0x${"c0".repeat(20)}`, originToken: `0x${"71".repeat(20)}`, symbol: "USDT", name: "Tether USD", romeNetworkId: 7, originNetwork: 0, decimals: 6, state });
const page = (...tokens: Array<unknown>) => ({ romeNetworkId: 7, tokens, next: null, ready: true, indexedTo: 1, updatedAt: null, stale: false });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** The API as the page asks it: the list of tokens waiting for a Rome chain, then the steps of the first token for each wallet kind. */
function api(over: { list?: unknown; evm?: unknown; solana?: unknown } = {}) {
  const urls: string[] = [];
  const f = vi.fn(async (u: string) => {
    urls.push(String(u));
    if (String(u).includes("/v1/rome/tokens")) return json(over.list ?? page(token("pending"), token("eligible")));
    return json(String(u).includes("wallet=solana") ? over.solana ?? solanaBySolgate : over.evm ?? evmBySolgate);
  });
  return { f: f as unknown as typeof fetch, urls };
}

beforeEach(() => { resetGuideCosts(); vi.useRealTimers(); });

describe("the cost table of the guide comes from the live API quote", () => {
  it("quotes the first token that waits to be made bridgeable, once for each wallet kind, and writes the figures as the card does", async () => {
    const { f, urls } = api();
    const got = await loadGuideCosts(rome, { f });
    expect(got).toEqual({
      evm: { fee: "11", network: "≈ 6.5", total: "≈ 17.5", signatures: 1 },
      solana: { fee: "0.12", network: "≈ 0.05", total: "≈ 0.17", signatures: 1 },
    });
    expect(urls[0]).toContain("/v1/rome/tokens?network=7");
    expect(urls.filter((u) => u.includes("/v1/setup/steps"))).toHaveLength(2);
    expect(urls.some((u) => u.includes(`romeToken=0x${"c0".repeat(20)}`) && u.includes("wallet=evm"))).toBe(true);
    expect(urls.some((u) => u.includes("wallet=solana"))).toBe(true);
  });
  it("is read once and kept for a short while: a second page view asks nothing, a read after the time asks again", async () => {
    vi.useFakeTimers();
    const { f, urls } = api();
    await loadGuideCosts(rome, { f });
    const first = urls.length;
    await loadGuideCosts(rome, { f });
    expect(urls).toHaveLength(first);
    vi.advanceTimersByTime(GUIDE_COSTS_TTL_MS + 1);
    await loadGuideCosts(rome, { f });
    expect(urls.length).toBe(first * 2);
  });
  it("asks once when two readers ask together", async () => {
    const { f, urls } = api();
    await Promise.all([loadGuideCosts(rome, { f }), loadGuideCosts(rome, { f })]);
    expect(urls).toHaveLength(3);
  });
  it("gives nothing, and no error, when there is nothing to quote: no token waits, the answer has no steps, the API fails or is not open", async () => {
    for (const bad of [
      api({ list: page(token("pending")) }),
      api({ list: page() }),
      api({ evm: noSteps("eligible") }),
      api({ evm: { open: false } }),
      { f: (async () => json({}, 500)) as unknown as typeof fetch },
      { f: (async () => { throw new Error("down"); }) as unknown as typeof fetch },
    ]) {
      resetGuideCosts();
      expect(await loadGuideCosts(rome, { f: bad.f })).toBeNull();
    }
    resetGuideCosts();
    expect(await loadGuideCosts(null, { f: api().f })).toBeNull();
  });
  it("keeps the table when the API gives a Solana wallet no steps (the setup by Solgate and the relay are off): the EVM figures alone", async () => {
    const { f } = api({ solana: { ...solanaBySolgate, steps: [], reason: "evm_wallet" } });
    expect(await loadGuideCosts(rome, { f })).toEqual({ evm: { fee: "11", network: "≈ 6.5", total: "≈ 17.5", signatures: 1 }, solana: null });
  });
  it("is kept for each Rome chain on its own", async () => {
    const { f, urls } = api();
    await loadGuideCosts(rome, { f });
    await loadGuideCosts({ ...rome, networkId: 8 }, { f });
    expect(urls.filter((u) => u.includes("/v1/rome/tokens"))).toHaveLength(2);
  });
});

describe("the figures", () => {
  it("count the signatures the wallet makes, from the answer: the setup's rows Solgate does are not the wallet's", () => {
    expect(costFigures(evmBySolgate).signatures).toBe(1);
  });
  it("say \"at each step\" for the network fee when a step the wallet signs has no price yet, and add no number the proxy has not given", () => {
    const unpriced = { ...evmBySolgate, steps: evmBySolgate.steps.map((s) => (s.id === "begin" ? { id: s.id, ...(s.fee && { fee: s.fee }) } : s)) };
    const got = costFigures(unpriced);
    expect(got.network).toBe("at each step");
    expect(got.fee).toBe("11");
    expect(got.total).toMatch(/^≈ .*\+ network fee$/);
  });
});
