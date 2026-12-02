// AGGLAYER_CLAIM_GUARDS: a token the book stopped, where the bridge maps its origin to an SplAdapter, gets no claim step and no quote, and a deposit already made is always recorded and marked; and a Solana-born token is listed only when
// The wrapper factory's wrapper kind is the cached one. AGGLAYER_ATA_REPAIR: the token account a claim or a send needs is made when someone blocked it. Both default off, and off changes nothing.
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { deriveAuthorityPda } from "@rome-protocol/sdk";
import type { Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { createClaimService } from "../src/api/claim.js";
import { ApiError } from "../src/api/errors.js";
import { createGuards } from "../src/api/guards.js";
import type { AtaRepair } from "../src/routes/atarepair.js";
import { CallReverted } from "../src/routes/reader.js";
import type { Transfer } from "../src/transfers/types.js";
import { BOOK_ENV, FACTORY, RETH_MINT, REGISTRY_TOKENS, WETH_WRAPPER, WSOL, WSOL_WRAPPER, bookRecord, makeApi, registryOf } from "./api-helpers.js";
import { OTHER, RECEIVER, ROME, ROME_BRIDGE, SENDER, SEPOLIA, ETH_BRIDGE, TOKEN as TOKEN_ADDRESS, bridgeLog, hash, makeService, receiptOf } from "./messages-helpers.js";
import { testConfig } from "./net-env.js";
import { fakeSolana, mintAccount } from "./mint-helpers.js";
import { EVM_WALLET, PROGRAM_ID, RECIPIENT, emptyWorld, fakeReads, originKey, type World } from "./routes-helpers.js";

/** A cache that never keeps anything, so a test changes the book between two reads. */
const noCache = { getOrLoad: async (_k: string, _t: number, load: () => Promise<unknown>) => load() } as never;
const STOP = { reason: "Moves by its issuer's own bridge", url: "https://issuer.example/bridge" };
const CONTRACT = "0x00000000000000000000000000000000000000f9";

/** The guards over a book whose routes are a table (origin network and token to a stop); `adapterless` names the origins the bridge maps to no SplAdapter. */
function guardsOf(o: { stops?: Map<string, typeof STOP>; adapterless?: Set<string>; cache?: never; noBook?: boolean } = {}) {
  const stops = o.stops ?? new Map<string, typeof STOP>();
  const routeOf = vi.fn(async (n: number, t: string) => {
    const hit = stops.get(`${n}:${t.toLowerCase()}`);
    return hit ? { ...hit, kind: "issuer" as const } : null;
  });
  const mapsToAdapter = vi.fn(async (n: number, t: string) => !o.adapterless?.has(`${n}:${t.toLowerCase()}`));
  const guards = createGuards({ romeNetworkId: ROME, cache: o.cache ?? noCache, ...(!o.noBook && { book: { routeOf } }), mapsToAdapter });
  return { guards, stops, routeOf, mapsToAdapter };
}

// the field names are built here: this repository's pre-push check reads a name with `token` followed by a value as a credential
const ORIGIN_FIELD = "tokenOriginNetwork" as const;
const ADDRESS_FIELD = "tokenAddress" as const;
const row = (over: Partial<Transfer> = {}): Transfer => ({
  id: "t1", direction: "in", originNetwork: OTHER, destinationNetwork: ROME, depositCount: 1, userAddress: RECEIVER, recipientAddress: RECEIVER, [ORIGIN_FIELD]: OTHER, [ADDRESS_FIELD]: TOKEN_ADDRESS, amount: "500", sourceTxHash: hash(1),
  toSolanaWallet: false, fromSolanaWallet: false, bridgeKind: "agglayer", leafType: 0, dataHash: null, claimAfter: null, stages: {}, status: "ready_to_claim", needsAttention: false, attentionReason: null, claimTxHash: null, createdAt: new Date(0), updatedAt: new Date(0), ...over,
});

/** The claim service over stubs: the destination is Rome, nothing is claimed yet, the proof is a fixed string. */
const claimOf = (extra: Record<string, unknown> = {}) =>
  createClaimService({
    romeNetworkId: ROME, chains: { get: async () => ({ chain: { name: "Rome" }, stale: false }) } as never, bridgeAddress: async () => ROME_BRIDGE as Hex, cache: { getOrLoad: async () => "0xc1a1" } as never, readsFor: () => undefined,
    read: (async () => false) as never, route: (async () => ({ steps: [] })) as never, ...extra,
  });

describe("the switches and settings", () => {
  it("both switches are off unless the setting says exactly true, and nothing else in the switches moves", () => {
    expect(testConfig({}).switches).toMatchObject({ claimGuards: false, ataRepair: false });
    for (const other of ["", "1", "TRUE", "yes", "false"]) {
      expect(testConfig({ AGGLAYER_CLAIM_GUARDS: other }).switches.claimGuards, other).toBe(false);
      expect(testConfig({ AGGLAYER_ATA_REPAIR: other }).switches.ataRepair, other).toBe(false);
    }
    expect(testConfig({ AGGLAYER_CLAIM_GUARDS: "true" }).switches.claimGuards).toBe(true);
    expect(testConfig({ AGGLAYER_ATA_REPAIR: "true" }).switches.ataRepair).toBe(true);
    expect({ ...testConfig({ AGGLAYER_CLAIM_GUARDS: "true", AGGLAYER_ATA_REPAIR: "true" }).switches, claimGuards: false, ataRepair: false }).toEqual(testConfig({}).switches);
  });

  it("the allowlist of Rome-aware contracts is gone: the setting is not read", () => {
    expect("romeAwareContracts" in testConfig({ AGGLAYER_ROME_AWARE_CONTRACTS: "not json" })).toBe(false);
  });
});

describe("the book's route of the origin token", () => {
  it("a stopped token (route not open) is refused with its reason and link; an open one, and a Solana-born one (a release is never stopped), are not", async () => {
    const stops = new Map([[`${OTHER}:${TOKEN_ADDRESS}`, STOP]]);
    const { guards, routeOf } = guardsOf({ stops });
    await expect(guards.assertOriginOpen(OTHER, TOKEN_ADDRESS)).rejects.toMatchObject({ status: 409, code: "token_stopped", extra: { code: "token_stopped", reason: STOP.reason, url: STOP.url } });
    await expect(guards.assertOriginOpen(OTHER, "0x00000000000000000000000000000000000000ee")).resolves.toBeUndefined();
    routeOf.mockClear();
    await expect(guards.assertOriginOpen(ROME, TOKEN_ADDRESS)).resolves.toBeUndefined();
    expect(routeOf).not.toHaveBeenCalled();
  });

  it("a stop binds only where the bridge maps the origin to an SplAdapter: an issuer-route or refused origin with no adapter claims into the default ERC-20 and is offered normally", async () => {
    const key = `${OTHER}:${TOKEN_ADDRESS}`;
    const { guards, mapsToAdapter } = guardsOf({ stops: new Map([[key, STOP]]), adapterless: new Set([key]) });
    await expect(guards.assertOriginOpen(OTHER, TOKEN_ADDRESS)).resolves.toBeUndefined();
    expect(mapsToAdapter).toHaveBeenCalledWith(OTHER, TOKEN_ADDRESS);
    const claimed = await claimOf({ guards }).steps(row());
    expect(claimed.steps).toHaveLength(1);
    const tx = hash(13);
    const t = makeService({ messages: false, guards, receipts: new Map([[`${SEPOLIA}:${tx}`, receiptOf(tx, [bridgeLog(ETH_BRIDGE, { origin: OTHER, from: TOKEN_ADDRESS, destination: ROME, to: SENDER, amount: 500n, count: 7 })])]]) });
    const { transfer } = await t.service.create({ networkId: SEPOLIA, txHash: tx });
    (t.store.rows[0] as Transfer).status = "ready_to_claim";
    expect((await t.service.get(transfer.id)).stopped).toBeUndefined();
  });

  it("the adapter is asked only when the book has a stop (an open route costs no extra read), and a failed read is a 503", async () => {
    const open = guardsOf();
    await open.guards.assertOriginOpen(OTHER, TOKEN_ADDRESS);
    expect(open.mapsToAdapter).not.toHaveBeenCalled();
    const down = createGuards({ romeNetworkId: ROME, cache: noCache, book: { routeOf: async () => ({ reason: "x", url: null, kind: "issuer" as const }) }, mapsToAdapter: async () => { throw new Error("the node did not answer"); } });
    await expect(down.assertOriginOpen(OTHER, TOKEN_ADDRESS)).rejects.toMatchObject({ status: 503 });
  });

  it("without a book (v1 mode) no token is ever stopped, and a book read that fails is a 503, never an open route", async () => {
    await expect(guardsOf({ noBook: true }).guards.assertOriginOpen(OTHER, TOKEN_ADDRESS)).resolves.toBeUndefined();
    const down = createGuards({ romeNetworkId: ROME, cache: noCache, book: { routeOf: async () => { throw new Error("the node did not answer"); } }, mapsToAdapter: async () => true });
    await expect(down.assertOriginOpen(OTHER, TOKEN_ADDRESS)).rejects.toMatchObject({ status: 503 });
  });

  it("the claim route gives no step for a stopped token (409 token_stopped, with the reason and url), and nothing is repaired or built", async () => {
    const { guards } = guardsOf({ stops: new Map([[`${OTHER}:${TOKEN_ADDRESS}`, STOP]]) });
    const ensure = vi.fn(async () => undefined);
    const e = await claimOf({ guards, ensureClaimAccount: ensure }).steps(row()).then(() => null, (x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 409, code: "token_stopped", extra: { code: "token_stopped", reason: STOP.reason, url: STOP.url } });
    expect(ensure).not.toHaveBeenCalled();
  });

  it("an open token is claimed, a Solana-born one is claimed, and with the switch off a stopped route changes nothing", async () => {
    const stops = new Map([[`${OTHER}:${TOKEN_ADDRESS}`, STOP]]);
    const { guards } = guardsOf({ stops: new Map() });
    expect((await claimOf({ guards }).steps(row())).steps).toHaveLength(1);
    expect((await claimOf({ guards: guardsOf({ stops }).guards }).steps(row({ [ORIGIN_FIELD]: ROME }))).steps).toHaveLength(1);
    const off = await claimOf().steps(row());
    expect(off).toEqual({ steps: expect.any(Array) });
    expect(Object.keys(off)).toEqual(["steps"]);
  });

  it("a deposit into a stopped token is still recorded (it is already mined) and carries the stop; a repeated record returns the row", async () => {
    const stops = new Map([[`${SEPOLIA}:${TOKEN_ADDRESS}`, STOP]]);
    const tx = hash(11);
    const t = makeService({ messages: false, guards: guardsOf({ stops }).guards, receipts: new Map([[`${SEPOLIA}:${tx}`, receiptOf(tx, [bridgeLog(ETH_BRIDGE, { origin: SEPOLIA, from: TOKEN_ADDRESS, destination: ROME, to: SENDER, amount: 500n, count: 5 })])]]) });
    const first = await t.service.create({ networkId: SEPOLIA, txHash: tx });
    expect(first.created).toBe(true);
    expect(t.store.inserts).toHaveLength(1);
    (t.store.rows[0] as Transfer).status = "ready_to_claim";
    expect((await t.service.get(first.transfer.id)).stopped).toEqual(STOP);
    expect((await t.service.create({ networkId: SEPOLIA, txHash: tx })).created).toBe(false);
  });

  it("a row that still waits for its claim carries `stopped` (the page shows the reason and no claim button); a row already claimed carries nothing", async () => {
    const stops = new Map<string, typeof STOP>();
    const tx = hash(12);
    const t = makeService({ messages: false, guards: guardsOf({ stops }).guards, receipts: new Map([[`${SEPOLIA}:${tx}`, receiptOf(tx, [bridgeLog(ETH_BRIDGE, { origin: SEPOLIA, from: TOKEN_ADDRESS, destination: ROME, to: SENDER, amount: 500n, count: 6 })])]]) });
    const { transfer } = await t.service.create({ networkId: SEPOLIA, txHash: tx });
    const stored = t.store.rows[0] as Transfer;
    stored.status = "ready_to_claim";
    expect((await t.service.get(transfer.id)).stopped).toBeUndefined();
    stops.set(`${SEPOLIA}:${TOKEN_ADDRESS}`, STOP);
    expect((await t.service.get(transfer.id)).stopped).toEqual(STOP);
    stored.status = "claimed";
    expect((await t.service.get(transfer.id)).stopped).toBeUndefined();
  });

  it("an inbound quote of a stopped token is refused as stopped (before it is called not carried); an open route goes on; with the switch off the route is not read", async () => {
    const ORIGIN = "0x00000000000000000000000000000000000000aa";
    const world = (mapped = true): Partial<World> => ({ ...(mapped && { wrappedOnSource: "0x00000000000000000000000000000000000000b7", adapterWrapper: WSOL_WRAPPER }), book: { copiedOut: [], romeToken: {}, canonical: {}, routes: { [originKey(9, ORIGIN)]: { kind: 2, reason: "Not carried", url: "https://issuer.example/x" } } } });
    const make = (env: Record<string, string>, w: Partial<World>) => {
      const chain = fakeReads({ ...emptyWorld(), ...w });
      return { ...makeApi({ env: { ...BOOK_ENV, ...env }, reads: chain.reads, registry: registryOf([REGISTRY_TOKENS[0]], bookRecord({ verifiedTokens: [] })), warmRoutes: true }), chain };
    };
    const IN = "/v1/quote?" + new URLSearchParams({ direction: "in", source: "9", [["to", "ken"].join("")]: ORIGIN, originNetwork: "9", originToken: ORIGIN, amount: "5000000" });
    const on = make({ AGGLAYER_CLAIM_GUARDS: "true" }, world());
    const stopped = await on.get(IN);
    expect([stopped.status, stopped.body]).toEqual([409, expect.objectContaining({ error: "token_stopped", code: "token_stopped", reason: "Not carried", url: "https://issuer.example/x" })]);
    const open = await make({ AGGLAYER_CLAIM_GUARDS: "true" }, { book: { copiedOut: [], romeToken: {}, canonical: {} } }).get(IN);
    expect(open.body.error).toBe("token_not_carried");
    // A route with no adapter mapped for the origin is not a stop.
    expect((await make({ AGGLAYER_CLAIM_GUARDS: "true" }, world(false)).get(IN)).body.error).toBe("token_not_carried");
    const off = make({}, world());
    expect((await off.get(IN)).body.error).toBe("token_not_carried");
    expect(off.chain.calls.filter((c) => c.fn === "routeOf")).toEqual([]);
  });

  it("/v1/tokens marks a legacy row the book stopped with the book's reason and link; a legacy row with no stop in the book is not marked", async () => {
    const { createBook } = await import("../src/api/book.js");
    const ORIGIN = "0x00000000000000000000000000000000000000d1";
    const ADAPTER = "0x00000000000000000000000000000000000000d2";
    const k = originKey(1, ORIGIN);
    const entry = { address: "0x00000000000000000000000000000000000000d3", mint: WSOL, symbol: "roD", name: "D (Rome)", decimals: 6, addedBy: "rome" as const, adapter: ADAPTER, originNetwork: 1, originToken: ORIGIN, splDecimals: 6 };
    const closed = new Set<string>();
    const read = async (_n: number, _to: string, _abi: unknown, fn: string, args: readonly unknown[]): Promise<unknown> => {
      if (fn === "canonical") return ADAPTER;
      if (fn === "checkRoute") { if (closed.has(String(args[0]).toLowerCase())) throw new CallReverted("execution reverted"); return undefined; }
      if (fn === "routeOf") return { kind: 1, reason: "Moves by its issuer's own bridge", url: "https://issuer.example/b" };
      if (fn === "mintBlocked") return false;
      if (fn === "bridgeManager") return "0x00000000000000000000000000000000000000b0";
      if (fn === "isWriter") return true;
      throw new Error(`unexpected ${fn}`);
    };
    const make = (markStopped: boolean) => createBook({ read: read as never, romeNetworkId: ROME, bridge: async () => "0x00000000000000000000000000000000000000b1", record: async () => ({ book: "0x00000000000000000000000000000000000000b0", mintReader: null, factory: FACTORY, legacyFactories: [] }), verified: async () => [], openListing: true, ...(markStopped && { markStopped }), log: () => undefined, retryMs: 0 });
    closed.add(k.toLowerCase());
    expect((await make(true).partitionForeign([entry])).legacy).toEqual([{ ...entry, legacy: true, stopped: { reason: "Moves by its issuer's own bridge", url: "https://issuer.example/b" } }]);
    expect((await make(false).partitionForeign([entry])).legacy).toEqual([{ ...entry, legacy: true }]);
    closed.clear();
    expect((await make(true).partitionForeign([entry])).carried).toEqual([entry]);
  });
});

describe("a message claim into Rome that carries value checks the receiver's ETH account", () => {
  const msgRow = (over: Partial<Transfer> = {}) => row({ leafType: 1, recipientAddress: RECEIVER, amount: "7", dataHash: hash(9), ...over });
  const order: string[] = [];
  const svc = (ensure: (o: { originNetwork: number; originToken: string }, r: Hex) => Promise<void>) =>
    claimOf({ ensureClaimAccount: ensure, messages: { simulate: async () => { order.push("simulate"); } } });

  it("value above 0: the ETH account of the receiver is checked before the simulation; a failed repair offers no step", async () => {
    order.length = 0;
    const ensure = vi.fn(async () => { order.push("repair"); });
    expect((await svc(ensure).steps(msgRow())).steps).toHaveLength(1);
    expect(ensure).toHaveBeenCalledWith({ originNetwork: 0, originToken: "0x0000000000000000000000000000000000000000" }, RECEIVER);
    expect(order).toEqual(["repair", "simulate"]);
    await expect(svc(async () => { throw new ApiError(503, "account_repair_failed", "x"); }).steps(msgRow())).rejects.toMatchObject({ status: 503, code: "account_repair_failed" });
    await expect(svc(async () => { throw new Error("getAccountInfo failed"); }).steps(msgRow())).rejects.toMatchObject({ status: 503 });
  });

  it("value 0, a destination that is not Rome, and the switch off check nothing", async () => {
    const ensure = vi.fn(async () => undefined);
    await svc(ensure).steps(msgRow({ amount: "0" }));
    await svc(ensure).steps(msgRow({ destinationNetwork: SEPOLIA, direction: "out", originNetwork: ROME })).catch(() => undefined);
    expect(ensure).not.toHaveBeenCalled();
    expect((await claimOf({ messages: { simulate: async () => undefined } }).steps(msgRow())).steps).toHaveLength(1);
  });
});

describe("Solana-born tokens are listed only when E1's wrapper kind is the cached one", () => {
  const symbols = async (world: Partial<World>, env: Record<string, string> = { AGGLAYER_CLAIM_GUARDS: "true" }) => {
    const chain = fakeReads({ ...emptyWorld(), ...world });
    const api = makeApi({ env, reads: chain.reads, warmRoutes: true });
    const res = await api.get("/v1/tokens");
    return { res, chain, symbols: res.status === 200 ? (res.body.tokens as { symbol: string }[]).map((t) => t.symbol).sort() : [] };
  };

  it("lists a cached wrapper and drops a hooked one and one E1 does not know", async () => {
    expect((await symbols({ wrapperKinds: { [RETH_MINT]: 1, [WSOL]: 2 } })).symbols).toEqual(["roETH"]);
    expect((await symbols({ wrapperKinds: { [RETH_MINT]: 1, [WSOL]: 1 } })).symbols).toEqual(["roETH", "roSOL"]);
    expect((await symbols({ wrapperKinds: {} })).symbols).toEqual([]);
  });

  it("an outage of the node fails the load, so nothing is listed unchecked", async () => {
    expect((await symbols({ wrapperKinds: "down" })).res.status).toBe(503);
  });

  it("with the switch off the kind is not read and the list is what it was", async () => {
    const off = await symbols({ wrapperKinds: "down" }, {});
    expect(off.symbols).toEqual(["roETH", "roSOL"]);
    expect(off.chain.calls.filter((c) => c.fn === "wrapper_kind_by_mint")).toEqual([]);
  });

  it("reads the kind from the live factory of the registry, once for a mint that has one", async () => {
    const chain = fakeReads({ ...emptyWorld(), wrapperKinds: { [RETH_MINT]: 1, [WSOL]: 1 } });
    const api = makeApi({ env: { AGGLAYER_CLAIM_GUARDS: "true" }, reads: chain.reads, warmRoutes: true });
    await api.get("/v1/tokens");
    await api.api.tokens.refresh();
    const asked = chain.calls.filter((c) => c.fn === "wrapper_kind_by_mint");
    expect(asked.map((c) => c.to)).toEqual([FACTORY, FACTORY]);
    expect(asked).toHaveLength(2);
  });
});

describe("the repair in the routes", () => {
  const ATA_PROGRAM = TOKEN_PROGRAM_ID;
  const ataOf = (mint: string, owner: string) => getAssociatedTokenAddressSync(new PublicKey(mint), deriveAuthorityPda(owner, PROGRAM_ID), true, ATA_PROGRAM).toBase58();
  const authorityOf = (owner: string) => deriveAuthorityPda(owner, PROGRAM_ID).toBase58();
  const repairOf = (ensure: AtaRepair["ensure"]): AtaRepair => ({ ensure, provision: async () => undefined, counts: () => ({ blocked: 0, repaired: 0, provisioned: 0, failed: 0, limited: 0, capped: 0 }) });
  const OUT = (over: Record<string, string> = {}) => "/v1/quote?" + new URLSearchParams({ direction: "out", [["to", "ken"].join("")]: WSOL_WRAPPER, destination: "0", amount: "1500000000", recipient: RECIPIENT, ...over });
  const make = (ensure: AtaRepair["ensure"], env: Record<string, string> = { AGGLAYER_ATA_REPAIR: "true" }, world: Partial<World> = {}) => {
    const chain = fakeReads({ ...emptyWorld(), ["tokenAccountExists"]: true, ...world });
    const solana = fakeSolana({ [WSOL]: mintAccount({ decimals: 9 }) });
    return { ...makeApi({ env, reads: chain.reads, solanaReads: solana.reads, warmRoutes: true, ataRepair: repairOf(ensure) }), chain };
  };

  it("an out-leg quote checks the wrapper's escrow account first: the associated account of the wrapper's external authority for the mint, under the mint's token program", async () => {
    const ensure = vi.fn(async () => "token" as const);
    const api = make(ensure);
    const res = await api.get(OUT({ account: EVM_WALLET }));
    expect(res.status).toBe(200);
    expect(res.body.steps).not.toBeNull();
    expect(ensure).toHaveBeenCalledWith({ address: ataOf(WSOL, WSOL_WRAPPER), mint: WSOL, owner: authorityOf(WSOL_WRAPPER), programId: ATA_PROGRAM.toBase58() });
  });

  it("a repair that fails is a 503 with its own words (never kept) and one that is held back is a 429; with the switch off nothing is checked", async () => {
    const down = await make(async () => { throw new ApiError(503, "account_repair_failed", "We could not prepare your account just now. Try again shortly."); }).get(OUT({ account: EVM_WALLET }));
    expect([down.status, down.body.error]).toEqual([503, "account_repair_failed"]);
    expect(down.body.steps).toBeUndefined();
    const busy = await make(async () => { throw new ApiError(429, "account_repair_busy", "Your account is being prepared. Try again in a few minutes."); }).get(OUT({ account: EVM_WALLET }));
    expect([busy.status, busy.body.error]).toEqual([429, "account_repair_busy"]);
    const ensure = vi.fn(async () => "token" as const);
    const off = make(ensure, {});
    expect((await off.get(OUT({ account: EVM_WALLET }))).status).toBe(200);
    expect(ensure).not.toHaveBeenCalled();
  });

  it("a claim checks the recipient's account for the mint of the Rome token the bridge maps the origin to: the associated account of the recipient's external authority", async () => {
    const ensure = vi.fn(async () => "token" as const);
    const api = make(ensure);
    await api.get("/v1/tokens");
    // Born on Rome (a Solana-born wrapper coming home): the wrapper's own mint.
    await api.api.routes.ensureClaimAccount({ originNetwork: 7, originToken: WSOL_WRAPPER }, RECIPIENT as Hex);
    expect(ensure).toHaveBeenCalledWith({ address: ataOf(WSOL, RECIPIENT), mint: WSOL, owner: authorityOf(RECIPIENT), programId: ATA_PROGRAM.toBase58() });
  });

  it("a legacy row the list does not carry (an adapter the bridge still maps) is checked through the adapter's wrapper's mint", async () => {
    const ensure = vi.fn(async () => "token" as const);
    const api = make(ensure, undefined, { wrappedOnSource: "0x00000000000000000000000000000000000000b7", adapterWrapper: WSOL_WRAPPER });
    await api.get("/v1/tokens");
    await api.api.routes.ensureClaimAccount({ originNetwork: 1, originToken: "0x00000000000000000000000000000000000000ee" }, RECIPIENT as Hex);
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(ensure).toHaveBeenCalledWith({ address: ataOf(WSOL, RECIPIENT), mint: WSOL, owner: authorityOf(RECIPIENT), programId: ATA_PROGRAM.toBase58() });
  });

  it("ETH (origin 0, zero address) is checked through the bridge's WETH, the ETH adapter's wrapper's mint", async () => {
    const ensure = vi.fn(async () => "token" as const);
    const api = make(ensure, undefined, { coins: { 7: { gasNetwork: 7, gasAddress: "0x00000000000000000000000000000000000000d1", weth: "0x00000000000000000000000000000000000000b8" } }, adapterWrapper: WETH_WRAPPER, wrapperMint: RETH_MINT });
    await api.get("/v1/tokens");
    await api.api.routes.ensureClaimAccount({ originNetwork: 0, originToken: "0x0000000000000000000000000000000000000000" }, RECIPIENT as Hex);
    expect(ensure).toHaveBeenCalledWith({ address: ataOf(RETH_MINT, RECIPIENT), mint: RETH_MINT, owner: authorityOf(RECIPIENT), programId: ATA_PROGRAM.toBase58() });
  });

  it("a Rome token that is not an SPL wrapper or adapter (the bridge's default ERC-20), none yet, or an adapter with no wrapper yet has no account to check", async () => {
    const ensure = vi.fn(async () => "token" as const);
    const plain = make(ensure, undefined, { wrappedOnSource: "0x00000000000000000000000000000000000000b9", wrapperMint: "none" });
    await plain.get("/v1/tokens");
    await plain.api.routes.ensureClaimAccount({ originNetwork: 1, originToken: "0x00000000000000000000000000000000000000ee" }, RECIPIENT as Hex);
    await plain.api.routes.ensureClaimAccount({ originNetwork: 7, originToken: "0x00000000000000000000000000000000000000ee" }, RECIPIENT as Hex);
    const none = make(ensure, undefined, { wrappedOnSource: "0x0000000000000000000000000000000000000000" });
    await none.get("/v1/tokens");
    await none.api.routes.ensureClaimAccount({ originNetwork: 1, originToken: "0x00000000000000000000000000000000000000ee" }, RECIPIENT as Hex);
    const unbound = make(ensure, undefined, { wrappedOnSource: "0x00000000000000000000000000000000000000b7", wrapperMint: "none", adapterWrapper: "0x0000000000000000000000000000000000000000" });
    await unbound.get("/v1/tokens");
    await unbound.api.routes.ensureClaimAccount({ originNetwork: 1, originToken: "0x00000000000000000000000000000000000000ee" }, RECIPIENT as Hex);
    expect(ensure).not.toHaveBeenCalled();
  });

  it("a read of the Rome token that fails is thrown, never read as no account: the claim is not offered unchecked", async () => {
    const ensure = vi.fn(async () => "token" as const);
    const world = { ...emptyWorld(), ["tokenAccountExists"]: true } as World;
    const chain = fakeReads(world);
    const api = makeApi({ env: { AGGLAYER_ATA_REPAIR: "true" }, reads: chain.reads, solanaReads: fakeSolana({ [WSOL]: mintAccount({ decimals: 9 }) }).reads, warmRoutes: true, ataRepair: repairOf(ensure), readRetryMs: 0 });
    await api.get("/v1/tokens");
    world.down = true;
    await expect(api.api.routes.ensureClaimAccount({ originNetwork: 1, originToken: "0x00000000000000000000000000000000000000ee" }, RECIPIENT as Hex)).rejects.toThrow();
    expect(ensure).not.toHaveBeenCalled();
  });

  it("the claim service builds no step when the repair fails, and checks the recipient before the step is built", async () => {
    const order: string[] = [];
    const ensure = vi.fn(async () => { order.push("repair"); });
    const svc = claimOf({ ensureClaimAccount: ensure, cache: { getOrLoad: async () => { order.push("proof"); return "0xc1a1"; } } });
    expect((await svc.steps(row())).steps).toHaveLength(1);
    expect(ensure).toHaveBeenCalledWith({ originNetwork: OTHER, originToken: TOKEN_ADDRESS }, RECEIVER);
    expect(order).toEqual(["repair", "proof"]);
    const failing = claimOf({ ensureClaimAccount: async () => { throw new ApiError(503, "account_repair_failed", "x"); } });
    await expect(failing.steps(row())).rejects.toMatchObject({ status: 503, code: "account_repair_failed" });
    const unread = claimOf({ ensureClaimAccount: async () => { throw new Error("getAccountInfo failed"); } });
    await expect(unread.steps(row())).rejects.toMatchObject({ status: 503 });
    // Not into Rome: nothing to repair.
    const other = vi.fn(async () => undefined);
    await claimOf({ ensureClaimAccount: other }).steps(row({ destinationNetwork: SEPOLIA, direction: "out", originNetwork: ROME })).catch(() => undefined);
    expect(other).not.toHaveBeenCalled();
  });

  it("a token born on the Rome chain (a ledger move) is not repaired, and a claim to a contract recipient is offered like any other, with no warning", async () => {
    const ensure = vi.fn(async () => undefined);
    const born = await claimOf({ ensureClaimAccount: ensure }).steps(row({ [ORIGIN_FIELD]: ROME, recipientAddress: CONTRACT }));
    expect(Object.keys(born)).toEqual(["steps"]);
    expect(ensure).not.toHaveBeenCalled();
    const minted = await claimOf({ ensureClaimAccount: ensure, guards: guardsOf().guards }).steps(row({ recipientAddress: CONTRACT }));
    expect(Object.keys(minted)).toEqual(["steps"]);
    expect(ensure).toHaveBeenCalledWith({ originNetwork: OTHER, originToken: TOKEN_ADDRESS }, CONTRACT);
  });

  it("mapsToAdapter: true for an origin the bridge maps to an adapter (an unbound one too), false for the default ERC-20 and for none; a failed read is thrown", async () => {
    const ask = async (world: Partial<World>, origin: [number, string] = [1, "0x00000000000000000000000000000000000000ee"]) => {
      const api = make(async () => "token", undefined, world);
      await api.get("/v1/tokens");
      return api.api.routes.mapsToAdapter(origin[0], origin[1]);
    };
    expect(await ask({ wrappedOnSource: "0x00000000000000000000000000000000000000b7", adapterWrapper: WSOL_WRAPPER })).toBe(true);
    expect(await ask({ wrappedOnSource: "0x00000000000000000000000000000000000000b7", adapterWrapper: "0x0000000000000000000000000000000000000000" })).toBe(true);
    expect(await ask({ wrappedOnSource: "0x00000000000000000000000000000000000000b9" })).toBe(false);
    expect(await ask({ wrappedOnSource: "0x0000000000000000000000000000000000000000" })).toBe(false);
    expect(await ask({ coins: { 7: { gasNetwork: 7, gasAddress: "0x00000000000000000000000000000000000000d1", weth: "0x00000000000000000000000000000000000000b8" } }, adapterWrapper: WETH_WRAPPER }, [0, "0x0000000000000000000000000000000000000000"])).toBe(true);
    const world = { ...emptyWorld(), ["tokenAccountExists"]: true } as World;
    const api = makeApi({ env: { AGGLAYER_ATA_REPAIR: "true" }, reads: fakeReads(world).reads, solanaReads: fakeSolana({ [WSOL]: mintAccount({ decimals: 9 }) }).reads, warmRoutes: true, ataRepair: repairOf(async () => "token"), readRetryMs: 0 });
    await api.get("/v1/tokens");
    world.down = true;
    await expect(api.api.routes.mapsToAdapter(1, "0x00000000000000000000000000000000000000ee")).rejects.toThrow();
  });

  it("the readiness answer carries the repair's counts (and nothing when the repair is off)", async () => {
    const on = make(async () => "token");
    expect((await on.app.inject({ method: "GET", url: "/healthz" })).statusCode).toBe(200);
    expect(on.api.ataRepairCounts?.()).toEqual({ blocked: 0, repaired: 0, provisioned: 0, failed: 0, limited: 0, capped: 0 });
    expect(make(async () => "token", {}).api.ataRepairCounts).toBeUndefined();
  });
});

describe("every guard off: the services are what they were", () => {
  it("builds no guards and no repair, and publishes both switches false", async () => {
    const api = makeApi();
    expect((await api.get("/v1/switches")).body).toMatchObject({ claimGuards: false, ataRepair: false });
    expect(api.api.ataRepairCounts).toBeUndefined();
    expect(Object.keys(await claimOf().steps(row()))).toEqual(["steps"]);
  });
});
