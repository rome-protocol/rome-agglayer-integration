// A Wormhole token whose origin AggLayer reaches (ETH, USDC, WBTC from Ethereum): not carried out. The origin is read from Wormhole's wrapped meta
// (create_wrapped.rs L196-197), not only from the mint authority. One whose origin AggLayer does not reach is allowed and labelled, under its own name; a Wormhole origin is read from the wrapped meta, not only
// the mint authority"). The meta is the token bridge's WrappedMeta account, at the PDA of "meta" and the mint under the token bridge program: the Wormhole chain id of the origin (u16) and the origin's token address.
// Book mode only: with it off the mark is the mint authority's, as it always was.
import { PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { WORMHOLE_EVM_CHAIN, wormholeMetaOf } from "../src/api/wormhole.js";
import { BOOK_ENV, DEVNET_USDC, FACTORY, WSOL, bookRecord, makeApi, registryOf } from "./api-helpers.js";
import { fakeSolana, key, mintAccount, wormholeMetaAccount, wormholeMetaAddress } from "./mint-helpers.js";
import { emptyWorld, fakeReads } from "./routes-helpers.js";

const PROGRAM = key(9);
const SIGNER = PublicKey.findProgramAddressSync([Buffer.from("mint_signer")], new PublicKey(PROGRAM))[0].toBase58();
const RO_SOL = "0x00000000000000000000000000000000000000c1";
const WORM_W = "0x00000000000000000000000000000000000000aa";
const WORM_MINT = key(31);
const ENV = { ...BOOK_ENV, WORMHOLE_TOKEN_BRIDGE_PROGRAM: PROGRAM };
const TOKENS = [
  { address: "0x00000000000000000000000000000000000000a0", mintId: DEVNET_USDC, symbol: "USDC", name: "Rome Hadrian", decimals: 18, kind: "gas" },
  { address: RO_SOL, mintId: WSOL, symbol: "roSOL", name: "Wrapped SOL (Rome)", decimals: 9, kind: "spl_wrapper", assetRef: "sol", factoryAddress: FACTORY },
  { address: WORM_W, mintId: WORM_MINT, symbol: "wWORM", name: "Wormhole test token", decimals: 8, kind: "spl_wrapper", factoryAddress: FACTORY },
];
const ORIGIN_TOKEN = Buffer.alloc(32, 7);
const SEPOLIA = 10002; // Wormhole's chain id for Ethereum Sepolia: the deployment under test serves Sepolia (network 0, chain id 11155111)
const BSC = 4;

function setup(o: { env?: Record<string, string>; accounts?: Record<string, ReturnType<typeof mintAccount>>; solanaDown?: boolean } = {}) {
  const chain = fakeReads({ ...emptyWorld(), book: { copiedOut: [WSOL, WORM_MINT], romeToken: { [WSOL]: RO_SOL, [WORM_MINT]: WORM_W }, canonical: {} } });
  const solana = fakeSolana({ [WSOL]: mintAccount({ mintAuthority: null }), ...(o.accounts ?? {}) });
  const api = makeApi({ env: { ...ENV, ...o.env }, reads: chain.reads, solanaReads: solana.reads, registry: registryOf(TOKENS, bookRecord({ verifiedTokens: [{ mint: WSOL }, { mint: WORM_MINT }] })), warmRoutes: true });
  return { ...api, solana, chain };
}
const symbols = async (api: ReturnType<typeof setup>) => ((await api.get("/v1/tokens")).body.tokens as { symbol: string; wormhole?: boolean }[]).map((t) => [t.symbol, t.wormhole]).sort();
const meta = (chain: number) => ({ [wormholeMetaAddress(PROGRAM, WORM_MINT)]: wormholeMetaAccount(PROGRAM, chain, ORIGIN_TOKEN) });

describe("Wormhole's wrapped meta", () => {
  it("is parsed from the account of the token bridge program: the origin's Wormhole chain id and token address", () => {
    expect(wormholeMetaOf(PROGRAM, wormholeMetaAccount(PROGRAM, SEPOLIA, ORIGIN_TOKEN))).toEqual({ chain: SEPOLIA, token: `0x${ORIGIN_TOKEN.toString("hex")}` });
  });

  it("is nothing when the account belongs to another program, is too short, or is missing (a spoof is no meta)", () => {
    expect(wormholeMetaOf(PROGRAM, wormholeMetaAccount(key(10), SEPOLIA, ORIGIN_TOKEN))).toBeNull();
    expect(wormholeMetaOf(PROGRAM, { owner: PROGRAM, data: Buffer.alloc(10) })).toBeNull();
    expect(wormholeMetaOf(PROGRAM, null)).toBeNull();
  });

  it("knows the EVM chain id behind a Wormhole chain id (Ethereum 2, Sepolia 10002)", () => {
    expect(WORMHOLE_EVM_CHAIN[2]).toBe(1);
    expect(WORMHOLE_EVM_CHAIN[10002]).toBe(11155111);
  });
});

describe("book mode: a Wormhole token whose origin AggLayer reaches is not carried out", () => {
  it("is not listed, though the book records it and the registry verifies it, when its meta names a chain this deployment serves (Sepolia)", async () => {
    const api = setup({ accounts: { [WORM_MINT]: mintAccount({ mintAuthority: SIGNER }), ...meta(SEPOLIA) } });
    expect(await symbols(api)).toEqual([["roSOL", undefined]]);
  });

  it("is read from the meta, not the mint authority: a copy whose authority was handed on (or never matched) is still known by its meta", async () => {
    const api = setup({ accounts: { [WORM_MINT]: mintAccount({ mintAuthority: null }), ...meta(SEPOLIA) } });
    expect(await symbols(api)).toEqual([["roSOL", undefined]]);
  });

  it("is listed and labelled when its origin is a chain AggLayer does not reach here (BSC; Ethereum's mainnet on a Sepolia deployment)", async () => {
    for (const chain of [BSC, 2]) {
      const api = setup({ accounts: { [WORM_MINT]: mintAccount({ mintAuthority: SIGNER }), ...meta(chain) } });
      expect(await symbols(api), String(chain)).toEqual([["roSOL", undefined], ["wWORM", true]]);
    }
  });

  it("is labelled by its meta alone, with no mint authority match", async () => {
    const api = setup({ accounts: { [WORM_MINT]: mintAccount({ mintAuthority: null }), ...meta(BSC) } });
    expect(await symbols(api)).toEqual([["roSOL", undefined], ["wWORM", true]]);
  });

  it("a mint the token bridge's authority holds but that has no meta is not carried (its origin cannot be shown, so it fails closed)", async () => {
    const api = setup({ accounts: { [WORM_MINT]: mintAccount({ mintAuthority: SIGNER }) } });
    expect(await symbols(api)).toEqual([["roSOL", undefined]]);
  });

  it("a meta account owned by another program is no meta: the token is as any other", async () => {
    const api = setup({ accounts: { [WORM_MINT]: mintAccount({ mintAuthority: null }), [wormholeMetaAddress(PROGRAM, WORM_MINT)]: wormholeMetaAccount(key(10), SEPOLIA, ORIGIN_TOKEN) } });
    expect(await symbols(api)).toEqual([["roSOL", undefined], ["wWORM", undefined]]);
  });

  it("a Solana node that does not answer leaves the last list (no copy yet: a 503), never a token listed unchecked", async () => {
    const api = setup({ accounts: { [WORM_MINT]: mintAccount({ mintAuthority: SIGNER }), ...meta(SEPOLIA) } });
    api.solana.state.down = true;
    const res = await api.get("/v1/tokens");
    expect(res.body.tokens ?? []).not.toContainEqual(expect.objectContaining({ symbol: "wWORM" }));
  });

  it("each meta is read once per mint, like the mint authority", async () => {
    const api = setup({ accounts: { [WORM_MINT]: mintAccount({ mintAuthority: SIGNER }), ...meta(BSC) } });
    await api.get("/v1/tokens");
    await api.api.refresh();
    expect(api.solana.state.calls.filter((c) => c === wormholeMetaAddress(PROGRAM, WORM_MINT))).toHaveLength(1);
  });
});

describe("Add a token for a Wormhole mint", () => {
  const MINT = (mint: string) => `/v1/tokens/mint?mint=${mint}`;

  it("is refused (wormhole_origin) when its origin AggLayer reaches, and says so as a fact", async () => {
    const api = setup({ env: { AGGLAYER_OPEN_LISTING: "true" }, accounts: { [WORM_MINT]: mintAccount({ mintAuthority: SIGNER }), ...meta(SEPOLIA) } });
    expect((await api.get(MINT(WORM_MINT))).body).toMatchObject({ status: "refused", reason: "wormhole_origin", add: null });
  });

  it("is allowed and labelled when its origin is not reached (wormhole: true on the facts)", async () => {
    const api = setup({ env: { AGGLAYER_OPEN_LISTING: "true" }, accounts: { [WORM_MINT]: mintAccount({ mintAuthority: SIGNER }), ...meta(BSC) } });
    expect((await api.get(MINT(WORM_MINT))).body).toMatchObject({ wormhole: true });
    expect((await api.get(MINT(WORM_MINT))).body.reason).not.toBe("wormhole_origin");
  });

  it("a mint that is no Wormhole copy has no label", async () => {
    const api = setup({ env: { AGGLAYER_OPEN_LISTING: "true" }, accounts: { [WORM_MINT]: mintAccount({ mintAuthority: null }) } });
    expect((await api.get(MINT(WORM_MINT))).body).not.toHaveProperty("wormhole");
  });
});

describe("with book mode off the mark is the mint authority's, and no meta is read", () => {
  it("marks by the authority as it always did, lists the token, and never asks Solana for the meta", async () => {
    const api = setup({ env: { AGGLAYER_ASSET_BOOK: "false" }, accounts: { [WORM_MINT]: mintAccount({ mintAuthority: SIGNER }), ...meta(SEPOLIA) } });
    const list = (await api.get("/v1/tokens")).body.tokens as { symbol: string; wormhole?: boolean }[];
    expect(list.find((t) => t.symbol === "wWORM")).toMatchObject({ wormhole: true });
    expect(api.solana.state.calls).not.toContain(wormholeMetaAddress(PROGRAM, WORM_MINT));
  });
});
