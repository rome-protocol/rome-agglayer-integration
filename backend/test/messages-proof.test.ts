import { decodeFunctionData, encodeFunctionData, parseAbi, toFunctionSelector } from "viem";
import { describe, expect, it } from "vitest";
import { CLAIM_ASSET, CLAIM_MESSAGE } from "../src/worker/abis.js";
import { claimCalldata, claimProof, encodeClaim } from "../src/worker/proof.js";
import { ROME, fakeReads, leaf, proof, transfer } from "./worker-helpers.js";

// The proof of a claim, raw (GET /v1/messages/:id/proof): its fields carry the names of the bridge's claimMessage arguments, and claimCalldata is built on it, unchanged.
const NAMED = parseAbi(["function claimMessage(bytes32[32] smtProofLocalExitRoot, bytes32[32] smtProofRollupExitRoot, uint256 globalIndex, bytes32 mainnetExitRoot, bytes32 rollupExitRoot, uint32 originNetwork, address originAddress, uint32 destinationNetwork, address destinationAddress, uint256 amount, bytes metadata)"]);
const row = transfer({ originNetwork: 0, destinationNetwork: ROME, depositCount: 4 });
const message = () => fakeReads({ bridge: async () => leaf({ leafType: 1, globalIndex: 18446744073709551620n, amount: 12345678901234567890n, metadata: "0xdeadbeef", destinationAddress: "0x00000000000000000000000000000000000000d1" }) });

describe("claimProof", () => {
  it("re-encoded under the bridge's own argument names equals claimCalldata, for a message and for a token", async () => {
    for (const [kind, reads] of [["message", message()], ["token", fakeReads()]] as const) {
      const fields = await claimProof(() => reads, row);
      const data = await claimCalldata(() => reads, row);
      expect(fields, kind).toBeDefined();
      expect(data, kind).toBeDefined();
      expect(encodeClaim(fields!), kind).toBe(data);
      if (kind === "message") {
        const p = fields!.proof;
        const args = [p.smtProofLocalExitRoot, p.smtProofRollupExitRoot, BigInt(p.globalIndex), p.mainnetExitRoot, p.rollupExitRoot, p.originNetwork, p.originAddress, p.destinationNetwork, p.destinationAddress, BigInt(p.amount), p.metadata] as const;
        expect(encodeFunctionData({ abi: NAMED, functionName: "claimMessage", args: args as never })).toBe(data);
        expect(data!.slice(0, 10)).toBe(toFunctionSelector(CLAIM_MESSAGE));
        expect(fields!.functionName).toBe("claimMessage");
      } else {
        expect(data!.slice(0, 10)).toBe(toFunctionSelector(CLAIM_ASSET));
        expect(fields!.functionName).toBe("claimAsset");
      }
    }
  });

  it("names its fields as claimMessage's arguments, with the big numbers as decimal strings and the arrays 32 long", async () => {
    const fields = await claimProof(() => message(), row);
    expect(Object.keys(fields!.proof)).toEqual(NAMED[0].inputs.map((i) => i.name));
    expect(fields!.proof).toMatchObject({ globalIndex: "18446744073709551620", amount: "12345678901234567890", metadata: "0xdeadbeef", originNetwork: 0, destinationNetwork: ROME });
    expect(fields!.proof.smtProofLocalExitRoot).toEqual(proof().proofLocal);
    expect(fields!.proof.smtProofLocalExitRoot).toHaveLength(32);
    expect(fields!.proof.smtProofRollupExitRoot).toHaveLength(32);
    // the index the proof is for is the injected leaf's (the first the destination accepts), not the deposit's own
    expect(fields!.l1InfoTreeIndex).toBe(12);
    const decoded = decodeFunctionData({ abi: NAMED, data: encodeClaim(fields!) });
    expect(decoded.args?.[2]).toBe(18446744073709551620n);
  });

  it("is undefined, as claimCalldata is, while the service cannot prove the deposit", async () => {
    for (const reads of [fakeReads({ bridge: async () => undefined }), fakeReads({ l1InfoTreeIndex: async () => undefined }), fakeReads({ injectedLeaf: async () => undefined }), fakeReads({ claimProof: async () => undefined })]) {
      expect(await claimProof(() => reads, row)).toBeUndefined();
      expect(await claimCalldata(() => reads, row)).toBeUndefined();
    }
  });
});
