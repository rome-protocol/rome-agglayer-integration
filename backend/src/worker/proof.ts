import { encodeFunctionData, type Hex } from "viem";
import type { AggkitReads } from "../aggkit/client.js";
import type { Transfer } from "../transfers/types.js";
import { workerBridgeAbi, type Proof } from "./abis.js";

/** The arguments of the bridge's claimMessage and claimAsset (they take the same ones), under the names of the bridge's ABI. Numbers that can pass 2^53 are decimal strings. */
export interface ClaimArgs {
  smtProofLocalExitRoot: Hex[];
  smtProofRollupExitRoot: Hex[];
  globalIndex: string;
  mainnetExitRoot: Hex;
  rollupExitRoot: Hex;
  originNetwork: number;
  originAddress: Hex;
  destinationNetwork: number;
  destinationAddress: Hex;
  amount: string;
  metadata: Hex;
}

/** What a claim is made of: the function (a message leaf is claimed by claimMessage, a token leaf by claimAsset), the L1 info tree index the proof is for, and the arguments. */
export interface ClaimProofFields {
  functionName: "claimMessage" | "claimAsset";
  l1InfoTreeIndex: number;
  proof: ClaimArgs;
}

/**
 * The claim's proof for a deposit, from the proof flow the round trip proved: the leaf and its L1 info tree index come from the
 * origin's bridge service; the proof is for the first leaf at or after that index which the destination accepts (AggOracle injects only
 * the latest root on Rome; Ethereum has every settled leaf). Undefined while the service cannot prove the deposit yet.
 */
export async function claimProof(readsOf: (networkId: number) => AggkitReads, t: Pick<Transfer, "originNetwork" | "destinationNetwork" | "depositCount">): Promise<ClaimProofFields | undefined> {
  const src = readsOf(t.originNetwork);
  const leaf = await src.bridge({ networkId: t.originNetwork, depositCount: t.depositCount });
  const index = leaf && (await src.l1InfoTreeIndex({ networkId: t.originNetwork, depositCount: t.depositCount }));
  if (!leaf || index === undefined) return undefined;
  // Ethereum's tree is the service's own (network 0, asked on the origin's service); another destination is asked about itself.
  const onDestination = t.destinationNetwork === 0 ? src : readsOf(t.destinationNetwork);
  const injected = await onDestination.injectedLeaf({ networkId: t.destinationNetwork, leafIndex: index });
  const proof = injected && (await src.claimProof({ networkId: t.originNetwork, leafIndex: injected.index, depositCount: t.depositCount }));
  if (!proof) return undefined;
  return {
    functionName: leaf.leafType === 1 ? "claimMessage" : "claimAsset",
    l1InfoTreeIndex: injected.index,
    proof: {
      smtProofLocalExitRoot: proof.proofLocal as Hex[], smtProofRollupExitRoot: proof.proofRollup as Hex[], globalIndex: leaf.globalIndex.toString(),
      mainnetExitRoot: proof.mainnetExitRoot as Hex, rollupExitRoot: proof.rollupExitRoot as Hex, originNetwork: leaf.originNetwork, originAddress: leaf.originAddress as Hex,
      destinationNetwork: leaf.destinationNetwork, destinationAddress: leaf.destinationAddress as Hex, amount: leaf.amount.toString(), metadata: leaf.metadata as Hex,
    },
  };
}

/** The calldata of the claim a proof is for. */
export function encodeClaim(f: Pick<ClaimProofFields, "functionName" | "proof">): Hex {
  const p = f.proof;
  return encodeFunctionData({
    abi: workerBridgeAbi, functionName: f.functionName,
    args: [p.smtProofLocalExitRoot as Proof, p.smtProofRollupExitRoot as Proof, BigInt(p.globalIndex), p.mainnetExitRoot, p.rollupExitRoot, p.originNetwork, p.originAddress, p.destinationNetwork, p.destinationAddress, BigInt(p.amount), p.metadata],
  });
}

/**
 * The claim's calldata for a deposit (see claimProof). Undefined while the service cannot prove the deposit yet.
 * The worker sends it on Rome, and the claim route hands it to the person for any other chain.
 */
export async function claimCalldata(readsOf: (networkId: number) => AggkitReads, t: Pick<Transfer, "originNetwork" | "destinationNetwork" | "depositCount">): Promise<Hex | undefined> {
  const fields = await claimProof(readsOf, t);
  return fields && encodeClaim(fields);
}
