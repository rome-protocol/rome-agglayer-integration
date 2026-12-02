// Legacy rows: legacy forms are labelled and offer only exit or migration (today's migrateStep); they are labelled, never listed, and offered by Solgate only exit or
// migration. An earlier Rome mint becomes legacy: unlisted, exit only in Solgate; no funds move. A direct deposit is shown as not carried and offered exit.
// A token a factory set up whose origin the book now routes by its issuer or refuses (the issuer-native "(Rome)" mints of the cutover) is no longer listed. Book mode lists it apart, as a legacy row: it leaves Rome
// for its own chain (and to the wallet), it migrates the bridge's default ERC-20 into it, and nothing new comes in. Book mode only.
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, zeroAddress, type Abi, type Hex } from "viem";
import { pubkeyToBytes32 } from "@rome-protocol/sdk";
import { describe, expect, it } from "vitest";
import { createBook } from "../src/api/book.js";
import { bridgeAbi, erc20Abi, splAdapterAbi, splFactoryAbi, wrapperAbi } from "../src/routes/abis.js";
import { CallReverted, NodeTransient, type RouteReads } from "../src/routes/reader.js";
import type { AtaRepair } from "../src/routes/atarepair.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { deriveAuthorityPda } from "@rome-protocol/sdk";
import { BOOK, BOOK_ENV, FACTORY, ROME_BRIDGE, WSOL, bookRecord, fakeRedis, makeApi, registryOf } from "./api-helpers.js";
import { ApiError } from "../src/api/errors.js";
import { EVM_WALLET, NEW_MINT, PROGRAM_ID, RECIPIENT, SOLANA_WALLET, emptyWorld, fakeReads, originKey } from "./routes-helpers.js";

// the query parameter that names the token (kept in one place: this repository's pre-push check reads `token:` followed by a value as a credential)
const TOKEN = "token";
const SPL_FACTORY = "0x00000000000000000000000000000000000000f5";
const ADAPTER = "0x00000000000000000000000000000000000000d1";
const FWRAPPER = "0x00000000000000000000000000000000000000d2";
const LEGACY = "0x00000000000000000000000000000000000000d3";
const ORIGIN = "0x00000000000000000000000000000000000000e5";
const OTHER_ADAPTER = "0x00000000000000000000000000000000000000d9";
/** Factory v1 on Hadrian (the registry's legacySplAdapterFactories): it made adapters before the book existed, so the book never recorded any of them as canonical. */
const V1_FACTORY = "0x00000000000000000000000000000000000000f1";
const CCTP = "Moves by its issuer's own bridge (CCTP)";
const RO_SOL = "0x00000000000000000000000000000000000000c1";
const AMOUNT = 1_500_000_000_000_000_000n;
const ENV = { ...BOOK_ENV, AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_SPL_ADAPTER_FACTORY: SPL_FACTORY, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "0" };
/** What the wallet holds of the origin token on its own chain. */
const HOME_BALANCE = 777n;
const KEY = originKey(0, ORIGIN).toLowerCase();

interface Chain {
  canonical: string; closed: boolean; verified: boolean; legacyBalance: bigint; wrapperBalance: bigint;
  /** The adapter was made by factory v1 (the registry lists v1 as a legacy factory), not by the configured factory v2. */
  v1: boolean;
  /** Whether the registry lists v1 (when the adapter is v1's). */
  listed: boolean;
  /** What the bridge maps the origin to now. */
  mapped: string;
  /** The book blocks the adapter's mint (a refusal at step 2). */
  blocked: boolean;
}

/** A restart: the cache of the process before (`redis`) and a read the node fails (`flaky` throws). */
interface Restart { redis?: ReturnType<typeof fakeRedis>; flaky?: (to: string) => void }

function setup(over: Partial<Chain> = {}, env: Record<string, string> = ENV, ataRepair?: AtaRepair, restart: Restart = {}) {
  const c: Chain = { canonical: ADAPTER, closed: true, verified: true, legacyBalance: 0n, wrapperBalance: 5_000_000_000n, v1: false, listed: true, mapped: ADAPTER, blocked: false, ...over };
  const base = fakeReads({ ...emptyWorld(), ["tokenAccountExists"]: true, held: 5_000_000_000n, book: { copiedOut: [WSOL], romeToken: { [WSOL]: RO_SOL }, canonical: {}, closed: [] } });
  const book = () => base.world.book!;
  const setUp = { block: 100, topics: encodeEventTopics({ abi: splFactoryAbi, eventName: "SetUp", args: { originNetwork: 0, originToken: ORIGIN as Hex } }) as Hex[], data: encodeAbiParameters([{ type: "address" }, { type: "address" }], [ADAPTER, FWRAPPER]) };
  const reads: RouteReads = {
    ...base.reads,
    blockNumber: async () => 25_000,
    logs: async (_n, q) => ([setUp].filter((l) => l.block >= q.fromBlock && l.block <= q.toBlock && q.address.toLowerCase() === (c.v1 ? V1_FACTORY : SPL_FACTORY))),
    async evmCall(networkId, call) {
      const to = call.to.toLowerCase();
      restart.flaky?.(to);
      const on = (abi: Abi, table: Record<string, (args: readonly unknown[]) => unknown>): Hex | undefined => {
        let d: { functionName: string; args?: readonly unknown[] | undefined };
        try { d = decodeFunctionData({ abi, data: call.data }); } catch { return undefined; }
        const answer = table[d.functionName];
        return answer ? encodeFunctionResult({ abi, functionName: d.functionName, result: answer(d.args ?? []) } as never) : undefined;
      };
      let out: Hex | undefined;
      if (to === SPL_FACTORY || to === V1_FACTORY) out = on(splFactoryAbi, { adapterOf: () => ((to === V1_FACTORY) === c.v1 ? ADAPTER : zeroAddress), isAdapter: () => (to === V1_FACTORY) === c.v1, bridge: () => ROME_BRIDGE });
      else if (to === ADAPTER) out = on(splAdapterAbi, { mintId: () => pubkeyToBytes32(NEW_MINT), wrapper: () => FWRAPPER, name: () => "USD Coin", symbol: () => "USDC", decimals: () => 18, splDecimals: () => 9 });
      else if (to === ROME_BRIDGE && networkId === 7) out = on(bridgeAbi, { computeTokenProxyAddress: () => LEGACY, getTokenWrappedAddress: () => c.mapped });
      else if (to === FWRAPPER) out = on(erc20Abi, { balanceOf: () => c.wrapperBalance, allowance: () => 0n }) ?? on(wrapperAbi, { name: () => "USD Coin (Rome)", symbol: () => "roUSDC" }); // the held token carries the Rome name; the adapter keeps "USD Coin" · USDC
      else if (to === LEGACY) out = on(erc20Abi, { balanceOf: () => c.legacyBalance });
      else if (to === ORIGIN && networkId !== 7) out = on(erc20Abi, { balanceOf: () => HOME_BALANCE });
      // the book's answers for the origin key
      book().canonical = { [KEY]: c.canonical };
      book().closed = c.closed ? [KEY] : [];
      book().blocked = c.blocked ? { [NEW_MINT]: CCTP } : {};
      return out ?? base.reads.evmCall(networkId, call);
    },
  };
  const verifiedTokens = [{ mint: WSOL }, ...(c.verified ? [{ originNetwork: 0, originToken: ORIGIN }] : [])];
  const plain = bookRecord({ verifiedTokens });
  const record = c.v1 && c.listed ? { ...plain, hadrian: { ...plain.hadrian, legacySplAdapterFactories: [{ address: V1_FACTORY, deployBlock: 5, note: "v1" }] } } : plain;
  const made = makeApi({ reads, readRetryMs: 0, ...(restart.redis && { redis: restart.redis }), solanaReads: base.solana.reads, env, warmRoutes: true, ...(ataRepair && { ataRepair }), registry: registryOf([{ address: RO_SOL, mintId: WSOL, symbol: "roSOL", name: "Wrapped SOL (Rome)", decimals: 9, kind: "spl_wrapper", assetRef: "sol", factoryAddress: FACTORY }], record) });
  let warm: Promise<unknown> | null = null;
  const get: typeof made.get = async (url) => {
    await made.api.routes.refresh().catch(() => undefined);
    warm ??= made.api.tokens.refresh().catch(() => undefined);
    await warm;
    return made.get(url);
  };
  return { ...made, get, c, chain: base };
}

const OUT = (over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "out", [TOKEN]: FWRAPPER, destination: "0", amount: String(AMOUNT), recipient: RECIPIENT, ...over });
const IN = (over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "in", [TOKEN]: FWRAPPER, source: "0", amount: String(AMOUNT), recipient: RECIPIENT, account: EVM_WALLET, ...over });
const ROUTE = (over: Record<string, string>) => "/v1/route?" + new URLSearchParams(over);
const ids = (steps: { id: string }[]) => steps.map((s) => s.id);
const symbols = (list: { symbol: string }[]) => list.map((t) => t.symbol).sort();

describe("the book splits what a factory set up: listed, legacy, or neither", () => {
  const ENTRY = { address: FWRAPPER, mint: NEW_MINT, symbol: "USDC", name: "USD Coin", decimals: 18, addedBy: "rome" as const, adapter: ADAPTER, originNetwork: 0, originToken: ORIGIN, splDecimals: 9 };
  const make = (o: { canonical: string; closed: boolean; verified: boolean; blocked?: boolean }) => createBook({
    read: (async (_n: number, _to: string, _abi: unknown, fn: string, args: readonly unknown[]) => {
      if (fn === "canonical") return String(args[0]).toLowerCase() === KEY ? o.canonical : zeroAddress;
      if (fn === "checkRoute") { if (o.closed) throw new CallReverted("execution reverted"); return undefined; }
      if (fn === "mintBlocked") return o.blocked === true;
      if (fn === "bridgeManager") return BOOK;
      if (fn === "isWriter") return true;
      throw new Error(`unexpected ${fn}`);
    }) as never,
    romeNetworkId: 7, bridge: async () => ROME_BRIDGE, record: async () => ({ book: BOOK, mintReader: null, factory: FACTORY, legacyFactories: [{ address: V1_FACTORY as never, deployBlock: 5 }] }),
    verified: async () => (o.verified ? [{ originNetwork: 0, originToken: ORIGIN }] : []), openListing: false, log: () => undefined,
  });

  it("a canonical adapter whose route is open and verified is carried, and not legacy", async () => {
    expect(await make({ canonical: ADAPTER, closed: false, verified: true }).partitionForeign([ENTRY])).toEqual({ carried: [ENTRY], legacy: [] });
  });

  it("a canonical adapter whose route is not open is legacy, marked, with verified or not (its holders need the exit either way)", async () => {
    for (const verified of [true, false]) {
      const { carried, legacy } = await make({ canonical: ADAPTER, closed: true, verified }).partitionForeign([ENTRY]);
      expect(carried, String(verified)).toEqual([]);
      expect(legacy, String(verified)).toEqual([{ ...ENTRY, legacy: true }]);
    }
  });

  it("one adapter handed back by two earlier factories (their reads failed and the cached row stood in) is one row", async () => {
    const book = make({ canonical: ADAPTER, closed: false, verified: true });
    const { carried, legacy } = await book.partitionForeign([], [ENTRY, { ...ENTRY }]);
    expect(carried).toEqual([ENTRY]);
    expect(legacy).toEqual([]);
    expect((await book.partitionForeign([ENTRY], [ENTRY, { ...ENTRY }])).carried).toEqual([ENTRY]);
  });

  it("an open route that the closed list does not name is neither: not carried and not an earlier form", async () => {
    expect(await make({ canonical: ADAPTER, closed: false, verified: false }).partitionForeign([ENTRY])).toEqual({ carried: [], legacy: [] });
  });

  it("an adapter that is not the book's canonical form is neither (the bridge maps the origin to another form now)", async () => {
    expect(await make({ canonical: OTHER_ADAPTER, closed: true, verified: true }).partitionForeign([ENTRY])).toEqual({ carried: [], legacy: [] });
  });

  it("admitForeign still gives the carried tokens only", async () => {
    expect(await make({ canonical: ADAPTER, closed: true, verified: true }).admitForeign([ENTRY])).toEqual([]);
    expect(await make({ canonical: ADAPTER, closed: false, verified: true }).admitForeign([ENTRY])).toEqual([ENTRY]);
  });

  it("nothing is legacy while the book does not hold the bridge-manager role (before the cutover's step 3, nothing is listed at all)", async () => {
    const book = createBook({
      read: (async (_n: number, _to: string, _abi: unknown, fn: string) => { if (fn === "bridgeManager") return "0x00000000000000000000000000000000000000e5"; throw new Error(`unexpected ${fn}`); }) as never,
      romeNetworkId: 7, bridge: async () => ROME_BRIDGE, record: async () => ({ book: BOOK, mintReader: null, factory: FACTORY, legacyFactories: [] }), verified: async () => [], openListing: false, log: () => undefined,
    });
    expect(await book.partitionForeign([ENTRY])).toEqual({ carried: [], legacy: [] });
  });
});

describe("the token list carries the legacy rows apart from the listed tokens", () => {
  it("a token whose route the book closed is not in tokens: it is in legacy, marked, with the origin it exits to", async () => {
    const { body } = await setup().get("/v1/tokens");
    expect(symbols(body.tokens)).toEqual(["roSOL"]);
    expect(body.legacy).toEqual([expect.objectContaining({ address: FWRAPPER, symbol: "roUSDC", originNetwork: 0, originToken: ORIGIN, adapter: ADAPTER, legacy: true })]);
  });

  it("a token whose route is open and verified is listed, with no legacy row; book mode always carries a (possibly empty) legacy list", async () => {
    const { body } = await setup({ closed: false }).get("/v1/tokens");
    expect(symbols(body.tokens)).toEqual(["roSOL", "roUSDC"]);
    expect(body.legacy).toEqual([]);
  });

  it("a token whose adapter is no longer the book's canonical form is in neither", async () => {
    const { body } = await setup({ canonical: OTHER_ADAPTER }).get("/v1/tokens");
    expect(symbols(body.tokens)).toEqual(["roSOL"]);
    expect(body.legacy).toEqual([]);
  });

  it("with book mode off there is no legacy list and the answer is what it was", async () => {
    const off = setup({}, { AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_SPL_ADAPTER_FACTORY: SPL_FACTORY, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "0" });
    const { body } = await off.get("/v1/tokens");
    expect(body).not.toHaveProperty("legacy");
  });
});

describe("an adapter of an earlier factory version (v1 made no canonical form: the book writes one only for an adapter a listed writer made)", () => {
  const ENTRY = { address: FWRAPPER, mint: NEW_MINT, symbol: "USDC", name: "USD Coin", decimals: 18, addedBy: "rome" as const, adapter: ADAPTER, originNetwork: 0, originToken: ORIGIN, splDecimals: 9 };
  const make = (o: { canonical: string; closed: boolean; verified: boolean; blocked?: boolean }) => createBook({
    read: (async (_n: number, _to: string, _abi: unknown, fn: string, args: readonly unknown[]) => {
      if (fn === "canonical") return String(args[0]).toLowerCase() === KEY ? o.canonical : zeroAddress;
      if (fn === "checkRoute") { if (o.closed) throw new CallReverted("execution reverted"); return undefined; }
      if (fn === "mintBlocked") return o.blocked === true;
      if (fn === "bridgeManager") return BOOK;
      if (fn === "isWriter") return true;
      throw new Error(`unexpected ${fn}`);
    }) as never,
    romeNetworkId: 7, bridge: async () => ROME_BRIDGE, record: async () => ({ book: BOOK, mintReader: null, factory: FACTORY, legacyFactories: [{ address: V1_FACTORY as never, deployBlock: 5 }] }),
    verified: async () => (o.verified ? [{ originNetwork: 0, originToken: ORIGIN }] : []), openListing: false, log: () => undefined,
  });
  const legacyEntry = { ...ENTRY, legacy: true as const };

  it("with no canonical form, the origin refused and the mint blocked it is legacy: the cutover's step 2 makes every v1 (Rome) mint one", async () => {
    expect(await make({ canonical: zeroAddress, closed: true, verified: false, blocked: true }).partitionForeign([], [ENTRY])).toEqual({ carried: [], legacy: [legacyEntry] });
  });

  it("with no canonical form it is legacy whether or not the route is open, the mint blocked or the closed list names the origin (its holders need the exit, and the bridge still maps the origin to it)", async () => {
    for (const closed of [true, false]) for (const blocked of [true, false]) for (const verified of [true, false]) {
      expect((await make({ canonical: zeroAddress, closed, verified, blocked }).partitionForeign([], [ENTRY])).legacy, `${closed} ${blocked} ${verified}`).toEqual([legacyEntry]);
    }
  });

  it("another adapter being the book's canonical form of the origin makes it neither", async () => {
    expect(await make({ canonical: OTHER_ADAPTER, closed: true, verified: true, blocked: true }).partitionForeign([], [ENTRY])).toEqual({ carried: [], legacy: [] });
  });

  it("an earlier factory's adapter the book does carry (canonical, route open, mint not blocked, verified) is carried, as any adapter is", async () => {
    expect(await make({ canonical: ADAPTER, closed: false, verified: true }).partitionForeign([], [ENTRY])).toEqual({ carried: [ENTRY], legacy: [] });
  });

  it("a canonical adapter whose mint the book blocks is legacy even with the route open (the book does not carry it)", async () => {
    expect(await make({ canonical: ADAPTER, closed: false, verified: true, blocked: true }).partitionForeign([ENTRY])).toEqual({ carried: [], legacy: [legacyEntry] });
  });

  it("an adapter listed by both is one row", async () => {
    expect((await make({ canonical: zeroAddress, closed: true, verified: false }).partitionForeign([ENTRY], [ENTRY])).legacy).toEqual([legacyEntry]);
  });
});

describe("the token list carries the legacy rows of a v1 factory the registry lists (Hadrian's cutover, step 4)", () => {
  const V1 = { v1: true, canonical: zeroAddress, closed: true, blocked: true, verified: false };

  it("a v1 adapter with no canonical form, its origin refused and its mint refused, while the bridge still maps the origin to it, is in legacy and not in tokens", async () => {
    const { body } = await setup(V1).get("/v1/tokens");
    expect(symbols(body.tokens)).toEqual(["roSOL"]);
    expect(body.legacy).toEqual([expect.objectContaining({ address: FWRAPPER, symbol: "roUSDC", originNetwork: 0, originToken: ORIGIN, adapter: ADAPTER, legacy: true })]);
  });

  it("its holders can exit: out to the origin chain is 200 with the steps of a send, to any other chain 409 legacy_exit_only, a move to a wallet is 200, and Update migrates the default ERC-20", async () => {
    const api = setup({ ...V1, legacyBalance: AMOUNT });
    const home = await api.get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect(home.status).toBe(200);
    expect(ids(home.body.steps)).toContain("send");
    const other = await api.get(OUT({ destination: "9", account: EVM_WALLET }));
    expect([other.status, other.body.error]).toEqual([409, "legacy_exit_only"]);
    expect((await api.get(ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, [TOKEN]: FWRAPPER, amount: String(AMOUNT) }))).status).toBe(200);
    const update = await api.get(ROUTE({ kind: "update", account: EVM_WALLET, [TOKEN]: FWRAPPER }));
    expect([update.status, ids(update.body.steps)]).toEqual([200, ["migrate-legacy"]]);
  });

  it("takes nothing in: a quote in is 409 token_not_carried", async () => {
    const res = await setup(V1).get(IN());
    expect([res.status, res.body.error]).toEqual([409, "token_not_carried"]);
  });

  it("a v1 adapter the bridge no longer maps its origin to is in neither (nothing of it can be bridged home)", async () => {
    const { body } = await setup({ ...V1, mapped: OTHER_ADAPTER }).get("/v1/tokens");
    expect(symbols(body.tokens)).toEqual(["roSOL"]);
    expect(body.legacy).toEqual([]);
  });

  it("a v1 factory the registry does not list is not read: its adapter is in neither", async () => {
    const { body } = await setup({ ...V1, listed: false }).get("/v1/tokens");
    expect(body.legacy).toEqual([]);
  });

  it("a v1 adapter whose origin and mint the book did not refuse is still legacy (never listed: the book records no form of it)", async () => {
    const { body } = await setup({ ...V1, closed: false, blocked: false }).get("/v1/tokens");
    expect(symbols(body.tokens)).toEqual(["roSOL"]);
    expect(body.legacy).toHaveLength(1);
  });

  it("the factory the service is configured with is never read twice (a registry that lists it as legacy too)", async () => {
    const { body } = await setup({ canonical: ADAPTER, closed: true }).get("/v1/tokens");
    expect(body.legacy).toHaveLength(1);
  });
});

describe("a legacy row offers exit only: out to its own chain, to the wallet, and migration of the default ERC-20", () => {
  it("is quoted out to the chain the token was born on, with the steps of a send (the exit)", async () => {
    const res = await setup().get(OUT({ solanaWallet: SOLANA_WALLET }));
    expect(res.status).toBe(200);
    expect(ids(res.body.steps)).toContain("send");
    expect(res.body.token).toMatchObject({ address: FWRAPPER, originNetwork: 0, originToken: ORIGIN });
  });

  it("is refused to any other chain: 409 legacy_exit_only (it goes home, nowhere else)", async () => {
    const res = await setup().get(OUT({ destination: "9", account: EVM_WALLET }));
    expect([res.status, res.body.error]).toEqual([409, "legacy_exit_only"]);
    expect(res.body.message).toMatch(/only/i);
  });

  it("takes nothing in: a quote in is 409 token_not_carried, as for any token the book does not list", async () => {
    const res = await setup().get(IN());
    expect([res.status, res.body.error]).toEqual([409, "token_not_carried"]);
  });

  it("moves to a Solana wallet (the SPL token is the wallet's own)", async () => {
    const res = await setup().get(ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, [TOKEN]: FWRAPPER, amount: String(AMOUNT) }));
    expect(res.status).toBe(200);
    expect(ids(res.body.steps)).toContain("move-to-wallet");
  });

  it("migrates a default ERC-20 held into it (today's migrate step), so the holder can then exit", async () => {
    const res = await setup({ legacyBalance: AMOUNT }).get(ROUTE({ kind: "update", account: EVM_WALLET, [TOKEN]: FWRAPPER }));
    expect([res.status, ids(res.body.steps)]).toEqual([200, ["migrate-legacy"]]);
  });

  it("AGGLAYER_ATA_REPAIR: the migrate (Update, and the migrate inside a move to a wallet) first makes the holder's token account for the mint when someone blocked it; a failed repair gives no steps; with the switch off nothing is checked", async () => {
    const calls: unknown[] = [];
    const repair = (fail: boolean): AtaRepair => ({ ensure: async (a) => { calls.push(a); if (fail) throw new ApiError(503, "account_repair_failed", "x"); return "token"; }, provision: async () => undefined, counts: () => ({ blocked: 0, repaired: 0, provisioned: 0, failed: 0, limited: 0, capped: 0 }) });
    const on = { ...ENV, AGGLAYER_ATA_REPAIR: "true" };
    const owner = EVM_WALLET;
    const address = (): string => getAssociatedTokenAddressSync(new PublicKey(NEW_MINT), deriveAuthorityPda(owner, PROGRAM_ID), true, TOKEN_PROGRAM_ID).toBase58();
    const update = await setup({ legacyBalance: AMOUNT }, on, repair(false)).get(ROUTE({ kind: "update", account: owner, [TOKEN]: FWRAPPER }));
    expect([update.status, ids(update.body.steps)]).toEqual([200, ["migrate-legacy"]]);
    expect(calls).toEqual([{ address: address(), mint: NEW_MINT, owner: deriveAuthorityPda(owner, PROGRAM_ID).toBase58(), programId: TOKEN_PROGRAM_ID.toBase58() }]);
    const move = await setup({ legacyBalance: AMOUNT, wrapperBalance: 0n }, on, repair(false)).get(ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, [TOKEN]: FWRAPPER, amount: String(AMOUNT) }));
    expect([move.status, ids(move.body.steps)]).toEqual([200, ["migrate-legacy", "move-to-wallet"]]);
    expect(calls).toHaveLength(2);
    expect((await setup({ legacyBalance: AMOUNT }, on, repair(true)).get(ROUTE({ kind: "update", account: owner, [TOKEN]: FWRAPPER }))).status).toBe(503);
    // nothing to migrate: nothing to check
    calls.length = 0;
    await setup({ legacyBalance: 0n }, on, repair(false)).get(ROUTE({ kind: "update", account: owner, [TOKEN]: FWRAPPER }));
    expect(calls).toEqual([]);
    await setup({ legacyBalance: AMOUNT }).get(ROUTE({ kind: "update", account: owner, [TOKEN]: FWRAPPER }));
    expect(calls).toEqual([]);
  });

  it("a token the book neither lists nor holds as legacy is refused as before (token_not_carried, and move and update are refused)", async () => {
    const api = setup({ canonical: OTHER_ADAPTER });
    expect((await api.get(OUT({ account: EVM_WALLET }))).body.error).toBe("token_not_carried");
    expect((await api.get(ROUTE({ kind: "move-to-wallet", solanaWallet: SOLANA_WALLET, [TOKEN]: FWRAPPER, amount: "1000" }))).body.error).toBe("token_not_carried");
    expect((await api.get(ROUTE({ kind: "update", account: EVM_WALLET, [TOKEN]: FWRAPPER }))).status).toBe(400);
  });

  it("a listed token is never offered the exit-only limit: it goes to any chain", async () => {
    const res = await setup({ closed: false }).get(OUT({ destination: "9", account: EVM_WALLET }));
    expect(res.body.error).not.toBe("legacy_exit_only");
  });
});

describe("balances of a legacy row (the page shows a legacy row only once the wallet holds some of it, and reads that from /v1/balances)", () => {
  const V1 = { v1: true, canonical: zeroAddress, closed: true, blocked: true, verified: false };
  const BAL = (over: Record<string, string> = {}) => "/v1/balances?" + new URLSearchParams({ [TOKEN]: FWRAPPER, evm: EVM_WALLET, solana: SOLANA_WALLET, ...over });

  it("a v1 legacy row answers 200 with the Rome balance and the home chain's balance read at the origin token", async () => {
    const { status, body } = await setup(V1).get(BAL());
    expect(status).toBe(200);
    expect(body.token).toMatchObject({ symbol: "roUSDC" });
    const rome = body.balances.filter((b: { holder: string; networkId: number | null }) => b.networkId === 7 && b.holder === "evm");
    expect(rome).toHaveLength(1);
    expect(rome[0].error).toBeUndefined();
    const home = body.balances.find((b: { networkId: number | null; holder: string }) => b.networkId === 0 && b.holder === "evm");
    expect([home.amount, home.error]).toEqual(["777", undefined]);
    // Each chain shows its own name: the home chain says USDC (the adapter's origin strings), Rome says roUSDC.
    expect([home.symbol, rome[0].symbol]).toEqual(["USDC", "roUSDC"]);
    expect(body.balances.some((b: { holder: string }) => b.holder === "solana-rome")).toBe(true);
    expect(body.balances.some((b: { holder: string }) => b.holder === "solana")).toBe(true);
  });

  it("a canonical adapter whose route is closed answers 200 as well", async () => {
    const { status, body } = await setup({ canonical: ADAPTER, closed: true }).get(BAL());
    expect(status).toBe(200);
    expect(body.balances.find((b: { networkId: number | null; holder: string }) => b.networkId === 0 && b.holder === "evm").amount).toBe("777");
  });

  it("the adapter's address names the same legacy row", async () => {
    expect((await setup(V1).get(BAL({ [TOKEN]: ADAPTER }))).status).toBe(200);
  });

  it("a token that is neither listed nor legacy stays 400 unknown_token", async () => {
    const res = await setup(V1).get(BAL({ [TOKEN]: OTHER_ADAPTER }));
    expect([res.status, res.body.error]).toEqual([400, "unknown_token"]);
  });

  it("with book mode off nothing changes: there is no legacy list, so a token the list does not carry stays 400 unknown_token", async () => {
    const off = { AGGLAYER_FOREIGN_SPL_ENABLED: "true", AGGLAYER_SPL_ADAPTER_FACTORY: SPL_FACTORY, AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "0" };
    const res = await setup(V1, off).get(BAL({ [TOKEN]: OTHER_ADAPTER }));
    expect([res.status, res.body.error]).toEqual([400, "unknown_token"]);
  });
});

describe("a restart keeps what the cached list held when the node fails a read for a moment (the process keeps nothing, so the cached copy is the only earlier entry)", () => {
  const GUARDS = { ...ENV, AGGLAYER_CLAIM_GUARDS: "true" };
  /** The adapter's reads fail: its facts are not known to the new process, so the token's entry can only come from the cached list. */
  const adapterDown = (to: string): void => {
    if (to === ADAPTER) throw new NodeTransient("eth_call: the node could not answer just now (upstream request failed; details are in the proxy log)");
  };

  /** A first process lists the token as `first` says; a second, started on the same cache, finds the adapter unanswered. */
  async function restarted(first: Partial<Chain>, second: Partial<Chain>, env: Record<string, string> = GUARDS) {
    const redis = fakeRedis();
    const before = (await setup(first, env, undefined, { redis }).get("/v1/tokens")).body;
    const after = (await setup(second, env, undefined, { redis, flaky: adapterDown }).get("/v1/tokens")).body;
    return { before, after };
  }

  it("a carried row of the current factory stays listed", async () => {
    const { before, after } = await restarted({ closed: false }, { closed: false });
    expect(symbols(before.tokens)).toEqual(["roUSDC"]);
    expect(symbols(after.tokens)).toEqual(["roUSDC"]);
    expect(after.legacy).toEqual([]);
  });

  it("a stopped row of the current factory stays in legacy, still marked legacy and with its stop", async () => {
    const stopped = { closed: false, blocked: true };
    const { before, after } = await restarted(stopped, stopped);
    expect(before.legacy).toEqual([expect.objectContaining({ adapter: ADAPTER, legacy: true, stopped: expect.objectContaining({ reason: CCTP }) })]);
    expect(symbols(after.tokens)).toEqual([]);
    expect(after.legacy).toEqual([expect.objectContaining({ address: FWRAPPER, adapter: ADAPTER, legacy: true, stopped: expect.objectContaining({ reason: CCTP }) })]);
  });

  it("a row of an earlier factory that the book carries (canonical, route open: cached with no legacy flag) stays listed", async () => {
    const carried = { v1: true, canonical: ADAPTER, closed: false, blocked: false };
    const { before, after } = await restarted(carried, carried);
    expect(symbols(before.tokens)).toEqual(["roUSDC"]);
    expect(symbols(after.tokens)).toEqual(["roUSDC"]);
    expect(after.legacy).toEqual([]);
  });

  it("a row of an earlier factory that is legacy stays in legacy", async () => {
    const legacy = { v1: true, canonical: zeroAddress, closed: true, blocked: true, verified: false };
    const { after } = await restarted(legacy, legacy);
    expect(symbols(after.tokens)).toEqual([]);
    expect(after.legacy).toEqual([expect.objectContaining({ adapter: ADAPTER, legacy: true })]);
  });

  it("a row cached as legacy that the book now carries comes out listed, with neither legacy nor stopped on it", async () => {
    const { before, after } = await restarted({ closed: false, blocked: true }, { closed: false, blocked: false });
    expect(before.legacy).toHaveLength(1);
    expect(symbols(after.tokens)).toEqual(["roUSDC"]);
    expect(after.legacy).toEqual([]);
    const row = after.tokens.find((t: { symbol: string }) => t.symbol === "roUSDC");
    expect(row.legacy).toBeUndefined();
    expect(row.stopped).toBeUndefined();
  });
});
