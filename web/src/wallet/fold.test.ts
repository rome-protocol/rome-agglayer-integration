import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, SystemProgram } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { buildUnsignedEip1559Rlp, parseV1Message, syntheticAddress, type LaneSigner } from "@rome-protocol/sdk";
import * as realSdk from "@rome-protocol/sdk";
import { keccak256 } from "viem";

// Only the receipt wait is replaced; the proxy is a stub fetch, and the assembly of the DoTxUnsigned and of the v1 message is the real one.
const sdk = vi.hoisted(() => ({ waitForReceipt: vi.fn() }));
vi.mock("@rome-protocol/sdk", async (orig) => ({ ...(await orig<typeof import("@rome-protocol/sdk")>()), ...sdk }));

import type { StepView } from "../app/api";
import { PossiblySent, UserFacingError } from "./errors";
import { FOLD_GAS_LIMIT, FoldRefused, ProxyAnswered, emulateAccountsAfter, prepareFold, preInstructionWire, sendFoldedGroup } from "./fold";
import { LIGHTHOUSE_ROOM_BYTES, unsignedCallHash } from "./oneSignature";
import type { LaneCtx } from "./solanaLane";
import { LIGHTHOUSE_PROGRAM_ID, parseV1Message as parseWire } from "./walletRewrite";
import { encode } from "./walletRewrite.fixtures";

const programId = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;
const WRAPPER = "0x00000000000000000000000000000000000000a1";
const BRIDGE = "0x00000000000000000000000000000000000000b1";
const HELPER = "0x00000000000000000000000000000000000000c1";
const b58 = (k: { toBase58(): string }) => k.toBase58();
const hex = (u: Uint8Array) => Buffer.from(u).toString("hex");

interface Proxy { calls: { method: string; params: unknown[] }[]; emulate: (params: unknown[]) => unknown; estimate: () => unknown }

/** A proxy that answers each read of a Rome call; `emulate` decides the account list (or an error answer) of rome_emulateCallAccounts. */
function proxy(kp: Keypair, emulate?: (params: unknown[]) => unknown): { fetchImpl: ReturnType<typeof vi.fn>; p: Proxy } {
  const base: Record<string, unknown> = { eth_getBlockByNumber: { baseFeePerGas: "0x3" }, eth_maxPriorityFeePerGas: "0x1", eth_gasPrice: "0x4", eth_getTransactionCount: "0x5" };
  const p: Proxy = {
    calls: [],
    estimate: () => "0x15f90",
    emulate: emulate ?? (() => [
      { pubkey: kp.publicKey.toBase58(), is_signer: true, is_writable: true },
      { pubkey: Keypair.generate().publicKey.toBase58(), is_signer: false, is_writable: true },
      { pubkey: programId.toBase58(), is_signer: false, is_writable: false },
    ]),
  };
  const fetchImpl = vi.fn(async (_u: unknown, init?: { body?: unknown }) => {
    const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    p.calls.push({ method, params });
    if (method === "rome_emulateCallAccounts") {
      const r = p.emulate(params) as { error?: unknown } | unknown[];
      return new Response(JSON.stringify(Array.isArray(r) ? { jsonrpc: "2.0", id: 1, result: r } : { jsonrpc: "2.0", id: 1, ...r }), { status: 200 });
    }
    const result = method === "eth_estimateGas" ? p.estimate() : base[method];
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200 });
  });
  return { fetchImpl, p };
}

function setup(o: { guards?: boolean; fixes?: boolean; emulate?: (params: unknown[]) => unknown; held?: bigint } = {}) {
  const kp = Keypair.generate();
  const sent: Uint8Array[] = [];
  const signV1Wire = vi.fn(async () => new Uint8Array(64).fill(7));
  const signer: LaneSigner = { payer: kp.publicKey, signAuthHash: vi.fn(async () => { throw new Error("signMessage must not be asked"); }), signV1Wire };
  const connection = {
    getTokenAccountBalance: vi.fn(async () => ({ value: { amount: String(o.held ?? 0n) } })),
    getAccountInfo: vi.fn(async () => null),
    getLatestBlockhash: vi.fn(async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 })),
    sendRawTransaction: vi.fn(async (raw: Uint8Array) => { sent.push(raw); return "5sig"; }),
    getSignatureStatuses: vi.fn(async (): Promise<{ value: { confirmationStatus: string; err: unknown }[] }> => ({ value: [{ confirmationStatus: "confirmed", err: null }] })),
  };
  const { fetchImpl, p } = proxy(kp, o.emulate);
  const c: LaneCtx = { connection: connection as never, signer, programId: programId.toBase58(), chainId: 200010, proxyUrl: "http://localhost/proxy", fetchImpl: fetchImpl as never, ...(o.guards ? { walletGuards: true } : {}), ...(o.fixes ? { walletFixes: true } : {}) };
  return { c, kp, signV1Wire, sent, connection, p };
}

const native = (id: string, params: Record<string, string | number | boolean>): StepView => ({ id, kind: "solana-instructions", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: id, oneTime: false, skipIf: null, params });
const rome = (id: string, to: string, data: string, over: Partial<StepView> = {}): StepView => ({ id, kind: "rome-call-from-solana", chain: "Rome", networkId: 7, to, data, value: "0", label: id, oneTime: false, skipIf: null, relayOnRefusal: false, ...over });
const fundMove = (kp: Keypair, over: Record<string, string | number | boolean> = {}) => native("fund-move", {
  op: "fund-move", programId: programId.toBase58(), chainId: 200010, mint: mint.toBase58(), amount: "1000000", wallet: kp.publicKey.toBase58(), romeAddress: "0x00", tokenProgram: b58(TOKEN_PROGRAM_ID), wrapSol: false, ...over,
});
const limits = { mint: mint.toBase58(), amount: "1000000" };
const msgOf = (wire: Uint8Array) => parseV1Message(wire.subarray(0, wire.length - 64));
/** The fee the config carries, read with the wallet check's own parser. */
const feeOf = (wire: Uint8Array) => parseWire(wire.subarray(0, wire.length - 64)).fee;
const programOf = (m: ReturnType<typeof msgOf>, i: number) => m.accountKeys[m.instructions[i]!.programIdIndex]!;

beforeEach(() => {
  vi.resetAllMocks();
  sdk.waitForReceipt.mockResolvedValue({ status: "0x1" });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("the EVM hash of a call behind other instructions", () => {
  const sig = Uint8Array.from({ length: 64 }, (_, i) => i);
  it("is keccak256(signature || index): the index is the call's, never 0 once something is folded ahead of it", () => {
    for (const index of [0, 2, 5, 7]) {
      const bytes = new Uint8Array(65);
      bytes.set(sig);
      bytes[64] = index;
      expect(unsignedCallHash(sig, index)).toBe(keccak256(bytes));
    }
    expect(unsignedCallHash(sig, 2)).not.toBe(unsignedCallHash(sig, 0));
    expect(unsignedCallHash(sig, 5)).not.toBe(unsignedCallHash(sig, 2));
    expect(unsignedCallHash(sig)).toBe(unsignedCallHash(sig, 0));
  });
  it("refuses an index that is not one byte", () => {
    expect(() => unsignedCallHash(sig, -1)).toThrow();
    expect(() => unsignedCallHash(sig, 256)).toThrow();
    expect(() => unsignedCallHash(sig, 1.5)).toThrow();
  });
});

describe("discovery with the instructions ahead of the call", () => {
  const kp = Keypair.generate();
  const call = { from: syntheticAddress(kp.publicKey), to: BRIDGE as `0x${string}`, data: "0xdead" as `0x${string}` };
  it("sends opts.preInstructions in the proxy's shape (base58 keys, base64 data), and only when there are some", async () => {
    const ix = SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: mint, lamports: 5n });
    expect(preInstructionWire(ix)).toEqual({
      programId: SystemProgram.programId.toBase58(),
      keys: [{ pubkey: kp.publicKey.toBase58(), isSigner: true, isWritable: true }, { pubkey: mint.toBase58(), isSigner: false, isWritable: true }],
      data: Buffer.from(ix.data).toString("base64"),
    });
    const { fetchImpl, p } = proxy(kp);
    await emulateAccountsAfter("http://x", call, kp.publicKey.toBase58(), [ix], fetchImpl as never);
    await emulateAccountsAfter("http://x", call, kp.publicKey.toBase58(), [], fetchImpl as never);
    expect(p.calls[0]!.params).toHaveLength(3);
    expect(p.calls[0]!.params[2]).toEqual({ preInstructions: [preInstructionWire(ix)] });
    // none: exactly the two-parameter request of the SDK
    expect(p.calls[1]!.params).toEqual([{ from: call.from, to: call.to, data: call.data }, kp.publicKey.toBase58()]);
  });
  it("answers an error answer as ProxyAnswered with the proxy's code, and a read that gives no list as an error", async () => {
    const refused = proxy(kp, () => ({ error: { code: -32602, message: "preInstructions are not enabled on this proxy" } }));
    const e = await emulateAccountsAfter("http://x", call, kp.publicKey.toBase58(), [], refused.fetchImpl as never).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ProxyAnswered);
    expect((e as ProxyAnswered).code).toBe(-32602);
    expect((e as Error).message).toMatch(/^rome_emulateCallAccounts: /);
    const odd = proxy(kp, () => ({ result: "nope" }));
    await expect(emulateAccountsAfter("http://x", call, kp.publicKey.toBase58(), [], odd.fetchImpl as never)).rejects.toThrow(/no account list/);
  });
});

describe("a send folded behind the wallet's top-up", () => {
  it("is one transaction: the top-up first, then the DoTxUnsigned, then the flat fee; the proxy is told the top-up; the gas limit is the fixed ceiling and is not estimated", async () => {
    const s = setup();
    const fee = { lamports: "200000", recipient: Keypair.generate().publicKey.toBase58() };
    const send = rome("send", BRIDGE, "0xdeadbeef", { fee });
    const hash = await sendFoldedGroup(s.c, [fundMove(s.kp), send], limits);
    expect(hash.folded).toBe(true);
    expect(s.signV1Wire).toHaveBeenCalledTimes(1);
    expect(s.sent).toHaveLength(1);
    const m = msgOf(s.sent[0]!);
    // the fund move of a classic mint is the ATA create and ActivateAta (two instructions), then the call, then the fee transfer
    expect(m.instructions).toHaveLength(4);
    expect(programOf(m, 1).equals(programId)).toBe(true);
    expect(m.instructions[1]!.data[0]).toBe(18); // ActivateAta
    expect(programOf(m, 2).equals(programId)).toBe(true);
    expect(m.instructions[2]!.data[0]).toBe(17); // DoTxUnsigned
    expect(programOf(m, 3).equals(SystemProgram.programId)).toBe(true);
    expect(feeOf(s.sent[0]!)).toBe(1n);
    expect(m.computeUnitLimit).toBe(1_350_000);
    // discovery saw the same top-up, in the proxy's shape
    const emulate = s.p.calls.find((x) => x.method === "rome_emulateCallAccounts")!;
    expect(emulate.params[2]).toMatchObject({ preInstructions: [{ programId: expect.any(String) }, { programId: programId.toBase58() }] });
    expect((emulate.params[2] as { preInstructions: unknown[] }).preInstructions).toHaveLength(2);
    // the gas limit is the ceiling, and eth_estimateGas is not asked
    expect(s.p.calls.some((x) => x.method === "eth_estimateGas")).toBe(false);
    const fees = await realSdk.sizeSolanaLaneFee(s.c.proxyUrl, { from: syntheticAddress(s.kp.publicKey), to: BRIDGE as `0x${string}`, data: "0xdeadbeef" }, { fetchImpl: setup().c.fetchImpl as never });
    const want = buildUnsignedEip1559Rlp({ chainId: 200010, nonce: 5n, maxFeePerGas: fees.maxFeePerGas, maxPriorityFeePerGas: fees.maxPriorityFeePerGas, gasLimit: FOLD_GAS_LIMIT, to: BRIDGE as `0x${string}`, data: "0xdeadbeef" });
    expect(`0x${hex(m.instructions[2]!.data.subarray(1))}`).toBe(want);
  });
  it("puts the call at index 2 (or 5 with a SOL wrap) and looks its receipt up under keccak256(signature || index), never index 0", async () => {
    const plain = setup();
    await sendFoldedGroup(plain.c, [fundMove(plain.kp), rome("send", BRIDGE, "0xde")], limits);
    expect(sdk.waitForReceipt.mock.calls[0]![1]).toBe(unsignedCallHash(new Uint8Array(64).fill(7), 2));
    expect(sdk.waitForReceipt.mock.calls[0]![1]).not.toBe(unsignedCallHash(new Uint8Array(64).fill(7), 0));
    sdk.waitForReceipt.mockClear();
    const wrapped = setup();
    const wsol = fundMove(wrapped.kp, { mint: NATIVE_MINT.toBase58(), wrapSol: true });
    await sendFoldedGroup(wrapped.c, [wsol, rome("send", BRIDGE, "0xde")], { mint: NATIVE_MINT.toBase58(), amount: "1000000" });
    const m = msgOf(wrapped.sent[0]!);
    expect(m.instructions.findIndex((ix) => ix.data[0] === 17 && programOf(m, m.instructions.indexOf(ix)).equals(programId))).toBe(5);
    expect(sdk.waitForReceipt.mock.calls[0]![1]).toBe(unsignedCallHash(new Uint8Array(64).fill(7), 5));
    // the proxy was told all five of the wrap and the top-up (the bound is eight)
    const emulate = wrapped.p.calls.find((x) => x.method === "rome_emulateCallAccounts")!;
    expect((emulate.params[2] as { preInstructions: unknown[] }).preInstructions).toHaveLength(5);
  });
  it("adds the Lighthouse asserts a wallet put in front of the transaction to the call's index (Phantom on mainnet puts some before ours)", async () => {
    const s = setup({ guards: true });
    const signWire = vi.fn(async (unsigned: Uint8Array) => {
      const p = parseWire(unsigned.subarray(0, unsigned.length - 64));
      const writableEnd = p.keys.length - p.header.numReadonlyUnsigned;
      const entries = p.keys.map((key, i) => ({ key, signer: i < p.header.numRequiredSignatures, writable: i < p.header.numRequiredSignatures ? i < p.header.numRequiredSignatures - p.header.numReadonlySigned : i < writableEnd }));
      entries.push({ key: LIGHTHOUSE_PROGRAM_ID, signer: false, writable: false });
      const ix = p.instructions.map((x) => ({ program: p.keys[x.program]!, accounts: x.accounts.map((a) => p.keys[a]!), data: [...x.data] }));
      const assert = (n: number) => ({ program: LIGHTHOUSE_PROGRAM_ID, accounts: [p.keys[0]!], data: [n, 1] });
      const message = encode({ entries, instructions: [assert(6), assert(10), ...ix, assert(6)], blockhash: p.blockhash, ...(p.fee === undefined ? {} : { fee: p.fee }), ...(p.computeUnitLimit === undefined ? {} : { cu: p.computeUnitLimit }), ...(p.loadedAccountsDataSize === undefined ? {} : { loaded: p.loadedAccountsDataSize }), ...(p.heapBytes === undefined ? {} : { heap: p.heapBytes }) });
      const out = new Uint8Array(message.length + 64);
      out.set(message);
      out.fill(7, message.length);
      return out;
    });
    s.c.signer = { ...s.c.signer, signWire } as never;
    await sendFoldedGroup(s.c, [fundMove(s.kp), rome("send", BRIDGE, "0xde")], limits);
    // the call was at index 2 of the transaction we built; two asserts now stand in front of it
    expect(signWire).toHaveBeenCalledTimes(1);
    expect(s.sent[0]!.length).toBeGreaterThan(0);
    expect(sdk.waitForReceipt.mock.calls[0]![1]).toBe(unsignedCallHash(new Uint8Array(64).fill(7), 4));
    expect(sdk.waitForReceipt.mock.calls[0]![1]).not.toBe(unsignedCallHash(new Uint8Array(64).fill(7), 2));
  });
  it("never closes the wrapped-SOL account, even with the wallet-fixes switch on: the folded call spends the wrapped SOL (the close belongs to a fund move sent alone)", async () => {
    const s = setup({ guards: true, fixes: true });
    await sendFoldedGroup(s.c, [fundMove(s.kp, { mint: NATIVE_MINT.toBase58(), wrapSol: true }), rome("send", BRIDGE, "0xde")], { mint: NATIVE_MINT.toBase58(), amount: "1000000" });
    const m = msgOf(s.sent[0]!);
    // create ata, transfer, sync, create the Rome account's ata, ActivateAta, the call: no instruction of the token program closes anything
    expect(m.instructions).toHaveLength(6);
    expect(m.instructions.some((ix, i) => programOf(m, i).equals(TOKEN_PROGRAM_ID) && ix.data[0] === 9)).toBe(false);
    expect(s.connection.getAccountInfo).not.toHaveBeenCalled();
  });
  it("a send with no receipt yet may have landed, and carries the hash under the call's real index", async () => {
    const s = setup();
    sdk.waitForReceipt.mockResolvedValue(null);
    const e = await sendFoldedGroup(s.c, [fundMove(s.kp), rome("send", BRIDGE, "0xde")], limits).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PossiblySent);
    expect((e as PossiblySent).hash).toBe(unsignedCallHash(new Uint8Array(64).fill(7), 2));
  });
  it("is the same transaction with the wallet guards on, with room kept for Lighthouse and one address", async () => {
    const off = setup();
    await sendFoldedGroup(off.c, [fundMove(off.kp), rome("send", BRIDGE, "0xde")], limits);
    const on = setup({ guards: true });
    await sendFoldedGroup(on.c, [fundMove(on.kp), rome("send", BRIDGE, "0xde")], limits);
    expect(feeOf(on.sent[0]!)).toBe(1n);
    expect(feeOf(off.sent[0]!)).toBe(1n);
    expect(msgOf(on.sent[0]!).instructions).toHaveLength(msgOf(off.sent[0]!).instructions.length);
  });
  it("never asks for a signMessage", async () => {
    const s = setup();
    await sendFoldedGroup(s.c, [fundMove(s.kp), rome("send", BRIDGE, "0xde")], limits);
    expect((s.c.signer as unknown as { signAuthHash: ReturnType<typeof vi.fn> }).signAuthHash).not.toHaveBeenCalled();
  });
  it("waits for the steps ahead of the group before it asks the proxy for anything", async () => {
    const s = setup();
    const order: string[] = [];
    s.p.emulate = () => { order.push("discover"); return [{ pubkey: s.kp.publicKey.toBase58(), is_signer: true, is_writable: true }]; };
    await sendFoldedGroup(s.c, [fundMove(s.kp), rome("send", BRIDGE, "0xde")], limits, async () => { order.push("wait"); });
    expect(order).toEqual(["wait", "discover"]);
  });
  it("the step's own checks still hold: another wallet, another network or more than the quote's amount signs nothing", async () => {
    const s = setup();
    const other = Keypair.generate().publicKey.toBase58();
    await expect(sendFoldedGroup(s.c, [fundMove(s.kp, { wallet: other }), rome("send", BRIDGE, "0xde")], limits)).rejects.toThrow(/another account/);
    await expect(sendFoldedGroup(s.c, [fundMove(s.kp, { chainId: 1 }), rome("send", BRIDGE, "0xde")], limits)).rejects.toThrow(/out of date/);
    await expect(sendFoldedGroup(s.c, [fundMove(s.kp, { amount: "1000001" }), rome("send", BRIDGE, "0xde")], limits)).rejects.toThrow(/out of date/);
    expect(s.signV1Wire).not.toHaveBeenCalled();
  });
});

describe("a fold that is refused before the wallet is asked", () => {
  const group = (kp: Keypair) => [fundMove(kp), rome("send", BRIDGE, "0xde")];
  it("is refused, nothing signed or sent, when the proxy answers -32602 (the switch is off or a program is not on its list)", async () => {
    const s = setup({ emulate: () => ({ error: { code: -32602, message: "preInstructions are not enabled on this proxy" } }) });
    expect(await sendFoldedGroup(s.c, group(s.kp), limits)).toEqual({ folded: false });
    expect(s.signV1Wire).not.toHaveBeenCalled();
    expect(s.sent).toHaveLength(0);
  });
  it("is refused when the call does not simulate behind the top-up (a revert after the instructions is the proxy's code 3)", async () => {
    const s = setup({ emulate: () => ({ error: { code: 3, message: "execution reverted" } }) });
    expect(await sendFoldedGroup(s.c, group(s.kp), limits)).toEqual({ folded: false });
    expect(s.signV1Wire).not.toHaveBeenCalled();
  });
  it("is refused when it does not fit: more than 63 addresses (one is kept for a wallet's own instruction), and past 4,096 bytes", async () => {
    const many = (n: number) => Array.from({ length: n }, () => ({ pubkey: Keypair.generate().publicKey.toBase58(), is_signer: false, is_writable: true }));
    const wide = setup({ emulate: () => many(70) });
    const reason = await prepareFold(wide.c, { pre: [], calls: [{ to: BRIDGE, data: "0xde", value: "0" }] }).catch((x: unknown) => x);
    expect(reason).toBeInstanceOf(FoldRefused);
    expect((reason as FoldRefused).size).toBe(true);
    expect(await sendFoldedGroup(wide.c, group(wide.kp), limits)).toEqual({ folded: false });
    const big = setup();
    const e = await prepareFold(big.c, { pre: [], calls: [{ to: BRIDGE, data: `0x${"aa".repeat(4100)}`, value: "0" }] }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FoldRefused);
    expect((e as FoldRefused).size).toBe(true);
    expect(big.signV1Wire).not.toHaveBeenCalled();
  });
  it("keeps room for Lighthouse when the wallet guards are on: a message that fits without it is refused with it", async () => {
    const dataLen = (guards: boolean) => async (n: number) => {
      const s = setup({ guards });
      return prepareFold(s.c, { pre: [], calls: [{ to: BRIDGE, data: `0x${"aa".repeat(n)}`, value: "0" }] });
    };
    // find a payload that fits without the room and not with it
    const base = await dataLen(false)(10);
    const used = base.message.length + 64;
    const n = 10 + (4096 - used) - 10; // leaves 10 bytes: under the room
    await expect(dataLen(false)(n)).resolves.toBeDefined();
    const e = await dataLen(true)(n).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FoldRefused);
    expect(LIGHTHOUSE_ROOM_BYTES).toBeGreaterThanOrEqual(132);
    await expect(dataLen(true)(n - LIGHTHOUSE_ROOM_BYTES)).resolves.toBeDefined();
  });
  it("is refused when the instructions ahead of the call are more than the proxy takes (8)", async () => {
    const s = setup();
    const ix = SystemProgram.transfer({ fromPubkey: s.kp.publicKey, toPubkey: mint, lamports: 1n });
    const e = await prepareFold(s.c, { pre: Array.from({ length: 9 }, () => ix), calls: [{ to: BRIDGE, data: "0xde", value: "0" }] }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(FoldRefused);
    expect(s.p.calls).toHaveLength(0);
  });
  it("is NOT a refusal when the proxy does not answer or Solana does not: that is shown as the plain line, and nothing is signed", async () => {
    const s = setup();
    (s.c.fetchImpl as unknown as ReturnType<typeof vi.fn>).mockRejectedValue(new TypeError("fetch failed"));
    const e = await sendFoldedGroup(s.c, group(s.kp), limits).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(UserFacingError);
    expect((e as Error).message).toBe("Rome is not responding. Try again shortly.");
    const t = setup();
    t.connection.getLatestBlockhash.mockRejectedValue(new Error("429"));
    const e2 = await sendFoldedGroup(t.c, group(t.kp), limits).catch((x: unknown) => x);
    expect((e2 as Error).message).toBe("Solana is not responding. Try again shortly.");
    expect(s.signV1Wire).not.toHaveBeenCalled();
    expect(t.signV1Wire).not.toHaveBeenCalled();
  });
  it("is not undone after the wallet signed: a failure on chain is a failure of the group, with no second signature", async () => {
    const s = setup();
    s.connection.getSignatureStatuses.mockResolvedValue({ value: [{ confirmationStatus: "confirmed", err: { InstructionError: [2, "Custom"] } }] });
    await expect(sendFoldedGroup(s.c, group(s.kp), limits)).rejects.toThrow(/rejected this step/);
    expect(s.signV1Wire).toHaveBeenCalledTimes(1);
  });
});

describe("the one-time grants of a mint in one transaction", () => {
  const grants = [rome("grant-token", HELPER, "0xa1a1"), rome("grant-bridge", WRAPPER, "0xb2b2")];
  it("are two DoTxUnsigned at nonces n and n+1, each discovered on its own, with no flat fee; the last call's index is its receipt's", async () => {
    const s = setup();
    const r = await sendFoldedGroup(s.c, grants, limits);
    expect(r.folded).toBe(true);
    expect(s.signV1Wire).toHaveBeenCalledTimes(1);
    const m = msgOf(s.sent[0]!);
    expect(m.instructions).toHaveLength(2);
    expect(m.instructions.every((ix) => ix.data[0] === 17)).toBe(true);
    expect(feeOf(s.sent[0]!)).toBe(1n);
    const emulates = s.p.calls.filter((x) => x.method === "rome_emulateCallAccounts");
    expect(emulates).toHaveLength(2);
    // no top-up: the requests are the plain two-parameter ones, and the gas is estimated as for any call
    expect(emulates.every((x) => x.params.length === 2)).toBe(true);
    expect(s.p.calls.filter((x) => x.method === "eth_estimateGas")).toHaveLength(2);
    // nonces 5 and 6 (the proxy said 0x5)
    const fee = await realSdk.sizeSolanaLaneFee(s.c.proxyUrl, { from: syntheticAddress(s.kp.publicKey), to: HELPER as `0x${string}`, data: "0xa1a1" }, { fetchImpl: setup().c.fetchImpl as never });
    const rlpAt = (nonce: bigint, to: string, data: string, gasLimit: bigint) => buildUnsignedEip1559Rlp({ chainId: 200010, nonce, ...fee, gasLimit, to: to as `0x${string}`, data: data as `0x${string}` });
    expect(`0x${hex(m.instructions[0]!.data.subarray(1))}`).toBe(rlpAt(5n, HELPER, "0xa1a1", realSdk.padRomeGas(0x15f90n)));
    expect(`0x${hex(m.instructions[1]!.data.subarray(1))}`).toBe(rlpAt(6n, WRAPPER, "0xb2b2", realSdk.padRomeGas(0x15f90n)));
    expect(sdk.waitForReceipt.mock.calls[0]![1]).toBe(unsignedCallHash(new Uint8Array(64).fill(7), 1));
  });
  it("with the top-up ahead of them: both are discovered behind it, with the fixed gas ceiling, and the last call sits after the top-up and the first call", async () => {
    const s = setup();
    await sendFoldedGroup(s.c, [fundMove(s.kp), ...grants], limits);
    const emulates = s.p.calls.filter((x) => x.method === "rome_emulateCallAccounts");
    expect(emulates).toHaveLength(2);
    expect(emulates.every((x) => (x.params[2] as { preInstructions: unknown[] }).preInstructions.length === 2)).toBe(true);
    expect(s.p.calls.some((x) => x.method === "eth_estimateGas")).toBe(false);
    expect(sdk.waitForReceipt.mock.calls[0]![1]).toBe(unsignedCallHash(new Uint8Array(64).fill(7), 3));
  });
  it("a grant that fails to simulate refuses the pair: they are signed one by one", async () => {
    let n = 0;
    const s = setup({ emulate: () => (++n === 2 ? { error: { code: 3, message: "execution reverted" } } : [{ pubkey: Keypair.generate().publicKey.toBase58(), is_signer: false, is_writable: true }]) });
    expect(await sendFoldedGroup(s.c, grants, limits)).toEqual({ folded: false });
    expect(s.signV1Wire).not.toHaveBeenCalled();
  });
  it("a grants group is not a send: a missing receipt says where to look (confirmed on Solana, not shown yet), never 'rejected'", async () => {
    const s = setup();
    sdk.waitForReceipt.mockResolvedValue(null);
    const e = await sendFoldedGroup(s.c, grants, limits).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PossiblySent);
    expect((e as PossiblySent).row).toBe("A14");
    expect((e as Error).message).toMatch(/^Confirmed on Solana\./);
  });
});

describe("a Move's token account ahead of its transfer", () => {
  it("is one transaction: the idempotent create, then the transfer; the call is at index 1", async () => {
    const s = setup();
    const ata = native("create-token-account", { op: "create-token-account", mint: mint.toBase58(), wallet: s.kp.publicKey.toBase58(), tokenProgram: b58(TOKEN_PROGRAM_ID) });
    const move = rome("move-to-wallet", HELPER, "0xc3c3");
    const r = await sendFoldedGroup(s.c, [ata, move], { mint: null, amount: "0" });
    expect(r.folded).toBe(true);
    const m = msgOf(s.sent[0]!);
    expect(m.instructions).toHaveLength(2);
    expect(m.instructions[0]!.data.length).toBe(1); // CreateIdempotent
    expect(m.instructions[0]!.data[0]).toBe(1);
    expect(m.instructions[1]!.data[0]).toBe(17);
    expect(feeOf(s.sent[0]!)).toBe(1n);
    expect(sdk.waitForReceipt.mock.calls[0]![1]).toBe(unsignedCallHash(new Uint8Array(64).fill(7), 1));
    const emulate = s.p.calls.find((x) => x.method === "rome_emulateCallAccounts")!;
    expect((emulate.params[2] as { preInstructions: unknown[] }).preInstructions).toHaveLength(1);
    // a Move is not a send: no flat fee, no "may have landed"
    expect(s.p.calls.some((x) => x.method === "eth_estimateGas")).toBe(false);
  });
});

describe("a group that is not in the shape of a fold", () => {
  it("a single step, or a Rome call before a native step, signs nothing", async () => {
    const s = setup();
    await expect(sendFoldedGroup(s.c, [rome("send", BRIDGE, "0xde")], limits)).rejects.toBeInstanceOf(UserFacingError);
    await expect(sendFoldedGroup(s.c, [rome("send", BRIDGE, "0xde"), fundMove(s.kp)], limits)).rejects.toBeInstanceOf(UserFacingError);
    await expect(sendFoldedGroup(s.c, [fundMove(s.kp), fundMove(s.kp)], limits)).rejects.toBeInstanceOf(UserFacingError);
    expect(s.signV1Wire).not.toHaveBeenCalled();
  });
});
