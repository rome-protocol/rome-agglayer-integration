// GET /v1/transfers?from=&to=&token= (AGGLAYER_ACTIVITY_FILTERS): the checks, the switch, and what reaches the store. The store is a stub here; the bounded read itself is in transfers-filters-store.test.ts.
import { describe, expect, it, vi } from "vitest";
import { createTransferService, type TransferDeps } from "../src/api/transfers.js";
import { ApiError } from "../src/api/errors.js";
import { createTokenKeys } from "../src/api/tokenkeys.js";
import { createCache } from "../src/db/cache.js";
import { fakeRedis } from "./api-helpers.js";

const ROME = 74;
const WALLET = `0x${"11".repeat(20)}`;
const TOKEN = `0x${"ab".repeat(20)}`;
const chain = (networkId: number, name: string) => ({ networkId, name, kind: networkId === ROME ? "rome" : "ethereum", explorerUrl: null });

function service(on: boolean) {
  const history = vi.fn(async () => ({ items: [], nextCursor: "next-position" as string | null }));
  const claimablePage = vi.fn(async () => ({ items: [], nextCursor: null }));
  const bySourceTx = vi.fn(async () => []);
  const store = { insert: vi.fn(), markSolanaWallet: vi.fn(), markFromSolanaWallet: vi.fn(), markPosted: vi.fn(), get: vi.fn(), bySourceTx, history, claimablePage };
  const deps = {
    store, receipts: {}, bridgeAddress: async () => null, romeNetworkId: ROME, switches: { activityFilters: on, messages: true },
    chains: { list: async () => ({ chains: [chain(0, "Ethereum Sepolia"), chain(ROME, "Rome Hadrian")], stale: false }), get: async () => ({ chain: chain(0, "x"), stale: false }) },
    coins: { coinOf: async () => null }, tokens: { list: async () => ({ tokens: [] }), keys: async (romeNetworkId: number) => createTokenKeys({ tokens: [] }, [], romeNetworkId) },
    claim: { cache: createCache(fakeRedis().redis), read: vi.fn(), readsFor: () => undefined, route: vi.fn(), paused: async () => false, receive: vi.fn() },
  } as unknown as TransferDeps;
  return { api: createTransferService(deps), history, claimablePage, bySourceTx };
}
const refused = async (p: Promise<unknown>): Promise<[number, string, string]> => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(ApiError);
  const a = e as ApiError;
  return [a.status, a.code, a.message];
};

describe("the filter parameters, switch on", () => {
  it("pass the checked values to the store: a network id, solana, and the token's stored pair in lowercase", async () => {
    const { api, history } = service(true);
    const out = await api.list(WALLET, undefined, undefined, undefined, undefined, { from: "1", to: "solana", token: `0:${TOKEN.toUpperCase().replace("0X", "0x")}` });
    expect(history).toHaveBeenCalledWith(WALLET, { limit: 20, cursor: null, filter: { from: 1, to: "solana", token: { network: 0, address: TOKEN } } });
    // A page with no row and a next: the "keep looking" answer, passed as it is.
    expect(out).toEqual({ items: [], next: "next-position" });
  });

  it("without a filter the store is asked exactly as before (no filter key)", async () => {
    const { api, history } = service(true);
    await api.list(WALLET, undefined, undefined, undefined, undefined, {});
    await api.list(WALLET, undefined);
    expect(history.mock.calls).toEqual([[WALLET, { limit: 20, cursor: null }], [WALLET, { limit: 20, cursor: null }]]);
  });

  it("refuse a bad value with 400 bad_request", async () => {
    const { api, history } = service(true);
    const bad: [string, { from?: string; to?: string; token?: string }][] = [
      ["from empty", { from: "" }], ["from text", { from: "ethereum" }], ["from uppercase solana", { from: "Solana" }], ["from negative", { from: "-1" }], ["from decimal", { from: "1.5" }], ["from too big", { from: "4294967296" }],
      ["from long", { from: "00000000001" }], ["from with sql", { from: "1; DROP TABLE transfers" }],
      ["to empty", { to: "" }], ["to text", { to: "rome" }], ["to too big", { to: "99999999999" }],
      ["token no network", { token: TOKEN }], ["token short", { token: "0:0x12" }], ["token not hex", { token: `0:0x${"zz".repeat(20)}` }], ["token network too big", { token: `4294967296:${TOKEN}` }], ["token with sql", { token: `0:${TOKEN}' OR 1=1` }], ["token empty", { token: "" }],
    ];
    for (const [name, f] of bad) {
      const [status, code] = await refused(api.list(WALLET, undefined, undefined, undefined, undefined, f));
      expect([name, status, code]).toEqual([name, 400, "bad_request"]);
    }
    // The largest network id and the lowest are fine.
    await api.list(WALLET, undefined, undefined, undefined, undefined, { from: "4294967295", to: "0" });
    expect(history).toHaveBeenCalledTimes(1);
  });

  it("are refused with status or tx: Claim and one transaction's rows are never filtered", async () => {
    const { api, claimablePage, bySourceTx } = service(true);
    expect(await refused(api.list(WALLET, undefined, "claimable", undefined, undefined, { from: "1" }))).toEqual([400, "bad_request", "Filters are for Activity only."]);
    expect(await refused(api.list(undefined, undefined, undefined, `0x${"ab".repeat(32)}`, undefined, { token: `0:${TOKEN}` }))).toEqual([400, "bad_request", "Filters are for Activity only."]);
    expect(claimablePage).not.toHaveBeenCalled();
    expect(bySourceTx).not.toHaveBeenCalled();
  });

  it("need a wallet", async () => {
    const { api } = service(true);
    expect((await refused(api.list(undefined, undefined, undefined, undefined, undefined, { from: "1" })))[1]).toBe("bad_wallet");
  });
});

describe("the filter parameters, switch off", () => {
  it("are a 400 whatever they hold, before anything is read, so no client mistakes an unfiltered list for a filtered one", async () => {
    const { api, history } = service(false);
    for (const f of [{ from: "1" }, { to: "solana" }, { token: `0:${TOKEN}` }, { from: "" }, { from: "nonsense" }]) {
      expect(await refused(api.list(WALLET, undefined, undefined, undefined, undefined, f))).toEqual([400, "bad_request", "Filters are not on."]);
    }
    expect(history).not.toHaveBeenCalled();
  });

  it("leave the unfiltered list as it was", async () => {
    const { api, history } = service(false);
    await api.list(WALLET, "7", undefined, undefined, undefined, {});
    expect(history).toHaveBeenCalledWith(WALLET, { limit: 7, cursor: null });
  });
});
