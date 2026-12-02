import { describe, expect, it } from "vitest";
import type { ChainView } from "./api";
import { chooseRome, chosenRomeId, romeChainOf, romeChainsOf, romeIdOfTransfer, romeLabel, romeNodeOf } from "./rome";
import { networkOf } from "./network";
import { sidesOf, type FormState } from "./bridgeModel";

const view = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const alpha = view({ networkId: 11, name: "Rome Alpha", kind: "rome", chainId: 1101, solana: { cluster: "devnet", explorerUrl: "https://a.example" } });
const beta = view({ networkId: 12, name: "Rome Beta", kind: "rome", chainId: 1202, solana: { cluster: "mainnet-beta", explorerUrl: "https://b.example" } });
const eth = view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", chainId: 11155111 });
const one = [alpha, eth];
const two = [alpha, eth, beta];

describe("the Rome chains of the chain list", () => {
  it("are the entries of kind rome, in the list's order", () => {
    expect(romeChainsOf(two).map((c) => c.name)).toEqual(["Rome Alpha", "Rome Beta"]);
    expect(romeChainsOf(null)).toEqual([]);
  });
  it("give the chosen chain, else the first one, else none", () => {
    expect(romeChainOf(two, 12)?.name).toBe("Rome Beta");
    expect(romeChainOf(two, null)?.name).toBe("Rome Alpha");
    expect(romeChainOf(two, 99)?.name).toBe("Rome Alpha");
    expect(romeChainOf(one)?.name).toBe("Rome Alpha");
    expect(romeChainOf([eth], 12)).toBeNull();
    expect(romeChainOf(null)).toBeNull();
  });
  it("are named by their own name when there is one, and as Rome when there are several or the API gives none", () => {
    expect(romeLabel(one)).toBe("Rome Alpha");
    expect(romeLabel(two)).toBe("Rome");
    expect(romeLabel([eth])).toBe("Rome");
    expect(romeLabel(null)).toBe("Rome");
    expect(romeLabel([view({ networkId: 3, name: " ", kind: "rome" })])).toBe("Rome");
  });
  it("keep the visitor's choice for the wallet lane", () => {
    expect(chosenRomeId()).toBeNull();
    chooseRome(12);
    expect(chosenRomeId()).toBe(12);
    chooseRome(null);
  });
  it("read the Rome chain of a transfer from the end that is a Rome chain", () => {
    expect(romeIdOfTransfer({ source: { networkId: 0, name: "x" }, destination: { networkId: 12, name: "y" } }, two)).toBe(12);
    expect(romeIdOfTransfer({ source: { networkId: 11, name: "x" }, destination: { networkId: 0, name: "y" } }, two)).toBe(11);
    expect(romeIdOfTransfer({ source: { networkId: 0, name: "x" }, destination: { networkId: 5, name: "y" } }, two)).toBeNull();
    expect(romeIdOfTransfer({}, two)).toBeNull();
  });
});

describe("the page on the chosen Rome chain", () => {
  const form = (o: Partial<FormState>): FormState => ({
    direction: "toRome", romeSide: "rome", otherId: 0, chains: two, bridge: { kind: "loading" }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
    ethereumChainId: null, romeChainId: null, quote: { kind: "idle" }, canBridge: false, amountCheck: { kind: "ok" }, ...o,
  });
  it("puts the chosen chain on the Rome side, and the first one when none is chosen", () => {
    expect(sidesOf(form({ romeId: 12 })).receive).toMatchObject({ kind: "rome", chain: { networkId: 12 } });
    expect(sidesOf(form({})).receive).toMatchObject({ kind: "rome", chain: { networkId: 11 } });
    expect(sidesOf(form({ chains: one, romeId: 12 })).receive).toMatchObject({ kind: "rome", chain: { networkId: 11 } });
  });
  it("takes the chain id and the cluster from the chosen chain", () => {
    expect(networkOf(two, 12)).toMatchObject({ romeChainId: 1202, solana: { cluster: "mainnet-beta" } });
    expect(networkOf(two)).toMatchObject({ romeChainId: 1101, solana: { cluster: "devnet" } });
  });
});

describe("the node and the program of a Rome chain come from the chain's own entry", () => {
  const node = (over: Partial<ChainView> = {}) => view({ networkId: 21, name: "Rome Gamma", kind: "rome", publicRpcUrl: "https://gamma.example/", romeEvmProgramId: "GammaProgram1111111111111111111111111111111", ...over });
  it("gives the proxy and the program of the chain it is asked of, so a second Rome chain signs and reads on its own", () => {
    expect(romeNodeOf(node())).toEqual({ proxyUrl: "https://gamma.example/", programId: "GammaProgram1111111111111111111111111111111" });
    expect(romeNodeOf(node({ publicRpcUrl: "  https://delta.example/  ", romeEvmProgramId: " DeltaProgram " }))).toEqual({ proxyUrl: "https://delta.example/", programId: "DeltaProgram" });
  });
  it("gives nothing for a chain whose entry names no https proxy or no program, and for no chain: nothing is assumed", () => {
    expect(romeNodeOf(node({ publicRpcUrl: null }))).toBeNull();
    expect(romeNodeOf(node({ publicRpcUrl: "http://plain.example/" }))).toBeNull();
    expect(romeNodeOf(node({ romeEvmProgramId: null }))).toBeNull();
    expect(romeNodeOf(node({ romeEvmProgramId: "  " }))).toBeNull();
    expect(romeNodeOf(null)).toBeNull();
    expect(romeNodeOf(view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", publicRpcUrl: "https://eth.example/", romeEvmProgramId: "X" }))).toBeNull();
  });
});
