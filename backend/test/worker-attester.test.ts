// The origin attester (factory v8, worker/attester.ts): it reads name, symbol and decimals on the ORIGIN chain and sends `verifyOrigin` from its own key; a key that signs this call only; the asks the API leaves for it; off with no key.
import { decodeFunctionData, encodeFunctionData, toFunctionSelector, zeroAddress, type Abi, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { declineReason, valuesHash } from "../src/api/attestrules.js";
import { attestAsksOver, ASK_LIFE_MS, ASKS_MAX } from "../src/db/attestasks.js";
import { createCache } from "../src/db/cache.js";
import { CallReverted } from "../src/routes/reader.js";
import { tokenKeyOf } from "../src/routes/foreign.js";
import { workerFactoryV6Abi } from "../src/worker/abis.js";
import { assertAttest, ATTEST_RETRY_BASE_MS, createAttesterKey, createOriginAttester } from "../src/worker/attester.js";
import { ClaimPending } from "../src/worker/claimer.js";
import { loadWorkerEnv } from "../src/worker/env.js";
import { fakeRedis } from "./api-helpers.js";

const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Hex;
const ROME = 7;
const FACTORY = addr(0xf8);
const OTHER = addr(0xf9);
const KEY = addr(0xa7);
const TOKEN = addr(0x71);
const WHOLE = 10n ** 18n;
const ZERO32 = `0x${"00".repeat(32)}` as Hex;

const attestData = (name = "Token", symbol = "TKN", decimals = 18, token: Hex = TOKEN) => encodeFunctionData({ abi: workerFactoryV6Abi, functionName: "verifyOrigin", args: [5, token, name, symbol, decimals] });

describe("the attester key signs verifyOrigin(uint32,address,string,string,uint8) to the factory and nothing else", () => {
  it("accepts the call to the factory with no value, and refuses another target, another selector, a value and trailing bytes", () => {
    expect(() => assertAttest({ to: FACTORY, data: attestData() }, FACTORY)).not.toThrow();
    expect(() => assertAttest({ to: OTHER, data: attestData() }, FACTORY)).toThrow(/factory only/);
    expect(() => assertAttest({ to: FACTORY, data: attestData() }, undefined)).toThrow(/factory only/);
    expect(() => assertAttest({ to: FACTORY, data: attestData(), value: "1" }, FACTORY)).toThrow(/no value/);
    expect(() => assertAttest({ to: FACTORY, data: `${attestData()}00` }, FACTORY)).toThrow(/verifyOrigin only/);
    const finish = `${toFunctionSelector("finish(uint32,address)")}${"00".repeat(64)}`;
    const old = `${toFunctionSelector("verifyOrigin(uint32,address)")}${"00".repeat(64)}`;
    const claim = `${toFunctionSelector("claimAsset(bytes32[32],bytes32[32],uint256,bytes32,bytes32,uint32,address,uint32,address,uint256,bytes)")}`;
    for (const data of [finish, old, claim, "0x"]) expect(() => assertAttest({ to: FACTORY, data }, FACTORY)).toThrow(/verifyOrigin only/);
  });

  it("its provider signs nothing else: a claim, a finish, a transfer and every raw signing method are refused", async () => {
    const account = { address: KEY, signTransaction: async () => "0x" } as never;
    const rpc = async () => "0x1" as never;
    const key = createAttesterKey({ account, factory: FACTORY, rpc });
    for (const params of [[{ to: FACTORY, data: `${toFunctionSelector("finish(uint32,address)")}${"00".repeat(64)}` }], [{ to: OTHER, data: attestData() }], [{ to: FACTORY, data: "0x" }], [{ to: KEY, data: "0x", value: "0x1" }]]) {
      await expect(key.provider.request({ method: "eth_sendTransaction", params })).rejects.toThrow(/attester key signs/);
    }
    for (const method of ["eth_sendRawTransaction", "eth_sign", "personal_sign", "wallet_sendCalls"]) await expect(key.provider.request({ method, params: [] })).rejects.toThrow(/attester key signs a verifyOrigin only/);
    await expect(key.provider.request({ method: "eth_chainId" })).resolves.toBe("0x1");
    await expect(key.verifyOrigin({ to: OTHER, data: attestData() })).rejects.toThrow(/factory only/);
  });
});

interface World {
  hash: Hex; mapped: Hex; attester: Hex; minOpen: number;
  origin: { name: string; symbol: string; decimals: number; supply: bigint; reverts?: boolean; nodeDown?: boolean };
}
function make(over: Partial<World> = {}, o: { admit?: (n: number, t: Hex) => Promise<boolean>; send?: (call: { to: Hex; data: Hex }) => Promise<Hex> } = {}) {
  const w: World = { hash: ZERO32, mapped: zeroAddress, attester: KEY, minOpen: 9, origin: { name: "Token", symbol: "TKN", decimals: 18, supply: 1_000_000n * WHOLE }, ...over };
  const read = vi.fn(async (network: number, to: Hex, _abi: Abi, fn: string): Promise<unknown> => {
    if (network === ROME && to === FACTORY) {
      if (fn === "verifiedMetadata") return w.hash;
      if (fn === "adapterOf") return w.mapped;
      if (fn === "originAttester") return w.attester;
      if (fn === "minOpenSplDecimals") return w.minOpen;
    }
    if (network === 5 && to === TOKEN) {
      if (w.origin.nodeDown) throw new Error("the node did not answer");
      if (w.origin.reverts) throw new CallReverted("execution reverted");
      if (fn === "name") return w.origin.name;
      if (fn === "symbol") return w.origin.symbol;
      if (fn === "decimals") return w.origin.decimals;
      if (fn === "totalSupply") return w.origin.supply;
    }
    throw new Error(`unexpected read ${fn} on ${network}`);
  });
  const clock = { t: 1_000_000 };
  const asks = attestAsksOver(createCache(fakeRedis().redis as never), ROME, () => clock.t);
  const sent: { to: Hex; data: Hex }[] = [];
  const key = {
    address: KEY,
    verifyOrigin: vi.fn(async (call: { to: Hex; data: Hex }) => {
      sent.push(call);
      return o.send ? o.send(call) : (`0x${"ee".repeat(32)}` as Hex);
    }),
    inFlight: vi.fn(async () => false),
  };
  const events: { event: string; fields?: Record<string, unknown> }[] = [];
  const attester = createOriginAttester({ read: read as never, romeNetworkId: ROME, factory: FACTORY, key, asks, headroomDivisor: 10n, ...(o.admit && { admit: o.admit }), now: () => clock.t, log: (event, fields) => void events.push({ event, ...(fields && { fields }) }) });
  return { w, read, asks, sent, key, attester, events, clock };
}
const ask = (m: ReturnType<typeof make>) => m.asks.ask(5, TOKEN);

describe("the origin attester", () => {
  it("reads the origin chain's name, symbol and decimals and sends exactly them to the factory from its own key, then drops the ask", async () => {
    const m = make({ origin: { name: "Origin Name", symbol: "ORG", decimals: 6, supply: 10n ** 12n } });
    await ask(m);
    await m.attester.pass();
    expect(m.sent).toHaveLength(1);
    expect(m.sent[0]!.to).toBe(FACTORY);
    expect(decodeFunctionData({ abi: workerFactoryV6Abi, data: m.sent[0]!.data }).args).toEqual([5, TOKEN, "Origin Name", "ORG", 6]);
    expect(m.read.mock.calls.some((c) => c[0] === 5 && c[3] === "name")).toBe(true);
    expect(await m.asks.list()).toEqual([]);
    expect(m.attester.metrics()).toContain("agglayer_worker_origins_attested_total 1");
    // What it sent is what the API will hash for the page's begin.
    expect(valuesHash({ name: "Origin Name", symbol: "ORG", decimals: 6 })).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("does nothing with no asks, and never reads or sends for a token no page asked for", async () => {
    const m = make();
    await m.attester.pass();
    expect(m.read).not.toHaveBeenCalled();
    expect(m.sent).toEqual([]);
  });

  it("is off when its key is not the factory's originAttester (logged once): nothing is sent, the asks wait", async () => {
    const m = make({ attester: OTHER });
    await ask(m);
    await m.attester.pass();
    await m.attester.pass();
    expect(m.sent).toEqual([]);
    expect(m.events.filter((e) => e.event.startsWith("origin attester off"))).toHaveLength(1);
    expect(await m.asks.list()).toHaveLength(1);
    m.w.attester = KEY;
    await m.attester.pass();
    expect(m.sent).toHaveLength(1);
  });

  it("sends nothing for an origin the factory already holds a hash for, or that is set up: the ask is dropped", async () => {
    const hashed = make({ hash: `0x${"11".repeat(32)}` });
    await ask(hashed);
    await hashed.attester.pass();
    expect(hashed.sent).toEqual([]);
    expect(await hashed.asks.list()).toEqual([]);
    // The factory's sentinel (clearVerified, 0x...01) is a closed token: no attestation is sent, the ask is dropped.
    const cleared = make({ hash: `0x${"00".repeat(31)}01` });
    await ask(cleared);
    await cleared.attester.pass();
    expect(cleared.sent).toEqual([]);
    expect(await cleared.asks.list()).toEqual([]);
    const set = make({ mapped: addr(0xad) });
    await ask(set);
    await set.attester.pass();
    expect(set.sent).toEqual([]);
    expect(await set.asks.list()).toEqual([]);
  });

  it("declines, with no send and no pin: a supply with no room on Solana, a name that cannot be shown, a token that does not answer, and an origin the book does not admit", async () => {
    const cases: [string, Partial<World>, { admit?: (n: number, t: Hex) => Promise<boolean> }][] = [
      ["supply", { origin: { name: "Token", symbol: "TKN", decimals: 18, supply: 10n ** 10n * WHOLE } }, {}],
      ["name", { origin: { name: "Tok‮en", symbol: "TKN", decimals: 18, supply: WHOLE } }, {}],
      ["empty symbol", { origin: { name: "Token", symbol: "", decimals: 18, supply: WHOLE } }, {}],
      ["no answer", { origin: { name: "", symbol: "", decimals: 0, supply: 0n, reverts: true } }, {}],
      ["book", {}, { admit: async () => false }],
    ];
    for (const [why, over, o] of cases) {
      const m = make(over, o);
      await ask(m);
      await m.attester.pass();
      expect(m.sent, why).toEqual([]);
      expect(m.events.map((e) => e.event), why).toContain("origin not attested");
      expect(await m.asks.list(), why).toEqual([]);
      expect(m.attester.metrics(), why).toContain("agglayer_worker_origins_declined_total 1");
    }
  });

  it("a supply that fits at the lowest open decimals is attested: the rule is the API's own (min(d, 9), headroom H)", async () => {
    const m = make({ origin: { name: "Token", symbol: "TKN", decimals: 18, supply: 10n ** 9n * WHOLE } });
    await ask(m);
    await m.attester.pass();
    expect(m.sent).toHaveLength(1);
  });

  it("a node that does not answer is no verdict: nothing is declined, the ask stays and is tried again after a wait", async () => {
    const m = make({ origin: { name: "", symbol: "", decimals: 0, supply: 0n, nodeDown: true } });
    await ask(m);
    await m.attester.pass();
    expect(m.sent).toEqual([]);
    expect(await m.asks.list()).toHaveLength(1);
    expect(m.events.map((e) => e.event)).toContain("origin not read");
    const reads = m.read.mock.calls.length;
    await m.attester.pass();
    expect(m.read.mock.calls.length).toBe(reads + 1); // only the originAttester read: the ask is in its wait
    m.w.origin = { name: "Token", symbol: "TKN", decimals: 18, supply: WHOLE };
    m.clock.t += ATTEST_RETRY_BASE_MS;
    await m.attester.pass();
    expect(m.sent).toHaveLength(1);
  });

  it("a failed send is logged and counted and tried again later, never dropped; a send with no receipt yet is not sent twice", async () => {
    let n = 0;
    const m = make({}, { send: async () => { if (++n === 1) throw new Error("the verifyOrigin transaction reverted"); if (n === 2) throw new ClaimPending(`0x${"ab".repeat(32)}`); return `0x${"ee".repeat(32)}` as Hex; } });
    await ask(m);
    await m.attester.pass();
    expect(m.attester.metrics()).toContain("agglayer_worker_origin_attest_failures_total 1");
    expect(await m.asks.list()).toHaveLength(1);
    await m.attester.pass(); // inside the wait
    expect(m.sent).toHaveLength(1);
    m.clock.t += ATTEST_RETRY_BASE_MS;
    await m.attester.pass(); // pending
    expect(m.events.map((e) => e.event)).toContain("origin attestation sent");
    expect(await m.asks.list()).toHaveLength(1);
    m.clock.t += 2 * ATTEST_RETRY_BASE_MS;
    await m.attester.pass();
    expect(m.sent).toHaveLength(3);
    expect(await m.asks.list()).toEqual([]);
  });

  it("waits while its key has a transaction in the pool", async () => {
    const m = make();
    m.key.inFlight.mockResolvedValue(true);
    await ask(m);
    await m.attester.pass();
    expect(m.sent).toEqual([]);
  });

  it("asks that wait out a failed try do not hold the ones behind them: only due asks count toward the pass", async () => {
    const m = make();
    // Three asks whose token cannot be read (a different network each) are the oldest; the fourth is a good token.
    const bad = [addr(0x81), addr(0x82), addr(0x83)];
    for (const [i, t] of bad.entries()) await m.asks.ask(10 + i, t);
    await m.asks.ask(5, TOKEN);
    await m.attester.pass(); // the three fail, the good one is past the pass's three
    expect(m.sent).toEqual([]);
    m.clock.t += 1;
    await m.attester.pass(); // the three are in their wait: the good one is looked at now
    expect(m.sent).toHaveLength(1);
    expect(decodeFunctionData({ abi: workerFactoryV6Abi, data: m.sent[0]!.data }).args?.[1]).toBe(TOKEN);
  });

  it("declines a token whose decimals are above 86: no send, the ask is dropped, never retried forever", async () => {
    const m = make({ origin: { name: "Token", symbol: "TKN", decimals: 300, supply: WHOLE } });
    await ask(m);
    await m.attester.pass();
    expect(m.sent).toEqual([]);
    expect(m.events.map((e) => e.event)).toContain("origin not attested");
    expect(await m.asks.list()).toEqual([]);
    expect(m.attester.metrics()).toContain("agglayer_worker_origins_declined_total 1");
    expect(m.attester.metrics()).toContain("agglayer_worker_origin_attest_failures_total 0");
    expect(declineReason({ name: "T", symbol: "T", decimals: 86 }, 1n, 9, 10n)).toBeNull();
    expect(declineReason({ name: "T", symbol: "T", decimals: 87 }, 1n, 9, 10n)).toBe("decimals");
  });

  it("looks at a few asks a pass, oldest first", async () => {
    const m = make();
    for (let i = 0; i < 5; i++) await m.asks.ask(5, TOKEN);
    await m.asks.ask(6, addr(0x72));
    await m.attester.pass();
    expect(m.sent).toHaveLength(1); // the one token of network 5 is asked once; network 6's token is not readable in this world
    expect(m.key.verifyOrigin).toHaveBeenCalledTimes(1);
  });
});

describe("the asks the API leaves for the worker", () => {
  it("keeps one ask per origin, lists them oldest first, drops them when done or after their life, and caps the list", async () => {
    const clock = { t: 5_000_000 };
    const asks = attestAsksOver(createCache(fakeRedis().redis as never), ROME, () => clock.t);
    await asks.ask(5, TOKEN);
    clock.t += 1000;
    await asks.ask(6, TOKEN.toUpperCase().replace("0X", "0x") as Hex);
    clock.t += 1000;
    await asks.ask(5, TOKEN); // a repeat refreshes: it moves to the end
    expect((await asks.list()).map((a) => [a.network, a.asset])).toEqual([[6, TOKEN], [5, TOKEN]]);
    await asks.done(6, TOKEN);
    expect((await asks.list()).map((a) => a.network)).toEqual([5]);
    clock.t += ASK_LIFE_MS;
    expect(await asks.list()).toEqual([]);
    for (let i = 0; i < ASKS_MAX + 5; i++) await asks.ask(i, TOKEN);
    expect(await asks.list()).toHaveLength(ASKS_MAX);
  });

  it("a cache that fails says no asks and never throws on a write", async () => {
    const broken = { peek: async () => { throw new Error("redis"); }, refresh: async () => { throw new Error("redis"); } };
    const asks = attestAsksOver(broken as never, ROME);
    await expect(asks.ask(5, TOKEN)).resolves.toBeUndefined();
    expect(await asks.list()).toEqual([]);
  });
});

describe("the settings", () => {
  it("the attester key is a file path setting, unset by default: no key, no attester", () => {
    expect(loadWorkerEnv({}).attesterKeyPath).toBeUndefined();
    expect(loadWorkerEnv({ AGGLAYER_ORIGIN_ATTESTER_KEY_PATH: "/run/secrets/attester" }).attesterKeyPath).toBe("/run/secrets/attester");
  });

  it("the verified key of an origin is the factory's token key", () => {
    expect(tokenKeyOf(5, TOKEN)).toMatch(/^0x[0-9a-f]{64}$/);
  });
});
