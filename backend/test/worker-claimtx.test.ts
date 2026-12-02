import { toEventSelector, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import type { RouteReads } from "../src/routes/reader.js";
import { CLAIM_LOOKBACK_BLOCKS, createDestination } from "../src/worker/chain.js";

// The destination bridge's ClaimEvent for a leaf's global index, in the last blocks, gives the transaction that claimed it.
const BRIDGE = "0x00000000000000000000000000000000000000b1" as Hex;
const TOPIC = toEventSelector("ClaimEvent(uint256,uint32,address,address,uint256)");
const word = (n: bigint) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

const destination = (logs: { topics: Hex[]; data: Hex; tx?: Hex }[], head = 20_000) => {
  const logsRead = vi.fn(async () => logs);
  const reads = { blockNumber: vi.fn(async () => head), logs: logsRead } as unknown as RouteReads;
  return { logsRead, d: createDestination({ reads, romeNetworkId: 7, bridgeFor: async () => BRIDGE }) };
};

describe("createDestination.claimTx", () => {
  it("asks the bridge for its ClaimEvent in the last 5,000 blocks", async () => {
    const { d, logsRead } = destination([]);
    await d.claimTx!({ networkId: 7, globalIndex: 4n });
    expect(CLAIM_LOOKBACK_BLOCKS).toBe(5000);
    expect(logsRead).toHaveBeenCalledWith(7, { address: BRIDGE, topics: [TOPIC], fromBlock: 15_000, toBlock: 20_000 });
  });
  it("starts at block 0 on a chain younger than the lookback", async () => {
    const { d, logsRead } = destination([], 100);
    await d.claimTx!({ networkId: 7, globalIndex: 4n });
    expect(logsRead).toHaveBeenCalledWith(7, expect.objectContaining({ fromBlock: 0, toBlock: 100 }));
  });
  it("matches the event on the first data word, the global index, and gives its transaction", async () => {
    const { d } = destination([
      { topics: [TOPIC], data: `${word(3n)}${"00".repeat(64)}` as Hex, tx: tx(1) },
      { topics: [TOPIC], data: `${word(4n)}${"00".repeat(64)}` as Hex, tx: tx(2) },
    ]);
    expect(await d.claimTx!({ networkId: 7, globalIndex: 4n })).toBe(tx(2));
  });
  it("gives nothing when no event carries the index, or the node does not say the transaction", async () => {
    expect(await destination([{ topics: [TOPIC], data: word(3n), tx: tx(1) }]).d.claimTx!({ networkId: 7, globalIndex: 4n })).toBeUndefined();
    expect(await destination([{ topics: [TOPIC], data: word(4n) }]).d.claimTx!({ networkId: 7, globalIndex: 4n })).toBeUndefined();
  });
  it("gives nothing for a reader that cannot read logs", async () => {
    const d = createDestination({ reads: {} as RouteReads, romeNetworkId: 7, bridgeFor: async () => BRIDGE });
    expect(await d.claimTx!({ networkId: 7, globalIndex: 4n })).toBeUndefined();
  });
});
