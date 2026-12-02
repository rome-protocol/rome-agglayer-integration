// GET /v1/transfers with filters over HTTP and a real database: the switch, the 400s, the rows, the cursor, and the unfiltered list byte for byte.
import { beforeEach, describe, expect, it } from "vitest";
import { createCache } from "../src/db/cache.js";
import { migrateUp } from "../src/db/migrate.js";
import { createTransferStore } from "../src/transfers/store.js";
import type { NewTransfer } from "../src/transfers/types.js";
import { makeApi } from "./api-helpers.js";
import { haveServices, newTransfer, useTestDb } from "./helpers.js";

// The tests share one database, so each gets its own wallet.
let WALLET = "";
let wallets = 0;
const TOKEN = "0x00000000000000000000000000000000000000d9";
const ZERO = "0x0000000000000000000000000000000000000000";

/** The two columns that name a token in a stored row, as a call. */
const tok = (network: number, address: string): Partial<NewTransfer> => ({ tokenOriginNetwork: Number(network), tokenAddress: String(address) });

describe.skipIf(!haveServices)("GET /v1/transfers with filters", () => {
  const db = useTestDb();
  beforeEach(() => {
    wallets += 1;
    WALLET = `0x${"0".repeat(36)}${wallets.toString(16).padStart(4, "d")}`;
  });
  const setup = async (filters: boolean) => {
    await migrateUp(db.pool());
    const store = createTransferStore(db.pool(), createCache(db.redis(), db.prefix()));
    return { store, ...makeApi({ store, env: filters ? { AGGLAYER_ACTIVITY_FILTERS: "true" } : {} }) };
  };
  const put = async (store: Awaited<ReturnType<typeof setup>>["store"], minutesAgo: number, over: Partial<NewTransfer>) => {
    const { transfer } = await store.insert(newTransfer({ userAddress: WALLET, recipientAddress: WALLET, ...over }));
    await db.pool().query("UPDATE transfers SET created_at = '2026-06-01T12:00:00Z'::timestamptz - $2 * interval '1 minute' WHERE id = $1", [transfer.id, minutesAgo]);
    return transfer.id;
  };
  const rows = async (store: Awaited<ReturnType<typeof setup>>["store"]) => ({
    toEth: await put(store, 1, { direction: "out", originNetwork: 7, destinationNetwork: 0, ...tok(7, TOKEN) }),
    solana: await put(store, 2, { direction: "out", originNetwork: 7, destinationNetwork: 0, ...tok(7, TOKEN), fromSolanaWallet: true }),
    deposit: await put(store, 3, { direction: "in", originNetwork: 0, destinationNetwork: 7, ...tok(0, ZERO) }),
  });

  it("filters by from, to and token; the answer keeps its shape (items, next, transfers)", async () => {
    const t = await setup(true);
    const r = await rows(t.store);
    const ids = (body: { items: { id: string }[] }) => body.items.map((x) => x.id);
    const by = async (q: Record<string, string>) => (await t.get(`/v1/transfers?${new URLSearchParams({ wallet: WALLET, ...q })}`)).body;
    expect(ids(await by({ from: "solana" }))).toEqual([r.solana]);
    expect(ids(await by({ from: "7" }))).toEqual([r.toEth]);
    expect(ids(await by({ to: "7" }))).toEqual([r.deposit]);
    expect(ids(await by({ token: `7:${TOKEN.toUpperCase().replace("0X", "0x")}` }))).toEqual([r.toEth, r.solana]);
    expect(ids(await by({ token: `0:${ZERO}`, from: "0", to: "7" }))).toEqual([r.deposit]);
    const none = await by({ from: "4242" });
    expect(none).toEqual({ items: [], next: null, transfers: [] });
    const paged = await by({ to: "0", limit: "1" });
    expect(ids(paged)).toEqual([r.toEth]);
    expect(ids((await t.get(`/v1/transfers?${new URLSearchParams({ wallet: WALLET, to: "0", limit: "1", cursor: paged.next })}`)).body)).toEqual([r.solana]);
  });

  it("answers 400 for bad values, and for a filter with status or tx", async () => {
    const t = await setup(true);
    const asked: Record<string, string>[] = [{ from: "x" }, { to: "" }, { token: `${1}` }, { token: `1:0x${12}` }, { from: "1", status: "claimable" }, { to: "1", tx: `0x${"ab".repeat(32)}` }];
    for (const q of asked) {
      const res = await t.get(`/v1/transfers?${new URLSearchParams({ wallet: WALLET, ...q })}`);
      expect([q, res.status, res.body.error]).toEqual([q, 400, "bad_request"]);
    }
    // A repeated parameter is not a value.
    expect((await t.get(`/v1/transfers?wallet=${WALLET}&from=1&from=2`)).status).toBe(400);
  });

  it("with the switch off, any filter is a 400 and the unfiltered list is byte for byte what the switch on gives", async () => {
    const off = await setup(false);
    const r = await rows(off.store);
    const on = makeApi({ store: off.store, env: { AGGLAYER_ACTIVITY_FILTERS: "true" } });
    for (const q of [{ from: "1" }, { to: "solana" }, { token: `0:${ZERO}` }]) {
      const res = await off.get(`/v1/transfers?${new URLSearchParams({ wallet: WALLET, ...q })}`);
      expect([q, res.status, res.body.error, res.body.message]).toEqual([q, 400, "bad_request", "Filters are not on."]);
    }
    const a = await off.app.inject({ method: "GET", url: `/v1/transfers?wallet=${WALLET}` });
    const b = await on.app.inject({ method: "GET", url: `/v1/transfers?wallet=${WALLET}` });
    expect(a.statusCode).toBe(200);
    expect(a.body).toBe(b.body);
    expect(a.json().items.map((x: { id: string }) => x.id)).toEqual([r.toEth, r.solana, r.deposit]);
  });
});
