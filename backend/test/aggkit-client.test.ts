import { describe, expect, it } from "vitest";
import { AggkitError, createAggkitClient } from "../src/aggkit/client.js";

const CLAIM_BODY = {
  applicable: "repeat_claim", computed_at: 1760000000, network_id: 7, origin_network: 0, origin_token_address: "0x00000000000000000000000000000000000000bb",
  first_claim: null, repeat_claim: { cost: "1870000000000000", gas_units: 110000, sample_count: 37, source: "class" },
  gas_price: { gas_price: "17000000000", base_fee: "15000000000", priority_fee: "2000000000", block_number: 123 },
};
const BRIDGE_BODY = {
  computed_at: 1760000000, network_id: 7, token_address: "0x0000000000000000000000000000000000000000", mechanism: "erc20_lock",
  estimate: { cost: "4250000000000000", gas_units: 250000, sample_count: 12, source: "mechanism" },
  gas_price: { gas_price: "17000000000", block_number: 123 },
};

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
function fetchOf(...handlers: Handler[]) {
  const seen: { url: string; init: RequestInit }[] = [];
  let i = 0;
  const fn = (async (input: string | URL | Request, init: RequestInit = {}) => {
    seen.push({ url: String(input), init });
    const h = handlers[Math.min(i, handlers.length - 1)]!;
    i += 1;
    return h(String(input), init);
  }) as typeof fetch;
  return { fn, seen };
}
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("AggKit bridge-service client", () => {
  it("calls /bridge/v1/claim-fee-estimate with the query and the project user agent", async () => {
    const f = fetchOf(() => json(CLAIM_BODY));
    const client = createAggkitClient({ baseUrl: "http://aggkit:5577/", fetch: f.fn });
    await client.claimFeeEstimate({ networkId: 7, originNetwork: 0, originTokenAddress: "0x00000000000000000000000000000000000000bb" });
    const url = new URL(f.seen[0]!.url);
    expect(url.origin + url.pathname).toBe("http://aggkit:5577/bridge/v1/claim-fee-estimate");
    expect(Object.fromEntries(url.searchParams)).toEqual({ network_id: "7", origin_network: "0", origin_token_address: "0x00000000000000000000000000000000000000bb" });
    const ua = new Headers(f.seen[0]!.init.headers).get("user-agent") ?? "";
    expect(ua).toContain("solgate");
    expect(ua).toContain("rome@romeprotocol.com");
  });

  it("does not double the /bridge/v1 prefix when the configured URL already has it", async () => {
    const f = fetchOf(() => json(BRIDGE_BODY));
    await createAggkitClient({ baseUrl: "http://aggkit:5577/bridge/v1", fetch: f.fn }).bridgeFeeEstimate({ networkId: 7, tokenAddress: "0x0000000000000000000000000000000000000000" });
    expect(new URL(f.seen[0]!.url).pathname).toBe("/bridge/v1/bridge-fee-estimate");
  });

  it("returns the applicable claim estimate with the gas price", async () => {
    const client = createAggkitClient({ baseUrl: "http://a", fetch: fetchOf(() => json(CLAIM_BODY)).fn });
    expect(await client.claimFeeEstimate({ networkId: 7, originNetwork: 0, originTokenAddress: "0x1" })).toEqual({
      applicable: "repeat_claim", estimate: { gasUnits: 110000, cost: "1870000000000000", sampleCount: 37, source: "class" }, gasPrice: "17000000000", computedAt: 1760000000,
    });
  });

  it("returns the first-claim estimate when that one applies", async () => {
    const body = { ...CLAIM_BODY, applicable: "first_claim", repeat_claim: null, first_claim: { cost: "9", gas_units: 900000, sample_count: 3, source: "token" } };
    const client = createAggkitClient({ baseUrl: "http://a", fetch: fetchOf(() => json(body)).fn });
    expect((await client.claimFeeEstimate({ networkId: 7, originNetwork: 0, originTokenAddress: "0x1" })).estimate).toMatchObject({ gasUnits: 900000, cost: "9" });
  });

  it("returns the bridge fee estimate and its mechanism", async () => {
    const client = createAggkitClient({ baseUrl: "http://a", fetch: fetchOf(() => json(BRIDGE_BODY)).fn });
    expect(await client.bridgeFeeEstimate({ networkId: 7, tokenAddress: "0x0" })).toEqual({
      mechanism: "erc20_lock", estimate: { gasUnits: 250000, cost: "4250000000000000", sampleCount: 12, source: "mechanism" }, gasPrice: "17000000000", computedAt: 1760000000,
    });
  });

  it("retries once on a 503 and on a network error, then returns the answer", async () => {
    const f = fetchOf(() => json({ error: "later" }, 503), () => { throw new TypeError("fetch failed"); }, () => json(CLAIM_BODY));
    const client = createAggkitClient({ baseUrl: "http://a", fetch: f.fn, retries: 2, retryDelayMs: 1 });
    await client.claimFeeEstimate({ networkId: 7, originNetwork: 0, originTokenAddress: "0x1" });
    expect(f.seen).toHaveLength(3);
  });

  it("gives up after the retries with the status of the last answer", async () => {
    const f = fetchOf(() => json({ error: "no samples" }, 503));
    const client = createAggkitClient({ baseUrl: "http://a", fetch: f.fn, retries: 1, retryDelayMs: 1 });
    const err = await client.claimFeeEstimate({ networkId: 7, originNetwork: 0, originTokenAddress: "0x1" }).catch((e) => e);
    expect(err).toBeInstanceOf(AggkitError);
    expect(err).toMatchObject({ status: 503 });
    expect(f.seen).toHaveLength(2);
  });

  it("does not retry a 400", async () => {
    const f = fetchOf(() => json({ error: "bad" }, 400));
    const client = createAggkitClient({ baseUrl: "http://a", fetch: f.fn, retries: 3, retryDelayMs: 1 });
    await expect(client.claimFeeEstimate({ networkId: 7, originNetwork: 0, originTokenAddress: "0x1" })).rejects.toMatchObject({ status: 400 });
    expect(f.seen).toHaveLength(1);
  });

  it("times out a hung bridge service", async () => {
    const hung: Handler = (_u, init) => new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    const client = createAggkitClient({ baseUrl: "http://a", fetch: fetchOf(hung).fn, timeoutMs: 50, retries: 0 });
    const start = performance.now();
    await expect(client.bridgeFeeEstimate({ networkId: 7, tokenAddress: "0x0" })).rejects.toBeInstanceOf(AggkitError);
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it("rejects an answer that is not the documented shape", async () => {
    const client = createAggkitClient({ baseUrl: "http://a", fetch: fetchOf(() => json({ hello: "world" })).fn, retries: 0 });
    await expect(client.bridgeFeeEstimate({ networkId: 7, tokenAddress: "0x0" })).rejects.toBeInstanceOf(AggkitError);
  });
});

describe("AggKit bridge-service reads for the worker", () => {
  const leaf = {
    deposit_count: 4, tx_hash: "0xaa", block_timestamp: 1760000000, block_finalized: true, leaf_type: 0, global_index: "18446744073709551620", origin_network: 0,
    origin_address: "0x00000000000000000000000000000000000000bb", destination_network: 7, destination_address: "0x00000000000000000000000000000000000000cc", amount: "1000", metadata: "0x",
  };

  it("reads a deposit by its count, and answers undefined for 404, 503 and a count the page does not hold", async () => {
    const f = fetchOf(() => json({ bridges: [{ ...leaf, deposit_count: 3 }, leaf], count: 2 }), () => json({ error: "x" }, 404), () => json({ error: "x" }, 503), () => json({ bridges: [], count: 0 }));
    const client = createAggkitClient({ baseUrl: "http://aggkit:5577", fetch: f.fn, retries: 0 });
    expect(await client.bridge({ networkId: 7, depositCount: 4 })).toMatchObject({ depositCount: 4, txHash: "0xaa", blockFinalized: true, globalIndex: 18446744073709551620n, amount: 1000n, leafType: 0 });
    expect(await client.bridge({ networkId: 7, depositCount: 4 })).toBeUndefined();
    expect(await client.l1InfoTreeIndex({ networkId: 7, depositCount: 4 })).toBeUndefined();
    expect(await client.bridge({ networkId: 7, depositCount: 4 })).toBeUndefined();
  });

  it("still throws for an outage (500) so the worker counts a failure", async () => {
    const client = createAggkitClient({ baseUrl: "http://aggkit:5577", fetch: fetchOf(() => json({ error: "boom" }, 500)).fn, retries: 0 });
    await expect(client.settlements()).rejects.toBeInstanceOf(AggkitError);
  });

  it("an L2 injected leaf waits for its injection time; an L1 leaf does not", async () => {
    const body = { l1_info_tree_index: 9, block_num: 55, timestamp: 1760000100 };
    const f = fetchOf(() => json(body), () => json({ ...body, injected_l2_block_timestamp: 1760000200 }), () => json(body));
    const client = createAggkitClient({ baseUrl: "http://aggkit:5577", fetch: f.fn });
    expect(await client.injectedLeaf({ networkId: 7, leafIndex: 8 })).toBeUndefined();
    expect(await client.injectedLeaf({ networkId: 7, leafIndex: 8 })).toEqual({ index: 9, blockNumber: 55, timestamp: 1760000100, injectedAt: 1760000200 });
    expect(await client.injectedLeaf({ networkId: 0, leafIndex: 8 })).toMatchObject({ index: 9, injectedAt: undefined });
    expect(Object.fromEntries(new URL(f.seen[0]!.url).searchParams)).toEqual({ network_id: "7", leaf_index: "8" });
  });

  it("reads a claim proof and the newest settlements", async () => {
    const proof = { proof_local_exit_root: ["0x01"], proof_rollup_exit_root: ["0x02"], l1_info_tree_leaf: { mainnet_exit_root: "0xaa", rollup_exit_root: "0xbb" } };
    const f = fetchOf(() => json(proof), () => json({ settlements: [{ tx_hash: "0x11", block_number: 5, block_timestamp: 99 }, { block_number: 4 }], count: 2 }));
    const client = createAggkitClient({ baseUrl: "http://aggkit:5577", fetch: f.fn });
    expect(await client.claimProof({ networkId: 0, leafIndex: 9, depositCount: 4 })).toEqual({ proofLocal: ["0x01"], proofRollup: ["0x02"], mainnetExitRoot: "0xaa", rollupExitRoot: "0xbb" });
    expect(await client.settlements()).toEqual([{ txHash: "0x11", blockNumber: 5, blockTimestamp: 99 }, { txHash: null, blockNumber: 4, blockTimestamp: null }]);
  });
});

describe("the claim read (8.3: AGGLAYER_CLAIM_DETAILS)", () => {
  const GI = 18446744073709551620n;
  const body = (claims: unknown[]) => ({ claims, count: claims.length });
  it("asks /bridge/v1/claims for the network and the global index, and answers the transaction of the claim with that index", async () => {
    const f = fetchOf(() => json(body([{ global_index: "7", tx_hash: "0xaaa1" }, { global_index: GI.toString(), tx_hash: "0xbbb2", block_num: 5 }])));
    const client = createAggkitClient({ baseUrl: "http://aggkit:5577", fetch: f.fn });
    expect(await client.claim!({ networkId: 7, globalIndex: GI })).toEqual({ txHash: "0xbbb2" });
    const url = new URL(f.seen[0]!.url);
    expect(url.pathname).toBe("/bridge/v1/claims");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ network_id: "7", global_index: GI.toString() });
    expect(new Headers(f.seen[0]!.init.headers).get("user-agent")).toContain("rome@romeprotocol.com");
  });
  it("is undefined when the service holds no claim with that index, one with no hash, or answers 404 or 503", async () => {
    const none = createAggkitClient({ baseUrl: "http://a", fetch: fetchOf(() => json(body([]))).fn });
    expect(await none.claim!({ networkId: 7, globalIndex: GI })).toBeUndefined();
    const other = createAggkitClient({ baseUrl: "http://a", fetch: fetchOf(() => json(body([{ global_index: "8", tx_hash: "0xaaa1" }]))).fn });
    expect(await other.claim!({ networkId: 7, globalIndex: GI })).toBeUndefined();
    const noHash = createAggkitClient({ baseUrl: "http://a", fetch: fetchOf(() => json(body([{ global_index: GI.toString(), tx_hash: "" }]))).fn });
    expect(await noHash.claim!({ networkId: 7, globalIndex: GI })).toBeUndefined();
    for (const status of [404, 503]) expect(await createAggkitClient({ baseUrl: "http://a", retries: 0, fetch: fetchOf(() => json({ error: "x" }, status)).fn }).claim!({ networkId: 7, globalIndex: GI })).toBeUndefined();
  });
  it("throws on an outage, so the worker can tell a failed read from none", async () => {
    await expect(createAggkitClient({ baseUrl: "http://a", retries: 0, fetch: fetchOf(() => json({ error: "x" }, 500)).fn }).claim!({ networkId: 7, globalIndex: GI })).rejects.toBeInstanceOf(AggkitError);
  });
});
