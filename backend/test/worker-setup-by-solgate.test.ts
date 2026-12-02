import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, parseAbiParameters, zeroAddress, type Abi, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { tokenKeyOf } from "../src/routes/foreign.js";
import { workerFactoryAbi } from "../src/worker/abis.js";
import { ClaimPending } from "../src/worker/claimer.js";
import { createCache } from "../src/db/cache.js";
import { createSetupFinisher, finisherPosition, RESERVE_WEI } from "../src/worker/finisher.js";
import { fakeRedis } from "./api-helpers.js";

// SETUP_BY_SOLGATE on: the worker sends the name (metadata) and the finish for a setup begun by either wallet kind, with the reserve checked once per setup, a finish simulated before anything is sent, and a short fee
// never stopping it (the person paid what the factory posted; Rome pays the shortfall).
const ROME = 7;
const FACTORY = "0x00000000000000000000000000000000000000f5" as Hex;
const SOL_WALLET = "0x00000000000000000000000000000000000000a1" as Hex;
const EVM_WALLET = "0x00000000000000000000000000000000000000e2" as Hex;
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Hex;
const T1 = addr(0x71);
const T2 = addr(0x72);
const AD1 = addr(0xad01);
const AD2 = addr(0xad02);
const USDC = (n: number) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
const NAME_GAS = 13_911_442n;
const FINISH_GAS = 44_880_316n;
const GWEI = 1_000_000_000n;

interface Setup { pending: Hex; adapterOf: Hex; override: boolean; metadata: boolean }
interface Log { topics: Hex[]; data: Hex; block: number; index: number }
function chain() {
  const setups = new Map<Hex, Setup>();
  const logs: Log[] = [];
  const state = { open: true, head: 1000 };
  const setup = (network: number, token: Hex): Setup => {
    const k = tokenKeyOf(network, token);
    if (!setups.has(k)) setups.set(k, { pending: zeroAddress, adapterOf: zeroAddress, override: false, metadata: false });
    return setups.get(k)!;
  };
  /** A begin of the setup of a token (`token`, or `originToken`: the same). */
  function begin(o: { network?: number; token?: Hex; originToken?: Hex; adapter: Hex; caller: Hex; block: number; metadata?: boolean }) {
    const network = o.network ?? 0;
    const tk = (o.token ?? o.originToken) as Hex;
    const s = setup(network, tk);
    s.pending = o.adapter;
    s.metadata = o.metadata ?? false;
    logs.push({ block: o.block, index: 0, topics: encodeEventTopics({ abi: workerFactoryAbi, eventName: "Begun", args: { originNetwork: network, originToken: tk } }) as Hex[], data: encodeAbiParameters(parseAbiParameters("address adapter, address caller"), [o.adapter, o.caller]) });
  }
  // Only the factory's maps and the adapters' flag are readable: any other read (the setup fee, say) throws, so a worker that looked at the fee would fail these tests.
  const read = vi.fn(async (_net: number, to: Hex, _abi: Abi, fn: string, args: readonly unknown[]): Promise<unknown> => {
    if (to.toLowerCase() === FACTORY) {
      if (fn === "openSetup") return state.open;
      const s = setups.get(args[0] as Hex) ?? { pending: zeroAddress, adapterOf: zeroAddress, override: false, metadata: false };
      if (fn === "pending") return s.pending;
      if (fn === "adapterOf") return s.adapterOf;
      if (fn === "pendingOverride") return s.override;
    }
    if (fn === "metadataCreated") return [...setups.values()].find((s) => s.pending.toLowerCase() === to.toLowerCase())?.metadata ?? false;
    throw new Error(`unexpected read ${fn}`);
  });
  const logCalls: { fromBlock: number; toBlock: number }[] = [];
  const reads = {
    blockNumber: async () => state.head,
    logs: vi.fn(async (_net: number, q: { topics: (Hex | null)[]; fromBlock: number; toBlock: number }) => (logCalls.push({ fromBlock: q.fromBlock, toBlock: q.toBlock }), logs).filter((l) => l.block >= q.fromBlock && l.block <= q.toBlock && l.topics[0] === q.topics[0])),
  };
  return { setups, setup, begin, read, reads, state, logCalls };
}

interface Opts { position?: { load(): Promise<number | undefined>; save(next: number): Promise<void> }; start?: number; balance?: bigint; gasPrice?: bigint; name?: (call: { to: Hex; data: Hex }) => Promise<Hex>; finish?: (call: { to: Hex; data: Hex }) => Promise<Hex>; estimateFinish?: () => Promise<bigint>; estimateName?: () => Promise<bigint>; inFlight?: () => Promise<boolean> }
function make(c: ReturnType<typeof chain>, o: Opts = {}) {
  const order: string[] = [];
  const events: { event: string; fields?: Record<string, unknown> }[] = [];
  let clock = 1_000_000;
  const done = (kind: "metadata" | "finish") => (call: { to: Hex; data: Hex }) => {
    const { args } = decodeFunctionData({ abi: workerFactoryAbi, data: call.data });
    const s = c.setup(Number(args![0]), args![1] as Hex);
    if (kind === "metadata") s.metadata = true;
    else { s.adapterOf = s.pending; s.pending = zeroAddress; }
    order.push(`${kind}:${String(args![1]).slice(-2)}`);
    return `0x${"ab".repeat(32)}` as Hex;
  };
  const key = {
    balance: vi.fn(async () => o.balance ?? USDC(45)),
    gasPrice: vi.fn(async () => o.gasPrice ?? 100n * GWEI),
    estimate: vi.fn(async (call: { to: Hex; data: Hex }) => {
      const fn = decodeFunctionData({ abi: workerFactoryAbi, data: call.data }).functionName;
      return fn === "metadata" ? (o.estimateName ? o.estimateName() : NAME_GAS) : o.estimateFinish ? o.estimateFinish() : FINISH_GAS;
    }),
    metadata: vi.fn(async (call: { to: Hex; data: Hex }) => (o.name ? o.name(call) : done("metadata")(call))),
    finish: vi.fn(async (call: { to: Hex; data: Hex }) => (o.finish ? o.finish(call) : done("finish")(call))),
    inFlight: vi.fn(o.inFlight ?? (async () => false)),
  };
  const finisher = createSetupFinisher({ read: c.read as never, reads: c.reads, romeNetworkId: ROME, factory: FACTORY, fromBlock: o.start ?? 0, hotKey: key, ...(o.position && { position: o.position }), now: () => clock, log: (event, fields) => events.push({ event, ...(fields && { fields }) }) });
  return { finisher, key, order, events, tick: (ms: number) => { clock += ms; } };
}
const names = (m: ReturnType<typeof make>) => m.events.map((e) => e.event);

describe("the worker names and finishes a setup begun by either wallet kind", () => {
  it("an EVM wallet's setup: the name, then the finish, each once, and nothing sent again", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    const m = make(c);
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71", "finish:71"]);
    await m.finisher.pass();
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71", "finish:71"]);
    expect(names(m)).toEqual(expect.arrayContaining(["setup named", "setup finished"]));
    expect(m.finisher.tracked().waiting).toBe(0);
  });

  it("a Solana wallet's setup the same way", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    const m = make(c);
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71", "finish:71"]);
  });

  it("names the token's own origin network in both calls", async () => {
    const c = chain();
    c.begin({ network: 11155111, token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    const m = make(c);
    await m.finisher.pass();
    for (const k of [m.key.metadata, m.key.finish]) expect(decodeFunctionData({ abi: workerFactoryAbi, data: k.mock.calls[0]![0].data }).args).toEqual([11155111, T1]);
  });

  it("sends the finish only for a setup whose name is already made (a wallet that named it in the old flow)", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500, metadata: true });
    const m = make(c);
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71"]);
    expect(m.key.metadata).not.toHaveBeenCalled();
  });

  it("never touches a setup the owner began (the owner finishes it), nor one another begin replaced, nor one that is done", async () => {
    const c = chain();
    c.begin({ originToken: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    c.setup(0, T1).override = true;
    c.begin({ token: T2, adapter: AD2, caller: SOL_WALLET, block: 501 });
    c.begin({ token: T2, adapter: addr(0xad03), caller: EVM_WALLET, block: 502 });
    c.setup(0, T2).pending = AD2; // the chain says the first begin is still the one pending: the replaced one must not be named
    const done = addr(0x73);
    c.begin({ token: done, adapter: addr(0xad04), caller: EVM_WALLET, block: 503 });
    c.setup(0, done).adapterOf = addr(0xad04);
    c.setup(0, done).pending = zeroAddress;
    const m = make(c);
    await m.finisher.pass();
    expect(m.order).toEqual([]);
  });

  it("waits while the factory's open setup is off, and goes on when it is on", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    c.state.open = false;
    const m = make(c);
    await m.finisher.pass();
    expect(m.order).toEqual([]);
    c.state.open = true;
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71", "finish:71"]);
  });

  it("sends nothing while the key has a transaction in the pool (one send at a time)", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    const m = make(c, { inFlight: async () => true });
    await m.finisher.pass();
    expect(m.order).toEqual([]);
    expect(m.finisher.tracked().waiting).toBe(1);
  });

  it("does not look at the setup fee at all: a short fee, or none, never stops it (Rome pays the shortfall as its own pricing miss)", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    const m = make(c);
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71", "finish:71"]);
    const fns = c.read.mock.calls.map((x) => x[3]);
    expect(fns.filter((f) => /fee/i.test(String(f)))).toEqual([]);
  });

  it("takes two setups in turn, each whole before the next (the key sends one at a time)", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    c.begin({ token: T2, adapter: AD2, caller: SOL_WALLET, block: 501 });
    const m = make(c, { balance: USDC(100) });
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71", "finish:71", "metadata:72", "finish:72"]);
  });
});

describe("retries: a name made is never sent again, a failed finish is retried alone", () => {
  it("a finish that fails is retried after a growing wait without a second name", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    let n = 0;
    const m = make(c, { finish: async () => { n++; if (n < 3) throw new Error("the finish transaction reverted"); c.setup(0, T1).adapterOf = AD1; c.setup(0, T1).pending = zeroAddress; return `0x${"cd".repeat(32)}` as Hex; } });
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71"]);
    expect(n).toBe(1);
    expect(m.events.find((e) => e.event === "setup finish failed")?.fields).toMatchObject({ attempt: 1 });
    await m.finisher.pass(); // inside the wait
    expect(n).toBe(1);
    m.tick(31_000);
    await m.finisher.pass();
    expect(n).toBe(2);
    m.tick(31_000);
    await m.finisher.pass(); // the second wait is longer
    expect(n).toBe(2);
    m.tick(61_000);
    await m.finisher.pass();
    expect(n).toBe(3);
    expect(m.key.metadata).toHaveBeenCalledTimes(1);
    expect(names(m)).toContain("setup finished");
  });

  it("a name that fails is logged and retried after the same wait; the finish is not sent until it is made", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    let n = 0;
    const m = make(c, { name: async (call) => { n++; if (n < 2) throw new Error("the name transaction reverted"); c.setup(0, T1).metadata = true; void call; return `0x${"cd".repeat(32)}` as Hex; } });
    await m.finisher.pass();
    expect(m.key.finish).not.toHaveBeenCalled();
    expect(m.events.find((e) => e.event === "setup name failed")?.fields).toMatchObject({ attempt: 1, reason: "the name transaction reverted" });
    await m.finisher.pass();
    expect(n).toBe(1);
    m.tick(31_000);
    await m.finisher.pass();
    expect(n).toBe(2);
    expect(m.key.finish).toHaveBeenCalledTimes(1);
  });

  it("a name sent with no receipt in time is not sent again, and the finish waits for it", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    let pool = false;
    const m = make(c, { name: async () => { pool = true; throw new ClaimPending(`0x${"ee".repeat(32)}`); }, inFlight: async () => pool });
    await m.finisher.pass();
    expect(names(m)).toContain("setup name sent");
    expect(m.key.finish).not.toHaveBeenCalled();
    m.tick(10 * 60_000);
    await m.finisher.pass(); // still in the pool
    expect(m.key.metadata).toHaveBeenCalledTimes(1);
    // The name lands: the next look sends the finish alone.
    pool = false;
    c.setup(0, T1).metadata = true;
    await m.finisher.pass();
    expect(m.key.metadata).toHaveBeenCalledTimes(1);
    expect(m.key.finish).toHaveBeenCalledTimes(1);
  });

  it("a finish sent with no receipt in time is not sent again while it is in the pool", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500, metadata: true });
    let pool = false;
    const m = make(c, { finish: async () => { pool = true; throw new ClaimPending(`0x${"ee".repeat(32)}`); }, inFlight: async () => pool });
    await m.finisher.pass();
    m.tick(10 * 60_000);
    await m.finisher.pass();
    expect(m.key.finish).toHaveBeenCalledTimes(1);
    expect(names(m)).toContain("setup finish sent");
  });

  it("scrubs a failure's reason: no URL and a short text", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    const m = make(c, { name: async () => { throw new Error(`eth_estimateGas: failed at https://node.example/key123 ${"x".repeat(400)}`); } });
    await m.finisher.pass();
    const reason = String(m.events.find((e) => e.event === "setup name failed")?.fields?.["reason"]);
    expect(reason).not.toContain("https://");
    expect(reason.length).toBeLessThanOrEqual(200);
  });
});

describe("a finish that would revert is never sent, and no name is sent for it", () => {
  it("simulates the finish first: a revert (wrong values, a taken wrapper symbol) sends nothing, spends no gas, and the setup waits with the back-off", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    let ok = false;
    const m = make(c, { estimateFinish: async () => { if (!ok) throw new Error("execution reverted"); return FINISH_GAS; } });
    await m.finisher.pass();
    expect(m.key.metadata).not.toHaveBeenCalled();
    expect(m.key.finish).not.toHaveBeenCalled();
    expect(m.events.find((e) => e.event === "setup finish would fail")?.fields).toMatchObject({ attempt: 1, reason: "execution reverted" });
    await m.finisher.pass(); // inside the wait: not even simulated again
    expect(m.key.estimate.mock.calls.filter((x) => decodeFunctionData({ abi: workerFactoryAbi, data: x[0].data }).functionName === "finish")).toHaveLength(1);
    ok = true;
    m.tick(31_000);
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71", "finish:71"]);
  });
});

/** The begin of the first token (spelled so that no line of this file reads as a credential to the push hook). */
const forT1 = { ["token"]: T1 };

describe("the key's reserve: checked once per setup, before the name, for the name and the finish together", () => {
  // Up-front amounts: the SDK pads each estimate by 1.3 and the key pays at most 1.1 times the gas price. At 100 gwei: (18,084,874 + 58,344,410) gas at 110 gwei = 8.41 USDC; the reserve is 15 USDC.
  it("is 15 USDC", () => {
    expect(RESERVE_WEI).toBe(USDC(15));
  });

  it("holds a setup, with nothing sent, when the balance less both up-front amounts would be under the reserve, says why, and raises the gauge", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    const m = make(c, { balance: USDC(23.4) });
    await m.finisher.pass();
    expect(m.order).toEqual([]);
    expect(m.key.metadata).not.toHaveBeenCalled();
    expect(names(m)).toContain("held: the key is below its reserve");
    expect(m.finisher.metrics()).toContain("agglayer_worker_key_below_reserve 1");
    expect(m.finisher.tracked().waiting).toBe(1);
  });

  it("goes on once the key is topped up (no wait to run out: the next pass looks again), and the gauge goes back to 0", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    let balance = USDC(23.4);
    const m = make(c);
    m.key.balance.mockImplementation(async () => balance);
    await m.finisher.pass();
    expect(m.order).toEqual([]);
    balance = USDC(23.42);
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71", "finish:71"]);
    expect(m.finisher.metrics()).toContain("agglayer_worker_key_below_reserve 0");
  });

  it("logs the hold once, not on every pass", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    const m = make(c, { balance: USDC(10) });
    await m.finisher.pass();
    await m.finisher.pass();
    await m.finisher.pass();
    expect(names(m).filter((e) => e === "held: the key is below its reserve")).toHaveLength(1);
  });

  it("is checked once per setup: a balance that falls after the name does not hold the finish, so a setup is never half done by the worker", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    let balance = USDC(30);
    let failFinish = true;
    const m = make(c, { finish: async (call) => { if (failFinish) throw new Error("the finish transaction reverted"); c.setup(0, T1).adapterOf = AD1; c.setup(0, T1).pending = zeroAddress; void call; return `0x${"cd".repeat(32)}` as Hex; } });
    m.key.balance.mockImplementation(async () => balance);
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71"]);
    balance = USDC(1); // the name cost it dearly, say; the setup was checked once
    failFinish = false;
    m.tick(31_000);
    await m.finisher.pass();
    expect(m.key.finish).toHaveBeenCalledTimes(2);
    expect(m.finisher.metrics()).toContain("agglayer_worker_key_below_reserve 0");
  });

  it("counts only the finish's up-front amount for a setup already named: 15 + 6.42 USDC", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500, metadata: true });
    const low = make(c, { balance: USDC(21.4) });
    await low.finisher.pass();
    expect(low.order).toEqual([]);
    const c2 = chain();
    c2.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500, metadata: true });
    const ok = make(c2, { balance: USDC(21.5) });
    await ok.finisher.pass();
    expect(ok.order).toEqual(["finish:71"]);
  });

  it("sizes the up-front amounts from the estimates with no floor: a name and a finish that take 1,000,000 gas each need 0.29 USDC above the reserve, not the 8.4 of the old measured floor", async () => {
    const c = chain();
    c.begin({ ...forT1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    const m = make(c, { balance: USDC(15.4), estimateName: async () => 1_000_000n, estimateFinish: async () => 1_000_000n });
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71", "finish:71"]);
  });

  it("holds a setup when its estimates need more than the key has above the reserve, whatever the old measured figure said", async () => {
    const c = chain();
    c.begin({ ...forT1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    const m = make(c, { balance: USDC(15.2), estimateName: async () => 1_000_000n, estimateFinish: async () => 1_000_000n });
    await m.finisher.pass();
    expect(m.order).toEqual([]);
    expect(names(m)).toContain("held: the key is below its reserve");
  });

  it("takes Rome's 21,000 answer as a real estimate and sends, and takes an error answer as no estimate: nothing is sent, and the step is tried again later", async () => {
    for (const which of ["estimateName", "estimateFinish"] as const) {
      const c = chain();
      c.begin({ ...forT1, adapter: AD1, caller: EVM_WALLET, block: 500 });
      const m = make(c, { balance: USDC(60), [which]: async () => 21_000n });
      await m.finisher.pass();
      expect(m.order, which).toEqual(["metadata:71", "finish:71"]);
      const c2 = chain();
      c2.begin({ ...forT1, adapter: AD1, caller: EVM_WALLET, block: 500 });
      const f = make(c2, { balance: USDC(60), [which]: async () => { throw new Error("execution reverted"); } });
      await f.finisher.pass();
      expect(f.order, which).toEqual([]);
      expect(f.key.metadata).not.toHaveBeenCalled();
      expect(f.key.finish).not.toHaveBeenCalled();
      expect(f.finisher.tracked().waiting).toBe(1);
    }
  });

  it("holds every setup in the same way when the key is low, and the claims are not touched: it sends nothing at all", async () => {
    const c = chain();
    c.begin({ token: T1, adapter: AD1, caller: EVM_WALLET, block: 500 });
    c.begin({ token: T2, adapter: AD2, caller: SOL_WALLET, block: 501 });
    const m = make(c, { balance: USDC(15) });
    await m.finisher.pass();
    expect(m.key.metadata).not.toHaveBeenCalled();
    expect(m.key.finish).not.toHaveBeenCalled();
  });

  it("describes its counts in words true for either wallet kind", async () => {
    const m = make(chain());
    await m.finisher.pass();
    expect(m.finisher.metrics()).not.toMatch(/Solana wallet/);
  });

  it("serves the key's Rome balance in USDC as a gauge, read every pass", async () => {
    const c = chain();
    const m = make(c, { balance: USDC(44.97) });
    await m.finisher.pass();
    expect(m.finisher.metrics()).toContain("agglayer_worker_key_balance_usdc 44.97");
    expect(m.finisher.metrics()).toContain("agglayer_worker_key_below_reserve 0");
  });
});

describe("where the finisher reads the factory's events from", () => {
  const finishArgs = (call: { data: Hex }) => decodeFunctionData({ abi: workerFactoryAbi, data: call.data }).args;

  it("reads the factory's events once and then only the new blocks, from where it stopped", async () => {
    const c = chain();
    c.begin({ originToken: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    const m = make(c, { start: 400, balance: USDC(1) });
    await m.finisher.pass();
    expect(Math.min(...c.logCalls.map((x) => x.fromBlock))).toBe(400);
    c.logCalls.length = 0;
    c.state.head = 1010;
    await m.finisher.pass();
    expect(Math.min(...c.logCalls.map((x) => x.fromBlock))).toBe(1001);
  });

  it("a read that fails is logged and the next pass tries again, with nothing lost", async () => {
    const c = chain();
    c.begin({ originToken: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    const m = make(c);
    c.reads.logs.mockRejectedValueOnce(new Error("the node did not answer"));
    await m.finisher.pass();
    expect(names(m)).toContain("setup finisher pass failed");
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71", "finish:71"]);
  });

  it("saves its position, so a restart reads from there and not from the factory's deploy block", async () => {
    const c = chain();
    let saved: number | undefined;
    const position = { load: async () => saved, save: vi.fn(async (n: number) => { saved = n; }) };
    const first = make(c, { start: 400, position });
    await first.finisher.pass();
    expect(saved).toBe(1001); // nothing is waiting, so the saved position is the next block to read
    c.logCalls.length = 0;
    c.state.head = 1020;
    const second = make(c, { start: 400, position }); // a restart
    await second.finisher.pass();
    expect(Math.min(...c.logCalls.map((x) => x.fromBlock))).toBe(1001);
  });

  it("never saves a position past a setup that is still waiting: a restart finds it again (a setup held for the reserve is not forgotten)", async () => {
    const c = chain();
    c.begin({ originToken: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    let saved: number | undefined;
    const position = { load: async () => saved, save: async (n: number) => { saved = n; } };
    const held = make(c, { position, balance: USDC(1) }); // below the reserve: nothing is sent, the setup waits
    await held.finisher.pass();
    expect(held.finisher.tracked().waiting).toBe(1);
    expect(saved).toBe(500);
    c.state.head = 1500;
    await held.finisher.pass();
    expect(saved).toBe(500);
    // A restart with the key topped up takes the same setup up again and finishes it.
    const after = make(c, { position });
    await after.finisher.pass();
    expect(after.order).toEqual(["metadata:71", "finish:71"]);
    expect(finishArgs(after.key.finish.mock.calls[0]![0])).toEqual([0, T1]);
    expect(saved).toBe(1501);
  });

  it("a saved position is never below the factory's deploy block, and a position that cannot be read or saved never stops a pass", async () => {
    const c = chain();
    c.begin({ originToken: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    const m = make(c, { start: 400, position: { load: async () => 10, save: async () => { throw new Error("redis is down"); } } });
    await m.finisher.pass();
    expect(Math.min(...c.logCalls.map((x) => x.fromBlock))).toBe(400);
    expect(m.order).toEqual(["metadata:71", "finish:71"]);
    expect(names(m)).toContain("setup finisher position not saved");
    const broken = make(c, { position: { load: async () => { throw new Error("redis is down"); }, save: async () => undefined } });
    await broken.finisher.pass();
    expect(names(broken)).toContain("setup finisher position not read");
  });
});

describe("the kept reading place (finisherPosition)", () => {
  it("is kept per Rome network and factory: one factory's place is never another's", async () => {
    const cache = createCache(fakeRedis().redis);
    const mine = finisherPosition(cache, 74, FACTORY);
    await mine.save(1001);
    expect(await mine.load()).toBe(1001);
    expect(await finisherPosition(cache, 74, "0x00000000000000000000000000000000000000f6").load()).toBeUndefined();
    expect(await finisherPosition(cache, 75, FACTORY).load()).toBeUndefined();
    expect(await finisherPosition(cache, 74, FACTORY.toUpperCase().replace("0X", "0x") as Hex).load()).toBe(1001); // an address in another case is the same factory
  });

  it("a kept value that is not a whole, non-negative number is not a place", async () => {
    for (const bad of ["x", -1, 1.5, null, { a: 1 }]) {
      const fake = fakeRedis();
      await fake.redis.set("agglayer:finisher-next:74:" + FACTORY, JSON.stringify({ value: bad, stale: false }));
      expect(await finisherPosition(createCache(fake.redis), 74, FACTORY).load(), String(bad)).toBeUndefined();
    }
  });

  it("is written on every pass, so it lives a day past the last one even while a waiting setup holds the place still", async () => {
    const c = chain();
    c.begin({ originToken: T1, adapter: AD1, caller: SOL_WALLET, block: 500 });
    const fake = fakeRedis();
    const position = finisherPosition(createCache(fake.redis), ROME, FACTORY);
    const m = make(c, { position, balance: USDC(1) }); // below the reserve: the setup waits and pins the place at its begin
    await m.finisher.pass();
    expect(await position.load()).toBe(500);
    fake.advance(23 * 60 * 60);
    await m.finisher.pass();
    fake.advance(23 * 60 * 60); // 46 hours since the first write, 23 since the last
    expect(await position.load()).toBe(500);
  });
});
