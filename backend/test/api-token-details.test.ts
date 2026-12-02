import { encodeFunctionResult, zeroAddress, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { JUPITER_SEARCH_URL } from "../src/api/jupiter.js";
import { bridgeAbi } from "../src/routes/abis.js";
import type { RouteReads } from "../src/routes/reader.js";
import { createCache } from "../src/db/cache.js";
import { createPresentation } from "../src/api/presentation.js";
import type { TokenEntry } from "../src/api/tokens.js";
import { parseVerifiedList, provenanceOf, type VerifiedEntry } from "../src/api/verified.js";
import { REGISTRY_AGGLAYER, RETH_MINT, WETH_WRAPPER, fakeRedis, WSOL, WSOL_WRAPPER, fakeRegistry, makeApi, OTHER_BRIDGE } from "./api-helpers.js";
import { fakeSolana, mintAccount } from "./mint-helpers.js";
import { EVM_WALLET, NEW_MINT, SOLANA_WALLET, decode, emptyWorld, fakeReads } from "./routes-helpers.js";
import { PNG, fakeInternet, memoryAdded, memoryLogos } from "./token-details-helpers.js";

const ON = { AGGLAYER_TOKEN_DETAILS: "true" };
/** An address in mixed case, which the list keeps in lower case. */
const MIXED = `0x${"Ab".repeat(20)}`;
const WETH_MINT = "6F5YWWrUMNpee8C6BDUc6DmRvYRMDDTgJHwKhbXuifWs";
const FOO_WRAPPER = "0x00000000000000000000000000000000000000a9";
/** The live factory names FOO_WRAPPER for every mint: the added-tokens rows of these tests are the live factory's own. */
const liveFactory = () => fakeReads({ ...emptyWorld(), factoryWrapper: FOO_WRAPPER }).reads;
const withList = (verifiedTokens: unknown) => fakeRegistry({ agglayer: { ...REGISTRY_AGGLAYER, verifiedTokens }, assets: { sol: { logoURI: "assets/sol.png" } }, files: { "assets/sol.png": PNG } });
type Listed = { symbol: string; mint: string; verified?: boolean; provenance?: string; logo?: string; evm?: Record<string, string | null> };
const list = async (api: ReturnType<typeof makeApi>): Promise<Listed[]> => (await api.get("/v1/tokens")).body.tokens;
const by = (tokens: Listed[], symbol: string) => tokens.find((t) => t.symbol === symbol)!;

describe("the verified list", () => {
  it("is read from the record's verifiedTokens: an entry names a mint, or a home chain and address, and optionally the asset ref of its logo", () => {
    const entries: VerifiedEntry[] = parseVerifiedList([
      { mint: WSOL, assetRef: "sol" },
      { originNetwork: 0, originToken: MIXED, assetRef: "usdt" },
      { mint: WETH_MINT },
    ]);
    expect(entries).toEqual([
      { mint: WSOL, assetRef: "sol" },
      { originNetwork: 0, originToken: MIXED.toLowerCase(), assetRef: "usdt" },
      { mint: WETH_MINT },
    ]);
  });

  it("is empty when the record has no such field, and skips what is malformed instead of failing", () => {
    expect(parseVerifiedList(undefined)).toEqual([]);
    expect(parseVerifiedList("nope")).toEqual([]);
    expect(parseVerifiedList({ mint: WSOL })).toEqual([]);
    expect(parseVerifiedList([null, 4, "x", [], {}, { mint: "not a mint" }, { mint: WSOL, originNetwork: 0, originToken: "0x" + "1".repeat(40) }, { originNetwork: -1, originToken: "0x" + "1".repeat(40) }, { originNetwork: 0, originToken: "0x12" }, { originNetwork: 1.5, originToken: "0x" + "1".repeat(40) }])).toEqual([]);
    // A bad asset ref costs the entry its logo, not its mark.
    expect(parseVerifiedList([{ mint: WSOL, assetRef: "../../etc" }, { mint: WETH_MINT, assetRef: 7 }])).toEqual([{ mint: WSOL }, { mint: WETH_MINT }]);
  });

  it("marks the listed tokens verified, from the list only: with the field, without it, and with it malformed", async () => {
    const withField = await list(makeApi({ env: ON, registry: withList([{ mint: WSOL, assetRef: "sol" }]) }));
    expect(withField.map((t) => [t.symbol, t.verified])).toEqual([["roETH", false], ["roSOL", true]]);
    for (const field of [undefined, "garbage", [{ mint: 5 }]]) {
      const none = await list(makeApi({ env: ON, registry: withList(field) }));
      expect(none.map((t) => t.verified)).toEqual([false, false]);
    }
  });

  it("never grants the mark for a matching name or symbol: a token added by a user named like a verified one is unverified and says how it came", async () => {
    const added = memoryAdded();
    added.rows.set(NEW_MINT, { mint: NEW_MINT, wrapper: FOO_WRAPPER, name: "Wrapped SOL (Rome)", symbol: "roSOL", decimals: 9 });
    const listed = await list(makeApi({ env: ON, registry: withList([{ mint: WSOL }]), added: added.store, reads: liveFactory(), warmRoutes: true }));
    const fake = listed.find((t) => t.mint === NEW_MINT)!;
    expect(fake).toMatchObject({ name: "Wrapped SOL (Rome)", symbol: "roSOL", verified: false, provenance: "Added by a user" });
    expect(by(listed, "roSOL")).toMatchObject({ mint: WSOL, verified: true });
    expect(by(listed, "roSOL").provenance).toBeUndefined();
  });

  it("says how an unverified token came: a mint added through the page, a token whose setup a requester began, and nothing for Rome's own, for one Rome's owner set up or one with no known setup", () => {
    const base = { address: "0xa", mint: "m", symbol: "S", name: "N", decimals: 6 };
    const added: TokenEntry = { ...base, addedBy: "user" };
    const factoryMade: TokenEntry = { ...base, addedBy: "rome", adapter: "0xb" };
    expect(provenanceOf(added)).toBe("Added by a user");
    expect(provenanceOf(factoryMade, { caller: "0xc1", owner: "0xa0" })).toBe("Set up by a user");
    expect(provenanceOf(factoryMade, { caller: "0xa0", owner: "0xa0" })).toBeUndefined();
    expect(provenanceOf(factoryMade)).toBeUndefined();
    expect(provenanceOf({ ...base, addedBy: "rome" })).toBeUndefined();
  });

  it("carries no provenance for a token Rome's owner set up in the factory and left off the verified list (here the presentation has no Begun copy to read)", async () => {
    const token = { address: "0x00000000000000000000000000000000000000c3", mint: "m", symbol: "FAC", name: "Factory made", decimals: 6, addedBy: "rome" as const, adapter: "0x00000000000000000000000000000000000000ad", originNetwork: 0, originToken: MIXED };
    const presentation = createPresentation({
      registry: { agglayer: async () => REGISTRY_AGGLAYER } as never, tokens: { list: async () => ({ tokens: [token], stale: false }) } as never, chains: {} as never,
      cache: createCache(fakeRedis().redis), romeChainId: 200010, romeNetworkId: 7, bridgeAddress: async () => null, coins: { coinOf: async () => { throw new Error("no chain"); } }, read: async () => { throw new Error("no chain"); },
    });
    const [listed] = (await presentation.list()).tokens;
    expect(listed).toMatchObject({ symbol: "FAC", adapter: token.adapter, verified: false });
    expect(listed!.provenance).toBeUndefined();
    expect("provenance" in listed!).toBe(false);
  });

  it("gives a verified token the logo of the asset its entry names, served under /v1/logos, when the registry has none for it", async () => {
    const api = makeApi({ env: ON, registry: withList([{ mint: WSOL, assetRef: "sol" }]) });
    expect(by(await list(api), "roSOL").logo).toBe("/v1/logos/sol");
    expect((await api.raw("/v1/logos/sol")).statusCode).not.toBe(404);
  });

  it("marks the token in a pasted mint's answers too", async () => {
    const api = makeApi({ env: ON, registry: withList([{ mint: WSOL }]), solanaReads: fakeSolana({ [WSOL]: mintAccount({ decimals: 9 }) }).reads, warmRoutes: true });
    expect((await api.get(`/v1/tokens/mint?mint=${WSOL}`)).body.token).toMatchObject({ mint: WSOL, verified: true });
  });

  it("when the registry's record cannot be read and there is no earlier copy, no token is verified and the list still answers", async () => {
    const token = { address: WSOL_WRAPPER, mint: WSOL, symbol: "roSOL", name: "Wrapped SOL (Rome)", decimals: 9, addedBy: "rome" as const };
    const presentation = createPresentation({
      registry: { agglayer: async () => { throw new Error("registry down"); } } as never, tokens: { list: async () => ({ tokens: [token], stale: false }) } as never, chains: {} as never,
      cache: createCache(fakeRedis().redis), romeChainId: 200010, romeNetworkId: 7, bridgeAddress: async () => null, coins: { coinOf: async () => { throw new Error("no chain"); } }, read: async () => { throw new Error("no chain"); },
    });
    expect((await presentation.list()).tokens).toEqual([{ ...token, verified: false }]);
  });
});

describe("the name check for a mint with no metadata", () => {
  const route = (api: ReturnType<typeof makeApi>, name: string, symbol: string) =>
    api.get(`/v1/route?kind=wrapper-create&mint=${NEW_MINT}&account=${EVM_WALLET}&name=${encodeURIComponent(name)}&symbol=${encodeURIComponent(symbol)}`);
  const setup = (env: Record<string, string> = ON) => {
    const chain = fakeReads({ ...emptyWorld(), newMint: "no-name" });
    return makeApi({ env, reads: chain.reads, solanaReads: chain.solana.reads, warmRoutes: true });
  };

  // The own-name form is gone, so the route takes no name from a caller and the name check has nothing to run on there.
  it("the route takes no name or symbol from the caller: a mint with no name is refused (no_name) whatever the request says, however close the name is to a listed token's", async () => {
    const api = setup();
    for (const [name, symbol] of [["Wrapped SOL (Rome)", "NEWC"], ["Fresh Coin", "roSOL"], ["Fresh Coin", "FRSH"]]) {
      const res = await route(api, name!, symbol!);
      expect(res.status, `${name} / ${symbol}`).toBe(400);
      expect(res.body.error).toBe("no_name");
      expect(res.body.steps).toBeUndefined();
    }
  });

  it("also checks when the add is recorded: a wrapper made straight through the factory under a listed name is not listed", async () => {
    const build = (env: Record<string, string>, name: string, symbol: string) => {
      const chain = fakeReads({ ...emptyWorld(), newMint: "no-name", factoryWrapper: FOO_WRAPPER, wrapperMint: NEW_MINT, wrapperName: name, wrapperSymbol: symbol });
      const added = memoryAdded();
      return { ...makeApi({ env, reads: chain.reads, solanaReads: chain.solana.reads, warmRoutes: true, added: added.store }), added };
    };
    for (const [name, symbol] of [["Wrapped SOL (Rome)", "RSOL2"], ["wrapped-sol-rome", "RSOL2"], ["Fresh Coin", "ro.sol"]]) {
      const api = build(ON, name!, symbol!);
      const res = await api.post("/v1/tokens/added", { mint: NEW_MINT });
      expect(res.status, `${name} / ${symbol}`).toBe(409);
      expect(res.body.error).toBe("name_taken");
      expect(api.added.rows.size).toBe(0);
    }
    const distinct = build(ON, "Fresh Coin", "FRSH");
    expect((await distinct.post("/v1/tokens/added", { mint: NEW_MINT })).status).toBe(201);
    const off = build({}, "Wrapped SOL (Rome)", "RSOL2");
    expect((await off.post("/v1/tokens/added", { mint: NEW_MINT })).status).toBe(201);
  });
});

describe("EVM links", () => {
  const COPY = "0x00000000000000000000000000000000000000e9";
  /** Rome's bridge world with each chain's bridge answering getTokenWrappedAddress as `copies` says (by network id); a network in `down` does not answer. */
  function world(copies: Record<number, string>, down: number[] = []) {
    const base = fakeReads(emptyWorld());
    const asked: { network: number; args: readonly unknown[] }[] = [];
    const reads: RouteReads = {
      ...base.reads,
      async evmCall(networkId, call) {
        let d: { functionName: string; args: unknown[] } | undefined;
        try { d = decode(bridgeAbi, call.data); } catch { /* another interface */ }
        if (d?.functionName !== "getTokenWrappedAddress") return base.reads.evmCall(networkId, call);
        asked.push({ network: networkId, args: d.args });
        if (down.includes(networkId)) throw new Error("the node did not answer");
        return encodeFunctionResult({ abi: bridgeAbi, functionName: "getTokenWrappedAddress", result: (copies[networkId] ?? zeroAddress) as Hex });
      },
    };
    return { reads, asked };
  }
  const setup = (w: ReturnType<typeof world>) => makeApi({ env: ON, reads: w.reads, solanaReads: fakeSolana({}).reads, warmRoutes: true });

  it("lists each token's address on every EVM chain the API serves: the copy read from that chain's bridge, or null for not there yet", async () => {
    const w = world({ 9: COPY });
    const api = setup(w);
    await api.api.refresh();
    const tokens = await list(api);
    // Rome's tokens were born on Rome: the chain's copy is asked of its own bridge by where the token was born (Rome, network 7) and its address there.
    expect(by(tokens, "roSOL").evm).toEqual({ "0": null, "9": COPY });
    expect(w.asked.filter((a) => a.network === 9).map((a) => a.args.map((x) => String(x).toLowerCase()))).toContainEqual(["7", WSOL_WRAPPER]);
    // A chain with no bridge address or no node (network 11) is not listed.
    expect(Object.keys(by(tokens, "roSOL").evm!)).not.toContain("11");
    expect(by(tokens, "roETH").evm).toEqual({ "0": null, "9": COPY });
    void WETH_WRAPPER; void OTHER_BRIDGE; void SOLANA_WALLET;
  });

  it("never fails a list because one chain does not answer: that chain is left out and the others are listed", async () => {
    const api = setup(world({ 0: COPY }, [9]));
    await api.api.refresh();
    const tokens = await list(api);
    expect(by(tokens, "roSOL").evm).toEqual({ "0": COPY });
    expect((await api.get("/v1/tokens")).status).toBe(200);
  });

  it("asks a chain once for a copy it has found, and again for one it has not", async () => {
    const w = world({ 9: COPY });
    const api = setup(w);
    await api.api.refresh();
    const first = w.asked.length;
    await api.api.refresh();
    // Only the "not there yet" answers (network 0) are asked again.
    expect(w.asked.length - first).toBe(first / 2);
    expect(by(await list(api), "roSOL").evm).toEqual({ "0": null, "9": COPY });
  });

  /** The presentation over stub lists: each chain's bridge answers `copies` (by network id) and every read is recorded. */
  const ETH_COIN = (n: number) => ({ networkId: n, gas: { network: 0, address: zeroAddress as Hex }, weth: null, symbol: "ETH", decimals: 18, isEth: true });
  function direct(token: Record<string, unknown>, chains: { networkId: number; kind?: string; nativeSymbol: string | null }[], copies: Record<number, string> = {}, weths: Record<number, Hex> = {}) {
    const asked: { network: number; args: readonly unknown[] }[] = [];
    const presentation = createPresentation({
      registry: { agglayer: async () => REGISTRY_AGGLAYER } as never,
      tokens: { list: async () => ({ tokens: [token], stale: false }) } as never,
      chains: { list: async () => ({ chains }) } as never,
      cache: createCache(fakeRedis().redis), romeChainId: 200010, romeNetworkId: 7,
      bridgeAddress: async (n) => `0x${String(n).padStart(40, "b")}` as Hex,
      // A chain's coin, as its bridge says: ETH where the chain's symbol is ETH, else a coin born on Ethereum, with no WETH token unless the test gives one.
      coins: { coinOf: async (n: number) => {
        const c = chains.find((x) => x.networkId === n);
        return c?.nativeSymbol === "ETH" ? ETH_COIN(n) : { networkId: n, gas: { network: 0, address: `0x${String(n).padStart(40, "c")}` as Hex }, weth: weths[n] ?? null, symbol: c?.nativeSymbol ?? null, decimals: 18, isEth: false };
      } } as never,
      read: (async (network: number, _to: string, _abi: unknown, _fn: string, args: readonly unknown[]) => { asked.push({ network, args }); return copies[network] ?? zeroAddress; }) as never,
    });
    return { presentation, asked };
  }
  const CHAINS = [{ networkId: 7, kind: "rome", nativeSymbol: "ROME" }, { networkId: 0, nativeSymbol: "ETH" }, { networkId: 9, nativeSymbol: "POL" }];

  it("lists a token born on an EVM chain at its own address there, and its copy on another chain read by where it was born", async () => {
    const token = { address: "0x00000000000000000000000000000000000000c1", mint: "m", symbol: "FRN", name: "Foreign", decimals: 6, addedBy: "rome", adapter: "0xad", originNetwork: 0, originToken: MIXED };
    const w = direct(token, CHAINS, { 9: COPY });
    await w.presentation.refresh();
    expect((await w.presentation.list()).tokens[0]!.evm).toEqual({ "0": MIXED.toLowerCase(), "9": COPY });
    expect(w.asked).toEqual([{ network: 9, args: [0, MIXED.toLowerCase()] }]);
  });

  it("lists ETH (the zero address of network 0) as the coin of a chain whose coin is ETH, and asks no bridge for it", async () => {
    const token = { address: "0x00000000000000000000000000000000000000c2", mint: "m", symbol: "WETH", name: "Ether", decimals: 18, addedBy: "rome", adapter: "0xad", originNetwork: 0, originToken: zeroAddress };
    const w = direct(token, [...CHAINS, { networkId: 4, nativeSymbol: "ETH" }]);
    await w.presentation.refresh();
    expect((await w.presentation.list()).tokens[0]!.evm).toEqual({ "0": zeroAddress, "4": zeroAddress });
    expect(w.asked).toEqual([]);
  });

  it("lists ETH on a chain whose coin is not ETH as that chain's WETH token, and a token whose origin is the chain's coin as the zero address", async () => {
    const WXL = "0x00000000000000000000000000000000000000d4" as Hex;
    const eth = { address: "0x00000000000000000000000000000000000000c2", mint: "m", symbol: "WETH", name: "Ether", decimals: 18, addedBy: "rome", adapter: "0xad", originNetwork: 0, originToken: zeroAddress };
    const chains = [...CHAINS, { networkId: 39, nativeSymbol: "OKB" }];
    const w = direct(eth, chains, {}, { 39: WXL });
    await w.presentation.refresh();
    // Ethereum and a chain with ETH as its coin: the coin; X Layer: its WETH token; Other Chain (POL, no WETH token): none.
    expect((await w.presentation.list()).tokens[0]!.evm).toEqual({ "0": zeroAddress, "39": WXL });
    const okb = { ...eth, address: "0x00000000000000000000000000000000000000c3", symbol: "OKB", originToken: `0x${"39".padStart(40, "c")}` };
    const o = direct(okb, chains, {});
    await o.presentation.refresh();
    // The chain whose gas token is OKB: the coin. Ethereum, where OKB was born: its own address. Every other chain is asked for its bridge's copy.
    expect((await o.presentation.list()).tokens[0]!.evm).toEqual({ "0": okb.originToken, "9": null, "39": zeroAddress });
  });

  it("a request reads no chain: a token newer than the last refresh has no links yet", async () => {
    const w = world({ 9: COPY });
    const api = setup(w);
    await list(api);
    expect(w.asked).toHaveLength(0);
    expect(by(await list(api), "roSOL").evm).toBeUndefined();
  });
});

const DETAILS_ONLY = ["verified", "provenance", "evm"];
const withoutDetails = (t: object): string[] => Object.keys(t).filter((k) => !DETAILS_ONLY.includes(k)).sort();

// a token's logo is part of its identity, like its JSON, so the lists carry it whatever the switch says. The switch stays the gate of the details.
describe("with the switch off the lists carry each token's logo and none of the details", () => {
  it("lists the logo of a registry-verified token and of a mint with a stored logo, and no verified mark, provenance or links", async () => {
    // roETH's own row names the asset "eth", which the registry has no logo for: only the verified entry's asset gives it one.
    const registry = withList([{ mint: RETH_MINT, assetRef: "sol" }]);
    const added = memoryAdded();
    added.rows.set(NEW_MINT, { mint: NEW_MINT, wrapper: FOO_WRAPPER, name: "Foo", symbol: "FOO", decimals: 6 });
    const logos = memoryLogos();
    logos.rows.set(NEW_MINT, { type: "image/png", body: Buffer.from(PNG) });
    const api = makeApi({ registry, added: added.store, reads: liveFactory(), warmRoutes: true, mintLogoStore: logos.store });
    expect((await api.get("/v1/switches")).body.tokenDetails).toBe(false);
    const rows = await list(api);
    expect(rows.map((t) => [t.symbol, t.logo])).toEqual([["roETH", "/v1/logos/sol"], ["roSOL", "/v1/logos/sol"], ["FOO", `/v1/logos/mint/${NEW_MINT}`]]);
    for (const t of rows) expect(Object.keys(t).sort(), t.symbol).toEqual(withoutDetails(t));
    // The logos are served under the paths the list names.
    expect((await api.raw("/v1/logos/sol")).statusCode).toBe(200);
    expect((await api.raw(`/v1/logos/mint/${NEW_MINT}`)).statusCode).toBe(200);
  });

  it("carries the same logos as with the switch on, and the details only with it on", async () => {
    const registry = () => withList([{ mint: RETH_MINT, assetRef: "sol" }]);
    const added = memoryAdded();
    added.rows.set(NEW_MINT, { mint: NEW_MINT, wrapper: FOO_WRAPPER, name: "Foo", symbol: "FOO", decimals: 6 });
    const logos = memoryLogos();
    logos.rows.set(NEW_MINT, { type: "image/png", body: Buffer.from(PNG) });
    const open = (env: Record<string, string>) => makeApi({ env, registry: registry(), added: added.store, reads: liveFactory(), warmRoutes: true, mintLogoStore: logos.store });
    const off = await list(open({}));
    const on = await list(open(ON));
    expect(on.map((t) => t.logo)).toEqual(off.map((t) => t.logo));
    expect(by(on, "roETH").verified).toBe(true);
    for (const t of off) for (const key of DETAILS_ONLY) expect(t, key).not.toHaveProperty(key);
  });

  it("reads the logo of a listed mint that has none (Jupiter's icon first, then the mint's own metadata) with the switch off too", async () => {
    const net = fakeInternet({ [`${JUPITER_SEARCH_URL}?query=${NEW_MINT}`]: { body: JSON.stringify([{ id: NEW_MINT, isVerified: true, icon: "https://img.jup.example/foo.png" }]) }, "https://img.jup.example/foo.png": { body: PNG } });
    const added = memoryAdded();
    added.rows.set(NEW_MINT, { mint: NEW_MINT, wrapper: FOO_WRAPPER, name: "Foo", symbol: "FOO", decimals: 6 });
    const logos = memoryLogos();
    const api = makeApi({ env: { AGGLAYER_JUPITER_LOGOS: "true" }, registry: withList([]), added: added.store, reads: liveFactory(), warmRoutes: true, mintLogoStore: logos.store, mintLogoFetch: net.fetch });
    expect(by(await list(api), "FOO").logo).toBeUndefined();
    await vi.waitFor(() => expect(logos.rows.has(NEW_MINT)).toBe(true));
    const foo = by(await list(api), "FOO");
    expect(foo.logo).toBe(`/v1/logos/mint/${NEW_MINT}`);
    expect(withoutDetails(foo)).toEqual(Object.keys(foo).sort());
    expect(net.connected[0]).toContain("lite-api.jup.ag");
  });

  it("gives a pasted mint's answer its logo too, and no verified mark", async () => {
    const api = makeApi({ registry: withList([{ mint: WSOL }]), solanaReads: fakeSolana({ [WSOL]: mintAccount({ decimals: 9 }) }).reads, warmRoutes: true });
    const token = (await api.get(`/v1/tokens/mint?mint=${WSOL}`)).body.token;
    expect(token).toMatchObject({ mint: WSOL, logo: "/v1/logos/sol" });
    expect(token).not.toHaveProperty("verified");
  });
});
