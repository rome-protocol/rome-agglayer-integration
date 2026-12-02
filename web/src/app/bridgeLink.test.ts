import { Keypair, PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "./api";
import { chainOf, isBridgeLink, readBridgeLink, shortFormOf, slugOf, withoutLink } from "./bridgeLink";

// The Bridge link. The chain lists below are the rules this test pins: a live rename is caught by the readback of the rollout.
const chain = (networkId: number, name: string, kind: ChainView["kind"], cluster?: string): ChainView => ({ networkId, name, kind, nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, ...(cluster && { solana: { cluster, explorerUrl: "https://sol.example" } }) });
const HADRIAN: ChainView[] = [chain(74, "Rome Hadrian", "rome", "devnet"), chain(0, "Ethereum Sepolia", "ethereum"), chain(37, "Katana Bokuto", "agglayer"), chain(32, "Billions Testnet", "agglayer"), chain(75, "Ostia", "agglayer")];
const RUBICON: ChainView[] = [chain(31, "Rome Rubicon", "rome", "mainnet-beta"), chain(0, "Ethereum", "ethereum"), chain(3, "X Layer", "agglayer"), chain(20, "Katana", "agglayer")];

const tok = (symbol: string, over: Partial<TokenEntry> = {}): TokenEntry => ({ address: `0x${symbol.length.toString(16).padStart(40, "0")}`, mint: `Mint${symbol}`, symbol, name: symbol, decimals: 9, verified: true, evm: { "0": "0xaa", "37": "0xbb", "75": "0xcc" }, ...over });
const TOKENS: TokenEntry[] = [
  tok("SOL", { decimals: 9, evm: { "75": "0xcc", "74": null as unknown as string } }),
  tok("ETH", { decimals: 18, splDecimals: 9, originNetwork: 0, originSymbol: "ETH", evm: { "0": "0xaa", "37": "0xbb", "75": "0xcc" } }),
  tok("CC", { decimals: 10, splDecimals: 9, originNetwork: 75, originSymbol: "CC", evm: { "75": "0xcc" } }),
  tok("DAI", { decimals: 18, splDecimals: 9, originNetwork: 0, originSymbol: "DAI", evm: { "0": "0xaa", "75": null as unknown as string } }),
  tok("LINK", { decimals: 18, splDecimals: 9, originNetwork: 0, originSymbol: "LINK", evm: { "0": "0xaa" } }),
  tok("USDC", { verified: false, decimals: 6, evm: { "0": "0xaa", "37": "0xbb" } }),
  tok("OLD", { legacy: true, evm: { "0": "0xaa" } }),
  tok("TWIN", { mint: "MintTwin1", evm: { "0": "0xaa" } }),
  tok("TWIN", { mint: "MintTwin2", evm: { "0": "0xaa" } }),
];
const EVM = `0x${"ab".repeat(20)}`;
const SOL = "SOL", ETH = "ETH", CC = "CC", DAI = "DAI", LINK = "LINK", NOPE = "NOPE", ccLower = "cc";
const read = (search: string, chains = HADRIAN, listed = TOKENS) => readBridgeLink(search, chains, listed);

describe("what a link is", () => {
  it("is an address with a link parameter and no other tab, no ?transfer=", () => {
    expect(isBridgeLink("?from=ostia")).toBe(true);
    expect(isBridgeLink("?tab=bridge&to_address=0x1")).toBe(true);
    expect(isBridgeLink("")).toBe(false);
    expect(isBridgeLink("?tab=activity&from=74")).toBe(false);
    expect(isBridgeLink("?tab=claim&from=74")).toBe(false);
    expect(isBridgeLink("?from=ostia&transfer=abc")).toBe(false);
    expect(isBridgeLink("?tab=bridge")).toBe(false);
  });
});

describe("how a chain is named", () => {
  it("makes the slug and the short form", () => {
    expect(slugOf("Ethereum Sepolia")).toBe("ethereum-sepolia");
    expect(slugOf("X Layer")).toBe("x-layer");
    expect(shortFormOf("Rome Hadrian")).toBe("hadrian");
    expect(shortFormOf("Ostia")).toBeNull();
  });
  const name = (v: string, chains = HADRIAN): string | undefined => { const e = chainOf(v, chains); return e === null ? undefined : e.kind === "solana" ? `solana:${e.cluster}` : e.chain.name; };
  it("reads the table of the design on Hadrian: id, slug, short form, and the Solana forms, any letter case", () => {
    for (const [v, n] of [["74", "Rome Hadrian"], ["rome-hadrian", "Rome Hadrian"], ["hadrian", "Rome Hadrian"], ["HADRIAN", "Rome Hadrian"], ["0", "Ethereum Sepolia"], ["sepolia", "Ethereum Sepolia"], ["bokuto", "Katana Bokuto"], ["testnet", "Billions Testnet"], ["ostia", "Ostia"], ["75", "Ostia"], ["solana", "solana:null"], ["solana-devnet", "solana:devnet"]] as const) expect(name(v), v).toBe(n);
  });
  it("reads the table on Rubicon, where ethereum and katana are slugs and layer is a short form", () => {
    for (const [v, n] of [["31", "Rome Rubicon"], ["rubicon", "Rome Rubicon"], ["ethereum", "Ethereum"], ["x-layer", "X Layer"], ["layer", "X Layer"], ["katana", "Katana"]] as const) expect(name(v, RUBICON), v).toBe(n);
  });
  it("tries the id first, then the slug, then the short form: a slug beats a short form, and a short form two chains share names none", () => {
    const two = [chain(1, "Rome Alpha", "rome"), chain(2, "Foo Alpha", "agglayer"), chain(3, "Alpha", "agglayer")];
    expect(name("alpha", two)).toBe("Alpha");
    expect(name("alpha", [chain(1, "Rome Alpha", "rome"), chain(2, "Foo Alpha", "agglayer")])).toBeUndefined();
    expect(name("2", two)).toBe("Foo Alpha");
  });
  it("does not guess: an unknown name, an id the list lacks, and a value with a character a name cannot hold name none", () => {
    for (const v of ["nowhere", "99", "ostia ", "ostıa", "ostia/", "%00", ""]) expect(name(v), v).toBeUndefined();
  });
  it("accepts a cluster form of Solana only for its own cluster (checked with the pair)", async () => {
    expect((await read("?from=solana-mainnet")).romeSide).toBeUndefined();
    expect((await read("?from=solana-devnet")).romeSide).toBe("solana");
    expect((await read("?from=solana-devnet", RUBICON)).romeSide).toBeUndefined();
    expect((await read("?from=solana-mainnet", RUBICON)).romeSide).toBe("solana");
    expect((await read("?to=solana", RUBICON)).romeSide).toBe("solana");
  });
});

describe("the pair of chains", () => {
  it("is a route: a home side and an AggLayer chain, in either direction", async () => {
    expect(await read("?from=ostia&to=solana-devnet")).toEqual({ direction: "toRome", romeSide: "solana", otherId: 75 });
    expect(await read("?from=solana&to=ostia")).toEqual({ direction: "fromRome", romeSide: "solana", otherId: 75 });
    expect(await read("?from=hadrian&to=ostia")).toEqual({ direction: "fromRome", romeSide: "rome", romeId: 74, otherId: 75 });
    expect(await read("?from=sepolia&to=hadrian")).toEqual({ direction: "toRome", romeSide: "rome", romeId: 74, otherId: 0 });
  });
  it("is nothing when it is not a route: the same chain twice, Hadrian with Solana, Sepolia with Ostia", async () => {
    expect(await read("?from=ostia&to=ostia")).toEqual({});
    expect(await read("?from=hadrian&to=solana-devnet")).toEqual({});
    expect(await read(`?from=sepolia&to=ostia&token=${ETH}&amount=1&to_address=` + EVM)).toEqual({});
  });
  it("applies one end alone", async () => {
    expect(await read("?from=ostia")).toEqual({ direction: "toRome", otherId: 75 });
    expect(await read("?to=ostia")).toEqual({ direction: "fromRome", otherId: 75 });
    expect(await read("?from=hadrian")).toEqual({ direction: "fromRome", romeSide: "rome", romeId: 74 });
    expect(await read("?to=solana")).toEqual({ direction: "toRome", romeSide: "solana" });
  });
  it("ignores an unknown chain, and reads the other end alone", async () => {
    expect(await read("?from=nowhere")).toEqual({});
    expect(await read("?from=nowhere&to=ostia")).toEqual({ direction: "fromRome", otherId: 75 });
  });
  it("reads the first of a parameter given twice, and nothing over 100 characters", async () => {
    expect(await read("?from=ostia&from=sepolia")).toEqual({ direction: "toRome", otherId: 75 });
    expect(await read(`?from=${"a".repeat(101)}`)).toEqual({});
  });
});

describe("the token", () => {
  const f = "?from=ostia&to=solana-devnet";
  it("is the one listed, verified token whose symbol on the From side the link names, in any letter case", async () => {
    expect((await read(`${f}&token=${SOL}`)).mint).toBe("MintSOL");
    expect((await read(`${f}&token=${ccLower}`)).mint).toBe("MintCC");
    expect((await read(`?from=hadrian&to=ostia&token=${ETH}`)).mint).toBe("MintETH");
  });
  it("is nothing without a From chain, or with a From chain that is not applied", async () => {
    expect((await read(`?to=ostia&token=${SOL}&amount=1`)).mint).toBeUndefined();
    expect((await read(`?from=sepolia&to=ostia&token=${ETH}`)).mint).toBeUndefined();
  });
  it("is nothing where the token is not on the From chain: DAI from Ostia (null), LINK from Bokuto (no key)", async () => {
    expect((await read(`?from=ostia&to=solana&token=${DAI}`)).mint).toBeUndefined();
    expect((await read(`?from=bokuto&to=hadrian&token=${LINK}`)).mint).toBeUndefined();
    expect((await read(`?from=sepolia&to=hadrian&token=${LINK}`)).mint).toBe("MintLINK");
  });
  it("is nothing for an unverified token with no verified twin, a legacy row, two verified tokens with one symbol, and a symbol of another character set", async () => {
    for (const t of ["USDC", "OLD", "TWIN", "SОL", "SOL!", "", "A".repeat(13)]) expect((await read(`?from=sepolia&to=hadrian&token=${encodeURIComponent(t)}`)).mint, t).toBeUndefined();
  });
  it("on a Rome or Solana From chain needs no address on a chain", async () => {
    expect((await read(`?from=solana&to=ostia&token=${LINK}`)).mint).toBe("MintLINK");
  });
});

describe("the amount", () => {
  const f = `?from=ostia&to=solana&token=${SOL}`;
  it("is a plain decimal in the token's places", async () => {
    expect((await read(`${f}&amount=0.5`)).amount).toBe("0.5");
    expect((await read(`${f}&amount=2`)).amount).toBe("2");
    expect((await read(`${f}&amount=007.25`)).amount).toBe("7.25");
    expect((await read(`${f}&amount=0.123456789`)).amount).toBe("0.123456789");
  });
  it("is ignored, never cut, for zero, a sign, a comma, an exponent, a space or a missing digit", async () => {
    for (const a of ["0", "0.0", "-1", "1,5", "1e3", " 1", "1 ", ".5", "5.", "abc", "", "0x10"]) expect((await read(`${f}&amount=${encodeURIComponent(a)}`)).amount, a).toBeUndefined();
  });
  it("takes at most the Solana places: ETH and Canton Coin take 9", async () => {
    expect((await read(`?from=sepolia&to=hadrian&token=${ETH}&amount=1.123456789`)).amount).toBe("1.123456789");
    expect((await read(`?from=sepolia&to=hadrian&token=${ETH}&amount=1.1234567891`)).amount).toBeUndefined();
    expect((await read(`?from=ostia&to=solana&token=${CC}&amount=1.1234567891`)).amount).toBeUndefined();
    expect((await read(`?from=ostia&to=solana&token=${CC}&amount=1.123456789`)).amount).toBe("1.123456789");
  });
  it("is ignored above the token's limit", async () => {
    expect((await read(`${f}&amount=18446744074`)).amount).toBeUndefined();
    expect((await read(`${f}&amount=18446744073`)).amount).toBe("18446744073");
    expect((await read(`${f}&amount=${"9".repeat(31)}`)).amount).toBeUndefined();
  });
  it("is ignored with no token", async () => {
    expect((await read("?from=ostia&to=solana&amount=1")).amount).toBeUndefined();
    expect((await read(`?from=ostia&to=solana&token=${NOPE}&amount=1`)).amount).toBeUndefined();
  });
});

describe("the recipient", () => {
  const solana = Keypair.generate().publicKey.toBase58();
  const pda = PublicKey.findProgramAddressSync([new TextEncoder().encode("x")], Keypair.generate().publicKey)[0].toBase58();
  it("is a valid 0x address for a Rome or AggLayer To chain, tied to that side", async () => {
    expect((await read(`?from=sepolia&to=hadrian&to_address=${EVM}`)).recipient).toEqual({ lane: "evm", address: EVM, side: "rome:74" });
    expect((await read(`?from=solana&to=ostia&to_address=${EVM}`)).recipient).toEqual({ lane: "evm", address: EVM, side: "other:75" });
  });
  it("is a Solana address that is a point of the curve, for a Solana To side", async () => {
    expect((await read(`?from=ostia&to=solana&to_address=${solana}`)).recipient).toEqual({ lane: "solana", address: solana, side: "solana" });
  });
  it("is ignored: the zero address, a Solana address for an EVM end, an 0x address for Solana, a token account or other off-curve Solana address, a missing or unapplied To", async () => {
    expect((await read(`?from=sepolia&to=hadrian&to_address=0x${"0".repeat(40)}`)).recipient).toBeUndefined();
    expect((await read(`?from=sepolia&to=hadrian&to_address=${solana}`)).recipient).toBeUndefined();
    expect((await read(`?from=ostia&to=solana&to_address=${EVM}`)).recipient).toBeUndefined();
    expect(PublicKey.isOnCurve(new PublicKey(pda).toBytes())).toBe(false);
    expect((await read(`?from=ostia&to=solana&to_address=${pda}`)).recipient).toBeUndefined();
    expect((await read(`?from=ostia&to_address=${EVM}`)).recipient).toBeUndefined();
    expect((await read(`?from=sepolia&to=ostia&to_address=${EVM}`)).recipient).toBeUndefined();
    expect((await read(`?from=sepolia&to=hadrian&to_address=${EVM.slice(0, 20)}`)).recipient).toBeUndefined();
  });
});

describe("the recipient that no key holds", () => {
  const WSOL = "So11111111111111111111111111111111111111112";
  const ZERO = "11111111111111111111111111111111";
  it("is ignored: the Solana zero address (a point of the curve) and the mint of a listed token (the wrapped SOL mint is one)", async () => {
    expect(PublicKey.isOnCurve(new PublicKey(ZERO).toBytes())).toBe(true);
    expect(PublicKey.isOnCurve(new PublicKey(WSOL).toBytes())).toBe(true);
    expect((await read(`?from=ostia&to=solana&to_address=${ZERO}`)).recipient).toBeUndefined();
    expect((await read(`?from=ostia&to=solana&to_address=${WSOL}`)).recipient).toEqual({ lane: "solana", address: WSOL, side: "solana" });
    expect((await read(`?from=ostia&to=solana&to_address=${WSOL}`, HADRIAN, [...TOKENS, tok("WSOL", { mint: WSOL })])).recipient).toBeUndefined();
  });
});

describe("taking the link out of the address", () => {
  it("removes every parameter of the link and tab=bridge, and keeps the others", () => {
    expect(withoutLink(`/?tab=bridge&from=ostia&to=solana-devnet&token=${SOL}&amount=1&to_address=0xab&x=1#h`)).toBe("/?x=1#h");
    expect(withoutLink("/?from=ostia")).toBe("/");
    expect(withoutLink("/?tab=claim&amount=1")).toBe("/?tab=claim");
  });
});
