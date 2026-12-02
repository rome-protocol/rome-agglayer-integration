// GET /v1/transfers, the Token filter (AGGLAYER_ACTIVITY_FILTERS): the request keeps ONE canonical token key and the API expands it to the token's stored keys (its bridgeable key, its legacy wrappers, its Rome copy), by identity and never by symbol;
// a list row says which listed token it is (`token.listedKey`, `token.legacy`) so the menu has one line per token; a Solana wallet's list tells the store so (GAP 4). The store is a stub here; the SQL is in transfers-filters-store.test.ts.
import { describe, expect, it, vi } from "vitest";
import { createTransferService, type TransferDeps } from "../src/api/transfers.js";
import { createTokenKeys, type LegacyWrapper } from "../src/api/tokenkeys.js";
import type { TokenEntry } from "../src/api/tokens.js";
import { createCache } from "../src/db/cache.js";
import type { Transfer } from "../src/transfers/types.js";
import { fakeRedis } from "./api-helpers.js";
import { SOLANA_ROME_ADDRESS, SOLANA_WALLET } from "./routes-helpers.js";
import { ROME, transfer } from "./worker-helpers.js";

const EVM = `0x${"11".repeat(20)}`;
const addr = (n: number): string => `0x${n.toString(16).padStart(40, "0")}`;
const ZERO = addr(0);
const chain = (networkId: number, name: string, kind: "rome" | "ethereum") => ({ networkId, name, kind, explorerUrl: null, nativeSymbol: kind === "ethereum" ? "ETH" : null, nativeDecimals: kind === "ethereum" ? 18 : null });

const entry = (over: Partial<TokenEntry>): TokenEntry => ({ address: addr(1), mint: "MintA", symbol: "TKA", name: "Token A", decimals: 9, addedBy: "rome", ...over });
const SOL_CACHED = addr(0x800b);
const SOL_EARLIER = addr(0x2522);
const ETH_WRAPPER = addr(0xb90e);
const OTHER_SOL = addr(0x0d0d);
const tokens = [
  entry({ address: SOL_CACHED, mint: "SolMint", symbol: "SOL", name: "Wrapped SOL (Rome)" }),
  entry({ address: ETH_WRAPPER, mint: "EthMint", symbol: "ETH", name: "Ether (Rome)", adapter: addr(0xe7a0), originNetwork: 0, originToken: ZERO, originSymbol: "ETH", originName: "Ether" }),
  entry({ address: OTHER_SOL, mint: "OtherMint", symbol: "SOL", name: "Wrapped SOL (Rome)" }),
];
const WRAPPERS: LegacyWrapper[] = [{ address: SOL_EARLIER, mint: "SolMint", replacedBy: SOL_CACHED }];

function setup(on: boolean, rows: Transfer[] = []) {
  const history = vi.fn(async () => ({ items: rows, nextCursor: null as string | null }));
  const keys = vi.fn(async (romeNetworkId: number) => createTokenKeys({ tokens }, WRAPPERS, romeNetworkId));
  const store = { insert: vi.fn(), markSolanaWallet: vi.fn(async () => null), markFromSolanaWallet: vi.fn(), markPosted: vi.fn(), get: vi.fn(async (id: string) => rows.find((r) => r.id === id) ?? null), bySourceTx: vi.fn(), history, claimablePage: vi.fn(async () => ({ items: rows, nextCursor: null })) };
  const chains = [chain(0, "Ethereum Sepolia", "ethereum"), chain(ROME, "Rome Hadrian", "rome")];
  const deps = {
    store, receipts: {}, bridgeAddress: async () => null, romeNetworkId: ROME, switches: { activityFilters: on, messages: false },
    chains: { list: async () => ({ chains, stale: false }), get: async () => ({ chain: chains[0], stale: false }) },
    coins: { coinOf: async () => null }, tokens: { list: async () => ({ tokens }), keys },
    claim: { cache: createCache(fakeRedis().redis), read: vi.fn(), readsFor: () => undefined, route: vi.fn(), paused: async () => false, receive: vi.fn() },
  } as unknown as TransferDeps;
  return { api: createTransferService(deps), history, keys };
}
const sent = (tokenOriginNetwork: number, tokenAddress: string, over: Partial<Transfer> = {}): Transfer => transfer({ direction: "out", originNetwork: ROME, destinationNetwork: 0, userAddress: EVM, recipientAddress: EVM, tokenOriginNetwork, tokenAddress, status: "received", ...over });

describe("the token filter asks for the token's whole key set", () => {
  it("SOL: the cached wrapper's key (the one the menu offers) reads the rows of Rome's earlier wrapper too", async () => {
    const { api, history } = setup(true);
    await api.list(EVM, undefined, undefined, undefined, undefined, { token: `${ROME}:${SOL_CACHED}` });
    const filter = (history.mock.calls[0] as unknown as [string, { filter: { token: { network: number; address: string }[] } }])[1].filter;
    expect(filter.token.map((k) => `${k.network}:${k.address}`).sort()).toEqual([`${ROME}:${SOL_CACHED}`, `${ROME}:${SOL_EARLIER}`].sort());
  });

  it("SOL: an old link that names the earlier wrapper reads the same set", async () => {
    const { api, history } = setup(true);
    await api.list(EVM, undefined, undefined, undefined, undefined, { token: `${ROME}:${SOL_EARLIER}` });
    const filter = (history.mock.calls[0] as unknown as [string, { filter: { token: { address: string }[] } }])[1].filter;
    expect(filter.token.map((k) => k.address).sort()).toEqual([SOL_CACHED, SOL_EARLIER].sort());
  });

  it("ETH: its origin key reads the rows stored under its Rome copy", async () => {
    const { api, history } = setup(true);
    await api.list(EVM, undefined, undefined, undefined, undefined, { token: `0:${ZERO}` });
    const filter = (history.mock.calls[0] as unknown as [string, { filter: { token: { network: number; address: string }[] } }])[1].filter;
    expect(filter.token.map((k) => `${k.network}:${k.address}`)).toContain(`${ROME}:${ETH_WRAPPER}`);
    expect(filter.token.map((k) => `${k.network}:${k.address}`)).toContain(`0:${ZERO}`);
  });

  it("a different token that shares the symbol is its own set: nothing of SOL rides with it", async () => {
    const { api, history } = setup(true);
    await api.list(EVM, undefined, undefined, undefined, undefined, { token: `${ROME}:${OTHER_SOL}` });
    // One key: the store gets the pair as it always did.
    expect(history).toHaveBeenCalledWith(EVM, { limit: 20, cursor: null, filter: { token: { network: ROME, address: OTHER_SOL } } });
  });

  it("a key the list does not know matches itself only (as before)", async () => {
    const { api, history } = setup(true);
    await api.list(EVM, undefined, undefined, undefined, undefined, { token: `9:${addr(0xfeed)}` });
    expect(history).toHaveBeenCalledWith(EVM, { limit: 20, cursor: null, filter: { token: { network: 9, address: addr(0xfeed) } } });
  });

  it("bad keys are still 400s, before the list is read", async () => {
    const { api, keys } = setup(true);
    for (const token of ["", "SOL", `0:${ZERO}x`, `4294967296:${ZERO}`]) await expect(api.list(EVM, undefined, undefined, undefined, undefined, { token })).rejects.toMatchObject({ status: 400, code: "bad_request" });
    expect(keys).not.toHaveBeenCalled();
  });
});

describe("a list row says which token it is (menu: one line per token)", () => {
  it("the same token under three keys carries one listedKey; a legacy wrapper no token replaces is `legacy`; an unknown token carries neither", async () => {
    const rows = [
      sent(ROME, SOL_CACHED), sent(ROME, SOL_EARLIER),
      sent(0, ZERO), sent(ROME, ETH_WRAPPER),
      sent(ROME, OTHER_SOL),
      sent(ROME, addr(0xfeed)),
    ];
    const { api } = setup(true, rows);
    const { items } = await api.list(EVM, undefined);
    const of = (i: number) => items[i]!.token;
    expect(of(0)).toMatchObject({ listedKey: `${ROME}:${SOL_CACHED}` });
    expect(of(1)).toMatchObject({ address: SOL_EARLIER, listedKey: `${ROME}:${SOL_CACHED}` });
    expect(of(2)).toMatchObject({ listedKey: `0:${ZERO}` });
    expect(of(3)).toMatchObject({ address: ETH_WRAPPER, listedKey: `0:${ZERO}` });
    // The other token that says SOL is its own.
    expect(of(4)).toMatchObject({ listedKey: `${ROME}:${OTHER_SOL}` });
    // Not on the list: no key, no mark.
    expect(Object.keys(of(5)!).sort()).toEqual(["address", "decimals", "originNetwork", "symbol"]);
  });

  it("OFF: the token is exactly what it was (four fields), the list is never asked for its keys, and a filter is refused", async () => {
    const { api, keys } = setup(false, [sent(ROME, SOL_EARLIER)]);
    const { items } = await api.list(EVM, undefined);
    expect(Object.keys(items[0]!.token!).sort()).toEqual(["address", "decimals", "originNetwork", "symbol"]);
    expect(keys).not.toHaveBeenCalled();
    await expect(api.list(EVM, undefined, undefined, undefined, undefined, { token: `${ROME}:${SOL_CACHED}` })).rejects.toMatchObject({ status: 400, message: "Filters are not on." });
  });

  it("the Claim list is not annotated", async () => {
    const { api } = setup(true, [sent(ROME, SOL_EARLIER, { status: "ready_to_claim" })]);
    const { items } = await api.list(EVM, undefined, "claimable");
    expect(Object.keys(items[0]!.token!)).not.toContain("listedKey");
  });
});

describe("a read of one record says which token it is, as the list row does", () => {
  it("by id, an unlisted earlier wrapper carries the listed token's key (activityFilters on); a token the list does not hold carries neither", async () => {
    const rows = [sent(ROME, SOL_EARLIER, { id: "00000000-0000-4000-8000-0000000000a1" }), sent(ROME, addr(0xfeed), { id: "00000000-0000-4000-8000-0000000000a2" })];
    const { api } = setup(true, rows);
    const byId = await api.get(rows[0]!.id);
    expect(byId.token).toMatchObject({ address: SOL_EARLIER, listedKey: `${ROME}:${SOL_CACHED}` });
    expect(Object.keys((await api.get(rows[1]!.id)).token!).sort()).toEqual(["address", "decimals", "originNetwork", "symbol"]);
    expect(byId.token).toEqual((await api.list(EVM, undefined)).items[0]!.token);
  });

  it("OFF: the by-id token is exactly what it was, and the list is never asked for its keys", async () => {
    const rows = [sent(ROME, SOL_EARLIER)];
    const { api, keys } = setup(false, rows);
    expect(Object.keys((await api.get(rows[0]!.id)).token!).sort()).toEqual(["address", "decimals", "originNetwork", "symbol"]);
    expect(keys).not.toHaveBeenCalled();
  });
});

describe("GAP 4: a Solana wallet's list tells the store the wallet", () => {
  it("a filtered list for a Solana wallet carries its Rome address and the Rome network, so its unmarked open deposit reads to Solana in the filter", async () => {
    const { api, history } = setup(true);
    await api.list(SOLANA_WALLET, undefined, undefined, undefined, undefined, { to: "solana" });
    // The store reads the wallet by its Rome address.
    expect(history).toHaveBeenCalledWith(SOLANA_ROME_ADDRESS.toLowerCase(), { limit: 20, cursor: null, filter: { to: "solana", solana: { recipient: SOLANA_ROME_ADDRESS.toLowerCase(), romeNetwork: ROME } } });
  });

  it("an EVM wallet's list does not (nothing is marked for it), and an unfiltered list has no filter at all", async () => {
    const { api, history } = setup(true);
    await api.list(EVM, undefined, undefined, undefined, undefined, { to: "solana" });
    await api.list(SOLANA_WALLET, undefined);
    expect(history.mock.calls[0]).toEqual([EVM, { limit: 20, cursor: null, filter: { to: "solana" } }]);
    expect(history.mock.calls[1]).toEqual([SOLANA_ROME_ADDRESS.toLowerCase(), { limit: 20, cursor: null }]);
  });
});
