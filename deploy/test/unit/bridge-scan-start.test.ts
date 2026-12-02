// The config's bridgeDeploymentBlock is checked, not trusted. A block later than the bridge's creation drops every earlier mapping, so it must be refused:
// by the bridge's creation receipt when the config names it, else by "no bridge code at block - 1" where the node serves old state (and a node that cannot answer is an error, never a pass).
import { describe, expect, it } from "vitest";
import { bridgeScanStart, parseAssetBookConfig } from "../../src/assetbook.ts";
import type { Address, Hex } from "viem";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const BRIDGE = A(0xc3);
const TX = `0x${"22".repeat(32)}` as Hex;
const CODE = "0x6080" as Hex;
const CREATED = 1_000n;

/** A fake node: the bridge has code from block CREATED on; `oldState: false` answers nothing for a block in the past, as a pruned node does. */
const node = (o: { oldState?: boolean; receiptTo?: Address | null; receiptBlock?: bigint } = {}) => ({
  getCode: async (a: { address: Address; blockNumber?: bigint }) => {
    if (a.blockNumber !== undefined && o.oldState === false) throw new Error("missing trie node: the state of this block is not served\nmore");
    return a.blockNumber === undefined || a.blockNumber >= CREATED ? CODE : "0x";
  },
  getTransactionReceipt: async () => ({ contractAddress: o.receiptTo === undefined ? BRIDGE : o.receiptTo, blockNumber: o.receiptBlock ?? CREATED, status: "success" }),
}) as never;

describe("the bridge's scan start is checked, not trusted", () => {
  it("accepts a block at or before the creation: the bridge has no code one block earlier", async () => {
    expect((await bridgeScanStart(node(), BRIDGE, { bridgeDeploymentBlock: 1_000 })).block).toBe(1_000n);
    expect((await bridgeScanStart(node(), BRIDGE, { bridgeDeploymentBlock: 1 })).block).toBe(1n);
    expect((await bridgeScanStart(node(), BRIDGE, { bridgeDeploymentBlock: 0 })).block).toBe(0n);
  });
  it("refuses a block later than the creation: the bridge already has code at block - 1", async () => {
    await expect(bridgeScanStart(node(), BRIDGE, { bridgeDeploymentBlock: 1_001 })).rejects.toThrow(/later than the bridge's deployment: the bridge already has code at block 1000/);
    await expect(bridgeScanStart(node(), BRIDGE, { bridgeDeploymentBlock: 5_000 })).rejects.toThrow(/later than the bridge's deployment/);
  });
  it("refuses when the node does not serve old state (never a pass) and names the way out; a block 0 needs no read", async () => {
    await expect(bridgeScanStart(node({ oldState: false }), BRIDGE, { bridgeDeploymentBlock: 900 })).rejects.toThrow(/cannot be checked.*bridgeCreationTx/);
    expect((await bridgeScanStart(node({ oldState: false }), BRIDGE, { bridgeDeploymentBlock: 0 })).block).toBe(0n);
  });
  it("without a block and without a creation transaction there is nothing to scan from", async () => {
    await expect(bridgeScanStart(node(), BRIDGE, {})).rejects.toThrow(/no bridgeDeploymentBlock/);
  });
  it("with the creation transaction the block comes from its receipt, needing no old state: a later configured block is refused, an earlier or no block is fine", async () => {
    const n = node({ oldState: false });
    expect((await bridgeScanStart(n, BRIDGE, { bridgeCreationTx: TX })).block).toBe(CREATED);
    expect((await bridgeScanStart(n, BRIDGE, { bridgeCreationTx: TX, bridgeDeploymentBlock: 1_000 })).block).toBe(1_000n);
    expect((await bridgeScanStart(n, BRIDGE, { bridgeCreationTx: TX, bridgeDeploymentBlock: 10 })).block).toBe(10n);
    await expect(bridgeScanStart(n, BRIDGE, { bridgeCreationTx: TX, bridgeDeploymentBlock: 1_001 })).rejects.toThrow(/later than the bridge's creation block 1000/);
  });
  it("a creation transaction that did not create the bridge is refused", async () => {
    await expect(bridgeScanStart(node({ receiptTo: A(0x99) }), BRIDGE, { bridgeCreationTx: TX })).rejects.toThrow(/did not create the bridge/);
    await expect(bridgeScanStart(node({ receiptTo: null }), BRIDGE, { bridgeCreationTx: TX })).rejects.toThrow(/did not create the bridge/);
  });
  it("the config's bridgeCreationTx is optional and a transaction hash", () => {
    const base = { bridge: BRIDGE, romeSplFactory: A(0xd4), legacySplFactory: A(0xd9), homeNetwork: 74, deployer: A(0xa1), adminSafe: A(0xaa), fastSafe: A(0xff), timelockDelaySeconds: 3600 };
    expect(parseAssetBookConfig(base).bridgeCreationTx).toBeUndefined();
    expect(parseAssetBookConfig({ ...base, bridgeCreationTx: TX.toUpperCase().replace("0X", "0x") }).bridgeCreationTx).toBe(TX);
    for (const bad of ["0x12", 5, "nope"]) expect(() => parseAssetBookConfig({ ...base, bridgeCreationTx: bad })).toThrow(/bridgeCreationTx/);
  });
});
