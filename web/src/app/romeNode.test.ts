import { afterEach, describe, expect, it } from "vitest";
import type { ChainView } from "./api";
import { chooseRome } from "./rome";
import { chosenRomeNode } from "./romeNode";

const rome = (networkId: number, name: string, node: Partial<ChainView> = {}): ChainView => ({ networkId, name, kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, publicRpcUrl: `https://${name.toLowerCase()}.example/`, romeEvmProgramId: `${name}Program`, ...node });
const eth: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null };

afterEach(() => chooseRome(null));

describe("the node of the chosen Rome chain", () => {
  it("is the first Rome chain's while none is chosen, and the chosen chain's own after: a second Rome chain is called on its own proxy and program", async () => {
    const list = async () => [rome(11, "Alpha"), eth, rome(12, "Beta")];
    expect(await chosenRomeNode(list)).toEqual({ proxyUrl: "https://alpha.example/", programId: "AlphaProgram" });
    chooseRome(12);
    expect(await chosenRomeNode(list)).toEqual({ proxyUrl: "https://beta.example/", programId: "BetaProgram" });
  });
  it("stops with a line a person can read when the list gives the chain no proxy or program, or no Rome chain: it never falls back to another chain's", async () => {
    for (const list of [[rome(11, "Alpha", { publicRpcUrl: null })], [rome(11, "Alpha", { romeEvmProgramId: null })], [eth], []]) {
      await expect(chosenRomeNode(async () => list)).rejects.toThrow(/Network details did not load/);
    }
    chooseRome(12);
    await expect(chosenRomeNode(async () => [rome(11, "Alpha"), rome(12, "Beta", { publicRpcUrl: null })])).rejects.toThrow(/Network details did not load/);
  });
});
