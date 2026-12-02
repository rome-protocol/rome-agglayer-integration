import { describe, expect, it } from "vitest";
import { createAddTokenService } from "../src/api/addtoken.js";
import { createAddedTokenStore } from "../src/api/added.js";
import { createMintLogoStore } from "../src/api/mintlogos.js";
import { createRequesterLogoStore } from "../src/api/requester.js";
import { createCache } from "../src/db/cache.js";
import { migrateUp } from "../src/db/migrate.js";
import { createTransferStore } from "../src/transfers/store.js";
import { haveServices, newTransfer, useTestDb } from "./helpers.js";

describe.skipIf(!haveServices)("transfer store", () => {
  const db = useTestDb();
  const setup = async () => {
    await migrateUp(db.pool());
    const cache = createCache(db.redis(), db.prefix());
    return { store: createTransferStore(db.pool(), cache), cache };
  };

  it("inserts once per (origin network, deposit count); a replay is a no-op", async () => {
    const { store } = await setup();
    const input = newTransfer({ depositCount: 777 });
    const first = await store.insert(input);
    const replay = await store.insert({ ...input, amount: "5", sourceTxHash: "0xother" });
    expect(first.created).toBe(true);
    expect(replay.created).toBe(false);
    expect(replay.transfer).toEqual(first.transfer);
    expect(first.transfer).toMatchObject({ status: "sent", amount: "1000000000", needsAttention: false });
    // The same deposit count on another origin network is a different transfer.
    expect((await store.insert({ ...input, originNetwork: 2 })).created).toBe(true);
  });

  it("stamps the sent stage with the deposit's own time when it is given, so a row recorded late still has sent before the later stages", async () => {
    const { store } = await setup();
    const made = new Date(Date.now() - 26 * 60 * 60 * 1000);
    const late = await store.insert(newTransfer({ depositCount: 778, sentAt: made }));
    expect(late.transfer.stages.sent?.at).toBe(made.toISOString());
    // The chain's own time for a later stage is after it, and the record agrees.
    const settled = await store.advance(late.transfer.id, "settled", { at: new Date(made.getTime() + 20 * 60 * 1000) });
    expect(Date.parse(settled!.stages.sent!.at)).toBeLessThan(Date.parse(settled!.stages.settled!.at));
    // The row is closed, so the worker-queue test that counts open rows of a status never sees it.
    await store.advance(late.transfer.id, "received");
    // With no time given it is the time of recording, as it was.
    const now = await store.insert(newTransfer({ depositCount: 779 }));
    expect(Math.abs(Date.parse(now.transfer.stages.sent!.at) - Date.now())).toBeLessThan(60_000);
  });

  it("stores the user address as a lowercase Rome address, and the history lookup matches any casing", async () => {
    const { store } = await setup();
    const { transfer } = await store.insert(newTransfer());
    expect(transfer.recipientAddress).toBe("0xabcdef0000000000000000000000000000000001");
    expect(transfer.userAddress).toBe("0x1111aaaa22223333444455556666777788889999");
    expect((await store.history("0x1111AAAA22223333444455556666777788889999")).items.map((t) => t.id)).toContain(transfer.id);
  });

  it("stores the user address lowercase and refuses anything that is not a Rome address, so a base58 wallet is never stored", async () => {
    const { store } = await setup();
    const { transfer } = await store.insert(newTransfer({ userAddress: "0xABCDEF0000000000000000000000000000000002" }));
    expect(transfer.userAddress).toBe("0xabcdef0000000000000000000000000000000002");
    for (const bad of ["ABCDEF0000000000000000000000000000000002", "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin", "0x1234", ""]) {
      await expect(store.insert(newTransfer({ userAddress: bad })), bad).rejects.toThrow(/user_address/);
      await expect(store.history(bad), bad).rejects.toThrow(/user_address/);
    }
  });

  it("status only moves forward", async () => {
    const { store } = await setup();
    const { transfer } = await store.insert(newTransfer());
    expect((await store.advance(transfer.id, "settled"))?.status).toBe("settled");
    expect(await store.advance(transfer.id, "sent")).toBeNull();
    expect(await store.advance(transfer.id, "settled")).toBeNull();
    expect((await store.advance(transfer.id, "received", { claimTxHash: "0xabc" }))?.claimTxHash).toBe("0xabc");
    expect(await store.advance(transfer.id, "ready_to_claim")).toBeNull();
    expect((await store.get(transfer.id))?.status).toBe("received");
  });

  it("records each stage's transaction and time, in order, and the sent stage at insert", async () => {
    const { store } = await setup();
    const { transfer } = await store.insert(newTransfer({ toSolanaWallet: true }));
    expect(transfer).toMatchObject({ toSolanaWallet: true, stages: { sent: { txHash: transfer.sourceTxHash } } });
    expect(transfer.fromSolanaWallet).toBe(false);
    expect(transfer.bridgeKind).toBe("agglayer");
    expect((await store.insert(newTransfer({ bridgeKind: "cctp" }))).transfer.bridgeKind).toBe("cctp");
    expect((await store.insert(newTransfer({ fromSolanaWallet: true }))).transfer.fromSolanaWallet).toBe(true);
    // The sender's flag is set once, at any status.
    const plain = (await store.insert(newTransfer())).transfer;
    await store.advance(plain.id, "received", { claimTxHash: "0xabc" });
    expect(await store.markFromSolanaWallet(plain.id)).toMatchObject({ fromSolanaWallet: true, status: "received" });
    expect(await store.markFromSolanaWallet(plain.id)).toBeNull();
    expect(await store.markFromSolanaWallet("nope")).toBeNull();
    expect(Date.parse(transfer.stages.sent!.at)).not.toBeNaN();
    const at = new Date("2026-10-30T10:00:00Z");
    const certified = await store.advance(transfer.id, "certified", { txHash: "0xAB", at });
    expect(certified?.stages.certified).toEqual({ txHash: "0xab", at: at.toISOString() });
    const claimed = await store.advance(transfer.id, "claimed", { claimTxHash: "0xCD", extra: { balance: "7" } });
    expect(claimed).toMatchObject({ claimTxHash: "0xcd", stages: { certified: { txHash: "0xab" }, claimed: { txHash: "0xcd", balance: "7" } } });
    expect(await store.advance(transfer.id, "certified")).toBeNull();
    expect((await store.get(transfer.id))?.stages.certified?.txHash).toBe("0xab");
  });

  it("marks a row posted once, only through markPosted: an insert is unposted unless it says posted, and a replay never changes it", async () => {
    const { store } = await setup();
    const recorded = (await store.insert(newTransfer({ depositCount: 4001 }))).transfer;
    expect(recorded.posted).toBe(false);
    const before = recorded.updatedAt;
    const marked = await store.markPosted(recorded.id);
    expect(marked).toMatchObject({ posted: true });
    expect(marked?.updatedAt).toEqual(before); // no change the worker's queue shows
    expect(await store.markPosted(recorded.id)).toBeNull();
    expect(await store.markPosted("nope")).toBeNull();
    const posted = (await store.insert(newTransfer({ depositCount: 4002, posted: true }))).transfer;
    expect(posted.posted).toBe(true);
    expect((await store.insert(newTransfer({ depositCount: 4002 }))).transfer.posted).toBe(true); // a replay by the recorder takes nothing back
    expect((await store.get(posted.id))?.posted).toBe(true);
  });

  it("counts the hot key's sends from the stage records: a claim that landed or reverted (by: worker) since a time, optionally to one recipient, nothing else", async () => {
    const { store } = await setup();
    const ME = "0x00000000000000000000000000000000000000a1";
    const YOU = "0x00000000000000000000000000000000000000a2";
    const mk = async (count: number, to: string) => (await store.insert(newTransfer({ depositCount: count, userAddress: to, recipientAddress: to }))).transfer;
    const landed = await mk(4101, ME);
    const reverted = await mk(4102, ME);
    const byHand = await mk(4103, ME);
    const other = await mk(4104, YOU);
    const old = await mk(4105, ME);
    await store.advance(landed.id, "claimed", { claimTxHash: "0x01", extra: { by: "worker" } });
    await store.advance(reverted.id, "ready_to_claim", { txHash: null, extra: { by: "worker", hash: "0xdead" } });
    await store.advance(byHand.id, "claimed", { claimTxHash: "0x02" }); // the person's own claim: not the worker's
    await store.advance(other.id, "claimed", { claimTxHash: "0x03", extra: { by: "worker" } });
    await store.advance(old.id, "claimed", { claimTxHash: "0x04", at: new Date(Date.now() - 2 * 3_600_000), extra: { by: "worker" } });
    const hour = new Date(Date.now() - 3_600_000);
    expect(await store.workerSends(hour)).toBe(3);
    expect(await store.workerSends(hour, ME)).toBe(2);
    expect(await store.workerSends(hour, ME.toUpperCase().replace("0X", "0x"))).toBe(2);
    expect(await store.workerSends(hour, YOU)).toBe(1);
    expect(await store.workerSends(new Date(Date.now() - 3 * 3_600_000))).toBe(4);
    expect(await store.workerSends(new Date(Date.now() + 60_000))).toBe(0);
    // A row that reverted and was then claimed by the worker after the person left it is two sends.
    await store.advance(reverted.id, "claimed", { claimTxHash: "0x05", extra: { by: "worker" } });
    expect(await store.workerSends(hour, ME)).toBe(3);
  });

  it("keeps a message's leaf type, the hash of its data and the token it is claimed after, and a token has none; the rows of one transaction come back token first", async () => {
    const { store } = await setup();
    const tx = `0x${"ab".repeat(32)}`;
    const dataHash = `0x${"cd".repeat(32)}`;
    const message = await store.insert(newTransfer({ originNetwork: 55, depositCount: 902, sourceTxHash: tx, leafType: 1, dataHash, claimAfter: 901, amount: "0" }));
    const asset = await store.insert(newTransfer({ originNetwork: 55, depositCount: 901, sourceTxHash: tx }));
    expect(message.transfer).toMatchObject({ leafType: 1, dataHash, claimAfter: 901 });
    expect(asset.transfer).toMatchObject({ leafType: 0, dataHash: null, claimAfter: null });
    expect((await store.get(message.transfer.id))).toMatchObject({ leafType: 1, dataHash, claimAfter: 901 });
    expect((await store.bySourceTx(tx.toUpperCase().replace("0X", "0x"))).map((r) => [r.leafType, r.depositCount])).toEqual([[0, 901], [1, 902]]);
    expect(await store.bySourceTx(`0x${"ee".repeat(32)}`)).toEqual([]);
    // a replay of the message changes nothing
    expect((await store.insert(newTransfer({ originNetwork: 55, depositCount: 902, sourceTxHash: tx, leafType: 0 }))).created).toBe(false);
    expect((await store.get(message.transfer.id))?.leafType).toBe(1);
  });

  it("the worker queue returns open rows of one status, oldest touch first, and touch sends a row to the back", async () => {
    const { store } = await setup();
    const a = (await store.insert(newTransfer())).transfer;
    const b = (await store.insert(newTransfer())).transfer;
    await store.advance(a.id, "settled");
    await new Promise((r) => setTimeout(r, 5));
    await store.advance(b.id, "settled");
    await store.advance((await store.insert(newTransfer())).transfer.id, "received");
    expect((await store.workQueue("settled", 10)).map((t) => t.id)).toEqual([a.id, b.id]);
    expect(await store.workQueue("received", 10)).toEqual([]);
    await new Promise((r) => setTimeout(r, 5));
    await store.touch(a.id);
    expect((await store.workQueue("settled", 1)).map((t) => t.id)).toEqual([b.id]);
  });

  it("needs-attention is a flag that the next advance clears", async () => {
    const { store } = await setup();
    const { transfer } = await store.insert(newTransfer());
    expect(await store.markAttention(transfer.id, "claim failed")).toMatchObject({ needsAttention: true, status: "sent" });
    expect(await store.advance(transfer.id, "settled")).toMatchObject({ needsAttention: false, attentionReason: null });
  });

  it("clearAttention takes the flag off a row that stays at its status, and does nothing to a row that is not flagged", async () => {
    const { store } = await setup();
    const { transfer } = await store.insert(newTransfer());
    expect(await store.clearAttention(transfer.id)).toBeNull();
    await store.markAttention(transfer.id, "reads failed");
    expect(await store.clearAttention(transfer.id)).toMatchObject({ needsAttention: false, attentionReason: null, status: "sent" });
    expect(await store.get(transfer.id)).toMatchObject({ needsAttention: false, attentionReason: null });
    expect(await store.clearAttention(transfer.id)).toBeNull();
    expect(await store.clearAttention("not-a-uuid")).toBeNull();
  });

  it("pages a wallet's history newest first, with a stable cursor over equal timestamps", async () => {
    const { store } = await setup();
    const user = "0x00000000000000000000000000000000000000c1";
    const rows = Array.from({ length: 5 }, () => newTransfer({ userAddress: user }));
    for (const r of rows) await store.insert(r);
    await db.pool().query("UPDATE transfers SET created_at = '2026-10-29T10:00:00Z' WHERE user_address = $1 AND deposit_count < $2", [
      user,
      rows[2]!.depositCount,
    ]);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await store.history(user, { limit: 2, cursor });
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map((t) => t.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(await store.history("0x00000000000000000000000000000000000000ee", { limit: 20, cursor: null })).toEqual({ items: [], nextCursor: null });
  });

  it("claimable: a wallet's ready_to_claim rows and its claimed Solana rows, newest first, bounded by the limit", async () => {
    const { store } = await setup();
    const user = "0x00000000000000000000000000000000000000c2";
    const mk = async (status: "ready_to_claim" | "claimed" | "received", toSolanaWallet: boolean, userAddress = user) => {
      const { transfer } = await store.insert(newTransfer({ userAddress, toSolanaWallet }));
      await store.advance(transfer.id, status);
      return transfer.id;
    };
    const a = await mk("ready_to_claim", false);
    const b = await mk("claimed", true);
    await mk("claimed", false);
    await mk("received", true);
    await mk("ready_to_claim", false, "0x00000000000000000000000000000000000000c3");
    await db.pool().query("UPDATE transfers SET created_at = '2026-10-29T10:00:00Z' WHERE id = $1", [a]);
    expect((await store.claimablePage(user, { limit: 10 })).items.map((t) => t.id)).toEqual([b, a]);
    expect((await store.claimablePage(user.toUpperCase().replace("0X", "0x"), { limit: 1 })).items.map((t) => t.id)).toEqual([b]);
    await expect(store.claimablePage("nope", { limit: 1 })).rejects.toThrow(/user_address/);
  });

  it("lists a transfer under the wallet it is addressed to as well as the one that acts on it, once, in both history and claimable, paged by one cursor over both", async () => {
    const { store } = await setup();
    const sender = "0x00000000000000000000000000000000000000d1";
    const receiver = "0x00000000000000000000000000000000000000d2";
    const mk = async (over: Parameters<typeof newTransfer>[0], when: string) => {
      const { transfer } = await store.insert(newTransfer(over));
      await db.pool().query("UPDATE transfers SET created_at = $2 WHERE id = $1", [transfer.id, when]);
      return transfer.id;
    };
    // Three sends out of Rome from `sender` to `receiver` on another chain, one deposit to `receiver` itself, and a stranger's.
    const o1 = await mk({ direction: "out", userAddress: sender, recipientAddress: receiver }, "2026-11-01T10:00:00Z");
    const o2 = await mk({ direction: "out", userAddress: sender, recipientAddress: receiver }, "2026-11-02T10:00:00Z");
    const o3 = await mk({ direction: "out", userAddress: sender, recipientAddress: receiver }, "2026-11-03T10:00:00Z");
    const own = await mk({ direction: "in", userAddress: receiver, recipientAddress: receiver }, "2026-11-04T10:00:00Z");
    await mk({ direction: "out", userAddress: "0x00000000000000000000000000000000000000d3", recipientAddress: "0x00000000000000000000000000000000000000d4" }, "2026-11-05T10:00:00Z");
    expect((await store.history(sender)).items.map((t) => t.id)).toEqual([o3, o2, o1]);
    // The other wallet finds the sends addressed to it, and its own row once (it is both the user and the recipient of that one).
    expect((await store.history(receiver.toUpperCase().replace("0X", "0x"))).items.map((t) => t.id)).toEqual([own, o3, o2, o1]);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await store.history(receiver, { limit: 3, cursor });
      expect(page.items.length).toBeLessThanOrEqual(3);
      seen.push(...page.items.map((t) => t.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual([own, o3, o2, o1]);
    // Claimable: the same rule.
    for (const id of [o1, o3, own]) await store.advance(id, "ready_to_claim");
    expect((await store.claimablePage(receiver, { limit: 10 })).items.map((t) => t.id)).toEqual([own, o3, o1]);
    const first = await store.claimablePage(receiver, { limit: 2 });
    expect(first.items.map((t) => t.id)).toEqual([own, o3]);
    expect(first.nextCursor).not.toBeNull();
    expect(await store.claimablePage(receiver, { limit: 2, cursor: first.nextCursor })).toMatchObject({ items: [{ id: o1 }], nextCursor: null });
    expect((await store.claimablePage(sender, { limit: 10 })).items.map((t) => t.id)).toEqual([o3, o1]);
    await expect(store.history(receiver, { cursor: "not-a-cursor" })).rejects.toThrow(/bad cursor/);
    // A time that Date.parse takes but is not ISO ("1", "Tue") is a bad cursor too, not a database error.
    for (const at of ["1", "Tue"]) await expect(store.history(receiver, { cursor: Buffer.from(JSON.stringify([at, "00000000-0000-4000-8000-000000000001"])).toString("base64url") })).rejects.toThrow(/bad cursor/);
    await expect(store.claimablePage(receiver, { cursor: Buffer.from(JSON.stringify(["x", "y"])).toString("base64url") })).rejects.toThrow(/bad cursor/);
  });

  it("the work queue lists one status at a time, oldest first, and never a received one", async () => {
    const { store } = await setup();
    await db.pool().query("TRUNCATE transfers");
    const a = (await store.insert(newTransfer())).transfer;
    const b = (await store.insert(newTransfer())).transfer;
    const c = (await store.insert(newTransfer())).transfer;
    await store.advance(a.id, "received");
    await store.advance(c.id, "settled");
    const d = (await store.insert(newTransfer())).transfer;
    expect((await store.workQueue("sent", 10)).map((t) => t.id)).toEqual([b.id, d.id]);
    expect((await store.workQueue("settled", 10)).map((t) => t.id)).toEqual([c.id]);
    expect(await store.workQueue("sent", 1)).toHaveLength(1);
    expect(await store.workQueue("received", 10)).toEqual([]);
  });

  it("the work queue can be read for the tokens or for the messages alone, each oldest first", async () => {
    const { store } = await setup();
    await db.pool().query("TRUNCATE transfers");
    const token1 = (await store.insert(newTransfer())).transfer;
    const message1 = (await store.insert(newTransfer({ leafType: 1, dataHash: `0x${"9".repeat(64)}` }))).transfer;
    const token2 = (await store.insert(newTransfer())).transfer;
    const message2 = (await store.insert(newTransfer({ leafType: 1, dataHash: `0x${"9".repeat(64)}` }))).transfer;
    expect((await store.workQueue("sent", 10)).map((t) => t.id)).toEqual([token1.id, message1.id, token2.id, message2.id]);
    expect((await store.workQueue("sent", 10, 0)).map((t) => t.id)).toEqual([token1.id, token2.id]);
    expect((await store.workQueue("sent", 10, 1)).map((t) => t.id)).toEqual([message1.id, message2.id]);
    expect(await store.workQueue("sent", 1, 1)).toHaveLength(1);
    await store.advance(message1.id, "received");
    expect((await store.workQueue("sent", 10, 1)).map((t) => t.id)).toEqual([message2.id]);
    expect(await store.workQueue("received", 10, 1)).toEqual([]);
  });

  describe("Redis copy of the status", () => {
    it("serves a read from Redis for 5 seconds, then from Postgres", async () => {
      const { store } = await setup();
      const { transfer } = await store.insert(newTransfer());
      expect((await store.getStatus(transfer.id))?.status).toBe("sent");
      const key = `${db.prefix()}transfer:status:${transfer.id}`;
      const ttl = await db.redis().ttl(key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(5);
      // A change made behind the store's back is invisible until the copy expires.
      await db.pool().query("UPDATE transfers SET status = 'settled' WHERE id = $1", [transfer.id]);
      expect((await store.getStatus(transfer.id))?.status).toBe("sent");
    });

    it("is invalidated by every write", async () => {
      const { store } = await setup();
      const { transfer } = await store.insert(newTransfer());
      await store.getStatus(transfer.id);
      await store.advance(transfer.id, "settled");
      expect((await store.getStatus(transfer.id))?.status).toBe("settled");
      await store.markAttention(transfer.id, "stuck");
      expect((await store.getStatus(transfer.id))?.needsAttention).toBe(true);
    });

    it("an unknown or malformed id is null, and nothing is cached for it", async () => {
      const { store } = await setup();
      expect(await store.getStatus("not-a-uuid")).toBeNull();
      expect(await store.getStatus("00000000-0000-4000-8000-000000000000")).toBeNull();
      expect(await db.redis().exists(`${db.prefix()}transfer:status:00000000-0000-4000-8000-000000000000`)).toBe(0);
    });

    it("a dead Redis never fails a read or a write", async () => {
      await migrateUp(db.pool());
      const dead = { get: () => Promise.reject(new Error("down")), set: () => Promise.reject(new Error("down")), del: () => Promise.reject(new Error("down")) };
      const store = createTransferStore(db.pool(), createCache(dead as never, "x:"));
      const { transfer } = await store.insert(newTransfer());
      expect((await store.advance(transfer.id, "settled"))?.status).toBe("settled");
      expect((await store.getStatus(transfer.id))?.status).toBe("settled");
    });
  });
});

describe.skipIf(!haveServices)("added token store", () => {
  const db = useTestDb();
  const token = { mint: "Stake11111111111111111111111111111111111111", wrapper: "0xAbCdEf0000000000000000000000000000000009", name: "Foo coin", symbol: "FOO", decimals: 6 };

  it("records a mint once, lowercases the wrapper, and lists oldest first", async () => {
    await migrateUp(db.pool());
    const store = createAddedTokenStore(db.pool(), 2000);
    expect(await store.list()).toEqual([]);
    expect(await store.add(token)).toBe(true);
    expect(await store.add({ ...token, name: "Other", symbol: "OTH" })).toBe(false);
    expect(await store.add({ ...token, mint: "Vote111111111111111111111111111111111111111", symbol: "BAR" })).toBe(true);
    const rows = await store.list();
    expect(rows.map((r) => r.symbol)).toEqual(["FOO", "BAR"]);
    expect(rows[0]).toEqual({ ...token, wrapper: "0xabcdef0000000000000000000000000000000009" });
  });

  it("a re-add of a mint with another wrapper (the factory changed) replaces the row and its strings; the same wrapper again does not", async () => {
    await migrateUp(db.pool());
    const store = createAddedTokenStore(db.pool(), 2000);
    await db.pool().query("TRUNCATE added_tokens");
    const mint = "Vote111111111111111111111111111111111111111";
    expect(await store.add({ ...token, mint })).toBe(true);
    expect(await store.add({ ...token, mint, wrapper: "0xAbCdEf0000000000000000000000000000000010", name: "Foo coin 2", symbol: "FOO2", decimals: 9 })).toBe(true);
    expect(await store.add({ ...token, mint, wrapper: "0xabcdef0000000000000000000000000000000010", symbol: "OTHER" })).toBe(false);
    expect(await store.list()).toEqual([{ mint, wrapper: "0xabcdef0000000000000000000000000000000010", name: "Foo coin 2", symbol: "FOO2", decimals: 9 }]);
    await db.pool().query("TRUNCATE added_tokens");
  });

  it("past the cap the list keeps the newest tokens, oldest first, so a fresh add always shows", async () => {
    await migrateUp(db.pool());
    const store = createAddedTokenStore(db.pool(), 2);
    await db.pool().query("TRUNCATE added_tokens");
    for (const [mint, symbol] of [["CapMintOne", "ONE"], ["CapMintTwo", "TWO"], ["CapMintThree", "THREE"]] as const) {
      await store.add({ ...token, mint, symbol });
      await new Promise((r) => setTimeout(r, 5));
    }
    expect((await store.list()).map((r) => r.symbol)).toEqual(["TWO", "THREE"]);
    await db.pool().query("TRUNCATE added_tokens");
  });

  it("two adds of one mint at once store one row", async () => {
    await migrateUp(db.pool());
    const store = createAddedTokenStore(db.pool(), 2000);
    const results = await Promise.all([store.add({ ...token, mint: "11111111111111111111111111111112" }), store.add({ ...token, mint: "11111111111111111111111111111112" })]);
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it("records a token whose wrapper holds a Metaplex name and symbol padded with NUL: Postgres refuses a NUL, so the padding is stripped first", async () => {
    await migrateUp(db.pool());
    const store = createAddedTokenStore(db.pool(), 2000);
    const mint = "SysvarC1ock11111111111111111111111111111111";
    // Raw rows are refused, as the database always did.
    await expect(store.add({ ...token, mint: "SysvarC1ock11111111111111111111111111111111", name: "Newcoin".padEnd(32, "\0"), symbol: "NEW".padEnd(10, "\0") })).rejects.toMatchObject({ code: "22021" });
    const service = createAddTokenService({
      mints: { get: async () => ({ status: "can_add" }), invalidate: async () => {} } as never,
      wrapperOf: async () => "0xabcdef0000000000000000000000000000000009",
      wrapperInfo: async () => ({ mint, name: "Newcoin".padEnd(32, "\0"), symbol: "NEW".padEnd(10, "\0"), decimals: 6 }),
      tokens: { list: async () => ({ tokens: [], stale: false }), forgetAdded: async () => {} } as never,
      store,
      cache: {} as never,
    });
    const result = await service.record!({ mint });
    expect(result).toMatchObject({ created: true, token: { name: "Newcoin", symbol: "NEW" } });
    expect((await store.list()).find((r) => r.mint === mint)).toMatchObject({ name: "Newcoin", symbol: "NEW" });
  });
});

describe.skipIf(!haveServices)("mint logo store", () => {
  const db = useTestDb();
  const png = { type: "image/png", body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]) };
  const MINT = "Stake11111111111111111111111111111111111111";

  it("keeps a logo once per mint, reads it back byte for byte, and lists the mints that have one", async () => {
    await migrateUp(db.pool());
    const store = createMintLogoStore(db.pool());
    expect(await store.has(MINT)).toBe(false);
    expect(await store.get(MINT)).toBeNull();
    expect(await store.put(MINT, png)).toBe(true);
    expect(await store.put(MINT, { type: "image/gif", body: Buffer.from([1]) })).toBe(false);
    expect(await store.has(MINT)).toBe(true);
    expect(await store.get(MINT)).toEqual(png);
    expect(await store.mints()).toEqual([MINT]);
  });

  it("the table itself refuses an SVG, an empty image and one over 256 KB", async () => {
    await migrateUp(db.pool());
    const store = createMintLogoStore(db.pool());
    await expect(store.put("Vote111111111111111111111111111111111111111", { type: "image/svg+xml", body: Buffer.from("<svg/>") })).rejects.toThrow();
    await expect(store.put("Vote111111111111111111111111111111111111111", { type: "image/png", body: Buffer.alloc(0) })).rejects.toThrow();
    await expect(store.put("Vote111111111111111111111111111111111111111", { type: "image/png", body: Buffer.alloc(256 * 1024 + 1) })).rejects.toThrow();
    expect(await store.put("Vote111111111111111111111111111111111111111", { type: "image/png", body: Buffer.alloc(256 * 1024) })).toBe(true);
  });

  describe("the requester's logos and used-up nonces", () => {
    const ADAPTER = "0x00000000000000000000000000000000000000d1";
    const SIGNER = "0x00000000000000000000000000000000000000c1";
    const png = { type: "image/png", body: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1]) };
    const nonce = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
    const later = () => new Date(Date.now() + 600_000);
    const origin = { network: 0, token: "0x00000000000000000000000000000000000000e1" as const };
    const put = (store: ReturnType<typeof createRequesterLogoStore>, over: Partial<Parameters<typeof store.put>[0]> = {}) => store.put({ adapter: ADAPTER, signer: SIGNER, nonce: nonce(1), expiresAt: later(), origin, logo: png, ...over });

    it("stores a logo and uses its nonce up in one step: the nonce works once, and the logo is kept once per adapter", async () => {
      await migrateUp(db.pool());
      const store = createRequesterLogoStore(db.pool());
      expect(await store.originOf(ADAPTER)).toBeNull();
      expect(await put(store)).toBe("stored");
      expect(await store.originOf(ADAPTER)).toEqual(origin);
      expect(await store.typeOf(ADAPTER)).toBe("image/png");
      expect(await store.get(ADAPTER)).toEqual(png);
      expect(await put(store)).toBe("nonce_used");
      // A second image for the adapter is refused and its nonce is not used up: the step rolled back.
      expect(await put(store, { nonce: nonce(2), logo: { type: "image/gif", body: Buffer.from([1]) } })).toBe("exists");
      expect(await put(store, { nonce: nonce(2), adapter: "0x00000000000000000000000000000000000000d2" })).toBe("stored");
      // The same nonce from another signer is another nonce.
      expect(await put(store, { signer: "0x00000000000000000000000000000000000000c2", adapter: "0x00000000000000000000000000000000000000d3" })).toBe("stored");
      expect((await store.get(ADAPTER))?.type).toBe("image/png");
    });

    it("uses a nonce once and keeps one logo per adapter when requests race: exactly one wins, and a refused one leaves no nonce behind", async () => {
      await migrateUp(db.pool());
      const store = createRequesterLogoStore(db.pool());
      const racer = { signer: "0x00000000000000000000000000000000000000ca" };
      const a = "0x00000000000000000000000000000000000000da";
      const b = "0x00000000000000000000000000000000000000db";
      // The same nonce for two adapters.
      expect((await Promise.all([put(store, { ...racer, adapter: a }), put(store, { ...racer, adapter: b })])).sort()).toEqual(["nonce_used", "stored"]);
      // Two nonces for one adapter.
      const c = "0x00000000000000000000000000000000000000dc";
      expect((await Promise.all([put(store, { ...racer, adapter: c, nonce: nonce(7) }), put(store, { ...racer, adapter: c, nonce: nonce(8) })])).sort()).toEqual(["exists", "stored"]);
      const used = (await db.pool().query("SELECT nonce FROM logo_nonces WHERE signer = $1 ORDER BY nonce", [racer.signer])).rows.map((r) => r.nonce);
      expect(used).toHaveLength(2);
      expect(used[0]).toBe(nonce(1));
      expect([nonce(7), nonce(8)]).toContain(used[1]);
    });

    it("forgets a nonce once its signature has expired, and the table refuses an SVG, an empty image, one over 256 KB and an adapter in capitals", async () => {
      await migrateUp(db.pool());
      const store = createRequesterLogoStore(db.pool());
      const other = { signer: "0x00000000000000000000000000000000000000c9" };
      expect(await put(store, { ...other, adapter: "0x00000000000000000000000000000000000000d4", expiresAt: new Date(Date.now() - 1000) })).toBe("stored");
      expect((await db.pool().query("SELECT 1 FROM logo_nonces WHERE signer = $1", [other.signer])).rowCount).toBe(1);
      expect(await put(store, { ...other, adapter: "0x00000000000000000000000000000000000000d5", nonce: nonce(5) })).toBe("stored");
      expect((await db.pool().query("SELECT nonce FROM logo_nonces WHERE signer = $1", [other.signer])).rows.map((r) => r.nonce)).toEqual([nonce(5)]);
      for (const bad of [{ type: "image/svg+xml", body: Buffer.from("<svg/>") }, { type: "image/png", body: Buffer.alloc(0) }, { type: "image/png", body: Buffer.alloc(256 * 1024 + 1) }]) {
        await expect(put(store, { ...other, adapter: "0x00000000000000000000000000000000000000d6", nonce: nonce(9), logo: bad })).rejects.toThrow();
      }
      await expect(put(store, { ...other, adapter: "0x00000000000000000000000000000000000000D7", nonce: nonce(9) })).rejects.toThrow();
      // Each refusal rolled back with its nonce: the same nonce still works.
      expect(await put(store, { ...other, adapter: "0x00000000000000000000000000000000000000d6", nonce: nonce(9) })).toBe("stored");
    });
  });
});
