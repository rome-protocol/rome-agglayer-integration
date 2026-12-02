import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView } from "./api";
import { buttonState, etaOf, evmChainIdOf, type FormState, type Side } from "./bridgeModel";
import { evmNetworkOf } from "./networks";
import { ChainMark } from "../newscreens/Marks";
import { chainRefOf } from "../newscreens/model";

// Any AggLayer chain, by what the API's chain list says. Katana Bokuto is the first: its id, its coin, its node, its times and its logo are the API's.
const ROME_PROXY = "https://rome-node.example/";
const rome: ChainView = { networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", nativeDecimals: 18, etaSeconds: null, autoClaim: null, chainId: 200010, publicRpcUrl: ROME_PROXY, solana: null, explorerUrl: null, bridge: null };
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", nativeDecimals: 18, etaSeconds: 1080, etaInSeconds: 160, etaOutSeconds: 270, autoClaim: null, chainId: 11155111, explorerUrl: "https://sepolia.example", bridge: { name: "AggLayer", logo: "/v1/logos/agglayer" } };
const bokuto: ChainView = {
  networkId: 37, name: "Katana Bokuto", kind: "agglayer", nativeSymbol: "ETH", nativeDecimals: 18, etaSeconds: null, etaInSeconds: 150, etaOutSeconds: 330, autoClaim: false,
  chainId: 737373, publicRpcUrl: "https://rpc.bokuto.example", logo: "/v1/logos/katana", explorerUrl: "https://explorer.bokuto.example", bridge: { name: "AggLayer", logo: "/v1/logos/agglayer" },
};
const okb: ChainView = { networkId: 39, name: "X Layer Test", kind: "agglayer", nativeSymbol: "OKB", nativeDecimals: 6, etaSeconds: null, chainId: 1952, publicRpcUrl: "https://rpc.xlayer.example", autoClaim: null, bridge: null };
const chains = [rome, sepolia, bokuto];
const other = (chain: ChainView): Side => ({ kind: "other", chain });
const ids = { ethereumChainId: 11155111, romeChainId: 200010 };

describe("the wallet on any EVM chain", () => {
  it("names each chain's own id for the wallet: Rome's, Ethereum's, and Bokuto's from the API's chain list", () => {
    expect(evmChainIdOf({ kind: "rome", chain: rome }, ids)).toBe(200010);
    expect(evmChainIdOf(other(sepolia), ids)).toBe(11155111);
    expect(evmChainIdOf(other(bokuto), ids)).toBe(737373);
  });
  it("names no id for a chain whose facts name none, so a send on it is refused rather than sent to the wallet's current network", () => {
    expect(evmChainIdOf(other({ ...bokuto, chainId: null }), ids)).toBeNull();
    const unnamed: ChainView = { ...bokuto };
    delete unnamed.chainId;
    expect(evmChainIdOf(other(unnamed), ids)).toBeNull();
    expect(evmChainIdOf({ kind: "solana" }, ids)).toBeNull();
  });
  it("asks for the switch on Bokuto with its own id (the existing Switch to <chain> button)", () => {
    const form: FormState = {
      direction: "toRome", romeSide: "solana", otherId: 37, chains, bridge: { kind: "ready", switches: { outbound: true, inbound: true } },
      wallets: { evm: "0xabc", solana: null }, custom: null, evmChainId: 11155111, ...ids, quote: { kind: "idle" }, canBridge: false, amountCheck: { kind: "ok" },
    };
    expect(buttonState(form)).toMatchObject({ kind: "switch", text: "Switch to Katana Bokuto", chainId: 737373 });
  });
  it("adds Bokuto to a wallet with its public node and its coin's own symbol and decimals", () => {
    expect(evmNetworkOf(chains, 737373)).toEqual({ chainId: 737373, name: "Katana Bokuto", symbol: "ETH", decimals: 18, rpcUrl: "https://rpc.bokuto.example" });
  });
  it("adds a chain whose coin is not ETH with that coin's symbol and decimals, never ETH and 18", () => {
    expect(evmNetworkOf([...chains, okb], 1952)).toEqual({ chainId: 1952, name: "X Layer Test", symbol: "OKB", decimals: 6, rpcUrl: "https://rpc.xlayer.example" });
  });
  it("adds Rome with the proxy its own entry gives, and nothing for a chain with no public node, an unknown coin, or an id the list does not have", () => {
    expect(evmNetworkOf(chains, 200010)).toEqual({ chainId: 200010, name: "Rome Hadrian", symbol: "USDC", decimals: 18, rpcUrl: ROME_PROXY });
    // A Rome entry with no proxy, or no coin, is not made up: no wallet is told to add it.
    expect(evmNetworkOf([{ ...rome, publicRpcUrl: null }], 200010)).toBeNull();
    expect(evmNetworkOf([{ ...rome, nativeSymbol: null }], 200010)).toBeNull();
    expect(evmNetworkOf(chains, 11155111)).toBeNull();
    expect(evmNetworkOf([rome, { ...bokuto, publicRpcUrl: null }], 737373)).toBeNull();
    expect(evmNetworkOf([rome, { ...bokuto, nativeSymbol: null }], 737373)).toBeNull();
    expect(evmNetworkOf([rome, { ...bokuto, nativeDecimals: null }], 737373)).toBeNull();
    expect(evmNetworkOf(chains, 999)).toBeNull();
    expect(evmNetworkOf(null, 737373)).toBeNull();
  });
  it("takes only a public https node a wallet may be given", () => {
    expect(evmNetworkOf([rome, { ...bokuto, publicRpcUrl: "http://rpc.bokuto.example" }], 737373)).toBeNull();
  });
  it("does not carry the chain's bridge-service URL: the API no longer sends it", () => {
    // @ts-expect-error ChainView has no bridgeServiceUrl any more
    const old: ChainView = { ...bokuto, bridgeServiceUrl: null };
    expect(old).toBeDefined();
  });
});

describe("a time for each direction", () => {
  it("is the time into Rome for a send toward Rome and the time out of Rome for a send away from it", () => {
    expect(etaOf(bokuto, "toRome")).toBe(150);
    expect(etaOf(bokuto, "fromRome")).toBe(330);
    expect(etaOf(sepolia, "toRome")).toBe(160);
    expect(etaOf(sepolia, "fromRome")).toBe(270);
  });
  it("is no time when the API has none for that direction, whatever the other direction says", () => {
    expect(etaOf({ ...bokuto, etaInSeconds: null, etaOutSeconds: 330 }, "toRome")).toBeNull();
    expect(etaOf({ ...bokuto, etaInSeconds: 150, etaOutSeconds: null }, "fromRome")).toBeNull();
    expect(etaOf(null, "toRome")).toBeNull();
  });
  it("falls back to the one old time only when the API sends no per-direction fields at all", () => {
    expect(etaOf({ ...okb, etaSeconds: 600 }, "toRome")).toBe(600);
    expect(etaOf({ ...okb, etaSeconds: 600 }, "fromRome")).toBe(600);
    expect(etaOf(okb, "toRome")).toBeNull();
  });
});

describe("the chain's own logo on its mark", () => {
  it("takes the chain's own logo for an AggLayer chain, ahead of the route mark on its bridge", () => {
    expect(chainRefOf(bokuto)).toMatchObject({ kind: "agglayer", name: "Katana Bokuto", logo: "/v1/logos/katana" });
  });
  it("takes the route mark when the chain has no logo of its own, and nothing when neither is there", () => {
    const plain: ChainView = { ...bokuto };
    delete plain.logo;
    expect(chainRefOf(plain)).toMatchObject({ logo: "/v1/logos/agglayer" });
    expect(chainRefOf({ ...okb })).toMatchObject({ logo: null });
  });
  it("draws the image from the API's logos path on the mark, and the first letter when the chain has none", () => {
    const withLogo = renderToStaticMarkup(<ChainMark chain={chainRefOf(bokuto)} />);
    expect(withLogo).toMatch(/<img [^>]*src="[^"]*\/v1\/logos\/katana"/);
    const letter = renderToStaticMarkup(<ChainMark chain={chainRefOf(okb)} />);
    expect(letter).not.toContain("<img");
    expect(letter).toContain(">X<");
  });
  it("never loads a logo from anywhere but the API's logos path", () => {
    const html = renderToStaticMarkup(<ChainMark chain={chainRefOf({ ...bokuto, logo: "https://evil.example/x.png" })} />);
    expect(html).not.toContain("evil.example");
  });
});
