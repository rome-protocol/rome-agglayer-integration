// The filtered Activity read (AGGLAYER_ACTIVITY_FILTERS): the store's `history` with a filter looks at a bounded window of a wallet's newest rows and filters those (no migration, no new index).
import { beforeEach, describe, expect, it } from "vitest";
import { createCache } from "../src/db/cache.js";
import { migrateUp } from "../src/db/migrate.js";
import { FILTER_WINDOW, createTransferStore, type ActivityFilter } from "../src/transfers/store.js";
import type { NewTransfer, Transfer } from "../src/transfers/types.js";
import { haveServices, newTransfer, useTestDb } from "./helpers.js";

// Every test of the file shares one database, so each gets its own two wallets (made from a counter): rows of an earlier test are never this test's.
let WALLET = "";
let OTHER = "";
let wallets = 0;
const walletOf = (n: number): string => `0x${"0".repeat(36)}${n.toString(16).padStart(4, "0")}`;
const FOREIGN = "0x00000000000000000000000000000000000000f0";
const ROME_TOKEN = "0x00000000000000000000000000000000000000c3";
const ZERO = "0x0000000000000000000000000000000000000000";
const ROME = 7;
/** A send out of Rome, of the token Rome was born with: the rows the paging tests vary by destination and by who acts. */
/** The two columns that name a token in a stored row, as a call. */
const tok = (network: number, address: string): Partial<NewTransfer> => ({ tokenOriginNetwork: Number(network), tokenAddress: String(address) });
const xlayerCoin = tok(39, ZERO);
const foreignToken = tok(0, FOREIGN);
const romeSend: Partial<NewTransfer> = { direction: "out", originNetwork: ROME, ...tok(ROME, ROME_TOKEN) };

describe.skipIf(!haveServices)("filtered Activity read", () => {
  const db = useTestDb();
  beforeEach(() => {
    wallets += 2;
    WALLET = walletOf(wallets);
    OTHER = walletOf(wallets + 1);
  });
  const setup = async () => {
    await migrateUp(db.pool());
    return createTransferStore(db.pool(), createCache(db.redis(), db.prefix()));
  };
  /** Inserts a row and fixes its time: `minutesAgo` larger is older, so a list newest first reads the rows in ascending `minutesAgo`. */
  const put = async (store: Awaited<ReturnType<typeof setup>>, minutesAgo: number, over: Partial<NewTransfer>): Promise<Transfer> => {
    const { transfer } = await store.insert(newTransfer({ userAddress: WALLET, recipientAddress: WALLET, ...over }));
    await db.pool().query("UPDATE transfers SET created_at = '2026-06-01T12:00:00Z'::timestamptz - $2 * interval '1 minute' WHERE id = $1", [transfer.id, minutesAgo]);
    return { ...transfer, createdAt: new Date(Date.parse("2026-06-01T12:00:00Z") - minutesAgo * 60_000) };
  };
  const ids = (rows: { id: string }[]): string[] => rows.map((r) => r.id);

  /** The wallet's rows: a send to Ethereum, a Solana wallet's send to X Layer, a deposit to a Solana wallet, a coin deposit from X Layer, a message, and a send out of Rome by another wallet to this one. */
  async function fixture() {
    const store = await setup();
    const sendEth = await put(store, 1, { direction: "out", originNetwork: ROME, destinationNetwork: 0, ...tok(0, ZERO) });
    const solanaSend = await put(store, 2, { direction: "out", originNetwork: ROME, destinationNetwork: 39, ...tok(ROME, ROME_TOKEN), fromSolanaWallet: true });
    const solanaDeposit = await put(store, 3, { direction: "in", originNetwork: 0, destinationNetwork: ROME, ...tok(0, FOREIGN), toSolanaWallet: true });
    const coinDeposit = await put(store, 4, { direction: "in", originNetwork: 39, destinationNetwork: ROME, ...xlayerCoin });
    // A message whose stored "token" columns are its origin and its sender: the token filter must never take it for the foreign token.
    const message = await put(store, 5, { direction: "in", originNetwork: 0, destinationNetwork: ROME, ...foreignToken, leafType: 1, dataHash: `0x${"9".repeat(64)}` });
    const toMe = await put(store, 6, { direction: "out", originNetwork: ROME, destinationNetwork: 0, ...foreignToken, userAddress: OTHER, recipientAddress: WALLET });
    // Another wallet's rows, which every filter must leave out.
    const strangerSolana = await put(store, 7, { direction: "out", originNetwork: ROME, destinationNetwork: 0, ...foreignToken, userAddress: OTHER, recipientAddress: OTHER, fromSolanaWallet: true });
    return { store, sendEth, solanaSend, solanaDeposit, coinDeposit, message, toMe, strangerSolana };
  }
  const read = async (store: Awaited<ReturnType<typeof setup>>, filter: ActivityFilter, opts: { limit?: number; cursor?: string | null; window?: number } = {}) => store.history(WALLET, { filter, ...opts });

  it("from and to: a network id, or solana; a Solana wallet's send starts at Solana, a deposit to a Solana wallet ends there, and neither reads as the Rome chain", async () => {
    const f = await fixture();
    // From Rome: the send to Ethereum, the send another wallet made to this one; not the Solana wallet's own send, which reads Solana.
    expect(ids((await read(f.store, { from: ROME })).items)).toEqual([f.sendEth.id, f.toMe.id]);
    expect(ids((await read(f.store, { from: "solana" })).items)).toEqual([f.solanaSend.id]);
    expect(ids((await read(f.store, { from: 0 })).items)).toEqual([f.solanaDeposit.id, f.message.id]);
    expect(ids((await read(f.store, { from: 39 })).items)).toEqual([f.coinDeposit.id]);
    // To Rome: the deposits, but not the one to a Solana wallet, which ends at Solana.
    expect(ids((await read(f.store, { to: ROME })).items)).toEqual([f.coinDeposit.id, f.message.id]);
    expect(ids((await read(f.store, { to: "solana" })).items)).toEqual([f.solanaDeposit.id]);
    expect(ids((await read(f.store, { to: 0 })).items)).toEqual([f.sendEth.id, f.toMe.id]);
    expect(ids((await read(f.store, { to: 39 })).items)).toEqual([f.solanaSend.id]);
    // A chain the wallet never used matches nothing.
    expect((await read(f.store, { from: 4242 })).items).toEqual([]);
    expect((await read(f.store, { from: 4_294_967_295 })).items).toEqual([]);
  });

  it("combinations: from and to together read one route; from Solana to Ethereum finds only a row that reads Solana to Ethereum", async () => {
    const f = await fixture();
    expect(ids((await read(f.store, { from: "solana", to: 39 })).items)).toEqual([f.solanaSend.id]);
    expect(ids((await read(f.store, { from: "solana", to: 0 })).items)).toEqual([]);
    expect(ids((await read(f.store, { from: 0, to: "solana" })).items)).toEqual([f.solanaDeposit.id]);
    expect(ids((await read(f.store, { from: ROME, to: 0 })).items)).toEqual([f.sendEth.id, f.toMe.id]);
    expect(ids((await read(f.store, { from: 39, to: ROME })).items)).toEqual([f.coinDeposit.id]);
  });

  it("the token filter takes the stored pair of a foreign token, a Rome-born token and a chain's coin; a message never matches, though its columns hold the same pair", async () => {
    const f = await fixture();
    // For the foreign token, the deposit to the Solana wallet and the send another wallet made to this one. The message row carries the same pair in its columns and is left out.
    expect(ids((await read(f.store, { token: { network: 0, address: FOREIGN } })).items)).toEqual([f.solanaDeposit.id, f.toMe.id]);
    expect(ids((await read(f.store, { token: { network: ROME, address: ROME_TOKEN } })).items)).toEqual([f.solanaSend.id]);
    // A coin is its own origin: ETH on network 0, and X Layer's coin under X Layer's origin.
    expect(ids((await read(f.store, { token: { network: 0, address: ZERO } })).items)).toEqual([f.sendEth.id]);
    expect(ids((await read(f.store, { token: { network: 39, address: ZERO } })).items)).toEqual([f.coinDeposit.id]);
    expect((await read(f.store, { token: { network: 5, address: FOREIGN } })).items).toEqual([]);
    expect(ids((await read(f.store, { token: { network: 0, address: FOREIGN }, to: "solana" })).items)).toEqual([f.solanaDeposit.id]);
    expect(ids((await read(f.store, { token: { network: 0, address: FOREIGN }, from: 0, to: ROME })).items)).toEqual([]);
  });

  it("a token key SET reads every stored key of one token (the cached wrapper and an earlier wrapper of a mint; an origin and its Rome copy), and nothing of another token, whatever its symbol", async () => {
    const store = await setup();
    const CACHED = "0x000000000000000000000000000000000000800b";
    const EARLIER = "0x0000000000000000000000000000000000002522";
    const OTHER = "0x0000000000000000000000000000000000000d0d";
    const COPY = "0x000000000000000000000000000000000000b90e";
    const early = await put(store, 1, { direction: "out", originNetwork: ROME, destinationNetwork: 0, ...tok(ROME, EARLIER) });
    const cached = await put(store, 2, { direction: "out", originNetwork: ROME, destinationNetwork: 0, ...tok(ROME, CACHED) });
    const other = await put(store, 3, { direction: "out", originNetwork: ROME, destinationNetwork: 0, ...tok(ROME, OTHER) });
    const ethOrigin = await put(store, 4, { direction: "in", originNetwork: 0, destinationNetwork: ROME, ...tok(0, ZERO) });
    const ethCopy = await put(store, 5, { direction: "out", originNetwork: ROME, destinationNetwork: 0, ...tok(ROME, COPY) });
    // A message whose stored columns hold one of the keys is never the token's.
    const message = await put(store, 6, { direction: "in", originNetwork: 0, destinationNetwork: ROME, ...tok(ROME, EARLIER), leafType: 1, dataHash: `0x${"9".repeat(64)}` });
    const ks = [{ network: ROME, address: CACHED }, { network: ROME, address: EARLIER }];
    expect(ids((await read(store, { token: ks })).items)).toEqual([early.id, cached.id]);
    // One key alone reads one wrapper's rows: this is what the filter did before the set (the live case: "No transfers match." for the cached key).
    expect(ids((await read(store, { token: { network: ROME, address: CACHED } })).items)).toEqual([cached.id]);
    expect(ids((await read(store, { token: [{ network: 0, address: ZERO }, { network: ROME, address: COPY }] })).items)).toEqual([ethOrigin.id, ethCopy.id]);
    expect(ids((await read(store, { token: [{ network: ROME, address: OTHER }, { network: ROME, address: OTHER }] })).items)).toEqual([other.id]);
    // The set combines with the other filters.
    expect(ids((await read(store, { from: ROME, to: 0, token: ks })).items)).toEqual([early.id, cached.id]);
    expect(ids((await read(store, { from: 0, token: ks })).items)).toEqual([]);
    expect(ids((await read(store, { token: ks })).items)).not.toContain(message.id);
  });

  it("GAP 4: with the wallet's Rome address, its open deposit not yet marked to Solana reads to Solana in the filter, as the list will mark it; any other deposit does not", async () => {
    const store = await setup();
    const SOLANA_ROME = `0x${"5a".repeat(20)}`;
    const OTHER_ROME = `0x${"5b".repeat(20)}`;
    const solana = { recipient: SOLANA_ROME, romeNetwork: ROME };
    const open = await put(store, 1, { direction: "in", originNetwork: 0, destinationNetwork: ROME, ...foreignToken, userAddress: SOLANA_ROME, recipientAddress: SOLANA_ROME });
    const marked = await put(store, 2, { direction: "in", originNetwork: 0, destinationNetwork: ROME, ...foreignToken, userAddress: SOLANA_ROME, recipientAddress: SOLANA_ROME, toSolanaWallet: true });
    const claimed = await put(store, 3, { direction: "in", originNetwork: 0, destinationNetwork: ROME, ...foreignToken, userAddress: SOLANA_ROME, recipientAddress: SOLANA_ROME });
    await db.pool().query("UPDATE transfers SET status = 'claimed' WHERE id = $1", [claimed.id]);
    const msg = await put(store, 4, { direction: "in", originNetwork: 0, destinationNetwork: ROME, ...foreignToken, userAddress: SOLANA_ROME, recipientAddress: SOLANA_ROME, leafType: 1, dataHash: `0x${"9".repeat(64)}` });
    // An open deposit to another wallet, listed here because the wallet sent it.
    const elsewhere = await put(store, 5, { direction: "in", originNetwork: 0, destinationNetwork: ROME, ...foreignToken, userAddress: SOLANA_ROME, recipientAddress: OTHER_ROME });
    const wallet = (filter: ActivityFilter) => store.history(SOLANA_ROME, { filter }).then((p) => ids(p.items));
    // Without the wallet's address the filter reads the stored mark only: the open deposit is missed by to=solana and found by to=Rome (the bug).
    expect(await wallet({ to: "solana" })).toEqual([marked.id]);
    expect(await wallet({ to: ROME })).toEqual([open.id, claimed.id, msg.id, elsewhere.id]);
    // With it, the open deposit is to Solana, before the list marks it.
    expect(await wallet({ to: "solana", solana })).toEqual([open.id, marked.id]);
    expect(await wallet({ to: ROME, solana })).toEqual([claimed.id, msg.id, elsewhere.id]);
    // The mark is the same answer: after the list marks the row, the filter says the same without the address.
    await store.markSolanaWallet(open.id);
    expect(await wallet({ to: "solana" })).toEqual([open.id, marked.id]);
    expect(await wallet({ to: ROME })).toEqual([claimed.id, msg.id, elsewhere.id]);
  });

  it("never leaks a row of another wallet, for any filter", async () => {
    const f = await fixture();
    for (const filter of [{ from: "solana" }, { from: ROME }, { to: 0 }, { token: { network: 0, address: FOREIGN } }, {}] as ActivityFilter[]) {
      const got = ids((await read(f.store, filter)).items);
      expect(got, JSON.stringify(filter)).not.toContain(f.strangerSolana.id);
    }
  });

  it("with no filter, the read is the plain page read, unchanged; an empty filter is none", async () => {
    const f = await fixture();
    const plain = await f.store.history(WALLET);
    expect(await f.store.history(WALLET, { filter: {} })).toEqual(plain);
    expect(await f.store.history(WALLET, { filter: undefined })).toEqual(plain);
    expect(ids(plain.items)).toEqual([f.sendEth.id, f.solanaSend.id, f.solanaDeposit.id, f.coinDeposit.id, f.message.id, f.toMe.id]);
  });

  it("a wallet under the window gets the exact answer in one read: its matches and no next", async () => {
    const f = await fixture();
    const page = await read(f.store, { from: ROME });
    expect(page.nextCursor).toBeNull();
    expect((await read(f.store, { from: 4242 }))).toEqual({ items: [], nextCursor: null });
  });

  it("page 2 of a filtered list has no gap and no repeat, over both sides and the merge, and ends with null", async () => {
    const store = await setup();
    // 14 rows of the wallet: the ones it acts on and the ones addressed to it, every third one to X Layer.
    const rows: Transfer[] = [];
    for (let i = 0; i < 14; i++) {
      const mine = i % 2 === 0;
      rows.push(await put(store, 100 + i, { ...romeSend, destinationNetwork: i % 3 === 0 ? 39 : 0, userAddress: mine ? WALLET : OTHER, recipientAddress: WALLET }));
    }
    const expected = rows.filter((r) => r.destinationNetwork === 39).map((r) => r.id);
    expect(expected.length).toBeGreaterThan(3);
    // Every page size and window, down to windows smaller than a page: the matches come out once each, newest first.
    for (const [limit, window] of [[2, 100], [2, 3], [1, 4], [3, 5], [5, 2], [50, 7]] as const) {
      const got: string[] = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 60; guard++) {
        const page: Awaited<ReturnType<typeof store.history>> = await store.history(WALLET, { filter: { to: 39 }, limit, window, ...(cursor && { cursor }) });
        got.push(...ids(page.items));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      expect(got, `limit ${limit}, window ${window}`).toEqual(expected);
    }
  });

  it("a page whose window holds no match returns no rows and a next, which looks at the next window; a full page of matches returns its last row as next", async () => {
    const store = await setup();
    const rows: Transfer[] = [];
    for (let i = 0; i < 10; i++) rows.push(await put(store, 200 + i, { ...romeSend, destinationNetwork: i >= 7 ? 39 : 0 }));
    // The window is the newest 4 rows (none to X Layer): nothing matches, and the next is the 4th row's position.
    const first = await store.history(WALLET, { filter: { to: 39 }, window: 4 });
    expect(first.items).toEqual([]);
    expect(first.nextCursor).not.toBeNull();
    // The next window (rows 5 to 8) holds the row 8 (index 7).
    const second = await store.history(WALLET, { filter: { to: 39 }, window: 4, cursor: first.nextCursor });
    expect(ids(second.items)).toEqual([rows[7]!.id]);
    expect(second.nextCursor).not.toBeNull();
    // A page that matched more than its limit: next is the last returned row, not the end of the window.
    const wide = await store.history(WALLET, { filter: { to: 0 }, limit: 2, window: 9 });
    expect(ids(wide.items)).toEqual([rows[0]!.id, rows[1]!.id]);
    const afterTwo = await store.history(WALLET, { filter: { to: 0 }, limit: 2, window: 9, cursor: wide.nextCursor });
    expect(ids(afterTwo.items)).toEqual([rows[2]!.id, rows[3]!.id]);
  });

  it(`at the real window (${FILTER_WINDOW}): a match older than the newest ${FILTER_WINDOW} rows is found by the next page, and the page before says "keep looking"`, async () => {
    const store = await setup();
    // 1,100 rows one second apart (origin network 88, so no deposit count collides): the 100 oldest are to X Layer, the 1,000 newest to Ethereum.
    await db.pool().query(
      `INSERT INTO transfers (direction, origin_network, destination_network, deposit_count, user_address, recipient_address, token_origin_network, token_address, amount, source_tx_hash, status, created_at, updated_at)
       SELECT 'out', 88, CASE WHEN n <= 100 THEN 39 ELSE 0 END, n, $1, $1, 88, '0x0', 1000, '0x' || n, 'received', '2026-03-01'::timestamptz + n * interval '1 second', '2026-03-01'::timestamptz + n * interval '1 second'
       FROM generate_series(1, ${FILTER_WINDOW + 100}) AS n`,
      [WALLET],
    );
    const first = await store.history(WALLET, { filter: { to: 39 } });
    expect(first.items).toEqual([]);
    expect(first.nextCursor).not.toBeNull();
    const second = await store.history(WALLET, { filter: { to: 39 }, limit: 50, cursor: first.nextCursor });
    expect(second.items).toHaveLength(50);
    expect(second.items.every((t) => t.destinationNetwork === 39)).toBe(true);
    // 100 matches: 50 on this page, and the 51st read makes the last returned row the next.
    expect(second.nextCursor).not.toBeNull();
    const third = await store.history(WALLET, { filter: { to: 39 }, limit: 50, cursor: second.nextCursor });
    expect(third.items).toHaveLength(50);
    expect(new Set([...ids(second.items), ...ids(third.items)]).size).toBe(100);
    // The window of this page held fewer than FILTER_WINDOW rows, so it is the end.
    expect(third.nextCursor).toBeNull();
    // The newest rows are ordinary: a filter that matches them returns the first page at once.
    const newest = await store.history(WALLET, { filter: { to: 0 }, limit: 20 });
    expect(newest.items).toHaveLength(20);
    expect(newest.nextCursor).not.toBeNull();
  });

  it("a stored cursor from another filter is only a position: it pages the same way", async () => {
    const f = await fixture();
    const plain = await f.store.history(WALLET, { limit: 2 });
    const filtered = await read(f.store, { from: 0 }, { cursor: plain.nextCursor });
    expect(ids(filtered.items)).toEqual([f.solanaDeposit.id, f.message.id].filter((id) => !ids(plain.items).includes(id)));
  });
});
