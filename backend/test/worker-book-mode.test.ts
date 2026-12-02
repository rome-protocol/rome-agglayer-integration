// The worker in book mode: factory v2 names only a mapped adapter, so the finisher finishes first and names
// once the adapter is mapped; and a setup is finished only for a token the book's list admits (the registry's verified list unless AGGLAYER_OPEN_LISTING is on, and a route that is open).
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, parseAbiParameters, zeroAddress, type Abi, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { tokenKeyOf } from "../src/routes/foreign.js";
import { workerFactoryAbi } from "../src/worker/abis.js";
import { createSetupFinisher } from "../src/worker/finisher.js";

const ROME = 7;
const FACTORY = "0x00000000000000000000000000000000000000f5" as Hex;
const EVM_WALLET = "0x00000000000000000000000000000000000000e2" as Hex;
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Hex;
const T1 = addr(0x71);
const T2 = addr(0x72);
const AD1 = addr(0xad01);
const AD2 = addr(0xad02);
const USDC = (n: number) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;

interface Setup { pending: Hex; adapterOf: Hex; named: boolean }
/** `v1`: the legacy factory, which has `pendingOverride`. Factory v2 has no such function (the owner's setup is prepare and finish there), so a read of it reverts, as the chain does. */
function chain(o: { v1?: boolean } = {}) {
  const setups = new Map<Hex, Setup>();
  const logs: { topics: Hex[]; data: Hex; block: number; index: number }[] = [];
  const at = (origin: Hex): Setup => {
    const k = tokenKeyOf(0, origin);
    if (!setups.has(k)) setups.set(k, { pending: zeroAddress, adapterOf: zeroAddress, named: false });
    return setups.get(k)!;
  };
  const begin = (origin: Hex, adapter: Hex, block: number): void => {
    at(origin).pending = adapter;
    logs.push({ block, index: 0, topics: encodeEventTopics({ abi: workerFactoryAbi, eventName: "Begun", args: { originNetwork: 0, originToken: origin } }) as Hex[], data: encodeAbiParameters(parseAbiParameters("address adapter, address caller"), [adapter, EVM_WALLET]) });
  };
  const read = vi.fn(async (_net: number, to: Hex, _abi: Abi, fn: string, args: readonly unknown[]): Promise<unknown> => {
    if (to.toLowerCase() === FACTORY) {
      if (fn === "openSetup") return true;
      const s = setups.get(args[0] as Hex) ?? { pending: zeroAddress, adapterOf: zeroAddress, named: false };
      if (fn === "pending") return s.pending;
      if (fn === "adapterOf") return s.adapterOf;
      if (fn === "pendingOverride") {
        if (o.v1) return false;
        throw new Error("execution reverted");
      }
      if (!["openSetup", "pending", "adapterOf"].includes(fn)) throw new Error(`factory v2 has no ${fn}`);
    }
    if (fn === "metadataCreated") return [...setups.values()].find((s) => (s.pending !== zeroAddress ? s.pending : s.adapterOf).toLowerCase() === to.toLowerCase())?.named ?? false;
    throw new Error(`unexpected read ${fn}`);
  });
  const reads = { blockNumber: async () => 1000, logs: vi.fn(async (_n: number, q: { fromBlock: number; toBlock: number }) => logs.filter((l) => l.block >= q.fromBlock && l.block <= q.toBlock)) };
  return { at, begin, read, reads };
}

function make(c: ReturnType<typeof chain>, o: { admit?: (network: number, origin: Hex) => Promise<boolean>; bookMode?: boolean; nameWhileUnmapped?: boolean } = {}) {
  const order: string[] = [];
  const events: string[] = [];
  const mapped = (call: { data: Hex }) => {
    const { functionName, args } = decodeFunctionData({ abi: workerFactoryAbi, data: call.data });
    return { functionName, origin: args![1] as Hex };
  };
  const key = {
    balance: vi.fn(async () => USDC(45)),
    gasPrice: vi.fn(async () => 100_000_000_000n),
    estimate: vi.fn(async (call: { data: Hex }) => {
      const { functionName, origin } = mapped(call);
      // factory v2: `metadata` of an adapter that is not mapped yet reverts, so a simulation of it fails until the finish has landed
      if (functionName === "metadata" && c.at(origin).adapterOf === zeroAddress) throw new Error("execution reverted: not mapped");
      return 20_000_000n;
    }),
    metadata: vi.fn(async (call: { data: Hex }) => {
      const { origin } = mapped(call);
      const s = c.at(origin);
      if (s.adapterOf === zeroAddress) throw new Error("execution reverted: not mapped");
      s.named = true;
      order.push(`metadata:${origin.slice(-2)}`);
      return `0x${"ab".repeat(32)}` as Hex;
    }),
    finish: vi.fn(async (call: { data: Hex }) => {
      const { origin } = mapped(call);
      const s = c.at(origin);
      s.adapterOf = s.pending;
      s.pending = zeroAddress;
      order.push(`finish:${origin.slice(-2)}`);
      return `0x${"cd".repeat(32)}` as Hex;
    }),
    inFlight: vi.fn(async () => false),
  };
  const finisher = createSetupFinisher({
    read: c.read as never, reads: c.reads, romeNetworkId: ROME, factory: FACTORY, fromBlock: 0, hotKey: key,
    ...(o.bookMode !== false && { bookMode: true }), ...(o.admit && { admit: o.admit }), now: () => 1_000_000, log: (e) => void events.push(e),
  });
  return { finisher, key, order, events };
}

describe("book mode: the finish goes before the name", () => {
  it("finishes the setup, then names the adapter once it is mapped (factory v2's metadata names only a mapped adapter)", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    const m = make(c);
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71", "metadata:71"]);
    // each once, and nothing sent again
    await m.finisher.pass();
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71", "metadata:71"]);
    expect(m.finisher.tracked().waiting).toBe(0);
  });

  it("a mapped adapter that is not named yet is named on the next pass (a restart between the finish and the name loses nothing)", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    const m = make(c);
    // the finish landed and the name did not: the setup is no longer pending, the adapter is mapped and unnamed
    const s = c.at(T1);
    s.adapterOf = AD1;
    s.pending = zeroAddress;
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71"]);
  });

  it("checks the finish against the reserve with its own estimate (no floor), and the name with its own estimate right before it is sent, once the finish has landed", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    const m = make(c);
    // 1,000,000 gas each at 110 gwei, padded by 1.3: 0.143 USDC each; the key holds the reserve (15 USDC) and 0.2 USDC
    m.key.estimate.mockImplementation(async () => 1_000_000n);
    m.key.balance.mockImplementation(async () => USDC(15.2));
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71", "metadata:71"]);
    // the name was estimated after the finish, never before (it reverts until the adapter is mapped)
    expect(m.key.estimate.mock.calls.map((x) => decodeFunctionData({ abi: workerFactoryAbi, data: x[0].data }).functionName)).toEqual(["finish", "metadata"]);
  });

  it("holds the name when the key cannot pay its own estimate, prices Rome's 21,000 answer for the name like any estimate, and sends no name when its estimate is an error", async () => {
    const nameAnswer = (answer: bigint | Error) => async (call: { data: Hex }) => {
      if (decodeFunctionData({ abi: workerFactoryAbi, data: call.data }).functionName !== "metadata") return 1_000_000n;
      if (answer instanceof Error) throw answer;
      return answer;
    };
    const c = chain();
    c.begin(T1, AD1, 500);
    const m = make(c);
    m.key.estimate.mockImplementation(nameAnswer(21_000n));
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71", "metadata:71"]);
    const c1 = chain();
    c1.begin(T1, AD1, 500);
    const failed = make(c1);
    failed.key.estimate.mockImplementation(nameAnswer(new Error("execution reverted")));
    await failed.finisher.pass();
    expect(failed.order).toEqual(["finish:71"]);
    expect(failed.key.metadata).not.toHaveBeenCalled();
    const c2 = chain();
    c2.begin(T1, AD1, 500);
    const low = make(c2);
    low.key.estimate.mockImplementation(async () => 20_000_000n);
    let calls = 0;
    // the pass start and the reserve check at the finish see 40 USDC; right before the name the key holds 1 USDC, less than the name takes (3.1 USDC)
    low.key.balance.mockImplementation(async () => USDC(calls++ < 2 ? 40 : 1));
    await low.finisher.pass();
    expect(low.order).toEqual(["finish:71"]);
    expect(low.events).toContain("held: the key cannot pay the name");
  });

  it("holds the finish while the key is below its reserve plus the finish's own up-front amount, says so once, sends nothing, and goes on once the key is topped up (the reserve then covers the name)", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    const m = make(c);
    // 20,000,000 gas padded by 1.3 at 1.1 x 100 gwei: 2.86 USDC up front, and the reserve is 15 USDC
    m.key.balance.mockImplementation(async () => USDC(17.85));
    await m.finisher.pass();
    await m.finisher.pass();
    expect(m.order).toEqual([]);
    expect(m.key.finish).not.toHaveBeenCalled();
    expect(m.events.filter((e) => e === "held: the key is below its reserve")).toHaveLength(1);
    m.key.balance.mockImplementation(async () => USDC(17.87));
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71", "metadata:71"]);
  });

  it("v1 mode is what it was: the name, then the finish", async () => {
    const c = chain({ v1: true });
    c.begin(T1, AD1, 500);
    const m = make(c, { bookMode: false });
    // v1's metadata names a pending adapter too: let the fake allow it
    m.key.estimate.mockImplementation(async () => 20_000_000n);
    m.key.metadata.mockImplementation(async (call: { data: Hex }) => { const { args } = decodeFunctionData({ abi: workerFactoryAbi, data: call.data }); c.at(args![1] as Hex).named = true; m.order.push("metadata:71"); return `0x${"ab".repeat(32)}` as Hex; });
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71", "finish:71"]);
  });
});

describe("book mode: only a setup the book's list admits is finished", () => {
  it("a setup the list does not admit is left alone, with no name and no finish, and is asked again on a later pass", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    c.begin(T2, AD2, 501);
    const asked: string[] = [];
    const m = make(c, { admit: async (network, origin) => (asked.push(`${network}:${origin.slice(-2)}`), origin === T2) });
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:72", "metadata:72"]);
    expect(asked).toEqual(expect.arrayContaining(["0:71", "0:72"]));
    expect(m.key.finish).toHaveBeenCalledTimes(1);
    // admitted later (the list moved): it is finished then
    const later = make(c, { admit: async () => true });
    await later.finisher.pass();
    expect(later.order).toEqual(["finish:71", "metadata:71"]);
  });

  it("an admit that fails like an outage sends nothing for that setup and does not stop the others", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    c.begin(T2, AD2, 501);
    const m = make(c, { admit: async (_n, origin) => { if (origin === T1) throw new Error("the node did not answer"); return true; } });
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:72", "metadata:72"]);
  });
});

describe("book mode: an adapter someone else finished is named only if the list admits it", () => {
  /** Anyone may finish a pending setup while openSetup is on: the adapter is mapped and not named when the worker looks, and the finish was not the worker's. */
  const finishedByOthers = (c: ReturnType<typeof chain>, origin: Hex, adapter: Hex): void => {
    const s = c.at(origin);
    s.adapterOf = adapter;
    s.pending = zeroAddress;
  };

  it("a mapped, unnamed setup the list does not admit sends no name (the worker's key pays for a name only for a token the list carries)", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    finishedByOthers(c, T1, AD1);
    const m = make(c, { admit: async () => false });
    await m.finisher.pass();
    await m.finisher.pass();
    expect(m.key.metadata).not.toHaveBeenCalled();
    expect(m.order).toEqual([]);
    // left waiting: the list may admit it later
    expect(m.finisher.tracked().waiting).toBe(1);
  });

  it("is asked once the list admits it: the same setup is then named", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    finishedByOthers(c, T1, AD1);
    let admitted = false;
    const m = make(c, { admit: async () => admitted });
    await m.finisher.pass();
    expect(m.order).toEqual([]);
    admitted = true;
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71"]);
    expect(m.finisher.tracked().waiting).toBe(0);
  });

  it("asks the list for the origin of the setup, by its network and token", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    finishedByOthers(c, T1, AD1);
    const asked: string[] = [];
    const m = make(c, { admit: async (network, origin) => (asked.push(`${network}:${origin.slice(-2)}`), true) });
    await m.finisher.pass();
    expect(asked).toEqual(["0:71"]);
  });

  it("a list that cannot be read names nothing and logs it; the next pass asks again", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    finishedByOthers(c, T1, AD1);
    let down = true;
    const m = make(c, { admit: async () => { if (down) throw new Error("book down"); return true; } });
    await m.finisher.pass();
    expect(m.order).toEqual([]);
    expect(m.events).toContain("setup not checked against the book");
    down = false;
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71"]);
  });

  it("the worker's own finish is named in the same visit without asking again (it asked before it sent the finish)", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    const asked: string[] = [];
    const m = make(c, { admit: async (_n, origin) => (asked.push(origin.slice(-2)), true) });
    await m.finisher.pass();
    expect(m.order).toEqual(["finish:71", "metadata:71"]);
    expect(asked).toEqual(["71"]);
  });

  it("with no list to ask (book mode with no admit given) a mapped, unnamed setup is named as it always was", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    finishedByOthers(c, T1, AD1);
    const m = make(c);
    await m.finisher.pass();
    expect(m.order).toEqual(["metadata:71"]);
  });
});
