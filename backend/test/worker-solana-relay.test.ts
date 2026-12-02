import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, parseAbiParameters, zeroAddress, type Abi, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { tokenKeyOf } from "../src/routes/foreign.js";
import { workerFactoryAbi, workerFactoryV6Abi } from "../src/worker/abis.js";
import type { RelayGaveUp } from "../src/db/relaygaveup.js";
import { createSetupFinisher, RELAY_REFUSED_RECHECK_MS } from "../src/worker/finisher.js";

// AGGLAYER_SOLANA_SETUP_RELAY: the worker's key sends finish for a setup a Solana wallet began, only while the fee covers the cost, with a limit of tries, never a name, never an EVM wallet's setup.
const ROME = 7;
const FACTORY = "0x00000000000000000000000000000000000000f5" as Hex;
const SOL_WALLET = "0x00000000000000000000000000000000000000a1" as Hex;
const EVM_WALLET = "0x00000000000000000000000000000000000000e2" as Hex;
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Hex;
const T1 = addr(0x71);
const T2 = addr(0x72);
const AD1 = addr(0xad01);
const AD2 = addr(0xad02);
const PAID = 120_000_000n;

interface Setup { pending: Hex; adapterOf: Hex; named: boolean; verified: boolean }
interface Log { topics: Hex[]; data: Hex; block: number; index: number; tx: Hex }
function chain() {
  const setups = new Map<Hex, Setup>();
  const logs: Log[] = [];
  const state = { head: 1000, n: 0 };
  const setup = (network: number, origin: Hex): Setup => {
    const k = tokenKeyOf(network, origin);
    if (!setups.has(k)) setups.set(k, { pending: zeroAddress, adapterOf: zeroAddress, named: false, verified: false });
    return setups.get(k)!;
  };
  /** A begin: a Solana wallet's takes lamports, an EVM wallet's takes USDC; `fee: false` is a begin of a token whose fee was paid before. */
  function begin(o: { origin: Hex; adapter: Hex; caller: Hex; block: number; fee?: "lamports" | "usdc" | false; named?: boolean }) {
    const s = setup(0, o.origin);
    s.pending = o.adapter;
    s.named = o.named ?? false;
    const tx = `0x${(++state.n).toString(16).padStart(64, "0")}` as Hex;
    logs.push({ block: o.block, index: 0, tx, topics: encodeEventTopics({ abi: workerFactoryAbi, eventName: "Begun", args: { originNetwork: 0, originToken: o.origin } }) as Hex[], data: encodeAbiParameters(parseAbiParameters("address adapter, address caller"), [o.adapter, o.caller]) });
    if (o.fee !== false) {
      const lamports = o.fee === "usdc" ? 0n : PAID;
      const usdc = o.fee === "usdc" ? 11n * 10n ** 18n : 0n;
      logs.push({ block: o.block, index: 1, tx, topics: encodeEventTopics({ abi: workerFactoryAbi, eventName: "SetupFeeTaken", args: { payer: o.caller, originNetwork: 0, originToken: o.origin } }) as Hex[], data: encodeAbiParameters(parseAbiParameters("uint256 usdc, uint64 lamports"), [usdc, lamports]) });
    }
  }
  const read = vi.fn(async (_net: number, to: Hex, _abi: Abi, fn: string, args: readonly unknown[]): Promise<unknown> => {
    if (to.toLowerCase() === FACTORY) {
      if (fn === "openSetup") return true;
      const s = setups.get(args[0] as Hex) ?? { pending: zeroAddress, adapterOf: zeroAddress, named: false, verified: false };
      if (fn === "pending") return s.pending;
      if (fn === "adapterOf") return s.adapterOf;
      if (fn === "pendingOverride") return false;
      if (fn === "verifiedMetadata") return s.verified ? `0x${"11".repeat(32)}` : `0x${"00".repeat(32)}`;
    }
    if (fn === "metadataCreated") return [...setups.values()].find((s) => s.pending.toLowerCase() === to.toLowerCase() || s.adapterOf.toLowerCase() === to.toLowerCase())?.named ?? false;
    throw new Error(`unexpected read ${fn}`);
  });
  const reads = {
    blockNumber: async () => state.head,
    logs: vi.fn(async (_net: number, q: { topics: (Hex | null)[]; fromBlock: number; toBlock: number }) => logs.filter((l) => l.block >= q.fromBlock && l.block <= q.toBlock && l.topics[0] === q.topics[0])),
  };
  return { setup, begin, read, reads, state };
}

interface Opts { gaveUp?: RelayGaveUp; book?: boolean; v6?: boolean; covers?: (paid: bigint) => { ok: boolean; why?: string }; finish?: (call: { to: Hex; data: Hex }) => Promise<Hex>; maxAttempts?: number }
function make(c: ReturnType<typeof chain>, o: Opts = {}) {
  const order: string[] = [];
  const events: { event: string; fields?: Record<string, unknown> }[] = [];
  let clock = 1_000_000;
  const tokenOf = (call: { data: Hex }) => decodeFunctionData({ abi: [...workerFactoryAbi, ...workerFactoryV6Abi], data: call.data }).args![1] as Hex;
  const key = {
    balance: vi.fn(async () => 50n * 10n ** 18n),
    gasPrice: vi.fn(async () => 100_000_000_000n),
    estimate: vi.fn(async () => 44_880_316n),
    metadata: vi.fn(async () => `0x${"cd".repeat(32)}` as Hex),
    finish: vi.fn(async (call: { to: Hex; data: Hex }) => {
      if (o.finish) return o.finish(call);
      const s = c.setup(0, tokenOf(call));
      s.adapterOf = s.pending;
      s.pending = zeroAddress;
      order.push(`finish:${tokenOf(call).slice(-2)}`);
      return `0xab${"00".repeat(31)}` as Hex;
    }),
    inFlight: vi.fn(async () => false),
  };
  const covers = vi.fn(async (paid: bigint) => ({ cost: "40000000", fee: "120000000", paid: paid.toString(), ...(o.covers ? o.covers(paid) : { ok: true }) }));
  const finisher = createSetupFinisher({
    read: c.read as never, reads: c.reads, romeNetworkId: ROME, factory: FACTORY, fromBlock: 0, hotKey: key, ...(o.v6 && { v6: true }),
    ...(o.book && { bookMode: true, admit: async () => true }), relay: { covers, maxAttempts: o.maxAttempts ?? 3, ...(o.gaveUp && { gaveUp: o.gaveUp }) }, now: () => clock, log: (event, fields) => events.push({ event, ...(fields && { fields }) }),
  });
  return { finisher, key, covers, order, events, tick: (ms: number) => { clock += ms; } };
}
const names = (m: ReturnType<typeof make>) => m.events.map((e) => e.event);

describe("the Solana setup relay finishes a setup a Solana wallet began", () => {
  it("sends the finish once for a Solana-begun setup the wallet named, with the lamports it paid asked of the gate, and never a name", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500, named: true });
    const m = make(c);
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71"]);
    expect(m.covers).toHaveBeenCalledWith(PAID, 44_880_316n);
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71"]);
    expect(m.key.metadata).not.toHaveBeenCalled();
    expect(m.finisher.tracked().waiting).toBe(0);
  });

  it("waits for the wallet's own name before the finish in the v1 factory, and sends nothing meanwhile", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    const m = make(c);
    await m.finisher.pass();
    expect(m.order).toEqual([]);
    expect(m.key.metadata).not.toHaveBeenCalled();
    c.setup(0, T1).named = true;
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71"]);
  });

  it("never finishes an EVM wallet's setup (it paid USDC), nor a begin that took no lamport fee, whoever the caller", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: EVM_WALLET, block: 500, fee: "usdc", named: true });
    c.begin({ origin: T2, adapter: AD2, caller: SOL_WALLET, block: 501, fee: false, named: true });
    const m = make(c);
    await m.finisher.pass();
    expect(m.order).toEqual([]);
    expect(m.key.finish).not.toHaveBeenCalled();
    expect(m.covers).not.toHaveBeenCalled();
    expect(m.finisher.tracked().waiting).toBe(0);
  });

  it("drops a Solana wallet's setup that an EVM wallet's later begin replaced, and one that is not pending any more", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500, named: true });
    c.begin({ origin: T1, adapter: AD2, caller: EVM_WALLET, block: 502, fee: "usdc", named: true });
    c.begin({ origin: T2, adapter: AD2, caller: SOL_WALLET, block: 503, named: true });
    c.setup(0, T2).pending = zeroAddress;
    const m = make(c);
    await m.finisher.pass();
    expect(m.key.finish).not.toHaveBeenCalled();
    expect(m.finisher.tracked().waiting).toBe(0);
  });
});

describe("the relay never lets Rome pay for a user's setup", () => {
  it("sends nothing while the fee does not cover the cost (log, metric), asks again after a minute, and sends once it covers", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500, named: true });
    let ok = false;
    const m = make(c, { covers: () => (ok ? { ok: true } : { ok: false, why: "fee_below_cost" }) });
    await m.finisher.pass();
    await m.finisher.pass();
    expect(m.key.finish).not.toHaveBeenCalled();
    // the gate prices THIS setup's finish from its own estimate, which is free to ask and sends nothing
    expect(m.key.estimate).toHaveBeenCalledTimes(1);
    expect(m.covers).toHaveBeenCalledTimes(1);
    expect(m.events.find((e) => e.event === "setup relay refused")?.fields).toMatchObject({ why: "fee_below_cost", feeLamports: "120000000", costLamports: "40000000", paidLamports: PAID.toString() });
    expect(m.finisher.metrics()).toContain("agglayer_worker_setup_relay_refused_total 1");
    m.tick(RELAY_REFUSED_RECHECK_MS + 1);
    await m.finisher.pass();
    expect(m.key.finish).not.toHaveBeenCalled();
    expect(m.finisher.metrics()).toContain("agglayer_worker_setup_relay_refused_total 2");
    ok = true;
    m.tick(RELAY_REFUSED_RECHECK_MS + 1);
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71"]);
  });

  it("stops after the try limit: a finish that keeps failing is not sent again, and the giving up is logged once", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500, named: true });
    const m = make(c, { maxAttempts: 3, finish: async () => { throw new Error("reverted"); } });
    for (let i = 0; i < 8; i++) {
      await m.finisher.pass();
      m.tick(31 * 60_000);
    }
    expect(m.key.finish).toHaveBeenCalledTimes(3);
    expect(names(m).filter((e) => e === "setup relay gave up")).toHaveLength(1);
    expect(m.finisher.metrics()).toContain("agglayer_worker_setup_relay_gave_up_total 1");
  });
});

describe("the relay counts only real reverts and failed receipts as tries", () => {
  const nodeTroubles = [
    "eth_sendRawTransaction: the node answered 503",
    "eth_getTransactionCount: the node did not answer (TimeoutError)",
    "eth_sendRawTransaction: the node did not answer (upstream error: upstream request failed)",
  ];
  for (const message of nodeTroubles) {
    it(`a send that fails with "${message}" is no try: it is sent again without end, and the tries are still there afterwards`, async () => {
      const c = chain();
      c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500, named: true });
      let down = true;
      const m = make(c, { maxAttempts: 2, finish: async (call) => {
        if (down) throw new Error(message);
        const s = c.setup(0, decodeFunctionData({ abi: workerFactoryAbi, data: call.data }).args![1] as Hex);
        s.adapterOf = s.pending;
        s.pending = zeroAddress;
        return `0xab${"00".repeat(31)}` as Hex;
      } });
      for (let i = 0; i < 6; i++) {
        await m.finisher.pass();
        m.tick(31_000);
      }
      expect(m.key.finish).toHaveBeenCalledTimes(6);
      expect(names(m)).not.toContain("setup relay gave up");
      expect(names(m)).toContain("setup finish not sent: the node did not answer");
      expect(m.finisher.metrics()).toContain("agglayer_worker_setup_relay_gave_up_total 0");
      down = false;
      await m.finisher.pass();
      expect(m.finisher.tracked().waiting).toBe(0);
    });
  }

  it("a failed receipt and a revert are tries, and the tries run out", async () => {
    for (const message of ["the finish transaction reverted", "eth_estimateGas: execution reverted"]) {
      const c = chain();
      c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500, named: true });
      const m = make(c, { maxAttempts: 2, finish: async () => { throw new Error(message); } });
      for (let i = 0; i < 5; i++) {
        await m.finisher.pass();
        m.tick(31 * 60_000);
      }
      expect(m.key.finish).toHaveBeenCalledTimes(2);
      expect(names(m).filter((e) => e === "setup relay gave up")).toHaveLength(1);
    }
  });
});

describe("the relay's give-up is kept", () => {
  const store = () => {
    const kept = new Set<string>();
    return { kept, marks: { has: async (a: string) => kept.has(a.toLowerCase()), mark: async (a: string) => void kept.add(a.toLowerCase()) } satisfies RelayGaveUp };
  };

  it("is written once when the tries run out, and a restarted worker does not try that setup again, count it or log it a second time", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500, named: true });
    const s = store();
    const first = make(c, { maxAttempts: 2, gaveUp: s.marks, finish: async () => { throw new Error("the finish transaction reverted"); } });
    for (let i = 0; i < 4; i++) {
      await first.finisher.pass();
      first.tick(31 * 60_000);
    }
    expect([...s.kept]).toEqual([AD1]);
    expect(first.key.finish).toHaveBeenCalledTimes(2);
    // A restart: a new finisher with none of the memory of the first.
    const second = make(c, { maxAttempts: 2, gaveUp: s.marks });
    for (let i = 0; i < 3; i++) {
      await second.finisher.pass();
      second.tick(31 * 60_000);
    }
    expect(second.key.finish).not.toHaveBeenCalled();
    expect(names(second)).not.toContain("setup relay gave up");
    expect(second.finisher.metrics()).toContain("agglayer_worker_setup_relay_gave_up_total 0");
    expect(second.finisher.tracked().waiting).toBe(1);
  });

  it("is written again while the give-up holds, so the mark never lapses under a setup that stays pending (its Redis life is a day)", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500, named: true });
    // A store like Redis: a mark lives 24 h from its last write, on a clock that moves with the worker's.
    let wall = 0;
    const lives = new Map<string, number>();
    const writes: number[] = [];
    const marks: RelayGaveUp = { has: async (a) => (lives.get(a.toLowerCase()) ?? -1) > wall, mark: async (a) => { writes.push(wall); lives.set(a.toLowerCase(), wall + 24 * 3_600_000); } };
    const m = make(c, { maxAttempts: 1, gaveUp: marks, finish: async () => { throw new Error("the finish transaction reverted"); } });
    const step = (ms: number) => { m.tick(ms); wall += ms; };
    // Over 30 hours, passes every 20 minutes: the worker keeps its give-up and never sends again.
    for (let i = 0; i < 3 * 30; i++) {
      await m.finisher.pass();
      if (names(m).includes("setup relay gave up")) expect(await marks.has(AD1), `after ${i * 20} minutes`).toBe(true);
      step(20 * 60_000);
    }
    expect(m.key.finish).toHaveBeenCalledTimes(1);
    expect(names(m).filter((e) => e === "setup relay gave up")).toHaveLength(1);
    // Hourly at most: about one write an hour, not one per pass.
    expect(writes.length).toBeGreaterThanOrEqual(30);
    expect(writes.length).toBeLessThanOrEqual(32);
  });

  it("a setup begun again (another adapter) is a new setup: the mark of the old one does not hold it", async () => {
    const c = chain();
    const s = store();
    s.kept.add(AD1);
    c.begin({ origin: T1, adapter: AD2, caller: SOL_WALLET, block: 500, named: true });
    const m = make(c, { gaveUp: s.marks });
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71"]);
  });

  it("a write that fails is logged and never stops the pass", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500, named: true });
    const m = make(c, { maxAttempts: 1, gaveUp: { has: async () => false, mark: async () => { throw new Error("redis down"); } }, finish: async () => { throw new Error("the finish transaction reverted"); } });
    for (let i = 0; i < 3; i++) {
      await m.finisher.pass();
      m.tick(31 * 60_000);
    }
    expect(names(m)).toContain("setup relay give-up not kept");
    expect(names(m).filter((e) => e === "setup relay gave up")).toHaveLength(1);
  });
});

describe("book mode with factory v6", () => {
  it("with the origin not verified it finishes in the first visit, and gates the finish alone", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    const m = make(c, { book: true, v6: true });
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71"]);
    expect(m.covers).toHaveBeenCalledTimes(1);
    expect(m.covers).toHaveBeenLastCalledWith(PAID, 44_880_316n);
    await m.finisher.pass();
    await m.finisher.pass();
    expect(m.key.metadata).not.toHaveBeenCalled();
    expect(m.finisher.tracked().waiting).toBe(0);
  });

  it("a pending setup whose values differ fails the finish's free estimate: nothing is sent, and the tries run out", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    const m = make(c, { book: true, v6: true, maxAttempts: 2 });
    m.key.estimate.mockRejectedValue(new Error("MetadataMismatch"));
    for (let i = 0; i < 4; i++) {
      await m.finisher.pass();
      m.tick(31 * 60_000);
    }
    expect(m.key.finish).not.toHaveBeenCalled();
    expect(names(m)).toContain("setup finish would fail");
    expect(names(m).filter((e) => e === "setup relay gave up")).toHaveLength(1);
  });

  it("an estimate that fails because the node did not answer is no try: the tries stay for the setup", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    c.setup(0, T1).verified = true;
    const m = make(c, { book: true, v6: true, maxAttempts: 2 });
    m.key.estimate.mockRejectedValue(new Error("eth_estimateGas: the node did not answer (TimeoutError)"));
    for (let i = 0; i < 5; i++) {
      await m.finisher.pass();
      m.tick(31_000);
    }
    expect(names(m)).not.toContain("setup relay gave up");
    m.key.estimate.mockResolvedValue(44_880_316n);
    await m.finisher.pass();
    expect(m.key.finish).toHaveBeenCalledTimes(1);
  });

  it("the proxy's 21,000 answer is a real estimate (the floor of an emulation that succeeded): the relay prices the finish from it and finishes", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    c.setup(0, T1).verified = true;
    const m = make(c, { book: true, v6: true, maxAttempts: 2 });
    m.key.estimate.mockResolvedValue(21_000n);
    await m.finisher.pass();
    expect(m.covers).toHaveBeenCalledWith(PAID, 21_000n);
    expect(names(m)).not.toContain("setup finish not estimated");
    expect(m.key.finish).toHaveBeenCalledTimes(1);
  });

  it("finishes at once when the origin is verified, and an EVM wallet's setup there is left alone", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    c.setup(0, T1).verified = true;
    c.begin({ origin: T2, adapter: AD2, caller: EVM_WALLET, block: 501, fee: "usdc" });
    const m = make(c, { book: true, v6: true });
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71"]);
    expect(m.covers).toHaveBeenCalledTimes(1);
  });

  it("sends no finish when the fee does not cover it, in book mode too", async () => {
    const c = chain();
    c.begin({ origin: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    c.setup(0, T1).verified = true;
    const m = make(c, { book: true, v6: true, covers: () => ({ ok: false, why: "paid_below_cost" }) });
    await m.finisher.pass();
    expect(m.key.finish).not.toHaveBeenCalled();
    expect(names(m)).toContain("setup relay refused");
  });
});
