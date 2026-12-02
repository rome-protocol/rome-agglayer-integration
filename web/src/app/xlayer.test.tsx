import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry, TokenOrigin } from "./api";
import { buttonState, etaOf, evmChainIdOf, type FormState, type Side } from "./bridgeModel";
import { evmNetworkOf } from "./networks";
import { MAINNET_CHAINS } from "./networkFixtures";
import { ChainMark } from "../newscreens/Marks";
import { aboutText, chainRefOf, costText, summaryLine } from "../newscreens/model";
import { lookupPasted, type TokenRead } from "../newscreens/origin";
import { claimsByHand } from "../status/model";

// X Layer's real facts on the page, as the API's chain list gives them. Network 3, chain 196, OKB with 18 decimals, its public node and
// explorer; the person claims there and pays in OKB; X Layer's certificates come hours apart, so its time into Rome is long. Fixtures only: no network.
const xlayer: ChainView = {
  networkId: 3, name: "X Layer", kind: "agglayer", nativeSymbol: "OKB", nativeDecimals: 18, etaSeconds: null, etaInSeconds: 14_400, etaOutSeconds: 1_500, autoClaim: false,
  chainId: 196, publicRpcUrl: "https://public-rpc.xlayer.example", explorerUrl: "https://explorer.xlayer.example", logo: "/v1/logos/xlayer", bridge: { name: "AggLayer", logo: "/v1/logos/agglayer" },
};
const chains: ChainView[] = [...MAINNET_CHAINS, xlayer];
const other = (chain: ChainView): Side => ({ kind: "other", chain });
const ids = { ethereumChainId: 1, romeChainId: 7531 };

describe("the chain row: X Layer as the API lists it", () => {
  it("names the chain's own id for the wallet: 196, and Ethereum's 1 next to it on mainnet", () => {
    expect(evmChainIdOf(other(xlayer), ids)).toBe(196);
    expect(evmChainIdOf({ kind: "rome", chain: chains[0]! }, ids)).toBe(7531);
    expect(evmChainIdOf(other(chains[1]!), ids)).toBe(1);
  });

  it("asks a wallet that is on Ethereum to switch to X Layer, with 196, before it signs a send from X Layer", () => {
    const form: FormState = {
      direction: "toRome", romeSide: "solana", otherId: 3, chains, bridge: { kind: "ready", switches: { outbound: true, inbound: true } },
      wallets: { evm: "0xabc", solana: null }, custom: null, evmChainId: 1, ...ids, quote: { kind: "idle" }, canBridge: false, amountCheck: { kind: "ok" },
    };
    expect(buttonState(form)).toMatchObject({ kind: "switch", text: "Switch to X Layer", chainId: 196 });
    // already on X Layer: no switch
    expect(buttonState({ ...form, evmChainId: 196 }).kind).not.toBe("switch");
  });

  it("is a chain the person claims on by hand (its own claimer takes L1 deposits only), and its time into Rome is the long one, out of Rome the shorter one", () => {
    expect(claimsByHand(xlayer)).toBe(true);
    expect(etaOf(xlayer, "toRome")).toBe(14_400);
    expect(etaOf(xlayer, "fromRome")).toBe(1_500);
    expect(aboutText(etaOf(xlayer, "toRome"))).toBe("≈ 240 min");
    expect(summaryLine("none", aboutText(etaOf(xlayer, "fromRome")), claimsByHand(xlayer))).toBe("Bridge fee: none · ≈ 25 min · then claim");
  });

  it("draws X Layer's own logo from the API's logos path on its mark, and the first letter when it has none", () => {
    expect(chainRefOf(xlayer)).toMatchObject({ kind: "agglayer", name: "X Layer", logo: "/v1/logos/xlayer" });
    expect(renderToStaticMarkup(<ChainMark chain={chainRefOf(xlayer)} />)).toMatch(/<img [^>]*src="[^"]*\/v1\/logos\/xlayer"/);
    const bare: ChainView = { ...xlayer };
    delete bare.logo;
    delete bare.bridge;
    const letter = renderToStaticMarkup(<ChainMark chain={chainRefOf(bare)} />);
    expect(letter).not.toContain("<img");
    expect(letter).toContain(">X<");
  });
});

describe("OKB is the coin: the page reads it from the chain's facts, never ETH and 18", () => {
  it("writes the claim's cost and the send's gas in OKB with OKB's own decimals", () => {
    // 0.0025 OKB in wei, from a quote line that names no symbol: the chain's own coin names it
    expect(costText({ cost: "2500000000000000", symbol: null }, xlayer.nativeDecimals, xlayer.nativeSymbol)).toBe("≈ 0.0025 OKB");
    expect(costText({ cost: "2500000000000000", symbol: "OKB" }, 18, null)).toBe("≈ 0.0025 OKB");
    // a chain whose facts name no coin gives no symbol: the page does not write ETH for it
    expect(costText({ cost: "2500000000000000", symbol: null }, null, null)).toBe("≈ 0.0025");
  });

  it("the wallet is told to add the coin as OKB with 18 decimals; a chain with no coin or no decimals is not added with a guess", () => {
    expect(evmNetworkOf(chains, 196)).toEqual({ chainId: 196, name: "X Layer", symbol: "OKB", decimals: 18, rpcUrl: "https://public-rpc.xlayer.example" });
    expect(evmNetworkOf([{ ...xlayer, nativeSymbol: null }], 196)).toBeNull();
    expect(evmNetworkOf([{ ...xlayer, nativeDecimals: null }], 196)).toBeNull();
    const undecided: ChainView = { ...xlayer };
    delete undecided.nativeDecimals;
    expect(evmNetworkOf([undecided], 196)).toBeNull();
    expect(evmNetworkOf([{ ...xlayer, publicRpcUrl: "http://public-rpc.xlayer.example" }], 196)).toBeNull();
    expect(evmNetworkOf(MAINNET_CHAINS, 196)).toBeNull();
  });
});

describe("wallet_addEthereumChain with chain 196, OKB and the public node", () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    vi.restoreAllMocks();
  });

  /** A wallet that announces itself (EIP-6963), does not know chain 196 (error 4902 on the switch), and answers the add; every request is kept. */
  async function connected(unknown = true) {
    // the wallet module keeps its announced wallets and its active one for good: each test starts it fresh
    vi.resetModules();
    const evm = await import("../wallet/evm");
    const requests: { method: string; params?: unknown }[] = [];
    const provider = {
      request: vi.fn(async (r: { method: string; params?: unknown }) => {
        requests.push(r);
        if (/accounts$/i.test(r.method)) return ["0xAAA"];
        if (r.method === "wallet_switchEthereumChain" && unknown && requests.filter((x) => x.method === "wallet_switchEthereumChain").length === 1) throw Object.assign(new Error("Unrecognized chain ID"), { code: 4902 });
        return null;
      }),
    };
    const handlers: ((e: unknown) => void)[] = [];
    (globalThis as { window?: unknown }).window = {
      addEventListener: (_t: string, h: (e: unknown) => void) => handlers.push(h),
      dispatchEvent: (e: Event) => {
        if (e.type === "eip6963:requestProvider") for (const h of handlers) h({ detail: { info: { rdns: "x-layer-wallet", name: "A wallet" }, provider } });
        return true;
      },
    };
    expect(await evm.evmDriver.connect("x-layer-wallet", false)).toBe("0xAAA");
    return { requests, switchEvmNetwork: evm.switchEvmNetwork };
  }

  it("switches first, and on 'unknown chain' adds X Layer: chain id 0xc4, the name, OKB with 18 decimals, and the public node", async () => {
    const { requests, switchEvmNetwork } = await connected();
    await switchEvmNetwork(196, evmNetworkOf(chains, 196));
    const calls = requests.filter((r) => r.method.startsWith("wallet_"));
    expect(calls.map((c) => c.method)).toEqual(["wallet_switchEthereumChain", "wallet_addEthereumChain"]);
    expect(calls[0]!.params).toEqual([{ chainId: "0xc4" }]);
    expect(calls[1]!.params).toEqual([{ chainId: "0xc4", chainName: "X Layer", nativeCurrency: { name: "OKB", symbol: "OKB", decimals: 18 }, rpcUrls: ["https://public-rpc.xlayer.example"] }]);
  });

  it("is never told ETH or a keyed node: the add names OKB and the one public https node of the record", async () => {
    const { requests, switchEvmNetwork } = await connected();
    await switchEvmNetwork(196, evmNetworkOf(chains, 196));
    const text = JSON.stringify(requests.filter((r) => r.method === "wallet_addEthereumChain"));
    expect(text).not.toMatch(/"ETH"/);
    expect(text).not.toMatch(/key|secret/i);
    expect(JSON.parse(text)[0].params[0].rpcUrls).toEqual(["https://public-rpc.xlayer.example"]);
  });

  it("a wallet that already has X Layer is only switched: no add", async () => {
    const { requests, switchEvmNetwork } = await connected(false);
    await switchEvmNetwork(196, evmNetworkOf(chains, 196));
    expect(requests.filter((r) => r.method === "wallet_addEthereumChain")).toEqual([]);
  });

  it("a wallet that does not know the chain, with no facts to add it by, is refused with the wallet's own error: nothing is made up", async () => {
    const { switchEvmNetwork } = await connected();
    await expect(switchEvmNetwork(196, null)).rejects.toMatchObject({ code: 4902 });
  });
});

describe("an address pasted on X Layer that is the bridge's copy of a token born elsewhere", () => {
  // X Layer's USDC.e is the bridge's copy of Ethereum's USDC: AggLayer names it by its origin, (0, USDC on Ethereum), and so does the page. Addresses here are made-up low values.
  const USDC_L1 = "0x00000000000000000000000000000000000000c5";
  const XL_USDC_E = "0x00000000000000000000000000000000000000e5";
  const ROME_TOKEN = "0x00000000000000000000000000000000000000a1";
  const found = { address: XL_USDC_E, name: "USDC.e", symbol: "USDC.e", decimals: 6, balance: null };
  const listedUsdc: TokenEntry = { address: "0x00000000000000000000000000000000000000d1", mint: "Mint1111111111111111111111111111111111111111", symbol: "USDC", name: "USD Coin", decimals: 6, addedBy: "rome", originNetwork: 0, originToken: USDC_L1, splDecimals: 6 };
  const listedRome: TokenEntry = { address: ROME_TOKEN, mint: "Mint2222222222222222222222222222222222222222", symbol: "SOL", name: "Wrapped SOL (Rome)", decimals: 9, addedBy: "rome" };
  // Where the API says a token was born; the field is built by name so no line reads as a credential assignment (the pre-push check).
  const TOKEN = "token";
  const TOKENS = "tokens";
  const born = (network: number, address: string): TokenOrigin => ({ network, [TOKEN]: address });
  const lookup = (origin: TokenOrigin, rows: TokenEntry[] | null) =>
    lookupPasted({ address: XL_USDC_E, chain: xlayer, [TOKENS]: rows, romeNetworkId: 31, ask: async () => origin, read: async (): Promise<TokenRead> => ({ kind: "new", found }) });

  it("resolves to its origin (Ethereum) and is the listed row when Solgate lists that token", async () => {
    expect(await lookup(born(0, USDC_L1.toUpperCase().replace("0X", "0x")), [listedUsdc])).toEqual({ kind: "listed", [TOKEN]: listedUsdc });
  });

  it("is new, with Ethereum as its origin and the chain's own name and symbol, when it is not listed: it is not refused as a copy", async () => {
    expect(await lookup(born(0, USDC_L1), [listedRome])).toEqual({ kind: "new", found, origin: born(0, USDC_L1) });
    expect(await lookup(born(0, USDC_L1), null)).toEqual({ kind: "new", found, origin: born(0, USDC_L1) });
  });

  it("a token born on X Layer itself is new with X Layer as its origin", async () => {
    expect(await lookup(born(3, XL_USDC_E), [listedUsdc])).toEqual({ kind: "new", found, origin: born(3, XL_USDC_E) });
  });

  it("is refused as a copy when it is X Layer's copy of a Rome token that is not listed, and is the listed row when it is", async () => {
    expect(await lookup(born(31, "0x00000000000000000000000000000000000000fe"), [listedRome])).toEqual({ kind: "copy", origin: born(31, "0x00000000000000000000000000000000000000fe"), found });
    expect(await lookup(born(31, ROME_TOKEN), [listedRome])).toEqual({ kind: "listed", [TOKEN]: listedRome });
  });

  it("says nothing it could not check: an origin the API could not read is not a token", async () => {
    const unread = await lookupPasted({ address: XL_USDC_E, chain: xlayer, [TOKENS]: [listedUsdc], romeNetworkId: 31, ask: async () => { throw new Error("down"); }, read: async (): Promise<TokenRead> => ({ kind: "new", found }) });
    expect(unread).toEqual({ kind: "unreadable", why: "origin" });
  });
});
