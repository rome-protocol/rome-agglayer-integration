import { zeroAddress, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { createRomeTokens, type RomeTokenRow, type RomeTokenStore } from "../src/api/rometokens.js";
import { createCache } from "../src/db/cache.js";
import { fakeRedis } from "./api-helpers.js";

// A token already bridgeable to Solana was offered "make it bridgeable" because the copy's state came from an index row that had not been rechecked (eligible) or from the bridge's mapping alone (no state). The book's word (a canonical adapter) wins.
const ORIGIN = `0x${"e1".repeat(20)}`;
const WRAPPED = `0x${"c0".repeat(20)}` as Hex;
const row = (state: RomeTokenRow["state"]): RomeTokenRow => ({ wrapped: WRAPPED, originNetwork: 0, originToken: ORIGIN, name: "Token", symbol: "TKN", decimals: 6, state, block: 1, index: 0 }) as unknown as RomeTokenRow;

function service(o: { row: RomeTokenRow | null; carried?: boolean | Error; noBook?: boolean }) {
  const bridgeable = vi.fn(async () => {
    if (o.carried instanceof Error) throw o.carried;
    return o.carried === true;
  });
  const store = { byOrigin: vi.fn(async () => o.row) } as unknown as RomeTokenStore;
  const api = createRomeTokens({
    store, cache: createCache(fakeRedis().redis), chains: [{ networkId: 7, scope: async () => "scope" }],
    mapped: async () => (o.row ? zeroAddress : WRAPPED), ...(o.noBook ? {} : { bridgeable }),
  });
  return { api, bridgeable };
}
const ask = (api: ReturnType<typeof service>["api"]) => api.copies({ originNetwork: "0", originToken: ORIGIN });

describe("GET /v1/rome/copy follows the book's word on a token that is already bridgeable", () => {
  it("says set_up for a copy the index still shows as eligible, pending or unconfirmed when the book carries the origin", async () => {
    for (const state of ["eligible", "pending"] as const) {
      const { api } = service({ row: row(state), carried: true });
      expect((await ask(api)).copies).toEqual([{ romeNetworkId: 7, address: WRAPPED, state: "set_up" }]);
    }
    const { api } = service({ row: null, carried: true });
    expect((await ask(api)).copies).toEqual([{ romeNetworkId: 7, address: WRAPPED, state: "set_up" }]);
  });

  it("leaves the index's state when the book does not carry the origin, when its read fails, and with no book (the earlier modes)", async () => {
    expect((await ask(service({ row: row("eligible"), carried: false }).api)).copies[0]?.state).toBe("eligible");
    expect((await ask(service({ row: row("eligible"), carried: new Error("node down") }).api)).copies[0]?.state).toBe("eligible");
    expect((await ask(service({ row: row("eligible"), noBook: true }).api)).copies[0]?.state).toBe("eligible");
  });

  it("asks the book only for a copy that is not shown as set up already", async () => {
    const done = service({ row: row("set_up"), carried: true });
    expect((await ask(done.api)).copies[0]?.state).toBe("set_up");
    expect(done.bridgeable).not.toHaveBeenCalled();
    const open = service({ row: row("eligible"), carried: true });
    await ask(open.api);
    expect(open.bridgeable).toHaveBeenCalledWith(7, 0, ORIGIN);
  });

  it("asks for each Rome chain's own copy: the book of one chain never marks another chain's copy set up", async () => {
    const WRAPPED8 = `0x${"c8".repeat(20)}` as Hex;
    const bridgeable = vi.fn(async (networkId: number) => networkId === 7);
    const store = { byOrigin: vi.fn(async ({ networkId }: { networkId: number }) => ({ ...row("eligible"), wrapped: networkId === 7 ? WRAPPED : WRAPPED8 })) } as unknown as RomeTokenStore;
    const api = createRomeTokens({ store, cache: createCache(fakeRedis().redis), chains: [{ networkId: 7, scope: async () => "a" }, { networkId: 8, scope: async () => "b" }], bridgeable });
    expect((await ask(api)).copies).toEqual([{ romeNetworkId: 7, address: WRAPPED, state: "set_up" }, { romeNetworkId: 8, address: WRAPPED8, state: "eligible" }]);
    expect(bridgeable.mock.calls.map((c) => c[0]).sort()).toEqual([7, 8]);
  });
});
