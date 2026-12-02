// AGGLAYER_FACTORY_V6, the worker: in book mode it finishes a pending setup and names it with `metadata(origin, token, metadataAccount, bump)`; it never sends `verifyOrigin` (factory v8: the origin attester does, before the begin, worker/attester.ts).
// The hot key signs the four-word name only with the switch on. Off: the earlier calls, nothing new.
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, parseAbiParameters, toFunctionSelector, zeroAddress, type Abi, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { pubkeyToBytes32 } from "@rome-protocol/sdk";
import { PublicKey } from "@solana/web3.js";
import { tokenKeyOf } from "../src/routes/foreign.js";
import { metadataAccountOf, METAPLEX_PROGRAM } from "../src/routes/metaplex.js";
import { workerFactoryAbi, workerFactoryV6Abi } from "../src/worker/abis.js";
import { assertName, assertPassThrough, createHotKey } from "../src/worker/claimer.js";
import { createSetupFinisher } from "../src/worker/finisher.js";

const ROME = 7;
const FACTORY = "0x00000000000000000000000000000000000000f5" as Hex;
const OTHER = "0x00000000000000000000000000000000000000f6" as Hex;
const EVM_WALLET = "0x00000000000000000000000000000000000000e2" as Hex;
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Hex;
const T1 = addr(0x71);
const AD1 = addr(0xad01);
const USDC = (n: number) => BigInt(Math.round(n * 1e6)) * 10n ** 12n;
const MINT = new PublicKey(new Uint8Array(32).fill(7)).toBase58();

interface Setup { pending: Hex; adapterOf: Hex; named: boolean }
function chain() {
  const setups = new Map<Hex, Setup>();
  const logs: { topics: Hex[]; data: Hex; block: number; index: number }[] = [];
  const at = (origin: Hex): Setup => {
    const k = tokenKeyOf(0, origin);
    if (!setups.has(k)) setups.set(k, { pending: zeroAddress, adapterOf: zeroAddress, named: false });
    return setups.get(k)!;
  };
  const begin = (origin: Hex, adapter: Hex, block: number): void => {
    const s = at(origin);
    s.pending = adapter;
    logs.push({ block, index: 0, topics: encodeEventTopics({ abi: workerFactoryAbi, eventName: "Begun", args: { originNetwork: 0, originToken: origin } }) as Hex[], data: encodeAbiParameters(parseAbiParameters("address adapter, address caller"), [adapter, EVM_WALLET]) });
  };
  const read = vi.fn(async (_net: number, to: Hex, _abi: Abi, fn: string, args: readonly unknown[]): Promise<unknown> => {
    if (to.toLowerCase() === FACTORY) {
      if (fn === "openSetup") return true;
      const s = [...setups.entries()].find(([k]) => k === args[0])?.[1] ?? at(T1);
      if (fn === "pending") return s.pending;
      if (fn === "adapterOf") return s.adapterOf;
    }
    if (fn === "metadataCreated") return [...setups.values()].find((s) => (s.pending !== zeroAddress ? s.pending : s.adapterOf).toLowerCase() === to.toLowerCase())?.named ?? false;
    if (fn === "mintId") return pubkeyToBytes32(MINT);
    throw new Error(`unexpected read ${fn}`);
  });
  const reads = { blockNumber: async () => 1000, logs: vi.fn(async (_n: number, q: { fromBlock: number; toBlock: number }) => logs.filter((l) => l.block >= q.fromBlock && l.block <= q.toBlock)) };
  return { at, begin, read, reads };
}

function make(c: ReturnType<typeof chain>, o: { v6?: boolean } = { v6: true }) {
  const order: string[] = [];
  const events: { event: string; fields?: Record<string, unknown> }[] = [];
  const key = {
    balance: vi.fn(async () => USDC(45)),
    gasPrice: vi.fn(async () => 100_000_000_000n),
    estimate: vi.fn(async () => 20_000_000n),
    metadata: vi.fn(async (call: { data: Hex }) => {
      const decoded = o.v6 ? decodeFunctionData({ abi: workerFactoryV6Abi, data: call.data }) : decodeFunctionData({ abi: workerFactoryAbi, data: call.data });
      c.at(decoded.args![1] as Hex).named = true;
      order.push("metadata");
      return `0x${"ab".repeat(32)}` as Hex;
    }),
    finish: vi.fn(async (call: { data: Hex }) => {
      const { args } = decodeFunctionData({ abi: workerFactoryAbi, data: call.data });
      const s = c.at(args![1] as Hex);
      s.adapterOf = s.pending;
      s.pending = zeroAddress;
      order.push("finish");
      return `0x${"cd".repeat(32)}` as Hex;
    }),
    inFlight: vi.fn(async () => false),
  };
  const finisher = createSetupFinisher({ read: c.read as never, reads: c.reads, romeNetworkId: ROME, factory: FACTORY, fromBlock: 0, hotKey: key, bookMode: true, ...(o.v6 && { v6: true }), now: () => 1_000_000, log: (event, fields) => void events.push({ event, ...(fields && { fields }) }) });
  return { finisher, key, order, events };
}

describe("the worker with the factory v6 client on", () => {
  it("finishes a pending setup and names it with the metadata account and bump of the adapter's mint; it sends no verifyOrigin", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    const m = make(c);
    for (let i = 0; i < 3; i++) await m.finisher.pass();
    expect(m.order).toEqual(["finish", "metadata"]);
    const nameCall = m.key.metadata.mock.calls[0]![0].data;
    const { account, bump } = metadataAccountOf(MINT);
    expect(decodeFunctionData({ abi: workerFactoryV6Abi, data: nameCall }).args).toEqual([0, T1, account, bump]);
    expect(nameCall.slice(0, 10)).toBe(toFunctionSelector("metadata(uint32,address,bytes32,uint8)"));
    expect("verify" in m.key).toBe(false);
    expect(c.read.mock.calls.map((x) => x[3])).not.toContain("verifiedMetadata");
  });

  it("the metadata account is the PDA of the Metaplex program for the mint, with its bump", () => {
    const [pda, bump] = PublicKey.findProgramAddressSync([Buffer.from("metadata"), METAPLEX_PROGRAM.toBuffer(), new PublicKey(MINT).toBuffer()], METAPLEX_PROGRAM);
    expect(metadataAccountOf(MINT)).toEqual({ account: pubkeyToBytes32(pda.toBase58()), bump });
  });

  it("with the switch off the name is the earlier form", async () => {
    const c = chain();
    c.begin(T1, AD1, 500);
    const m = make(c, { v6: false });
    await m.finisher.pass();
    expect(m.order).toEqual(["finish", "metadata"]);
    expect(decodeFunctionData({ abi: workerFactoryAbi, data: m.key.metadata.mock.calls[0]![0].data }).args).toEqual([0, T1]);
  });
});

describe("the hot key signs the v6 name only with the switch on, and never a verifyOrigin", () => {
  const word = (n: number) => n.toString(16).padStart(64, "0");
  const verifyData = `${toFunctionSelector("verifyOrigin(uint32,address,string,string,uint8)")}${word(0)}${word(1)}`;
  const nameData = `${toFunctionSelector("metadata(uint32,address,bytes32,uint8)")}${word(0)}${word(1)}${word(2)}${word(3)}`;
  const oldName = `${toFunctionSelector("metadata(uint32,address)")}${word(0)}${word(1)}`;
  const passData = toFunctionSelector("ensurePassThrough()");

  it("the name is the four-word form with v6 and the two-word form without; each refuses the other", () => {
    expect(() => assertName({ to: FACTORY, data: nameData }, FACTORY, true)).not.toThrow();
    expect(() => assertName({ to: FACTORY, data: oldName }, FACTORY, true)).toThrow();
    expect(() => assertName({ to: FACTORY, data: oldName }, FACTORY)).not.toThrow();
    expect(() => assertName({ to: FACTORY, data: nameData }, FACTORY)).toThrow();
  });

  it("ensurePassThrough: no arguments, no value, only to an adapter the worker named", () => {
    const allowed = (to: string) => to.toLowerCase() === AD1;
    expect(() => assertPassThrough({ to: AD1, data: passData }, allowed)).not.toThrow();
    expect(() => assertPassThrough({ to: OTHER, data: passData }, allowed)).toThrow(/canonical adapter only/);
    expect(() => assertPassThrough({ to: AD1, data: passData }, undefined)).toThrow();
    expect(() => assertPassThrough({ to: AD1, data: `${passData}00` }, allowed)).toThrow();
    expect(() => assertPassThrough({ to: AD1, data: passData, value: "1" }, allowed)).toThrow(/no value/);
  });

  it("the key's provider refuses the four-word name when the switch is off, and a verifyOrigin always", async () => {
    const account = { address: "0x00000000000000000000000000000000000000a0", signTransaction: async () => "0x" } as never;
    const rpc = async () => "0x1" as never;
    const off = createHotKey({ account, bridge: addr(0xb1), factory: FACTORY, name: true, rpc });
    await expect(off.provider.request({ method: "eth_sendTransaction", params: [{ to: FACTORY, data: verifyData }] })).rejects.toThrow(/claims to the Rome bridge only/);
    const verifies = createHotKey({ account, bridge: addr(0xb1), factory: FACTORY, name: true, v6: true, rpc });
    await expect(verifies.provider.request({ method: "eth_sendTransaction", params: [{ to: FACTORY, data: verifyData }] })).rejects.toThrow(/claims to the Rome bridge only/);
    await expect(verifies.estimate({ to: FACTORY, data: verifyData as Hex })).rejects.toThrow(/finish/);
    await expect(off.provider.request({ method: "eth_sendTransaction", params: [{ to: FACTORY, data: nameData }] })).rejects.toThrow(/claims to the Rome bridge only/);
    await expect(off.provider.request({ method: "eth_sendTransaction", params: [{ to: AD1, data: passData }] })).rejects.toThrow(/canonical adapter only/);
    const on = createHotKey({ account, bridge: addr(0xb1), factory: FACTORY, name: true, v6: true, rpc });
    await expect(on.estimate({ to: FACTORY, data: nameData as Hex })).resolves.toBeGreaterThan(0n);
    await expect(on.estimate({ to: AD1, data: passData })).rejects.toThrow(/canonical adapter only/);
  });
});
