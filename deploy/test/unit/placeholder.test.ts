// With --l1-bridge the placeholder read-back also asks the L1 bridge, by eth_call from the deployer, to bridgeAsset 1 RGP: it must revert.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeFunctionData, encodeAbiParameters, getAddress, parseAbi, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import type { Artifact } from "../../src/artifacts.ts";
import { fakeRequest, type FakeNode } from "../helpers/rome.ts";
import { loadPlaceholderRuntime } from "../../src/artifacts.ts";
import { deployPlaceholder, PLACEHOLDER, PLACEHOLDER_METADATA, verifyPlaceholder } from "../../src/placeholder.ts";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const RGP = A(0x30);
const L1_BRIDGE = A(0xb7);
const DEPLOYER = A(0xd1);
const art = { abi: [], bytecode: "0x60", deployedBytecode: "0x6001" } as unknown as Artifact;
const bridgeAbi = parseAbi(["function bridgeAsset(uint32 destinationNetwork, address destinationAddress, uint256 amount, address token, bool forceUpdateGlobalExitRoot, bytes permitData) payable"]);

function l1(init: { callBehaviour?: "revert" | "ok" | "network"; metadata?: Hex; chainId?: number } = {}) {
  const st = { calls: [] as { account?: Address; to: Address; data: Hex }[] };
  const pub = {
    getChainId: async () => init.chainId ?? 1,
    getCode: async () => "0x6001",
    readContract: async ({ functionName }: { functionName: string }) => {
      switch (functionName) {
        case "name": return PLACEHOLDER.name;
        case "symbol": return PLACEHOLDER.symbol;
        case "decimals": return PLACEHOLDER.decimals;
        case "totalSupply": return 0n;
        case "getTokenMetadata": return init.metadata ?? PLACEHOLDER_METADATA;
        default: throw new Error(`unexpected read ${functionName}`);
      }
    },
    call: async (p: { account?: Address; to: Address; data: Hex }) => {
      st.calls.push(p);
      if (init.callBehaviour === "network") throw new Error("HTTP request failed: fetch failed");
      if (init.callBehaviour === "ok") return { data: "0x" };
      throw new Error("The contract function \"bridgeAsset\" reverted with the following reason: RGP: balance");
    },
    waitForTransactionReceipt: async () => ({ status: "success", gasUsed: 1n, contractAddress: RGP }),
  };
  const wallet = { account: { address: DEPLOYER }, deployContract: async () => "0xaa" as Hex };
  return { st, pub: pub as never, wallet: wallet as never };
}

describe("verifyPlaceholder: the L1 bridge refuses to bridge the RGP", () => {
  it("calls bridgeAsset(1, deployer, 1, the placeholder, false, 0x) from the deployer and requires a revert; the row is logged", async () => {
    const c = l1();
    const lines: string[] = [];
    await verifyPlaceholder(c.pub, RGP, art.deployedBytecode, L1_BRIDGE, { from: DEPLOYER, log: (l) => lines.push(l) });
    expect(c.st.calls).toHaveLength(1);
    const call = c.st.calls[0] as { account: Address; to: Address; data: Hex };
    expect(call.account).toBe(DEPLOYER);
    expect(call.to).toBe(L1_BRIDGE);
    const d = decodeFunctionData({ abi: bridgeAbi, data: call.data });
    expect(d.functionName).toBe("bridgeAsset");
    expect(d.args).toEqual([1, getAddress(DEPLOYER), 1n, getAddress(RGP), false, "0x"]);
    expect(lines.join("\n")).toMatch(/bridgeAsset of 1 RGP on the L1 bridge: reverts \(.*RGP: balance/);
  });
  it("a bridgeAsset that does not revert fails the verification", async () => {
    const c = l1({ callBehaviour: "ok" });
    await expect(verifyPlaceholder(c.pub, RGP, art.deployedBytecode, L1_BRIDGE, { from: DEPLOYER, log: () => undefined })).rejects.toThrow(/bridgeAsset of 1 RGP .*did not revert/);
  });
  it("a transport failure is not a revert: the check is reported as not made, and fails", async () => {
    const c = l1({ callBehaviour: "network" });
    await expect(verifyPlaceholder(c.pub, RGP, art.deployedBytecode, L1_BRIDGE, { from: DEPLOYER, log: () => undefined })).rejects.toThrow(/could not be checked/);
  });
  it("without --l1-bridge nothing is called", async () => {
    const c = l1();
    await verifyPlaceholder(c.pub, RGP, art.deployedBytecode, undefined, { from: DEPLOYER, log: () => undefined });
    expect(c.st.calls).toEqual([]);
  });
  it("the old call shape still works (no deployer): the metadata check only", async () => {
    const c = l1();
    await verifyPlaceholder(c.pub, RGP, art.deployedBytecode, L1_BRIDGE);
    expect(c.st.calls).toEqual([]);
  });
  it("code on chain that is not the expected runtime fails, whatever the build says", async () => {
    const c = l1();
    await expect(verifyPlaceholder(c.pub, RGP, "0x6002", L1_BRIDGE, { from: DEPLOYER, log: () => undefined })).rejects.toThrow(/not the pinned RomeGasPlaceholder runtime/);
  });
  it("metadata bytes that differ still fail", async () => {
    const c = l1({ metadata: encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], ["x", "y", 18]) });
    await expect(verifyPlaceholder(c.pub, RGP, art.deployedBytecode, L1_BRIDGE, { from: DEPLOYER, log: () => undefined })).rejects.toThrow(/other metadata/);
  });
});

describe("deployPlaceholder passes the deployer to the read-back", () => {
  it("a --send run with --l1-bridge makes the revert call from the wallet's account", async () => {
    const c = l1();
    const lines: string[] = [];
    const outPath = join(mkdtempSync(join(tmpdir(), "ph-")), "o.json");
    await deployPlaceholder(c.pub, c.wallet, art, { dryRun: false, expectedRuntime: art.deployedBytecode, l1Bridge: L1_BRIDGE, outPath, log: (l) => lines.push(l) });
    expect(c.st.calls.map((x) => x.account)).toEqual([DEPLOYER]);
    expect(lines.join("\n")).toContain("bridgeAsset of 1 RGP on the L1 bridge: reverts");
  });
});

describe("deployPlaceholder sends only a build whose runtime is the pinned one", () => {
  it("a build with another runtime is refused before anything is estimated or sent, in a dry run too", async () => {
    for (const dryRun of [true, false]) {
      const c = l1();
      const sent: unknown[] = [];
      const wallet = { ...(c.wallet as object), deployContract: async (a: unknown) => { sent.push(a); return "0xaa" as Hex; } };
      const outPath = join(mkdtempSync(join(tmpdir(), "ph-")), "o.json");
      await expect(deployPlaceholder(c.pub, wallet as never, art, { dryRun, expectedRuntime: "0x6002", log: () => undefined, outPath }), `${dryRun}`).rejects.toThrow(/not the pinned runtime/);
      expect(sent).toEqual([]);
    }
  });
  it("by default the expected runtime is the committed file, which today's build is not", async () => {
    const c = l1();
    await expect(deployPlaceholder(c.pub, c.wallet, art, { dryRun: true, log: () => undefined })).rejects.toThrow(/not the pinned runtime/);
  });
});

describe("the committed RGP runtime (contracts/pinned)", () => {
  it("is the runtime of the RGP on Ethereum mainnet: 5,260 hex characters, solc 0.8.28 metadata at the end", () => {
    const code = loadPlaceholderRuntime();
    expect(code).toMatch(/^0x6080604052[0-9a-f]+736f6c634300081c0033$/);
    expect(code.length - 2).toBe(5260);
  });
});

// The one rule of every CLI (src/rome-chain.ts): no --gas-limit for a creation on a Rome chain; a node that cannot be told counts as Rome.
describe("deployPlaceholder refuses --gas-limit on a Rome chain", () => {
  const withNode = (node: FakeNode | "no-request") => {
    const c = l1();
    const sent: unknown[] = [];
    const pub = { ...(c.pub as object), ...(node === "no-request" ? {} : { request: fakeRequest(node) }), estimateGas: async () => 21000n };
    const wallet = { ...(c.wallet as object), deployContract: async (a: unknown) => { sent.push(a); return "0xaa" as Hex; } };
    return { pub: pub as never, wallet: wallet as never, sent };
  };
  const run = (n: ReturnType<typeof withNode>, dryRun: boolean, gasLimit?: bigint) =>
    deployPlaceholder(n.pub, n.wallet, art, { dryRun, expectedRuntime: art.deployedBytecode, log: () => undefined, outPath: join(mkdtempSync(join(tmpdir(), "ph-")), "o.json"), ...(gasLimit === undefined ? {} : { gasLimit }) });

  it.each(["rome", "refuses", "unreachable", "no-request"] as const)("a node that answers %s refuses --gas-limit, in a dry run and in a send, and sends nothing", async (node) => {
    for (const dryRun of [true, false]) {
      const n = withNode(node);
      await expect(run(n, dryRun, 30_000_000n), `${node} ${dryRun}`).rejects.toThrow(/(--gas-limit is refused for a creation on a Rome chain|is a Rome chain).*/);
      expect(n.sent).toEqual([]);
    }
  });
  it("a node that says plainly it is not Rome takes --gas-limit as before", async () => {
    const n = withNode("not-rome");
    await run(n, true, 30_000_000n);
    await run(n, false, 30_000_000n);
    expect(n.sent).toEqual([expect.objectContaining({ gas: 30_000_000n })]);
  });
  it("an undecided node without --gas-limit still deploys (the refusal is only of the override)", async () => {
    const n = withNode("refuses");
    await run(n, false);
    expect(n.sent).toHaveLength(1);
  });
  it("the refusal names the placeholder and the chain", async () => {
    await expect(run(withNode("refuses"), true, 1n)).rejects.toThrow(/placeholder: --gas-limit is refused for a creation on a Rome chain \(chain 1\).*nothing sent/);
  });
});
