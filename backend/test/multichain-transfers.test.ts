import { encodeAbiParameters, zeroAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import type { TransferStore } from "../src/transfers/store.js";
import type { Transfer } from "../src/transfers/types.js";
import { BOKUTO_ENV, BOKUTO_RECORD, XLAYER_ENV, XLAYER_RECORD, fakeRegistry, makeApi, multiChainEnv } from "./api-helpers.js";
import { EVM_WALLET, RECIPIENT, emptyWorld, fakeReads } from "./routes-helpers.js";

// A transfer of a chain's coin names that coin, with its own decimals: never "ETH, 18" taken from the chain's symbol.
const OKB_L1 = "0x00000000000000000000000000000000000000c9";
const row = (over: Partial<Transfer>): Transfer => ({
  id: "00000000-0000-4000-8000-0000000000aa", direction: "in", originNetwork: 39, destinationNetwork: 7, depositCount: 1, userAddress: EVM_WALLET, recipientAddress: RECIPIENT,
  tokenOriginNetwork: 0, tokenAddress: zeroAddress, amount: "1500000000000000000", sourceTxHash: `0x${"1".padStart(64, "0")}`, toSolanaWallet: false, fromSolanaWallet: false, bridgeKind: "agglayer",
  stages: {}, status: "sent", needsAttention: false, attentionReason: null, claimTxHash: null, createdAt: new Date(0), updatedAt: new Date(0), ...over,
});

function transferOf(t: Transfer, opts: { downOn?: number; metadata?: Hex } = {}) {
  const store = { get: async () => t } as unknown as TransferStore;
  const chain = fakeReads({ ...emptyWorld(), coins: { 39: { gasNetwork: 0, gasAddress: OKB_L1, weth: "0x00000000000000000000000000000000000000d4", ...(opts.metadata && { metadata: opts.metadata }) } } });
  const asked: number[] = [];
  const reads = { ...chain.reads, evmCall: async (networkId: number, call: Parameters<typeof chain.reads.evmCall>[1]) => {
    asked.push(networkId);
    if (networkId === opts.downOn) throw new Error("the node did not answer");
    return chain.reads.evmCall(networkId, call);
  } };
  const api = makeApi({
    store, reads, registry: fakeRegistry({ chainRecords: { "11155111/39": { ...XLAYER_RECORD, nativeDecimals: 6 }, "11155111/37": { ...BOKUTO_RECORD, nativeDecimals: undefined } } }),
    env: multiChainEnv(XLAYER_ENV, BOKUTO_ENV), warmRoutes: true,
  });
  return api.get(`/v1/transfers/${t.id}`).then((r) => Object.assign(r.body.transfer, { asked }));
}

describe("a chain that is down", () => {
  it("never slows a transfer of another chain: Sepolia's ETH and a Rome-born token's rows read no chain, and answer", async () => {
    const eth = await transferOf(row({ originNetwork: 0, tokenOriginNetwork: 0 }), { downOn: 39 });
    expect(eth.token).toMatchObject({ symbol: "ETH", decimals: 18 });
    expect(eth.asked).toEqual([]);
    const rome = await transferOf(row({ originNetwork: 7, destinationNetwork: 0, direction: "out", tokenOriginNetwork: 7, tokenAddress: "0x00000000000000000000000000000000000000a1" }), { downOn: 39 });
    expect(rome.asked).toEqual([]);
  });

  it("leaves a row it cannot name unnamed, and still answers", async () => {
    const t = await transferOf(row({ tokenAddress: OKB_L1 }), { downOn: 39 });
    expect(t.token).toMatchObject({ address: OKB_L1, symbol: null, decimals: null });
  });
});

describe("the token of a transfer", () => {
  it("ETH (the zero address of network 0) is ETH with 18 decimals, as it was", async () => {
    expect((await transferOf(row({ originNetwork: 0, tokenOriginNetwork: 0 }))).token).toEqual({ originNetwork: 0, address: zeroAddress, symbol: "ETH", decimals: 18 });
  });

  it("a chain's own coin, sent from that chain, is named by the chain's gas token: its symbol and its decimals, not ETH and 18", async () => {
    // OKB leaves X Layer as (0, OKB on Ethereum): the leaf carries the gas token's origin, and the record says OKB has 6 decimals here.
    const t = await transferOf(row({ tokenAddress: OKB_L1 }));
    expect(t.token).toEqual({ originNetwork: 0, address: OKB_L1, symbol: "OKB", decimals: 6 });
  });

  it("the gas token's own symbol and decimals, as its bridge stores them, win over the chain's facts", async () => {
    // The record says 6; the bridge's gas token metadata, abi.encode(name, symbol, decimals), says 18: the bridge is the chain's own word.
    const metadata = encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], ["OKB", "OKB", 18]);
    const t = await transferOf(row({ tokenAddress: OKB_L1 }), { metadata });
    expect(t.token).toEqual({ originNetwork: 0, address: OKB_L1, symbol: "OKB", decimals: 18, });
  });

  it("a zero-address leaf takes the symbol and decimals of the chain it names; decimals nobody has written are shown as none, never 18", async () => {
    expect((await transferOf(row({ tokenOriginNetwork: 39, tokenAddress: zeroAddress }))).token).toMatchObject({ symbol: "OKB", decimals: 6 });
    expect((await transferOf(row({ originNetwork: 37, tokenOriginNetwork: 37, tokenAddress: zeroAddress }))).token).toMatchObject({ symbol: "ETH", decimals: null });
  });
});
