// The index of tokens on a Rome chain that are bridge copies of a foreign token (the "token on Rome" tab of Add a token): the bridge's NewWrappedToken events, read in windows with a saved position up to the chain's
// finalized block only (a finalized block cannot be replaced, so nothing is read again), each candidate confirmed against the bridge's mapping and the factory's setup state. Chains are stubs; Postgres is real.
import { keccak256, toBytes, zeroAddress, type Abi, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { createRomeTokenStore, type RomeScope } from "../src/api/rometokens.js";
import { bridgeEventsAbi } from "../src/routes/abis.js";
import { LOG_WINDOW, tokenKeyOf } from "../src/routes/foreign.js";
import { createRomeTokenIndex } from "../src/routes/romeindex.js";
import type { RouteReads } from "../src/routes/reader.js";
import { migrateUp } from "../src/db/migrate.js";
import { ADAPTER, BRIDGE, FACTORY, OTHER, ROME_ID, claimed, fakeChain, newWrappedLog, originOf, wrappedOf, type Chain } from "./rome-token-helpers.js";
import { haveServices, useTestDb } from "./helpers.js";

const SCOPE: RomeScope = { networkId: ROME_ID, key: `${BRIDGE}:${FACTORY}` };
const NOW = Date.UTC(2026, 10, 4, 12, 0, 0);

describe("the event the index reads", () => {
  it("is the bridge's NewWrappedToken, as agglayer-contracts at the pin declares it", () => {
    const abi = bridgeEventsAbi.find((e) => e.type === "event" && e.name === "NewWrappedToken");
    expect(abi?.inputs.map((i) => `${i.type} ${i.name}`)).toEqual(["uint32 originNetwork", "address originTokenAddress", "address wrappedTokenAddress", "bytes metadata"]);
    expect(abi?.inputs.some((i) => "indexed" in i && i.indexed)).toBe(false);
    // AgglayerBridge.sol:147: the topic is the hash of this signature, and nothing else is a topic.
    expect(newWrappedLog(1, 1).topics).toEqual([keccak256(toBytes("NewWrappedToken(uint32,address,address,bytes)"))]);
  });
});

describe.skipIf(!haveServices)("the index of tokens on a Rome chain without a Solana path", () => {
  const db = useTestDb();
  const setup = async (count: number, over: Partial<Chain> = {}, opts: { fromBlock?: number; maxBatches?: number; maxChecks?: number; now?: () => number; book?: boolean } = {}) => {
    await migrateUp(db.pool());
    const world = fakeChain(count, over);
    const store = createRomeTokenStore(db.pool());
    const events: { event: string; fields?: Record<string, unknown> | undefined }[] = [];
    const make = (clock?: () => number) => createRomeTokenIndex({
      store, reads: world.reads, read: world.read, romeNetworkId: ROME_ID, bridge: async () => BRIDGE, factory: FACTORY, fromBlock: opts.fromBlock ?? 0,
      now: clock ?? opts.now ?? (() => NOW), log: (event, fields) => events.push({ event, fields }),
      ...(opts.book && { book: true }), ...(opts.maxBatches !== undefined && { maxBatches: opts.maxBatches }), ...(opts.maxChecks !== undefined && { maxChecks: opts.maxChecks }),
    });
    const all = async () => (await store.page(SCOPE, { states: ["unchecked", "eligible", "pending", "set_up", "remapped", "unmapped"], limit: 1000 })).map((r) => ({ wrapped: r.wrapped, state: r.state }));
    const stateOf = async (n: number) => (await all()).find((r) => r.wrapped === wrappedOf(n))?.state;
    return { ...world, store, make, index: make(), events, all, stateOf };
  };
  const reset = async () => {
    await migrateUp(db.pool());
    await db.pool().query("TRUNCATE rome_tokens, rome_scan");
  };

  it("reads the bridge's events from the configured block in windows of at most LOG_WINDOW (1,000,000) blocks, saves the position, and lists each token once confirmed, with the name, symbol and decimals the event carries", async () => {
    await reset();
    const head = 2 * LOG_WINDOW + 120_000;
    const t = await setup(0, { head });
    claimed(t.chain, 1, 10, 0, { name: "Chainlink", symbol: "LINK", decimals: 18, network: 0 });
    claimed(t.chain, 2, LOG_WINDOW + 70_000, 3, { name: "USD Coin", symbol: "USDC", decimals: 6, network: 11155111 });
    claimed(t.chain, 3, 5, 0);
    await t.index.refresh();
    expect(t.chain.ranges[0]![0]).toBe(0);
    expect(t.chain.ranges.every(([a, b]) => b - a + 1 <= LOG_WINDOW)).toBe(true);
    expect(t.chain.ranges).toHaveLength(3);
    expect(t.chain.ranges.at(-1)![1]).toBe(head);
    expect((await t.store.checkpoint(SCOPE))?.next).toBe(head + 1);
    const rows = await t.store.page(SCOPE, { states: ["eligible"], limit: 10 });
    expect(rows.map((r) => [r.wrapped, r.originNetwork, r.originToken, r.name, r.symbol, r.decimals, r.state])).toEqual([
      [wrappedOf(2), 11155111, originOf(2), "USD Coin", "USDC", 6, "eligible"],
      [wrappedOf(1), 0, originOf(1), "Chainlink", "LINK", 18, "eligible"],
      [wrappedOf(3), 0, originOf(3), "Token 3", "T3", 18, "eligible"],
    ]);
  });

  it("starts at the configured bridge block, never at the factory's", async () => {
    await reset();
    const t = await setup(0, { head: 400 }, { fromBlock: 250 });
    claimed(t.chain, 1, 100);
    claimed(t.chain, 2, 300);
    await t.index.refresh();
    expect(t.chain.ranges[0]![0]).toBe(250);
    expect((await t.all()).map((r) => r.wrapped)).toEqual([wrappedOf(2)]);
  });

  it("reads in windows of the chain's own cap: a proxy that answers 12,000 blocks at most is read 12,000 at a time", async () => {
    await reset();
    const world = fakeChain(0, { head: 50_000, window: 12_000 });
    claimed(world.chain, 1, 10);
    claimed(world.chain, 2, 49_000);
    const store = createRomeTokenStore(db.pool());
    const index = createRomeTokenIndex({ store, reads: world.reads, read: world.read, romeNetworkId: ROME_ID, bridge: async () => BRIDGE, factory: FACTORY, fromBlock: 0, now: () => NOW, logWindow: 12_000, log: () => undefined });
    await index.refresh();
    expect(world.chain.ranges).toHaveLength(5);
    expect(world.chain.ranges.every(([a, b]) => b - a + 1 <= 12_000)).toBe(true);
    expect((await store.checkpoint(SCOPE))?.next).toBe(50_001);
    expect((await store.page(SCOPE, { states: ["eligible"], limit: 10 })).map((r) => r.wrapped)).toEqual([wrappedOf(2), wrappedOf(1)]);
  });

  it("a restart carries on from the saved position and reads nothing twice", async () => {
    await reset();
    const t = await setup(3);
    await t.index.refresh();
    expect(await t.all()).toHaveLength(3);
    t.chain.ranges.length = 0;
    claimed(t.chain, 4, 400);
    t.chain.head = 450;
    const restarted = t.make(); // a new process over the same Postgres
    await restarted.refresh();
    expect(t.chain.ranges).toEqual([[351, 450]]);
    expect((await t.all()).map((r) => r.wrapped).sort()).toEqual([1, 2, 3, 4].map(wrappedOf).sort());
  });

  it("a window refused inside a batch keeps the windows read before it: the position and their tokens are saved, and the next run resumes at the refused window", async () => {
    await reset();
    const t = await setup(0, { head: 5 * LOG_WINDOW - 1 });
    claimed(t.chain, 1, 10);
    claimed(t.chain, 2, 3 * LOG_WINDOW + 5);
    // Five windows in one batch: the fourth and fifth are refused.
    t.chain.failLogsAfter = 3;
    await expect(t.index.refresh()).rejects.toThrow();
    expect((await t.store.checkpoint(SCOPE))?.next).toBe(3 * LOG_WINDOW);
    expect((await t.all()).map((r) => r.wrapped)).toEqual([wrappedOf(1)]);
    t.chain.failLogsAfter = null;
    t.chain.ranges.length = 0;
    await t.index.refresh();
    expect(t.chain.ranges[0]![0]).toBe(3 * LOG_WINDOW);
    expect((await t.all()).map((r) => r.wrapped).sort()).toEqual([wrappedOf(1), wrappedOf(2)].sort());
  });

  it("a read that fails part way keeps what was saved and the next run resumes there", async () => {
    await reset();
    const t = await setup(0, { head: 9 * LOG_WINDOW });
    claimed(t.chain, 1, 10);
    claimed(t.chain, 2, 8 * LOG_WINDOW);
    // The first batch is six windows; the second batch fails.
    t.chain.failLogsAfter = 6;
    await expect(t.index.refresh()).rejects.toThrow();
    expect((await t.store.checkpoint(SCOPE))?.next).toBe(6 * LOG_WINDOW);
    expect((await t.all()).map((r) => r.wrapped)).toEqual([wrappedOf(1)]);
    expect((await t.store.checkpoint(SCOPE))?.caughtUpAt).toBeNull();
    t.chain.failLogsAfter = null;
    t.chain.ranges.length = 0;
    await t.index.refresh();
    expect(t.chain.ranges[0]![0]).toBe(6 * LOG_WINDOW);
    expect((await t.all()).map((r) => r.wrapped).sort()).toEqual([wrappedOf(1), wrappedOf(2)].sort());
    expect((await t.store.checkpoint(SCOPE))?.caughtUpAt).not.toBeNull();
  });

  it("one run reads a bounded number of batches, and says it has not caught up until the position reaches the chain", async () => {
    await reset();
    const head = 14 * LOG_WINDOW;
    const t = await setup(0, { head }, { maxBatches: 2 });
    claimed(t.chain, 1, 10);
    claimed(t.chain, 2, head - 5);
    await t.index.refresh();
    // Two batches of six windows.
    expect(t.chain.ranges).toHaveLength(12);
    expect((await t.store.checkpoint(SCOPE))).toMatchObject({ next: 12 * LOG_WINDOW, caughtUpAt: null });
    expect(await t.all()).toHaveLength(1);
    await t.index.refresh();
    expect((await t.store.checkpoint(SCOPE))?.next).toBe(head + 1);
    expect((await t.store.checkpoint(SCOPE))?.caughtUpAt).not.toBeNull();
    expect(await t.all()).toHaveLength(2);
  });

  it("a duplicate event, in one read or in two, is one row", async () => {
    await reset();
    const t = await setup(1);
    t.chain.logs.push({ ...t.chain.logs[0]! }); // the node gave the same log twice
    await t.index.refresh();
    expect(await t.all()).toHaveLength(1);
    // The position is lost (a restore from an old backup): the same events are read again.
    await db.pool().query("UPDATE rome_scan SET next_block = 0");
    await t.make().refresh();
    expect(await t.all()).toHaveLength(1);
    expect(await t.stateOf(1)).toBe("eligible");
  });

  it("an event that names the zero token is left out and said", async () => {
    await reset();
    const t = await setup(0, { head: 500 });
    claimed(t.chain, 1, 10);
    t.chain.logs.push(newWrappedLog(3, 30, 0, { token: zeroAddress }));
    await t.index.refresh();
    expect((await t.all()).map((r) => r.wrapped)).toEqual([wrappedOf(1)]);
    expect(t.events.map((e) => e.event)).toContain("rome token index: event skipped");
  });

  it("an event that does not decode fails the run and does not move the position, so the next run reads it again and no token is lost", async () => {
    await reset();
    const t = await setup(0, { head: 500 });
    claimed(t.chain, 1, 10);
    t.chain.logs.push(newWrappedLog(2, 20, 0, { metadata: "0x1234" }));
    await expect(t.index.refresh()).rejects.toThrow();
    expect(await t.store.checkpoint(SCOPE)).toBeNull();
    // The node gives the event whole on the next read.
    t.chain.logs.pop();
    claimed(t.chain, 2, 20);
    await t.index.refresh();
    expect((await t.all()).map((r) => r.wrapped).sort()).toEqual([wrappedOf(1), wrappedOf(2)].sort());
    expect((await t.store.checkpoint(SCOPE))?.caughtUpAt).not.toBeNull();
  });

  it("an event read again leaves the row, its state and its last check as they are", async () => {
    await reset();
    const t = await setup(0, { head: 150 });
    const row = { wrapped: wrappedOf(1), originNetwork: 0, originToken: originOf(1), name: "Same", symbol: "SAME", decimals: 18, block: 100, index: 0 };
    await t.store.add(SCOPE, [row], 151);
    await t.store.settle(SCOPE, wrappedOf(1), "pending", new Date(NOW));
    await t.store.add(SCOPE, [row], 151);
    expect((await t.store.page(SCOPE, { states: ["pending"], limit: 5 }))[0]).toMatchObject({ state: "pending", name: "Same" });
    expect((await t.store.due(SCOPE, 5))[0]!.checkedAt?.getTime()).toBe(NOW);
    expect(await t.all()).toHaveLength(1);
  });

  it("makes forward progress whatever the window: with a window of 8 blocks every run moves the position on and it reaches the head", async () => {
    await reset();
    const head = 3_000;
    const world = fakeChain(0, { head, window: 8 });
    claimed(world.chain, 1, 5);
    claimed(world.chain, 2, 2_990);
    const store = createRomeTokenStore(db.pool());
    const index = createRomeTokenIndex({ store, reads: world.reads, read: world.read, romeNetworkId: ROME_ID, bridge: async () => BRIDGE, factory: FACTORY, fromBlock: 0, now: () => NOW, logWindow: 8, log: () => undefined });
    let last = 0;
    for (let run = 0; run < 12; run++) {
      await index.refresh();
      const next = (await store.checkpoint(SCOPE))!.next;
      expect(next).toBeGreaterThan(last);
      last = next;
      if (next > head) break;
    }
    expect(last).toBe(head + 1);
    expect((await store.page(SCOPE, { states: ["eligible"], limit: 10 })).map((r) => r.wrapped)).toEqual([wrappedOf(2), wrappedOf(1)]);
    expect((await store.checkpoint(SCOPE))?.caughtUpAt).not.toBeNull();
  });

  describe("follows the finalized block", () => {
    it("never reads past the finalized block: a token above it waits, and the position stops there", async () => {
      await reset();
      const t = await setup(0, { head: 1_000, finalized: 600 });
      claimed(t.chain, 1, 500);
      claimed(t.chain, 2, 700); // in a block that is not final yet
      await t.index.refresh();
      expect(t.chain.ranges.length).toBeGreaterThan(0);
      expect(Math.max(...t.chain.ranges.map(([, to]) => to))).toBe(600);
      expect((await t.store.checkpoint(SCOPE))?.next).toBe(601);
      expect((await t.all()).map((r) => r.wrapped)).toEqual([wrappedOf(1)]);
      // Caught up with what is final: the list is complete for it.
      expect((await t.store.checkpoint(SCOPE))?.caughtUpAt).not.toBeNull();
      // The block of token 2 becomes final: the next run reads on from 601, and only from there.
      t.chain.ranges.length = 0;
      t.chain.finalized = 800;
      await t.make().refresh();
      expect(t.chain.ranges).toEqual([[601, 800]]);
      expect((await t.all()).map((r) => r.wrapped).sort()).toEqual([wrappedOf(1), wrappedOf(2)].sort());
    });

    it("reads the finalized block once a run, however many windows, and never asks for the latest block", async () => {
      await reset();
      const t = await setup(0, { head: 9 * LOG_WINDOW, finalized: 8 * LOG_WINDOW });
      claimed(t.chain, 1, 10);
      await t.index.refresh();
      expect(t.chain.ranges.length).toBeGreaterThan(6);
      expect(t.chain.finalizedAsked).toBe(1);
      expect(t.chain.latestAsked).toBe(0);
    });

    it("a finalized block below the saved position reads nothing and moves nothing back", async () => {
      await reset();
      const t = await setup(0, { head: 500, finalized: 500 });
      claimed(t.chain, 1, 100);
      await t.index.refresh();
      t.chain.ranges.length = 0;
      t.chain.finalized = 400; // a proxy that answers from a node a little behind
      await t.make().refresh();
      expect(t.chain.ranges).toEqual([]);
      expect((await t.store.checkpoint(SCOPE))?.next).toBe(501);
      expect(await t.stateOf(1)).toBe("eligible");
    });

    it("a node that refuses the finalized tag gives no progress and no read of any logs, records the error, and the list is not ready; the latest block is never a fallback", async () => {
      await reset();
      const t = await setup(2, { finalizedRefused: true });
      await expect(t.index.refresh()).rejects.toThrow(/finalized/);
      expect(t.chain.ranges).toEqual([]);
      expect(t.chain.latestAsked).toBe(0);
      expect(await t.all()).toHaveLength(0);
      const saved = await t.store.checkpoint(SCOPE);
      expect(saved).toMatchObject({ next: 0, caughtUpAt: null });
      expect(saved?.error).toMatch(/finalized/);
    });

    it("after a refusal before any batch, the first read starts at the configured block, not at 0", async () => {
      await reset();
      const t = await setup(0, { finalizedRefused: true, head: 6_000 }, { fromBlock: 5_000 });
      claimed(t.chain, 1, 5_500);
      await expect(t.index.refresh()).rejects.toThrow(/finalized/);
      t.chain.finalizedRefused = false;
      await t.make().refresh();
      expect(t.chain.ranges[0]![0]).toBe(5_000);
      expect((await t.store.checkpoint(SCOPE))?.next).toBe(6_001);
      expect(await t.stateOf(1)).toBe("eligible");
    });

    it("a list that was ready is not ready while the tag is refused, keeps its position and its tokens, and is ready again once the node answers", async () => {
      await reset();
      const t = await setup(2);
      await t.index.refresh();
      expect((await t.store.checkpoint(SCOPE))).toMatchObject({ next: 251, error: null });
      expect((await t.store.checkpoint(SCOPE))?.caughtUpAt).not.toBeNull();
      t.chain.finalizedRefused = true;
      t.chain.ranges.length = 0;
      await expect(t.make().refresh()).rejects.toThrow(/finalized/);
      expect(t.chain.ranges).toEqual([]);
      expect(await t.store.checkpoint(SCOPE)).toMatchObject({ next: 251, caughtUpAt: null, error: expect.stringMatching(/finalized/) });
      expect(await t.all()).toHaveLength(2);
      t.chain.finalizedRefused = false;
      await t.make().refresh();
      expect(await t.store.checkpoint(SCOPE)).toMatchObject({ next: 251, error: null });
      expect((await t.store.checkpoint(SCOPE))?.caughtUpAt).not.toBeNull();
    });

    it("a node that does not answer at all (not a refusal) fails the run and leaves a ready list as it was", async () => {
      await reset();
      const t = await setup(2);
      await t.index.refresh();
      t.chain.down = true;
      await expect(t.make().refresh()).rejects.toThrow();
      expect(await t.store.checkpoint(SCOPE)).toMatchObject({ next: 251, error: null });
      expect((await t.store.checkpoint(SCOPE))?.caughtUpAt).not.toBeNull();
    });
  });

  it("confirms each candidate against the bridge and the factory: eligible, pending, set up, or remapped", async () => {
    await reset();
    const t = await setup(6);
    const key = (n: number) => tokenKeyOf(0, originOf(n));
    // 2: the factory set it up and the bridge maps it to the adapter.
    t.chain.adapters.set(key(2), ADAPTER);
    t.chain.mapped.set(key(2), ADAPTER);
    // 3: a setup was begun a minute ago.
    t.chain.pending.set(key(3), { adapter: ADAPTER, override: false, since: NOW / 1000 - 60 });
    // 4: a setup the owner began (the owner finishes it), however old.
    t.chain.pending.set(key(4), { adapter: ADAPTER, override: true, since: NOW / 1000 - 10 * 86_400 });
    // 5: a stranger's begun setup, older than the expiry: the next begin replaces it.
    t.chain.pending.set(key(5), { adapter: ADAPTER, override: false, since: NOW / 1000 - 2 * 86_400 });
    // 6: the bridge maps it to something else, and the factory has no adapter for it.
    t.chain.mapped.set(key(6), OTHER);
    await t.index.refresh();
    expect(await t.stateOf(1)).toBe("eligible");
    expect(await t.stateOf(2)).toBe("set_up");
    expect(await t.stateOf(3)).toBe("pending");
    expect(await t.stateOf(4)).toBe("pending");
    expect(await t.stateOf(5)).toBe("eligible");
    expect(await t.stateOf(6)).toBe("remapped");
  });

  it("in book mode the factory is v2, which has no pendingOverride: a begun setup is pending until its expiry and eligible after, and the read is never made", async () => {
    await reset();
    const t = await setup(3, { failRead: "pendingOverride" }, { book: true });
    const key = (n: number) => tokenKeyOf(0, originOf(n));
    t.chain.pending.set(key(2), { adapter: ADAPTER, override: false, since: NOW / 1000 - 60 });
    t.chain.pending.set(key(3), { adapter: ADAPTER, override: false, since: NOW / 1000 - 2 * 86_400 });
    await t.index.refresh();
    expect(await t.stateOf(1)).toBe("eligible");
    expect(await t.stateOf(2)).toBe("pending");
    expect(await t.stateOf(3)).toBe("eligible");
    expect(t.chain.asked).not.toContain("factory:pendingOverride");
  });

  it("a factory adapter the bridge no longer maps to is remapped, not set up", async () => {
    await reset();
    const t = await setup(1);
    t.chain.adapters.set(tokenKeyOf(0, originOf(1)), ADAPTER);
    t.chain.mapped.set(tokenKeyOf(0, originOf(1)), OTHER);
    await t.index.refresh();
    expect(await t.stateOf(1)).toBe("remapped");
  });

  it("a changed mapping is picked up on the next check: eligible becomes set up, pending, then eligible again when the begin is cancelled", async () => {
    await reset();
    let clock = NOW;
    const t = await setup(1, {}, { maxChecks: 5 });
    const index = t.make(() => clock);
    const key = tokenKeyOf(0, originOf(1));
    await index.refresh();
    expect(await t.stateOf(1)).toBe("eligible");
    t.chain.pending.set(key, { adapter: ADAPTER, override: false, since: clock / 1000 });
    clock += 60_000;
    await index.refresh();
    expect(await t.stateOf(1)).toBe("pending");
    t.chain.pending.delete(key);
    clock += 60_000;
    await index.refresh();
    expect(await t.stateOf(1)).toBe("eligible");
    t.chain.adapters.set(key, ADAPTER);
    t.chain.mapped.set(key, ADAPTER);
    clock += 60_000;
    await index.refresh();
    expect(await t.stateOf(1)).toBe("set_up");
  });

  it("a pending setup that goes stale with time becomes eligible again with no event at all", async () => {
    await reset();
    let clock = NOW;
    const t = await setup(1);
    const index = t.make(() => clock);
    t.chain.pending.set(tokenKeyOf(0, originOf(1)), { adapter: ADAPTER, override: false, since: clock / 1000 });
    await index.refresh();
    expect(await t.stateOf(1)).toBe("pending");
    clock += 2 * 86_400_000;
    await index.refresh();
    expect(await t.stateOf(1)).toBe("eligible");
  });

  it("a candidate the bridge does not map now (a node that is behind) is hidden and kept, and listed again once the mapping reads back", async () => {
    await reset();
    const t = await setup(2);
    await t.index.refresh();
    expect(await t.all()).toHaveLength(2);
    t.chain.mapped.delete(tokenKeyOf(0, originOf(1)));
    await t.index.refresh();
    expect(await t.stateOf(1)).toBe("unmapped");
    expect((await t.store.page(SCOPE, { states: ["eligible", "pending"], limit: 10 })).map((r) => r.wrapped)).toEqual([wrappedOf(2)]);
    // The scan is past the event, so only the row kept makes the token come back.
    t.chain.mapped.set(tokenKeyOf(0, originOf(1)), wrappedOf(1));
    await t.index.refresh();
    expect(await t.stateOf(1)).toBe("eligible");
    expect((await t.store.page(SCOPE, { states: ["eligible", "pending"], limit: 10 })).map((r) => r.wrapped).sort()).toEqual([wrappedOf(1), wrappedOf(2)].sort());
  });

  it("a mapping whose wrapped token tells another origin is remapped", async () => {
    await reset();
    const t = await setup(1);
    t.chain.info.set(wrappedOf(1), { network: 5, token: originOf(9) });
    await t.index.refresh();
    expect(await t.stateOf(1)).toBe("remapped");
  });

  it("checks a bounded number of candidates a run, the new ones first and then the longest unchecked", async () => {
    await reset();
    let clock = NOW;
    const t = await setup(5, {}, { maxChecks: 2 });
    const index = t.make(() => clock);
    await index.refresh();
    expect((await t.all()).filter((r) => r.state === "unchecked")).toHaveLength(3);
    const checkedAfter = async () => (await db.pool().query<{ wrapped: string; checked_at: Date | null }>("SELECT wrapped, checked_at FROM rome_tokens ORDER BY wrapped")).rows;
    expect((await checkedAfter()).filter((r) => r.checked_at).length).toBe(2);
    clock += 1000;
    await index.refresh();
    clock += 1000;
    await index.refresh();
    expect((await t.all()).filter((r) => r.state === "unchecked")).toHaveLength(0);
    // A change on token 1 is seen within one rotation: five candidates, two checks a run, three runs.
    t.chain.adapters.set(tokenKeyOf(0, originOf(1)), ADAPTER);
    t.chain.mapped.set(tokenKeyOf(0, originOf(1)), ADAPTER);
    for (let i = 0; i < 3; i++) {
      clock += 1000;
      await index.refresh();
    }
    expect(await t.stateOf(1)).toBe("set_up");
  });

  it("an unchecked candidate is never listed", async () => {
    await reset();
    const t = await setup(2, {}, { maxChecks: 1 });
    await t.index.refresh();
    expect((await t.store.page(SCOPE, { states: ["eligible", "pending"], limit: 10 }))).toHaveLength(1);
  });

  it("a node that fails a confirming read is said, not thrown: the run ends, the rows stay unchecked and are confirmed on the next run", async () => {
    await reset();
    const t = await setup(3);
    t.chain.failRead = "adapterOf";
    await t.index.refresh();
    expect(t.events.map((e) => e.event)).toContain("rome token index: checks not answered, tried again next time");
    expect((await t.all()).every((r) => r.state === "unchecked")).toBe(true);
    expect((await t.store.checkpoint(SCOPE))?.next).toBe(351); // the events were read and kept
    t.chain.failRead = null;
    await t.index.refresh();
    expect((await t.all()).every((r) => r.state === "eligible")).toBe(true);
  });

  it("two runs at once are one run", async () => {
    await reset();
    const t = await setup(2);
    await Promise.all([t.index.refresh(), t.index.refresh(), t.index.refresh()]);
    expect(t.chain.ranges).toHaveLength(1);
  });

  it("does nothing while the factory is not the manager of Rome's bridge, and says so", async () => {
    await reset();
    const t = await setup(2, { factoryBridge: OTHER });
    await t.index.refresh();
    expect(await t.all()).toHaveLength(0);
    expect(t.chain.ranges).toHaveLength(0);
    expect(t.events.map((e) => e.event)).toContain("rome token index: factory is not this bridge's manager");
  });

  it("keeps a bridge's rows apart from another bridge's", async () => {
    await reset();
    const t = await setup(1);
    await t.index.refresh();
    expect(await t.store.page({ networkId: ROME_ID, key: `${OTHER}:${FACTORY}` }, { states: ["eligible"], limit: 10 })).toEqual([]);
    expect(await t.store.checkpoint({ networkId: ROME_ID, key: `${OTHER}:${FACTORY}` })).toBeNull();
  });

  it("strips control characters and caps the length of a name or symbol the token chose", async () => {
    await reset();
    const t = await setup(0, { head: 50 });
    claimed(t.chain, 1, 10, 0, { name: "Bad\u0000 Name‮" + "x".repeat(300), symbol: "A\nB" });
    await t.index.refresh();
    const [row] = await t.store.page(SCOPE, { states: ["eligible"], limit: 1 });
    expect(row!.symbol).toBe("AB");
    expect(row!.name.startsWith("Bad Name")).toBe(true);
    expect(row!.name.length).toBeLessThanOrEqual(128);
    expect(row!.name).not.toMatch(/\p{C}/u);
  });

  describe("two Rome chains", () => {
    // Two Rome chains on one deployment's database. Their bridge and factory addresses are the same on purpose (a worst case: the chains' deploys are alike), so only the network id keeps their rows apart.
    const FIRST = 7;
    const SECOND = 9;
    const twoChains = async () => {
      await reset();
      const a = fakeChain(0, { head: 500 });
      const b = fakeChain(0, { head: 30_000, window: 12_000 }); // the second chain's proxy has a lower cap
      const store = createRomeTokenStore(db.pool());
      const events: { event: string; fields?: Record<string, unknown> | undefined }[] = [];
      // One reader for both chains, like the app's: each call goes to the chain its network id names, and an id of neither is an error.
      const on = (id: number) => { if (id === FIRST) return a; if (id === SECOND) return b; throw new Error(`a read of network ${id}, which is neither Rome chain`); };
      const reads: Pick<RouteReads, "logs" | "blockNumber" | "finalizedBlock" | "evmCall"> = {
        blockNumber: (id) => on(id).reads.blockNumber!(id),
        finalizedBlock: (id) => on(id).reads.finalizedBlock!(id),
        logs: (id, q) => on(id).reads.logs!(id, q),
        evmCall: (id, call) => on(id).reads.evmCall(id, call),
      };
      const read = <T>(id: number, to: Hex, abi: Abi, fn: string, args: readonly unknown[]) => on(id).read<T>(id, to, abi, fn, args);
      const indexFor = (networkId: number, logWindow?: number) => createRomeTokenIndex({
        store, reads, read, romeNetworkId: networkId, bridge: async () => BRIDGE, factory: FACTORY, fromBlock: 0, now: () => NOW, log: (event, fields) => events.push({ event, fields }), ...(logWindow && { logWindow }),
      });
      const scope = (networkId: number): RomeScope => ({ networkId, key: `${BRIDGE}:${FACTORY}` });
      const list = async (networkId: number) => (await store.page(scope(networkId), { states: ["unchecked", "eligible", "pending", "set_up", "remapped", "unmapped"], limit: 100 })).map((r) => [r.wrapped, r.state]);
      return { a, b, store, events, first: indexFor(FIRST), second: indexFor(SECOND, 12_000), scope, list };
    };

    it("each chain's tokens, position and caught-up time are its own, even for the same addresses", async () => {
      const t = await twoChains();
      claimed(t.a.chain, 1, 100);
      claimed(t.a.chain, 2, 200);
      claimed(t.b.chain, 1, 300); // the same copy and origin address on the other chain
      claimed(t.b.chain, 3, 400);
      await t.first.refresh();
      expect(await t.list(FIRST)).toEqual([[wrappedOf(2), "eligible"], [wrappedOf(1), "eligible"]]);
      // The second chain has not been read yet: nothing of the first shows there.
      expect(await t.list(SECOND)).toEqual([]);
      expect(await t.store.checkpoint(t.scope(SECOND))).toBeNull();
      await t.second.refresh();
      expect(await t.list(SECOND)).toEqual([[wrappedOf(3), "eligible"], [wrappedOf(1), "eligible"]]);
      expect(await t.store.checkpoint(t.scope(FIRST))).toMatchObject({ next: 501 });
      expect(await t.store.checkpoint(t.scope(SECOND))).toMatchObject({ next: 30_001 });
      // Each chain's events were read from its own node, to its own head and in its own window.
      expect(t.a.chain.ranges.at(-1)![1]).toBe(500);
      expect(t.b.chain.ranges.at(-1)![1]).toBe(30_000);
      expect(t.b.chain.ranges.every(([x, y]) => y - x + 1 <= 12_000)).toBe(true);
    });

    it("a change on one chain (set up, remapped, unmapped) never touches the same token on the other", async () => {
      const t = await twoChains();
      claimed(t.a.chain, 1, 100);
      claimed(t.a.chain, 2, 150);
      claimed(t.b.chain, 1, 100);
      claimed(t.b.chain, 2, 150);
      await t.first.refresh();
      await t.second.refresh();
      // On the first chain token 1 is set up, token 2 loses its mapping altogether (hidden, kept).
      t.a.chain.adapters.set(tokenKeyOf(0, originOf(1)), ADAPTER);
      t.a.chain.mapped.set(tokenKeyOf(0, originOf(1)), ADAPTER);
      t.a.chain.mapped.delete(tokenKeyOf(0, originOf(2)));
      await t.first.refresh();
      expect(await t.list(FIRST)).toEqual([[wrappedOf(2), "unmapped"], [wrappedOf(1), "set_up"]]);
      await t.second.refresh();
      expect(await t.list(SECOND)).toEqual([[wrappedOf(2), "eligible"], [wrappedOf(1), "eligible"]]);
    });

    it("each chain reads to its own finalized block, and one chain's refused tag leaves the other's list ready", async () => {
      const t = await twoChains();
      t.a.chain.finalized = 300;
      claimed(t.a.chain, 1, 200);
      claimed(t.a.chain, 2, 400); // not final on the first chain
      claimed(t.b.chain, 1, 200);
      claimed(t.b.chain, 2, 400); // the second chain's head is final
      await t.first.refresh();
      await t.second.refresh();
      expect(await t.list(FIRST)).toEqual([[wrappedOf(1), "eligible"]]);
      expect(await t.list(SECOND)).toEqual([[wrappedOf(2), "eligible"], [wrappedOf(1), "eligible"]]);
      expect(await t.store.checkpoint(t.scope(FIRST))).toMatchObject({ next: 301 });
      expect(await t.store.checkpoint(t.scope(SECOND))).toMatchObject({ next: 30_001 });
      t.a.chain.finalizedRefused = true;
      await expect(t.first.refresh()).rejects.toThrow(/finalized/);
      expect((await t.store.checkpoint(t.scope(FIRST)))?.caughtUpAt).toBeNull();
      expect(await t.store.checkpoint(t.scope(SECOND))).toMatchObject({ error: null });
      expect((await t.store.checkpoint(t.scope(SECOND)))?.caughtUpAt).not.toBeNull();
    });

    it("one chain's failing read stops that chain's run only, and each chain's log lines name the chain", async () => {
      const t = await twoChains();
      claimed(t.a.chain, 1, 100);
      claimed(t.b.chain, 1, 100);
      t.a.chain.logsDown = true;
      await expect(t.first.refresh()).rejects.toThrow();
      await t.second.refresh();
      expect(await t.list(SECOND)).toEqual([[wrappedOf(1), "eligible"]]);
      expect(await t.store.checkpoint(t.scope(FIRST))).toBeNull();
      // A factory that is not the bridge's manager is logged with the chain it was found on.
      t.b.chain.factoryBridge = OTHER;
      await t.second.refresh();
      expect(t.events.find((e) => e.event === "rome token index: factory is not this bridge's manager")?.fields).toMatchObject({ romeNetworkId: SECOND });
    });
  });
});
