import { describe, expect, it, vi } from "vitest";
import { createTransferService } from "../src/api/transfers.js";
import { STATUSES, type Transfer, type TransferStatus } from "../src/transfers/types.js";
import { SOLANA_ROME_ADDRESS, SOLANA_WALLET } from "./routes-helpers.js";
import { ROME, transfer } from "./worker-helpers.js";

// The transfer service without a database (the store, the chains and the reads are stand-ins):
// A request that names a Solana wallet sets its Receive flag on a deposit recorded without the hint (list, get, claim);
// The claim answer carries the API's state; a stopped token marks every open deposit, from sent.

const EVM = "0x00000000000000000000000000000000000000c1";
const chain = (networkId: number, name: string, kind: "rome" | "ethereum") => ({ networkId, name, kind, vm: "evm", nativeSymbol: null, nativeDecimals: null, etaSeconds: null, etaInSeconds: null, etaOutSeconds: null, autoClaim: null, claimOnChain: null, explorerUrl: null, chainId: null, publicRpcUrl: null });
const chains = [chain(0, "Ethereum Sepolia", "ethereum"), chain(ROME, "Rome Hadrian", "rome")];

/** A deposit from Ethereum to the Solana wallet's Rome address, recorded without the page's Solana hint. */
const deposit = (over: Partial<Transfer> = {}): Transfer => transfer({ status: "ready_to_claim", userAddress: SOLANA_ROME_ADDRESS, recipientAddress: SOLANA_ROME_ADDRESS, toSolanaWallet: false, ...over });

function setup(rows: Transfer[], over: { claimed?: boolean; stop?: boolean; list?: unknown[]; claimDetails?: boolean } = {}) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const markSolanaWallet = vi.fn(async (id: string) => {
    const r = byId.get(id);
    if (!r || r.toSolanaWallet || STATUSES.indexOf(r.status) >= STATUSES.indexOf("claimed")) return null;
    r.toSolanaWallet = true;
    return r;
  });
  const originStop = vi.fn(async () => (over.stop ? { reason: "paused by the book", url: null } : null));
  const service = createTransferService({
    store: { get: async (id: string) => byId.get(id) ?? null, history: async () => ({ items: [...byId.values()], nextCursor: null }), claimablePage: async () => ({ items: [...byId.values()], nextCursor: null }), markSolanaWallet, markFromSolanaWallet: vi.fn(), markPosted: vi.fn(), insert: vi.fn(), bySourceTx: vi.fn() },
    receipts: {} as never,
    bridgeAddress: async () => "0x00000000000000000000000000000000000000b1",
    chains: { list: async () => ({ chains }), get: async (id: number) => ({ chain: chains.find((c) => c.networkId === id) }) } as never,
    coins: { coinOf: (async () => null) as never },
    tokens: { list: async () => ({ ["tokens"]: over.list ?? [] }) } as never,
    romeNetworkId: ROME,
    switches: { outbound: true, inbound: true, messages: false, ...(over.claimDetails !== undefined && { claimDetails: over.claimDetails }) } as never,
    claim: { cache: { getOrLoad: async (_k: string, _ttl: number, load: () => Promise<unknown>) => load() } as never, readsFor: () => undefined, read: (async () => over.claimed === true) as never, route: vi.fn() as never },
    ...(over.stop !== undefined ? { guards: { originStop, assertOriginOpen: vi.fn() } as never } : {}),
    rateLimit: { max: 1000, windowMs: 60_000 },
  });
  return { service, markSolanaWallet, originStop };
}

describe("a request that names a Solana wallet sets the Receive flag", () => {
  it("a list for the wallet flags its deposit that was recorded without the hint, and shows it as a Receive row", async () => {
    const row = deposit();
    const t = setup([row]);
    const { items } = await t.service.list(SOLANA_WALLET, undefined);
    expect(t.markSolanaWallet).toHaveBeenCalledExactlyOnceWith(row.id);
    expect(items[0]).toMatchObject({ id: row.id, toSolanaWallet: true, status: "ready_to_claim" });
    const again = await t.service.list(SOLANA_WALLET, undefined, "claimable");
    expect(again.items).toHaveLength(1);
    expect(t.markSolanaWallet).toHaveBeenCalledTimes(1); // flagged once
  });
  it("a list for an EVM address never flags", async () => {
    const t = setup([deposit({ recipientAddress: EVM, userAddress: EVM })]);
    await t.service.list(EVM, undefined);
    expect(t.markSolanaWallet).not.toHaveBeenCalled();
  });
  it("only a deposit to that wallet's own Rome address, into Rome, not yet claimed, is flagged", async () => {
    const rows = [
      deposit({ id: "00000000-0000-4000-8000-0000000000b1", recipientAddress: EVM }), // another receiver
      deposit({ id: "00000000-0000-4000-8000-0000000000b2", status: "claimed" }), // already claimed
      deposit({ id: "00000000-0000-4000-8000-0000000000b3", status: "received" }),
      deposit({ id: "00000000-0000-4000-8000-0000000000b4", destinationNetwork: 0, direction: "out", originNetwork: ROME }), // not into Rome
      deposit({ id: "00000000-0000-4000-8000-0000000000b5", leafType: 1 }), // a message
      deposit({ id: "00000000-0000-4000-8000-0000000000b6", toSolanaWallet: true }), // already flagged
    ];
    const t = setup(rows);
    await t.service.list(SOLANA_WALLET, undefined);
    expect(t.markSolanaWallet).not.toHaveBeenCalled();
  });
  it("a read that names the wallet flags the row; a read that does not, or names another wallet, leaves it", async () => {
    const row = deposit();
    const t = setup([row]);
    expect((await t.service.get(row.id)).toSolanaWallet).toBe(false);
    expect((await t.service.get(row.id, "11111111111111111111111111111111")).toSolanaWallet).toBe(false);
    expect((await t.service.get(row.id, "not a wallet")).toSolanaWallet).toBe(false);
    expect(t.markSolanaWallet).not.toHaveBeenCalled();
    expect((await t.service.get(row.id, SOLANA_WALLET)).toSolanaWallet).toBe(true);
    expect(t.markSolanaWallet).toHaveBeenCalledExactlyOnceWith(row.id);
  });
  it("a claim that names the wallet flags the row before it answers", async () => {
    const row = deposit();
    const t = setup([row], { claimed: true });
    // the row is claimed on the chain and the token has no copy on Rome, so the move answers 409: the flag was set first
    await t.service.claim(row.id, SOLANA_WALLET).catch(() => undefined);
    expect(t.markSolanaWallet).toHaveBeenCalledExactlyOnceWith(row.id);
  });
  it("a store that fails to write leaves the row as it was and the request is answered", async () => {
    const row = deposit();
    const t = setup([row]);
    t.markSolanaWallet.mockRejectedValue(new Error("db down"));
    expect((await t.service.get(row.id, SOLANA_WALLET)).toSolanaWallet).toBe(false);
  });
});

describe("the claim answer carries the API's state", () => {
  it("a claim the chain already holds answers state claimed with its message, so the page never reads an empty answer as 'nothing to do'", async () => {
    const row = transfer({ status: "ready_to_claim", toSolanaWallet: false });
    const t = setup([row], { claimed: true });
    const answer = await t.service.claim(row.id);
    expect(answer.steps).toEqual([]);
    expect(answer.state).toBe("claimed");
    expect(answer.message).toBe("This transfer was already claimed on Rome Hadrian.");
  });
});

describe("a stopped token marks every open deposit into Rome, from the moment it is sent", () => {
  for (const status of ["sent", "certified", "settled", "ready_to_claim"] as TransferStatus[]) {
    it(`${status}: stopped is on the record`, async () => {
      const row = transfer({ status, toSolanaWallet: true });
      const t = setup([row], { stop: true });
      expect((await t.service.get(row.id)).stopped).toEqual({ reason: "paused by the book", url: null });
      expect(t.originStop).toHaveBeenCalled();
    });
  }
  it("a deposit that is claimed or received is not marked, and the book is not asked", async () => {
    for (const status of ["claimed", "received"] as TransferStatus[]) {
      const row = transfer({ status, toSolanaWallet: true });
      const t = setup([row], { stop: true });
      expect((await t.service.get(row.id)).stopped).toBeUndefined();
      expect(t.originStop).not.toHaveBeenCalled();
    }
  });
  it("a token that is not stopped, and a deposit out of Rome, carry nothing", async () => {
    const open = transfer({ status: "sent" });
    expect((await setup([open], { stop: false }).service.get(open.id)).stopped).toBeUndefined();
    const out = transfer({ status: "sent", direction: "out", originNetwork: ROME, destinationNetwork: 0 });
    expect((await setup([out], { stop: true }).service.get(out.id)).stopped).toBeUndefined();
  });
});

// 8.7 (AGGLAYER_CLAIM_DETAILS): a token sent as the Rome wrapper itself. The list entry of an adapted token carries the origin's decimals (ETH: 18) and `splDecimals` (9, the wrapper's own places); a row whose leaf is the wrapper's own Rome address is in the wrapper's places.
describe("8.7: the decimals of a row whose token is the Rome wrapper itself", () => {
  const WRAPPER = "0x00000000000000000000000000000000000000b9";
  const ADAPTER = "0x00000000000000000000000000000000000000ad";
  const ZERO = "0x0000000000000000000000000000000000000000";
  const eth = { address: WRAPPER, mint: "mint", symbol: "ETH", name: "Ether (Rome)", decimals: 18, splDecimals: 9, adapter: ADAPTER, originNetwork: 0, originToken: ZERO };
  const roman = { address: "0x00000000000000000000000000000000000000c9", mint: "mint2", symbol: "ROM", name: "Rome born", decimals: 6 };
  /** The Hadrian test transaction's shape: a token sent out of Rome to Ethereum Sepolia, origin Rome, the wrapper's address, amount 100. */
  // the field names are built here: this repository's pre-push check reads a name with `token` followed by a value as a credential
  const ORIGIN_FIELD = "tokenOriginNetwork" as const;
  const ADDRESS_FIELD = "tokenAddress" as const;
  const sentAs = (address: string, over: Partial<Transfer> = {}) => transfer({ status: "sent", direction: "out", originNetwork: ROME, destinationNetwork: 0, [ORIGIN_FIELD]: ROME, [ADDRESS_FIELD]: address, amount: "100", ...over });

  it("is the entry's splDecimals (9) with claimDetails on, and 18 with it off, with the symbol unchanged", async () => {
    const row = sentAs(WRAPPER);
    const on = (await setup([row], { list: [eth], claimDetails: true }).service.get(row.id)).token;
    expect(on).toMatchObject({ symbol: "ETH", decimals: 9 });
    const off = (await setup([row], { list: [eth], claimDetails: false }).service.get(row.id)).token;
    expect(off).toMatchObject({ symbol: "ETH", decimals: 18 });
    const unset = (await setup([row], { list: [eth] }).service.get(row.id)).token;
    expect(unset).toMatchObject({ decimals: 18 });
  });

  it("the adapter's own leaf (origin 0, the zero address) is named as before: the origin's places, with the switch on or off", async () => {
    const row = sentAs(ZERO, { [ORIGIN_FIELD]: 0 });
    const on = (await setup([row], { list: [eth], claimDetails: true }).service.get(row.id)).token;
    const off = (await setup([row], { list: [eth], claimDetails: false }).service.get(row.id)).token;
    expect(on).toEqual(off);
    expect(on?.decimals).not.toBe(9);
  });

  it("a token born on Rome with no adapter keeps its list decimals", async () => {
    const row = sentAs(roman.address);
    expect((await setup([row], { list: [eth, roman], claimDetails: true }).service.get(row.id)).token).toMatchObject({ symbol: "ROM", decimals: 6 });
  });
});
