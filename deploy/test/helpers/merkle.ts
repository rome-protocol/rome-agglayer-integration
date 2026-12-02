// The bridge's exit tree: a 32-level sparse Merkle tree over keccak256, as in
// agglayer-contracts DepositContractBase. Used to build claim proofs in tests.
import { encodePacked, keccak256, type Address, type Hex } from "viem";

export const DEPTH = 32;
const ZERO32: Hex = `0x${"00".repeat(32)}`;
const hashPair = (a: Hex, b: Hex): Hex => keccak256(encodePacked(["bytes32", "bytes32"], [a, b]));

export const ZERO_HASHES: Hex[] = (() => {
  const z: Hex[] = [ZERO32];
  for (let i = 1; i <= DEPTH; i++) z.push(hashPair(z[i - 1] as Hex, z[i - 1] as Hex));
  return z;
})();

export function leafValue(leaf: {
  leafType: number; originNetwork: number; originToken: Address; destNetwork: number;
  destAddress: Address; amount: bigint; metadata: Hex;
}): Hex {
  return keccak256(
    encodePacked(
      ["uint8", "uint32", "address", "uint32", "address", "uint256", "bytes32"],
      [leaf.leafType, leaf.originNetwork, leaf.originToken, leaf.destNetwork, leaf.destAddress, leaf.amount, keccak256(leaf.metadata)],
    ),
  );
}

export class ExitTree {
  private leaves: Hex[] = [];

  add(leaf: Hex): number {
    this.leaves.push(leaf);
    return this.leaves.length - 1;
  }

  private levels(): Hex[][] {
    const levels: Hex[][] = [this.leaves];
    for (let h = 0; h < DEPTH; h++) {
      const cur = levels[h] as Hex[];
      const next: Hex[] = [];
      for (let i = 0; i < cur.length; i += 2) next.push(hashPair(cur[i] as Hex, cur[i + 1] ?? (ZERO_HASHES[h] as Hex)));
      levels.push(next);
    }
    return levels;
  }

  root(): Hex {
    return (this.levels()[DEPTH]?.[0] ?? ZERO_HASHES[DEPTH]) as Hex;
  }

  proof(index: number): Hex[] {
    const levels = this.levels();
    return Array.from({ length: DEPTH }, (_, h) => (levels[h]?.[(index >> h) ^ 1] ?? ZERO_HASHES[h]) as Hex);
  }
}
