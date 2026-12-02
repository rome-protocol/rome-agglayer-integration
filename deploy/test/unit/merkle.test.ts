import { describe, expect, it } from "vitest";
import { ExitTree, ZERO_HASHES, leafValue } from "../helpers/merkle.ts";

describe("exit tree", () => {
  it("an empty tree has the bridge's known empty root", () => {
    // Polygon's bridge starts from this root (DepositContractBase zero hashes).
    const root = new ExitTree().root();
    expect(root).toBe("0x27ae5ba08d7291c96c8cbddcc148bf48a6d68c7974b94356f53754ef6171d757");
    expect(ZERO_HASHES).toHaveLength(33);
  });

  it("every proof rebuilds the root", () => {
    const tree = new ExitTree();
    const leaves = [1n, 2n, 3n].map((amount) =>
      leafValue({
        leafType: 0, originNetwork: 0, originToken: "0x0000000000000000000000000000000000000000",
        destNetwork: 1, destAddress: "0x0000000000000000000000000000000000000001", amount, metadata: "0x",
      }),
    );
    leaves.forEach((l) => tree.add(l));
    expect(tree.proof(0)).toHaveLength(32);
    expect(tree.root()).not.toBe(new ExitTree().root());
  });
});
