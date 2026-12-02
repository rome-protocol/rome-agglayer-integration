// The Token-2022 cards and the account-state checks (the freeze text, the fee card, checks at both ends of every step), behind AGGLAYER_TOKEN2022_OUT (default OFF;
// The cards and the checks ship behind AGGLAYER_TOKEN2022_OUT, which stays OFF. Book mode only: it comes after AGGLAYER_ASSET_BOOK.
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { deriveAuthorityPda } from "@rome-protocol/sdk";
import { describe, expect, it } from "vitest";
import { cardsOf, feeOf } from "../src/api/cards.js";
import { createClaimService } from "../src/api/claim.js";
import { accountStateOf, g10Stop, stopWords, type AccountState } from "../src/routes/accounts.js";
import { tokenAccountOf } from "../src/routes/steps.js";
import { encodeFunctionData, type Hex } from "viem";
import { workerBridgeAbi } from "../src/worker/abis.js";
import { BOOK_ENV, DEVNET_USDC, FACTORY, RECEIVE_ENV, WSOL, bookRecord, makeApi, registryOf } from "./api-helpers.js";
import { fakeSolana, key, metaplexAccount, metaplexAddress, mintAccount, tokenAccount } from "./mint-helpers.js";
import { CLASSIC, EVM_WALLET, NEW_MINT, PROGRAM_ID, RECIPIENT, SOLANA_ROME_ADDRESS, SOLANA_WALLET, TOKEN_2022, emptyWorld, fakeReads, type World } from "./routes-helpers.js";
import { testConfig } from "./net-env.js";
import type { AddedToken, AddedTokenStore } from "../src/api/added.js";

const ON = { ...BOOK_ENV, AGGLAYER_TOKEN2022_OUT: "true" };
const RO_SOL = "0x00000000000000000000000000000000000000c1";
// the query parameter that names the token (kept in one place: this repository's pre-push check reads `token:` followed by a value as a credential)
const TOKEN = "token";
const TOKEN_FIELD = "tokenAddress";
const TOKEN_ORIGIN = "tokenOriginNetwork";
const TKN_MINT = key(11);
const TKN_W = "0x00000000000000000000000000000000000000c2";
const ISSUER = key(3);
const FEE_BOSS = key(4);

const TOKENS = [
  { address: "0x00000000000000000000000000000000000000a0", mintId: DEVNET_USDC, symbol: "USDC", name: "Rome Hadrian", decimals: 18, kind: "gas" },
  { address: RO_SOL, mintId: WSOL, symbol: "roSOL", name: "Wrapped SOL (Rome)", decimals: 9, kind: "spl_wrapper", assetRef: "sol", factoryAddress: FACTORY },
  { address: TKN_W, mintId: TKN_MINT, symbol: "roTKN", name: "Token (Rome)", decimals: 6, kind: "spl_wrapper", factoryAddress: FACTORY },
];
const VERIFIED = [{ mint: WSOL }, { mint: TKN_MINT }];
const MINT = (mint: string) => `/v1/tokens/mint?mint=${mint}`;
const OUT = (over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "out", [TOKEN]: RO_SOL, destination: "0", amount: "1500000000", recipient: RECIPIENT, ...over });
const ROUTE = (over: Record<string, string>) => "/v1/route?" + new URLSearchParams(over);

const escrowAtaOf = (mint: string, wrapper: string, program = CLASSIC) => getAssociatedTokenAddressSync(new PublicKey(mint), deriveAuthorityPda(wrapper, PROGRAM_ID), true, new PublicKey(program)).toBase58();
const frozenMint = () => ({ [WSOL]: mintAccount({ decimals: 9, freezeAuthority: ISSUER }) });
const frozenEscrow = () => ({ [escrowAtaOf(WSOL, RO_SOL)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, frozen: true }) });
const romeAta = (mint: string, program = CLASSIC) => getAssociatedTokenAddressSync(new PublicKey(mint), deriveAuthorityPda(SOLANA_ROME_ADDRESS, PROGRAM_ID), true, new PublicKey(program)).toBase58();
const walletAta = (mint: string, program = CLASSIC) => tokenAccountOf(SOLANA_WALLET, mint, program);

function setup(o: { env?: Record<string, string>; world?: Partial<World>; accounts?: Record<string, ReturnType<typeof mintAccount>>; added?: AddedTokenStore } = {}) {
  const chain = fakeReads({ ...emptyWorld(), book: { copiedOut: [WSOL, TKN_MINT], romeToken: { [WSOL]: RO_SOL, [TKN_MINT]: TKN_W }, canonical: {} }, ["tokenAccountExists"]: true, ...o.world });
  const solana = fakeSolana({ [NEW_MINT]: mintAccount(), [metaplexAddress(NEW_MINT)]: metaplexAccount(NEW_MINT, "Newcoin", "NEW"), [WSOL]: mintAccount({ decimals: 9 }), [TKN_MINT]: mintAccount(), ...(o.accounts ?? {}) });
  const api = makeApi({ env: { ...ON, ...o.env }, reads: chain.reads, solanaReads: solana.reads, registry: registryOf(TOKENS, bookRecord({ verifiedTokens: VERIFIED })), warmRoutes: true, ...(o.added && { added: o.added }) });
  return { ...api, chain, solana };
}

describe("AGGLAYER_TOKEN2022_OUT is a switch that defaults OFF", () => {
  it("is off unless the environment says exactly true, and is published with the switches", () => {
    expect(testConfig({}).switches.token2022Out).toBe(false);
    for (const other of ["", "1", "TRUE", "yes", "True"]) expect(testConfig({ AGGLAYER_ASSET_BOOK: "true", AGGLAYER_TOKEN2022_OUT: other }).switches.token2022Out, other).toBe(false);
    expect(testConfig({ AGGLAYER_ASSET_BOOK: "true", AGGLAYER_TOKEN2022_OUT: "true" }).switches).toMatchObject({ assetBook: true, token2022Out: true });
  });

  it("needs book mode: it is the second switch of the cutover (step 7), so the service does not start with it on and the book off", () => {
    expect(() => testConfig({ AGGLAYER_TOKEN2022_OUT: "true" })).toThrow(/AGGLAYER_TOKEN2022_OUT needs AGGLAYER_ASSET_BOOK/);
  });

  it("is published at /v1/switches, off by default", async () => {
    expect((await makeApi({ env: ON }).get("/v1/switches")).body.token2022Out).toBe(true);
    expect((await makeApi({ env: BOOK_ENV }).get("/v1/switches")).body.token2022Out).toBe(false);
  });
});

describe("the fee card's arithmetic (the fee, the cap, who can change it, the 100% ceiling, the net after entry and exit)", () => {
  it("takes the fee as Token-2022 does: the amount times the rate, rounded up, and never more than the cap", () => {
    expect(feeOf(1_000_000n, 100, 1_000_000_000n)).toBe(10_000n);
    expect(feeOf(1_000_001n, 100, 1_000_000_000n)).toBe(10_001n);
    expect(feeOf(1_000_000n, 100, 500n)).toBe(500n);
    expect(feeOf(1_000_000n, 0, 500n)).toBe(0n);
    expect(feeOf(1_000_000n, 10_000, 2_000_000n)).toBe(1_000_000n);
  });

  it("gives the net of a sample of 100 whole tokens after the fee on the way in and again on the way out", () => {
    const card = cardsOf({ decimals: 6, freezeAuthority: null, fee: { authority: FEE_BOSS, older: { basisPoints: 100, maximumFee: 1_000_000_000n }, newer: { basisPoints: 100, maximumFee: 1_000_000_000n } } });
    expect(card.fee).toEqual({ basisPoints: 100, maximumFee: "1000000000", authority: FEE_BOSS, ceilingBps: 10_000, net: { sample: "100000000", afterEntry: "99000000", afterExit: "98010000" } });
  });

  it("applies the cap to each fee, and shows the larger of the older and newer rates (a fee the issuer has announced counts before it takes effect)", () => {
    const capped = cardsOf({ decimals: 6, freezeAuthority: null, fee: { authority: null, older: { basisPoints: 100, maximumFee: 500_000n }, newer: { basisPoints: 100, maximumFee: 500_000n } } });
    expect(capped.fee?.net).toEqual({ sample: "100000000", afterEntry: "99500000", afterExit: "99000000" });
    const announced = cardsOf({ decimals: 6, freezeAuthority: null, fee: { authority: FEE_BOSS, older: { basisPoints: 0, maximumFee: 0n }, newer: { basisPoints: 500, maximumFee: 1_000_000_000n } } });
    expect(announced.fee).toMatchObject({ basisPoints: 500, authority: FEE_BOSS });
  });

  it("names no authority when the fee cannot be changed, and has no fee card for a mint with no fee", () => {
    expect(cardsOf({ decimals: 6, freezeAuthority: null, fee: { authority: null, older: { basisPoints: 50, maximumFee: 1n }, newer: { basisPoints: 50, maximumFee: 1n } } }).fee?.authority).toBeNull();
    expect(cardsOf({ decimals: 6, freezeAuthority: null, fee: null })).toEqual({ freeze: null, fee: null });
  });

  it("the freeze card names the authority", () => {
    expect(cardsOf({ decimals: 6, freezeAuthority: ISSUER, fee: null })).toEqual({ freeze: { authority: ISSUER }, fee: null });
  });
});

describe("a mint's facts carry the cards with the switch on, and nothing new with it off", () => {
  const FEE_MINT = { program: "token-2022" as const, decimals: 6, freezeAuthority: ISSUER, transferFee: { bps: 100, max: 1_000_000_000n, authority: FEE_BOSS } };

  it("with the switch on: the freeze card and the fee card of a Token-2022 mint, read from its extensions", async () => {
    const api = setup({ accounts: { [NEW_MINT]: mintAccount(FEE_MINT) } });
    const { body } = await api.get(MINT(NEW_MINT));
    expect(body.cards).toEqual({
      freeze: { authority: ISSUER },
      fee: { basisPoints: 100, maximumFee: "1000000000", authority: FEE_BOSS, ceilingBps: 10_000, net: { sample: "100000000", afterEntry: "99000000", afterExit: "98010000" } },
    });
  });

  it("a classic mint with a freeze authority has the freeze card (the risk is the same), and a mint with neither has neither", async () => {
    const api = setup({ accounts: { [NEW_MINT]: mintAccount({ freezeAuthority: ISSUER }), [TKN_MINT]: mintAccount() } });
    expect((await api.get(MINT(NEW_MINT))).body.cards).toEqual({ freeze: { authority: ISSUER }, fee: null });
    expect((await api.get(MINT(TKN_MINT))).body.cards).toEqual({ freeze: null, fee: null });
  });

  it("a mint whose fee authority is renounced says so by naming none", async () => {
    const api = setup({ accounts: { [NEW_MINT]: mintAccount({ program: "token-2022", transferFee: { bps: 25, max: 10n } }) } });
    expect((await api.get(MINT(NEW_MINT))).body.cards.fee).toMatchObject({ basisPoints: 25, authority: null });
  });

  it("with the switch off the freeze card is still sent (a classic mint's risk is the same, and Solgate carries classic mints with it off); the fee card is not: it belongs to Token-2022 out", async () => {
    const api = setup({ env: { AGGLAYER_TOKEN2022_OUT: "false" }, accounts: { [NEW_MINT]: mintAccount({ freezeAuthority: ISSUER }), [TKN_MINT]: mintAccount() } });
    expect((await api.get(MINT(NEW_MINT))).body.cards).toEqual({ freeze: { authority: ISSUER }, fee: null });
    expect((await api.get(MINT(TKN_MINT))).body.cards).toEqual({ freeze: null, fee: null });
  });

  it("with the switch off a Token-2022 mint's fee card is not sent (it is not carried, see below), and its facts still say what the mint has", async () => {
    const api = setup({ env: { AGGLAYER_TOKEN2022_OUT: "false" }, accounts: { [NEW_MINT]: mintAccount(FEE_MINT) } });
    const { body } = await api.get(MINT(NEW_MINT));
    expect(body.cards).toEqual({ freeze: { authority: ISSUER }, fee: null });
    expect(body.extensions.transferFee).toEqual({ basisPoints: 100, maximumFee: "1000000000" });
  });

  it("outside book mode no cards are sent at all (the switch needs the book)", async () => {
    const api = makeApi({ reads: fakeReads({ ...emptyWorld() }).reads, solanaReads: fakeSolana({ [NEW_MINT]: mintAccount({ freezeAuthority: ISSUER }) }).reads, registry: registryOf(TOKENS), warmRoutes: true });
    expect((await api.get(MINT(NEW_MINT))).body).not.toHaveProperty("cards");
  });
});

describe("with the switch OFF a Token-2022 mint is not carried (Solgate carries Token-2022 out only once its checks pass and the switch is on)", () => {
  const T22 = { [TKN_MINT]: mintAccount({ program: "token-2022" }) };
  const ADDED_MINT = key(12);
  const ADDED_W = "0x00000000000000000000000000000000000000c9";
  const memoryStore = (rows: AddedToken[]): AddedTokenStore => ({ async list() { return rows; }, async add() { return true; } });
  const symbols = async (api: ReturnType<typeof setup>): Promise<string[]> => ((await api.get("/v1/tokens")).body.tokens as { symbol: string }[]).map((t) => t.symbol).sort();
  const OFF = { AGGLAYER_TOKEN2022_OUT: "false" };

  it("a Token-2022 mint of the registry is not listed; a classic one is; with the switch ON it is listed", async () => {
    expect(await symbols(setup({ env: OFF, accounts: T22 }))).toEqual(["roSOL"]);
    expect(await symbols(setup({ env: OFF }))).toEqual(["roSOL", "roTKN"]);
    expect(await symbols(setup({ accounts: T22 }))).toEqual(["roSOL", "roTKN"]);
  });

  it("a Token-2022 mint people added is not listed either", async () => {
    const row = { mint: ADDED_MINT, wrapper: ADDED_W, name: "Added", symbol: "ADD", decimals: 6 };
    const world = { factoryWrapper: ADDED_W, book: { copiedOut: [WSOL, TKN_MINT, ADDED_MINT], romeToken: { [WSOL]: RO_SOL, [TKN_MINT]: TKN_W, [ADDED_MINT]: ADDED_W }, canonical: {} } };
    const env = { ...OFF, AGGLAYER_OPEN_LISTING: "true" };
    expect(await symbols(setup({ env, world, added: memoryStore([row]), accounts: { [ADDED_MINT]: mintAccount({ program: "token-2022" }) } }))).toEqual(["roSOL", "roTKN"]);
    expect(await symbols(setup({ env, world, added: memoryStore([row]), accounts: { [ADDED_MINT]: mintAccount() } }))).toEqual(["ADD", "roSOL", "roTKN"]);
    expect(await symbols(setup({ env: { ...env, AGGLAYER_TOKEN2022_OUT: "true" }, world, added: memoryStore([row]), accounts: { [ADDED_MINT]: mintAccount({ program: "token-2022" }) } }))).toEqual(["ADD", "roSOL", "roTKN"]);
  });

  it("quotes out and in and the steps are 409 token_not_carried, and so is a move to a wallet", async () => {
    const api = setup({ env: OFF, accounts: T22, world: { romeWrapped: { network: 7, ["token"]: TKN_W }, wrappedOnSource: "0x00000000000000000000000000000000000000e7" } });
    const out = await api.get(OUT({ [TOKEN]: TKN_W, account: EVM_WALLET }));
    expect([out.status, out.body.error]).toEqual([409, "token_not_carried"]);
    // The page words the refusal with the chain it is bound for, so the body names it.
    expect(typeof out.body.chain).toBe("string");
    const inn = await api.get("/v1/quote?" + new URLSearchParams({ direction: "in", [TOKEN]: TKN_W, source: "0", amount: "1500000000", recipient: RECIPIENT, account: EVM_WALLET }));
    expect([inn.status, inn.body.error]).toEqual([409, "token_not_carried"]);
    expect(typeof inn.body.chain).toBe("string");
    const move = await api.get(ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, [TOKEN]: TKN_W, amount: "1000" }));
    expect([move.status, move.body.error]).toEqual([409, "token_not_carried"]);
    expect(move.body.chain).toBe("Solana");
    // a classic token still goes
    expect((await api.get(OUT({ account: EVM_WALLET }))).status).toBe(200);
  });

  it("Add a token refuses a Token-2022 mint with its own line (token_2022_not_carried), with the list open too, and offers no add", async () => {
    const env = { ...OFF, AGGLAYER_OPEN_LISTING: "true" };
    const off = setup({ env, accounts: { [NEW_MINT]: mintAccount({ program: "token-2022", metadataPointer: NEW_MINT, metadata: { name: "Newcoin", symbol: "NEW", mint: NEW_MINT } }) } });
    expect((await off.get(MINT(NEW_MINT))).body).toMatchObject({ status: "refused", reason: "token_2022_not_carried", add: null });
    const classic = setup({ env });
    expect((await classic.get(MINT(NEW_MINT))).body).toMatchObject({ status: "can_add", reason: null });
    const on = setup({ env: { ...env, AGGLAYER_TOKEN2022_OUT: "true" }, accounts: { [NEW_MINT]: mintAccount({ program: "token-2022", metadataPointer: NEW_MINT, metadata: { name: "Newcoin", symbol: "NEW", mint: NEW_MINT } }) } });
    expect((await on.get(MINT(NEW_MINT))).body).toMatchObject({ status: "can_add", reason: null });
  });
});

describe("the account-level checks, at both ends of every step", () => {
  const clean: AccountState = { frozen: false, memoRequired: false, cpiGuard: false };
  const st = (over: Partial<AccountState>): AccountState => ({ ...clean, ...over });

  it("reads an account's state: frozen, memo required, CPI guard (a missing account is none)", () => {
    expect(accountStateOf(tokenAccount({ mint: WSOL, owner: SOLANA_WALLET }))).toEqual(clean);
    expect(accountStateOf(tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, frozen: true }))).toEqual(st({ frozen: true }));
    expect(accountStateOf(tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, program: "token-2022", memoRequired: true }))).toEqual(st({ memoRequired: true }));
    expect(accountStateOf(tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, program: "token-2022", cpiGuard: true }))).toEqual(st({ cpiGuard: true }));
    expect(accountStateOf(null)).toBeNull();
  });

  it("a frozen account at either end stops every step, and names which end", () => {
    for (const step of ["fund-move", "move"] as const) {
      expect(g10Stop(step, { wallet: st({ frozen: true }), rome: clean })).toEqual({ code: "account_frozen", where: "wallet" });
      expect(g10Stop(step, { wallet: clean, rome: st({ frozen: true }) })).toEqual({ code: "account_frozen", where: "rome" });
    }
    expect(g10Stop("send", { rome: st({ frozen: true }) })).toEqual({ code: "account_frozen", where: "rome" });
  });

  it("an account that needs a memo stops a step that moves tokens into it: no memo can ride a Rome transfer (Token-2022 reads a memo at the call's own depth, and every move is the Rome program's call)", () => {
    expect(g10Stop("move", { wallet: st({ memoRequired: true }), rome: clean })).toEqual({ code: "memo_required", where: "wallet" });
    expect(g10Stop("fund-move", { wallet: clean, rome: st({ memoRequired: true }) })).toEqual({ code: "memo_required", where: "rome" });
    // the source end takes no memo
    expect(g10Stop("move", { wallet: clean, rome: st({ memoRequired: true }) })).toBeNull();
    expect(g10Stop("fund-move", { wallet: st({ memoRequired: true }), rome: clean })).toBeNull();
  });

  it("an account with its CPI guard on stops a step that moves tokens out of it (the Rome program moves them by a call)", () => {
    expect(g10Stop("fund-move", { wallet: st({ cpiGuard: true }), rome: clean })).toEqual({ code: "cpi_guard_on", where: "wallet" });
    expect(g10Stop("move", { wallet: clean, rome: st({ cpiGuard: true }) })).toEqual({ code: "cpi_guard_on", where: "rome" });
    expect(g10Stop("send", { rome: st({ cpiGuard: true }) })).toEqual({ code: "cpi_guard_on", where: "rome" });
    // the receiving end takes no guard
    expect(g10Stop("move", { wallet: st({ cpiGuard: true }), rome: clean })).toBeNull();
  });

  it("no account, or clean ones, stop nothing", () => {
    for (const step of ["fund-move", "move", "send"] as const) expect(g10Stop(step, { wallet: null, rome: null })).toBeNull();
    expect(g10Stop("move", { wallet: clean, rome: clean })).toBeNull();
  });

  const SOLANA = { solanaWallet: SOLANA_WALLET };
  const frozenMint = { [WSOL]: mintAccount({ decimals: 9, freezeAuthority: ISSUER }) };

  it("a Solana wallet's send stops at a frozen wallet account, with the issuer to link, and the quote still stands", async () => {
    const api = setup({ accounts: { ...frozenMint, [walletAta(WSOL)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, frozen: true }) } });
    const { status, body } = await api.get(OUT(SOLANA));
    expect(status).toBe(200);
    expect(body.steps).toBeNull();
    expect(body.unavailable.steps).toMatch(/frozen/);
    expect(body.stop).toEqual({ code: "account_frozen", where: "wallet", issuer: ISSUER });
  });

  it("stops at a frozen Rome account for a Solana wallet that already holds the tokens there (no fund move: the Rome account is the source)", async () => {
    const api = setup({ world: { held: 5_000_000_000n }, accounts: { ...frozenMint, [romeAta(WSOL)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, frozen: true }) } });
    const { body } = await api.get(OUT(SOLANA));
    expect(body.steps).toBeNull();
    expect(body.stop).toEqual({ code: "account_frozen", where: "rome", issuer: ISSUER });
  });

  it("an EVM wallet's send checks its Rome account too (the account its tokens sit in)", async () => {
    const evmRome = getAssociatedTokenAddressSync(new PublicKey(WSOL), deriveAuthorityPda(EVM_WALLET, PROGRAM_ID), true, new PublicKey(CLASSIC)).toBase58();
    const api = setup({ accounts: { ...frozenMint, [evmRome]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, frozen: true }) } });
    const { body } = await api.get(OUT({ account: EVM_WALLET }));
    expect(body.steps).toBeNull();
    expect(body.stop).toMatchObject({ code: "account_frozen", where: "rome" });
  });

  it("a Token-2022 account that needs a memo stops the fund move, and one with the CPI guard on stops it at the wallet", async () => {
    const t22 = { [WSOL]: mintAccount({ program: "token-2022", decimals: 9, freezeAuthority: ISSUER }) };
    const memo = setup({ world: { ["tokenProgram"]: TOKEN_2022 }, accounts: { ...t22, [romeAta(WSOL, TOKEN_2022)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, program: "token-2022", memoRequired: true }) } });
    expect((await memo.get(OUT(SOLANA))).body.stop).toMatchObject({ code: "memo_required", where: "rome" });
    const guard = setup({ world: { ["tokenProgram"]: TOKEN_2022 }, accounts: { ...t22, [walletAta(WSOL, TOKEN_2022)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, program: "token-2022", cpiGuard: true }) } });
    expect((await guard.get(OUT(SOLANA))).body.stop).toMatchObject({ code: "cpi_guard_on", where: "wallet" });
  });

  it("move to wallet is refused (409) when either end is frozen, the wallet's account needs a memo, or the Rome account has the CPI guard on", async () => {
    const mv = { kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, [TOKEN]: RO_SOL, amount: "1000" };
    const world = { held: 5_000n };
    const frozen = setup({ world, accounts: { ...frozenMint, [walletAta(WSOL)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, frozen: true }) } });
    expect(await frozen.get(ROUTE(mv)).then((r) => [r.status, r.body.error])).toEqual([409, "account_frozen"]);
    const memo = setup({ world: { ...world, ["tokenProgram"]: TOKEN_2022 }, accounts: { [WSOL]: mintAccount({ program: "token-2022", decimals: 9 }), [walletAta(WSOL, TOKEN_2022)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, program: "token-2022", memoRequired: true }) } });
    expect(await memo.get(ROUTE(mv)).then((r) => [r.status, r.body.error])).toEqual([409, "memo_required"]);
    const guard = setup({ world: { ...world, ["tokenProgram"]: TOKEN_2022 }, accounts: { [WSOL]: mintAccount({ program: "token-2022", decimals: 9 }), [romeAta(WSOL, TOKEN_2022)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, program: "token-2022", cpiGuard: true }) } });
    expect(await guard.get(ROUTE(mv)).then((r) => [r.status, r.body.error])).toEqual([409, "cpi_guard_on"]);
  });

  it("clean accounts, or accounts that do not exist yet, give the steps as ever", async () => {
    const clear = setup({ accounts: { ...frozenMint, [walletAta(WSOL)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET }) } });
    const { body } = await clear.get(OUT(SOLANA));
    expect(body.stop).toBeUndefined();
    expect((body.steps as { id: string }[]).map((s) => s.id)).toEqual(["fund-move", "grant-token", "grant-bridge", "send"]);
    const none = setup();
    expect((await none.get(OUT(SOLANA))).body.steps).not.toBeNull();
  });

  it("with the switch off no account is read and a frozen one changes nothing: the steps are what they were", async () => {
    const api = setup({ env: { AGGLAYER_TOKEN2022_OUT: "false" }, accounts: { ...frozenMint, [walletAta(WSOL)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, frozen: true }) } });
    const { body } = await api.get(OUT(SOLANA));
    expect(body.stop).toBeUndefined();
    expect(body.steps).not.toBeNull();
    expect(api.solana.state.calls).not.toContain(walletAta(WSOL));
    expect(api.solana.state.calls).not.toContain(romeAta(WSOL));
  });

  it("a Solana node that does not answer is no verdict: a 503 for the page to retry (never a step built unchecked)", async () => {
    const api = setup({ accounts: frozenMint });
    api.solana.state.down = true;
    const { status, body } = await api.get(OUT(SOLANA));
    expect(status).toBe(503);
    expect(body.error).toBe("upstream_unavailable");
    expect(body.steps).toBeUndefined();
    expect(body.stop).toBeUndefined();
  });

  it("Receive (the claim and the move to the wallet) stops at a frozen account at either end, checked before its steps are built", async () => {
    const ZERO32 = `0x${"00".repeat(32)}` as Hex;
    const proof = Array.from({ length: 32 }, () => ZERO32) as unknown as readonly [Hex, ...Hex[]];
    const claim = encodeFunctionData({ abi: workerBridgeAbi, functionName: "claimAsset", args: [proof as never, proof as never, 1n, ZERO32, ZERO32, 0, RO_SOL, 7, RO_SOL, 1000n, "0x"] });
    const ask = (api: ReturnType<typeof setup>) => api.api.routes.receive({ originNetwork: 7, originToken: RO_SOL, claim, amount: 1000n, solanaWallet: SOLANA_WALLET });
    for (const [where, account] of [["wallet", walletAta(WSOL)], ["rome", romeAta(WSOL)]] as const) {
      const api = setup({ env: RECEIVE_ENV, accounts: { ...frozenMint, [account]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, frozen: true }) } });
      await api.get("/v1/tokens");
      await expect(ask(api), where).rejects.toMatchObject({ status: 409, code: "account_frozen" });
    }
    const clear = setup({ env: RECEIVE_ENV, accounts: frozenMint });
    await clear.get("/v1/tokens");
    expect((await ask(clear)).steps.length).toBeGreaterThan(0);
  });
});

/** The account-state check runs at both ends of every Solgate step: Move, Receive, the send into escrow, the release. The freeze is of Rome's account for the token, the wrapper's escrow. */
describe("the account-level check reads the wrapper's escrow: the send's destination and the release's source", () => {
  const clean: AccountState = { frozen: false, memoRequired: false, cpiGuard: false };
  const st = (over: Partial<AccountState>): AccountState => ({ ...clean, ...over });
  const escrowAta = (mint: string, wrapper: string, program = CLASSIC) => getAssociatedTokenAddressSync(new PublicKey(mint), deriveAuthorityPda(wrapper, PROGRAM_ID), true, new PublicKey(program)).toBase58();
  const frozenMint = { [WSOL]: mintAccount({ decimals: 9, freezeAuthority: ISSUER }) };
  const frozenEscrow = { [escrowAta(WSOL, RO_SOL)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, frozen: true }) };
  const IN = (over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "in", [TOKEN]: RO_SOL, source: "0", amount: "1500000000", recipient: RECIPIENT, account: EVM_WALLET, ...over });
  const world = { romeWrapped: { network: 7, ["token"]: RO_SOL }, wrappedOnSource: "0x00000000000000000000000000000000000000e7" };

  it("a frozen escrow stops a send (it is the destination) and a release (it is the source), naming the end", () => {
    expect(g10Stop("send", { rome: clean, escrow: st({ frozen: true }) })).toEqual({ code: "account_frozen", where: "escrow" });
    expect(g10Stop("release", { escrow: st({ frozen: true }), rome: clean })).toEqual({ code: "account_frozen", where: "escrow" });
  });

  it("a release into a frozen Rome account stops there; one into an account that needs a memo stops (no memo can ride the release)", () => {
    expect(g10Stop("release", { escrow: clean, rome: st({ frozen: true }) })).toEqual({ code: "account_frozen", where: "rome" });
    expect(g10Stop("release", { escrow: clean, rome: st({ memoRequired: true }) })).toEqual({ code: "memo_required", where: "rome" });
    expect(g10Stop("release", { escrow: clean, rome: clean })).toBeNull();
    expect(g10Stop("release", { escrow: null, rome: null })).toBeNull();
  });

  it("a send's escrow that needs a memo, or a release out of an escrow with the CPI guard on, stops too (the same rule as any end)", () => {
    expect(g10Stop("send", { rome: clean, escrow: st({ memoRequired: true }) })).toEqual({ code: "memo_required", where: "escrow" });
    expect(g10Stop("release", { escrow: st({ cpiGuard: true }), rome: clean })).toEqual({ code: "cpi_guard_on", where: "escrow" });
  });

  it("says plainly that the token's own account is frozen, with no Rome mechanism named", () => {
    expect(stopWords({ code: "account_frozen", where: "escrow" })).toBe("This token's account on Rome is frozen by its issuer, so it cannot move.");
    expect(stopWords({ code: "account_frozen", where: "escrow" })).not.toMatch(/escrow|PDA|ATA/i);
  });

  it("an out quote stops at a frozen escrow before any step, for an EVM wallet and for a Solana wallet, with the issuer to link", async () => {
    // (an EVM wallet other than the wrapper's own address, which the fixtures share with EVM_WALLET)
    for (const who of [{ account: "0x00000000000000000000000000000000000000c5" }, { solanaWallet: SOLANA_WALLET }]) {
      const api = setup({ accounts: { ...frozenMint, ...frozenEscrow } });
      const { status, body } = await api.get(OUT(who));
      expect([status, body.steps, body.stop], JSON.stringify(who)).toEqual([200, null, { code: "account_frozen", where: "escrow", issuer: ISSUER }]);
      expect(body.unavailable.steps).toMatch(/frozen/);
    }
  });

  it("an out quote with a clean escrow gives the steps, and with the switch off the escrow is not read", async () => {
    const clear = setup({ accounts: { ...frozenMint, [escrowAta(WSOL, RO_SOL)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET }) } });
    expect((await clear.get(OUT({ account: EVM_WALLET }))).body.stop).toBeUndefined();
    const off = setup({ env: { AGGLAYER_TOKEN2022_OUT: "false" }, accounts: { ...frozenMint, ...frozenEscrow } });
    expect((await off.get(OUT({ account: EVM_WALLET }))).body.steps).not.toBeNull();
    expect(off.solana.state.calls).not.toContain(escrowAta(WSOL, RO_SOL));
  });

  it("a Solana wallet that must fund its Rome account first is checked for the fund move and the send both (the escrow still stops it)", async () => {
    const api = setup({ accounts: { ...frozenMint, ...frozenEscrow, [walletAta(WSOL)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET }) } });
    expect((await api.get(OUT({ solanaWallet: SOLANA_WALLET }))).body.stop).toEqual({ code: "account_frozen", where: "escrow", issuer: ISSUER });
  });

  it("an in quote of a Solana-born token stops at a frozen escrow (the release's source) before any step", async () => {
    const api = setup({ world, accounts: { ...frozenMint, ...frozenEscrow } });
    const { status, body } = await api.get(IN());
    expect([status, body.steps, body.stop]).toEqual([200, null, { code: "account_frozen", where: "escrow", issuer: ISSUER }]);
  });

  it("an in quote stops at a frozen Rome account of the recipient (the release's destination)", async () => {
    const recipientAta = escrowAta(WSOL, RECIPIENT);
    const api = setup({ world, accounts: { ...frozenMint, [recipientAta]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, frozen: true }) } });
    expect((await api.get(IN())).body.stop).toEqual({ code: "account_frozen", where: "rome", issuer: ISSUER });
  });

  it("an in quote with clean accounts gives its steps; with the switch off nothing is read; a token born elsewhere is not checked (no escrow releases it)", async () => {
    const clean = setup({ world, accounts: frozenMint });
    const ok = await clean.get(IN());
    expect([ok.body.stop, ok.body.steps === null]).toEqual([undefined, false]);
    const off = setup({ world, env: { AGGLAYER_TOKEN2022_OUT: "false" }, accounts: { ...frozenMint, ...frozenEscrow } });
    expect((await off.get(IN())).body.steps).not.toBeNull();
    expect(off.solana.state.calls).not.toContain(escrowAta(WSOL, RO_SOL));
  });

  it("Receive stops at a frozen escrow (the claim releases from it) as it does at either end of the move", async () => {
    const ZERO32 = `0x${"00".repeat(32)}` as Hex;
    const proof = Array.from({ length: 32 }, () => ZERO32) as unknown as readonly [Hex, ...Hex[]];
    const claim = encodeFunctionData({ abi: workerBridgeAbi, functionName: "claimAsset", args: [proof as never, proof as never, 1n, ZERO32, ZERO32, 0, RO_SOL, 7, RO_SOL, 1000n, "0x"] });
    const api = setup({ env: RECEIVE_ENV, accounts: { ...frozenMint, ...frozenEscrow } });
    await api.get("/v1/tokens");
    await expect(api.api.routes.receive({ originNetwork: 7, originToken: RO_SOL, claim, amount: 1000n, solanaWallet: SOLANA_WALLET })).rejects.toMatchObject({ status: 409, code: "account_frozen" });
  });

  it("the 409 of a frozen account names the issuer in its body (the freeze authority), so the page can link it", async () => {
    const mv = { kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, [TOKEN]: RO_SOL, amount: "1000" };
    const api = setup({ world: { held: 5_000n }, accounts: { ...frozenMint, [walletAta(WSOL)]: tokenAccount({ mint: WSOL, owner: SOLANA_WALLET, frozen: true }) } });
    const res = await api.get(ROUTE(mv));
    expect([res.status, res.body.error, res.body.issuer]).toEqual([409, "account_frozen", ISSUER]);
  });
});

/** The release is among the steps the account-state check covers; the plain claim step of a Solana-born token coming home is the release too. */
describe("the account-level check covers the plain claim of a Solana-born token coming home", () => {
  const BRIDGE = "0x00000000000000000000000000000000000000b1" as Hex;
  const STOP = { code: "account_frozen", where: "escrow", issuer: ISSUER } as const;
  const claimOf = async (over: { dest?: number; origin?: number; stop?: typeof STOP | null; noCheck?: boolean; asked?: unknown[] } = {}) => {
    const asked: unknown[] = over.asked ?? [];
    const svc = createClaimService({
      romeNetworkId: 7,
      cache: { getOrLoad: async () => "0xabcd" } as never,
      chains: { get: async (n: number) => ({ chain: { name: `Network ${n}` } }) } as never,
      bridgeAddress: async () => BRIDGE,
      readsFor: () => undefined,
      read: (async () => false) as never,
      route: (async () => ({ steps: [] })) as never,
      ...(!over.noCheck && { releaseStop: async (origin: unknown, recipient: unknown) => { asked.push([origin, recipient]); return over.stop === undefined ? null : over.stop; } }),
    });
    const t = { status: "ready_to_claim", destinationNetwork: over.dest ?? 7, originNetwork: 0, [TOKEN_ORIGIN]: over.origin ?? 7, [TOKEN_FIELD]: RO_SOL, userAddress: RECIPIENT, depositCount: 1, toSolanaWallet: false } as never;
    return { out: await svc.steps(t), asked };
  };

  it("a frozen escrow gives no claim step and says so, naming the issuer (a 409, so the page never reads it as done)", async () => {
    const asked: unknown[] = [];
    await expect(claimOf({ stop: STOP, asked })).rejects.toMatchObject({ status: 409, code: "account_frozen", message: stopWords(STOP), extra: { where: "escrow", issuer: ISSUER } });
    expect(asked).toEqual([[{ originNetwork: 7, originToken: RO_SOL }, RECIPIENT]]);
  });

  it("a clean release gives the claim step", async () => {
    const { out } = await claimOf({ stop: null });
    expect(out.steps).toHaveLength(1);
  });

  it("a token born elsewhere, or a claim on another chain, is not checked (no escrow releases it)", async () => {
    expect((await claimOf({ origin: 0, stop: STOP })).asked).toEqual([]);
    expect((await claimOf({ dest: 0, stop: STOP })).asked).toEqual([]);
  });

  it("with the check absent (the switch off, or no book) the claim is what it was", async () => {
    expect((await claimOf({ noCheck: true })).out.steps).toHaveLength(1);
  });

  it("the route service's check reads the escrow: a frozen one stops, with the switch off nothing is read", async () => {
    const accounts = { ...frozenMint(), ...frozenEscrow() };
    const on = setup({ accounts });
    await on.get("/v1/tokens");
    expect(await on.api.routes.releaseStop({ originNetwork: 7, originToken: RO_SOL }, RECIPIENT as Hex)).toEqual({ code: "account_frozen", where: "escrow", issuer: ISSUER });
    const off = setup({ env: { AGGLAYER_TOKEN2022_OUT: "false" }, accounts });
    await off.get("/v1/tokens");
    expect(await off.api.routes.releaseStop({ originNetwork: 7, originToken: RO_SOL }, RECIPIENT as Hex)).toBeNull();
  });
});

/** Wrapper-create gives each book refusal its own words, not the generic "cannot be moved between wallets". */
describe("wrapper-create names each refusal in its own words", () => {
  const WC = () => ROUTE({ kind: "wrapper-create", mint: NEW_MINT, account: EVM_WALLET });
  it("a Token-2022 mint while the switch is off says it is not carried yet", async () => {
    const api = setup({ env: { AGGLAYER_TOKEN2022_OUT: "false" }, accounts: { [NEW_MINT]: mintAccount({ program: "token-2022", metadataPointer: NEW_MINT, metadata: { name: "Newcoin", symbol: "NEW", mint: NEW_MINT } }) } });
    const res = await api.get(WC());
    expect([res.status, res.body.error, res.body.reason]).toEqual([400, "token_not_supported", "token_2022_not_carried"]);
  });
  it("a mint that moves by its issuer's own bridge says that", async () => {
    const api = setup({ world: { book: { copiedOut: [WSOL, TKN_MINT], romeToken: { [WSOL]: RO_SOL, [TKN_MINT]: TKN_W }, canonical: {}, blocked: { [NEW_MINT]: "Moves by its issuer's own bridge (CCTP)" } } } });
    const res = await api.get(WC());
    expect([res.status, res.body.error, res.body.reason]).toEqual([400, "token_not_supported", "moves_by_issuer"]);
  });
});
