// The compute-limit sizing (wallet guards ON) and the wallet fixes switch (a dead blockhash asked again only when never seen; the wrapped-SOL account the
// action's own wrap emptied is closed, the person's own never). A fake wallet really signs with a throwaway key whatever message it returns. Switch OFF is byte-identical to before.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, SystemProgram, type AccountMeta } from "@solana/web3.js";
import { AccountLayout, NATIVE_MINT, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { ed25519 } from "@noble/curves/ed25519";

const sdk = vi.hoisted(() => ({ emulateCallAccounts: vi.fn(), waitForReceipt: vi.fn() }));
vi.mock("@rome-protocol/sdk", async (orig) => ({ ...(await orig<typeof import("@rome-protocol/sdk")>()), ...sdk }));

import { PossiblySent, UserFacingError, WalletRewriteRefused } from "./errors";
import { BLOCKHASH_EXPIRED, BLOCKHASH_YOUNG_MS, compileV1, withBlockhash } from "./oneSignature";
import { LIGHTHOUSE_COMPUTE_ALLOWANCE, sizedComputeLimit } from "./computeLimit";
import { prepareReceive, sendReceive } from "./receive";
import { walletLaneSigner, type StandardWalletLike } from "./signer";
import { sendRomeCall, runSolanaStep, type LaneCtx } from "./solanaLane";
import { fundMoveStep, moveTokens } from "./moveStep.testutil";
import { checkWalletRewrite, parseV1Message } from "./walletRewrite";
import type { StepView } from "../app/api";
import { encode, sorted, type MsgSpec } from "./walletRewrite.fixtures";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const CHAIN = "solana:mainnet";
const kp = Keypair.generate();
const programId = Keypair.generate().publicKey;
const CALL = { to: "0x00000000000000000000000000000000000000b1", data: "0xdeadbeef", value: "0" };
const PROXY: Record<string, unknown> = { eth_estimateGas: "0x15f90", eth_getBlockByNumber: { baseFeePerGas: "0x3" }, eth_maxPriorityFeePerGas: "0x1", eth_gasPrice: "0x4", eth_getTransactionCount: "0x5" };
const accounts = (): AccountMeta[] => [
  { pubkey: kp.publicKey, isSigner: true, isWritable: true },
  { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
  { pubkey: programId, isSigner: false, isWritable: false },
];

/** The wallet's change to a message: a new compute-unit limit, nothing else. */
const withCu = (cu: number) => (message: Uint8Array): Uint8Array => {
  const m = parseV1Message(message);
  const spec: MsgSpec = {
    entries: m.keys.map((key, i) => ({ key, signer: i < m.header.numRequiredSignatures, writable: i < Math.max(0, m.header.numRequiredSignatures - m.header.numReadonlySigned) || (i >= m.header.numRequiredSignatures && i < m.keys.length - m.header.numReadonlyUnsigned) })),
    instructions: m.instructions.map((ix) => ({ program: m.keys[ix.program]!, accounts: ix.accounts.map((a) => m.keys[a]!), data: [...ix.data] })),
    blockhash: m.blockhash, cu,
    ...(m.fee === undefined ? {} : { fee: m.fee }),
    ...(m.loadedAccountsDataSize === undefined ? {} : { loaded: m.loadedAccountsDataSize }), ...(m.heapBytes === undefined ? {} : { heap: m.heapBytes }),
  };
  return encode({ ...spec, entries: sorted(spec.entries) });
};

interface Opts {
  /** What the Solana endpoint's simulation answers (default: ran fine, 45,499 units). `null`: it cannot be reached. */
  simulate?: { err?: unknown; unitsConsumed?: number } | null;
  guards?: boolean;
  fixes?: boolean;
  rewrite?: (message: Uint8Array) => Uint8Array;
  /** Runs when the wallet is asked (the nth time, from 1): a late answer moves the clock. */
  onAsk?: (n: number) => void;
}

function setup(o: Opts = {}) {
  const guards = o.guards ?? true;
  const asked: Uint8Array[] = [];
  const sent: Uint8Array[] = [];
  const simulated: string[] = [];
  const wallet: StandardWalletLike = {
    name: "Test wallet",
    accounts: [{ address: kp.publicKey.toBase58() }],
    features: {
      "solana:signTransaction": {
        signTransaction: async (...inputs: { transaction: Uint8Array }[]) => inputs.map((i) => {
          asked.push(i.transaction);
          o.onAsk?.(asked.length);
          const message = i.transaction.subarray(0, -64);
          const back = o.rewrite ? o.rewrite(message) : message;
          const out = new Uint8Array(back.length + 64);
          out.set(back);
          out.set(ed25519.sign(back, kp.secretKey.slice(0, 32)), back.length);
          return { signedTransaction: out };
        }),
      },
      "solana:signMessage": { signMessage: async () => [{ signature: new Uint8Array(64) }] },
    },
  };
  const blockhashes: string[] = [];
  const connection = {
    rpcEndpoint: "http://localhost/rpc/solana",
    getLatestBlockhash: vi.fn(async () => { const blockhash = Keypair.generate().publicKey.toBase58(); blockhashes.push(blockhash); return { blockhash, lastValidBlockHeight: 1 }; }),
    sendRawTransaction: vi.fn(async (raw: Uint8Array) => { sent.push(raw); return "5sig"; }),
    getSignatureStatuses: vi.fn(async (...args: Any[]): Promise<{ value: ({ confirmationStatus: string; err: null } | null)[] }> => (void args,  ({ value: [{ confirmationStatus: "confirmed", err: null }] }))),
    isBlockhashValid: vi.fn(async (...args: Any[]) => (void args, { value: true })),
    getTokenAccountBalance: vi.fn(async (...args: Any[]): Promise<Any> => { void args; throw new Error("could not find account"); }),
    getAccountInfo: vi.fn(async () => null),
  };
  const fetchImpl = vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
    const { method, params } = JSON.parse(String(init?.body)) as { method: string; params: unknown[] };
    if (method === "simulateTransaction") {
      simulated.push(String(params[0]));
      if (o.simulate === null) throw new Error("down");
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: { err: null, unitsConsumed: 45_499, ...(o.simulate ?? {}) } } }), { status: 200 });
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: PROXY[method] }), { status: 200 });
  });
  const c: LaneCtx = {
    connection: connection as never, signer: walletLaneSigner(wallet, kp.publicKey.toBase58(), CHAIN, { guards }),
    programId: programId.toBase58(), chainId: 200010, proxyUrl: "http://localhost/proxy", fetchImpl: fetchImpl as never,
    ...(guards ? { walletGuards: true } : {}), ...(o.fixes ? { walletFixes: true } : {}),
  };
  return { c, connection, asked, sent, simulated, blockhashes, fetchImpl };
}

beforeEach(() => {
  vi.resetAllMocks();
  sdk.emulateCallAccounts.mockImplementation(async () => accounts());
  sdk.waitForReceipt.mockResolvedValue({ status: "0x1" });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

const limitOf = (wire: Uint8Array) => parseV1Message(wire.subarray(0, -64)).computeUnitLimit;

describe("the sized limit", () => {
  it("is the simulated units plus the Lighthouse allowance plus 5 percent (at least 10,000), at most 1,400,000", () => {
    // two Lighthouse assertions at their mainnet worst (7,698 each) fit the allowance, and the whole margin for state drift stays on top of them
    expect(LIGHTHOUSE_COMPUTE_ALLOWANCE).toBeGreaterThanOrEqual(2 * 7_698);
    for (const units of [45_499, 65_830]) expect(sizedComputeLimit(units)).toBeGreaterThanOrEqual(units + 2 * 7_698 + 10_000);
    expect(sizedComputeLimit(45_499)).toBe(75_499);
    expect(sizedComputeLimit(668_719)).toBe(668_719 + 20_000 + 33_436);
    expect(sizedComputeLimit(1_395_000)).toBe(1_400_000);
    expect(sizedComputeLimit(1_400_000)).toBe(1_400_000);
  });
  it("a Rome call, guards ON: the limit written is the simulation plus the margin, from a simulation of the exact message at 1,400,000", async () => {
    const { c, asked, simulated } = setup();
    await sendRomeCall(c, CALL, { path: "one-signature" });
    expect(limitOf(asked[0]!)).toBe(75_499);
    expect(simulated).toHaveLength(1);
    const simWire = Uint8Array.from(atob(simulated[0]!), (ch) => ch.charCodeAt(0));
    expect(parseV1Message(simWire.subarray(0, -64)).computeUnitLimit).toBe(1_400_000);
    expect(parseV1Message(asked[0]!.subarray(0, -64)).fee).toBe(1n);
  });
  it("keeps the flat 1,350,000 where no simulation can be made: it cannot be reached, it failed, or it gave no units", async () => {
    for (const simulate of [null, { err: "ProgramFailedToComplete" }, { unitsConsumed: undefined as never }, { unitsConsumed: 0 }]) {
      const { c, asked } = setup({ simulate });
      await sendRomeCall(c, CALL, { path: "one-signature" });
      expect(limitOf(asked[0]!), JSON.stringify(simulate)).toBe(1_350_000);
    }
  });
  it("guards OFF: no simulation is asked for, and the message is today's (flat limit, no fee)", async () => {
    const { c, asked, fetchImpl } = setup({ guards: false });
    await sendRomeCall(c, CALL, { path: "one-signature" });
    expect(limitOf(asked[0]!)).toBe(1_350_000);
    expect(parseV1Message(asked[0]!.subarray(0, -64)).fee).toBeUndefined();
    expect(fetchImpl.mock.calls.some(([, init]) => JSON.parse(String((init as { body: unknown }).body)).method === "simulateTransaction")).toBe(false);
  });
  it("Receive, guards ON: sized from the simulation of the whole message; guards OFF: the flat limit", async () => {
    const step: StepView = {
      id: "receive", kind: "solana-receive", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: "Receive", oneTime: false, skipIf: null,
      receive: { parts: [{ op: "rome-call", role: "move", to: "0x00000000000000000000000000000000000000b2", data: "0xdeadbeef", value: "0", accounts: accounts().map((a) => ({ pubkey: a.pubkey.toBase58(), isSigner: a.isSigner, isWritable: a.isWritable })), feeFields: { maxFeePerGas: "1", maxPriorityFeePerGas: "0", gasLimit: "1500000" } }] },
    };
    const on = await prepareReceive(setup({ simulate: { unitsConsumed: 915_550 } }).c, step);
    expect(parseV1Message(on.message).computeUnitLimit).toBe(915_550 + 20_000 + 45_778);
    expect(on.computeNeed).toBe(915_550 + 20_000 + 45_778);
    const off = await prepareReceive(setup({ guards: false }).c, step);
    expect(parseV1Message(off.message).computeUnitLimit).toBe(1_350_000);
    expect(off).not.toHaveProperty("computeNeed");
  });
});

describe("the guard's compute rule, with the need carried from the build", () => {
  it("accepts a raise up to 1,400,000 and refuses one above it", async () => {
    for (const [cu, ok] of [[240_000, true], [1_400_000, true], [1_400_001, false]] as const) {
      const { c, sent } = setup({ rewrite: withCu(cu) });
      const r = await sendRomeCall(c, CALL, { path: "one-signature" }).then(() => null, (e: unknown) => e);
      expect(r === null, String(cu)).toBe(ok);
      expect(sent.length).toBe(ok ? 1 : 0);
    }
  });
  it("refuses a lower limit that is below the need, with the check named, and sends nothing", async () => {
    // our limit is 75,499 (the need); the wallet asks for 50,000
    const { c, sent } = setup({ rewrite: withCu(50_000) });
    const err = await sendRomeCall(c, CALL, { path: "one-signature", send: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletRewriteRefused);
    expect((err as WalletRewriteRefused).check).toBe("the compute-unit limit was lowered from 75499 to 50000, below the 75499 our simulation says this transaction needs; it would fail on chain");
    expect(sent).toHaveLength(0);
  });
  const message = (cu: number) => compileV1({ payer: kp.publicKey, instructions: [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: programId, lamports: 1n })], recentBlockhash: Keypair.generate().publicKey.toBase58(), priorityFeeLamports: 1n, computeUnits: cu });
  const wire = (m: Uint8Array) => new Uint8Array([...m, ...new Uint8Array(64)]);
  const back = (m: Uint8Array, cu: number) => { const b = withCu(cu)(m); const out = new Uint8Array(b.length + 64); out.set(b); out.set(ed25519.sign(b, kp.secretKey.slice(0, 32)), b.length); return out; };
  it("accepts a lowered limit above the need and at it, refuses below it; with no need the limit may not fall", () => {
    const m = message(1_350_000);
    const verdict = (cu: number, need?: number) => checkWalletRewrite(wire(m), back(m, cu), kp.publicKey, need === undefined ? {} : { computeNeed: need });
    expect(verdict(240_000, 100_000)).toMatchObject({ ok: true });
    expect(verdict(100_000, 100_000)).toMatchObject({ ok: true });
    expect(verdict(99_999, 100_000)).toMatchObject({ ok: false, check: expect.stringContaining("below the 100000 our simulation says") });
    expect(verdict(240_000)).toMatchObject({ ok: false, check: expect.stringContaining("was lowered from 1350000 to 240000; our message set the limit this transaction needs") });
  });
});

describe("a blockhash that died (switch ON)", () => {
  /** The wallet takes 30 s to answer its first ask: the page's clock moves. */
  const late = (n: number) => { if (n === 1) vi.setSystemTime(Date.now() + BLOCKHASH_YOUNG_MS + 10_000); };
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });

  it("late approval, blockhash dead, signature never seen: the message is rebuilt with a fresh blockhash and the wallet is asked once more; only the second transaction is sent", async () => {
    const t = setup({ fixes: true, onAsk: late });
    t.connection.isBlockhashValid.mockImplementation(async (h: string) => ({ value: h !== t.blockhashes[0] }));
    t.connection.getSignatureStatuses.mockImplementation(async (_s: string[], cfg?: { searchTransactionHistory?: boolean }) => ({ value: [cfg?.searchTransactionHistory ? null : { confirmationStatus: "confirmed", err: null }] }));
    await sendRomeCall(t.c, CALL, { path: "one-signature" });
    expect(t.asked).toHaveLength(2);
    expect(t.sent).toHaveLength(1);
    const first = parseV1Message(t.asked[0]!.subarray(0, -64));
    const second = parseV1Message(t.asked[1]!.subarray(0, -64));
    expect(Buffer.from(second.blockhash)).not.toEqual(Buffer.from(first.blockhash));
    // nothing but the blockhash differs, so the sized limit holds
    expect(withBlockhash(t.asked[0]!.subarray(0, -64), t.blockhashes[1]!)).toEqual(t.asked[1]!.subarray(0, -64));
    expect(limitOf(t.sent[0]!)).toBe(75_499);
    expect(Buffer.from(parseV1Message(t.sent[0]!.subarray(0, -64)).blockhash)).toEqual(Buffer.from(second.blockhash));
  });
  it("late approval, blockhash dead, but the signature WAS seen: never asked again, never sent again", async () => {
    const t = setup({ fixes: true, onAsk: late });
    t.connection.isBlockhashValid.mockResolvedValue({ value: false });
    await sendRomeCall(t.c, CALL, { path: "one-signature" });
    expect(t.asked).toHaveLength(1);
    expect(t.sent).toHaveLength(1);
  });
  it("an answer that comes inside the blockhash's young window is not judged dead, and a lookup that cannot be answered never re-asks", async () => {
    const quick = setup({ fixes: true });
    quick.connection.isBlockhashValid.mockResolvedValue({ value: false });
    await sendRomeCall(quick.c, CALL, { path: "one-signature" });
    expect([quick.asked.length, quick.connection.isBlockhashValid.mock.calls.length]).toEqual([1, 0]);
    const unknown = setup({ fixes: true, onAsk: late });
    unknown.connection.isBlockhashValid.mockResolvedValue({ value: false });
    unknown.connection.getSignatureStatuses.mockImplementation(async (_s: string[], cfg?: { searchTransactionHistory?: boolean }) => {
      if (cfg?.searchTransactionHistory) throw new Error("rpc down");
      return { value: [{ confirmationStatus: "confirmed", err: null }] };
    });
    await sendRomeCall(unknown.c, CALL, { path: "one-signature" });
    expect(unknown.asked).toHaveLength(1);
  });
  it("a send refused as BlockhashNotFound is looked up first: seen, it is not sent again; never seen, it is asked again once", async () => {
    const seen = setup({ fixes: true });
    seen.connection.sendRawTransaction.mockRejectedValueOnce(new Error("Transaction simulation failed: Blockhash not found"));
    await sendRomeCall(seen.c, CALL, { path: "one-signature" });
    expect([seen.asked.length, seen.connection.sendRawTransaction.mock.calls.length]).toEqual([1, 1]);

    const never = setup({ fixes: true });
    never.connection.sendRawTransaction.mockRejectedValueOnce(new Error("Blockhash not found")).mockImplementation(async (raw: Uint8Array) => { never.sent.push(raw); return "5sig"; });
    never.connection.getSignatureStatuses.mockImplementation(async (_s: string[], cfg?: { searchTransactionHistory?: boolean }) => ({ value: [cfg?.searchTransactionHistory ? null : { confirmationStatus: "confirmed", err: null }] }));
    await sendRomeCall(never.c, CALL, { path: "one-signature" });
    expect(never.asked).toHaveLength(2);
    expect(never.sent).toHaveLength(1);
  });
  it("NO re-ask after an accepted send: a node that calls a blockhash it has not reached invalid, and has not seen the signature yet, must not make a second transaction; the first confirms later", async () => {
    const t = setup({ fixes: true });
    t.connection.isBlockhashValid.mockResolvedValue({ value: false });
    let polls = 0;
    t.connection.getSignatureStatuses.mockImplementation(async (_s: string[], cfg?: { searchTransactionHistory?: boolean }) => {
      if (cfg?.searchTransactionHistory) return { value: [null] };
      polls++;
      // the first read comes long after the ask and sees nothing; the next sees the confirmed first transaction
      if (polls === 1) { vi.setSystemTime(Date.now() + 2 * BLOCKHASH_YOUNG_MS); return { value: [null] }; }
      return { value: [{ confirmationStatus: "confirmed", err: null }] };
    });
    await sendRomeCall(t.c, CALL, { path: "one-signature" });
    expect(t.asked).toHaveLength(1);
    expect(t.sent).toHaveLength(1);
    // the blockhash was never judged after the send
    expect(t.connection.isBlockhashValid).not.toHaveBeenCalled();
    expect(t.connection.getSignatureStatuses.mock.calls.every(([, cfg]) => cfg === undefined)).toBe(true);
  });
  it("an accepted send that never confirms stays 'on its way' (PossiblySent), with no second ask", async () => {
    const t = setup({ fixes: true });
    t.connection.isBlockhashValid.mockResolvedValue({ value: false });
    t.connection.getSignatureStatuses.mockImplementation(async () => { vi.setSystemTime(Date.now() + 100_000); return { value: [null] }; });
    const err = await sendRomeCall(t.c, CALL, { path: "one-signature", send: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PossiblySent);
    expect(t.asked).toHaveLength(1);
    expect(t.sent).toHaveLength(1);
  });
  it("a plain step (the Move) is covered: a late approval with a dead blockhash and an unseen signature is asked once more, with the again flag", async () => {
    const t = setup({ fixes: true, onAsk: late });
    const flags: (boolean | undefined)[] = [];
    const inner = t.c.signer.signWire!;
    t.c.signer = { ...t.c.signer, signWire: (w: Uint8Array, o?: { computeNeed?: number; again?: boolean }) => { flags.push(o?.again); return inner(w, o); } } as never;
    t.connection.isBlockhashValid.mockImplementation(async (h: string) => ({ value: h !== t.blockhashes[0] }));
    t.connection.getSignatureStatuses.mockImplementation(async (_s: string[], cfg?: { searchTransactionHistory?: boolean }) => ({ value: [cfg?.searchTransactionHistory ? null : { confirmationStatus: "confirmed", err: null }] }));
    await moveTokens(t.c, { mint: Keypair.generate().publicKey.toBase58(), amount: 5n });
    expect(t.asked).toHaveLength(2);
    expect(t.sent).toHaveLength(1);
    expect(flags).toEqual([undefined, true]);
  });
  it("a second death ends with a plain line, not a third ask and not 'on its way'", async () => {
    const t = setup({ fixes: true, onAsk: () => vi.setSystemTime(Date.now() + BLOCKHASH_YOUNG_MS + 10_000) });
    t.connection.isBlockhashValid.mockResolvedValue({ value: false });
    t.connection.getSignatureStatuses.mockResolvedValue({ value: [null] });
    const err = await sendRomeCall(t.c, CALL, { path: "one-signature", send: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserFacingError);
    expect((err as Error).message).toBe(BLOCKHASH_EXPIRED);
    expect(t.asked).toHaveLength(2);
    expect(t.sent).toHaveLength(0);
  });
  it("Receive is covered too: a late approval with a dead blockhash and an unseen signature is asked once more", async () => {
    const step: StepView = {
      id: "receive", kind: "solana-receive", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: "Receive", oneTime: false, skipIf: null,
      receive: { parts: [{ op: "rome-call", role: "move", to: "0x00000000000000000000000000000000000000b2", data: "0xdeadbeef", value: "0", accounts: accounts().map((a) => ({ pubkey: a.pubkey.toBase58(), isSigner: a.isSigner, isWritable: a.isWritable })), feeFields: { maxFeePerGas: "1", maxPriorityFeePerGas: "0", gasLimit: "1500000" } }] },
    };
    const t = setup({ fixes: true, onAsk: late });
    t.connection.isBlockhashValid.mockImplementation(async (h: string) => ({ value: h !== t.blockhashes[0] }));
    t.connection.getSignatureStatuses.mockImplementation(async (_s: string[], cfg?: { searchTransactionHistory?: boolean }) => ({ value: [cfg?.searchTransactionHistory ? null : { confirmationStatus: "confirmed", err: null }] }));
    await sendReceive(t.c, await prepareReceive(t.c, step));
    expect(t.asked).toHaveLength(2);
    expect(t.sent).toHaveLength(1);
  });
  it("switch OFF: one ask and one send, however late the answer, and no blockhash or signature lookup", async () => {
    const t = setup({ fixes: false, onAsk: late });
    t.connection.isBlockhashValid.mockResolvedValue({ value: false });
    await sendRomeCall(t.c, CALL, { path: "one-signature" });
    expect([t.asked.length, t.sent.length, t.connection.isBlockhashValid.mock.calls.length]).toEqual([1, 1, 0]);
    // the confirm poll reads the status once, with no history search
    expect(t.connection.getSignatureStatuses.mock.calls.every(([, cfg]) => cfg === undefined)).toBe(true);
  });
});

describe("the wrapped-SOL account of a Move (switch ON)", () => {
  const ata = getAssociatedTokenAddressSync(NATIVE_MINT, kp.publicKey);
  /** A wrapped-SOL account as the chain holds it: `amount` tokens and `lamports` in all, the rent in the account's own record. */
  const nativeAccount = (amount: bigint, lamports: number, rent = 2_039_280n) => {
    const data = Buffer.alloc(AccountLayout.span);
    AccountLayout.encode({ mint: NATIVE_MINT, owner: kp.publicKey, amount, delegateOption: 0, delegate: Keypair.generate().publicKey, state: 1, isNativeOption: 1, isNative: rent, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: Keypair.generate().publicKey }, data);
    return { lamports, data, owner: TOKEN_PROGRAM_ID, executable: false };
  };
  const held = (t: ReturnType<typeof setup>, amount: bigint, info: unknown) => {
    if (amount > 0n) t.connection.getTokenAccountBalance.mockImplementation(async () => ({ value: { amount: String(amount) } }));
    t.connection.getAccountInfo.mockImplementation(async () => info as never);
  };
  const lastIx = (t: ReturnType<typeof setup>) => {
    const m = parseV1Message(t.sent[0]!.subarray(0, -64));
    const ix = m.instructions.at(-1)!;
    return { count: m.instructions.length, program: m.keys[ix.program], data: ix.data, accounts: ix.accounts.map((a) => m.keys[a]) };
  };
  const SOL = 1_000_000_000n;

  it("nothing held, no account: the action's own wrap fills it and the move empties it, so it is closed in the same transaction, the rent back to the wallet", async () => {
    const t = setup({ fixes: true });
    held(t, 0n, null);
    await moveTokens(t.c, { mint: NATIVE_MINT.toBase58(), amount: SOL, wrapSol: true });
    const l = lastIx(t);
    expect(l.program).toBe(TOKEN_PROGRAM_ID.toBase58());
    expect(l.data[0]).toBe(9);
    expect(l.accounts).toEqual([ata.toBase58(), kp.publicKey.toBase58(), kp.publicKey.toBase58()]);
    // create ata, transfer, sync, create the Rome account's ata, ActivateAta, close
    expect(l.count).toBe(6);
    // the close counts 10,000 in the plain steps' limit, not a full 200,000: five instructions at 200,000 and the close
    expect(limitOf(t.sent[0]!)).toBe(1_010_000);
  });
  it("nothing held, an empty account of the person's already there: closed too (it holds nothing; the rent goes back)", async () => {
    const t = setup({ fixes: true });
    held(t, 0n, nativeAccount(0n, 2_039_280));
    await moveTokens(t.c, { mint: NATIVE_MINT.toBase58(), amount: SOL, wrapSol: true });
    expect(lastIx(t).data[0]).toBe(9);
  });
  it("NEVER closed when the person's own wrapped SOL is in it: held 1.5 and a move of 2 (the wrap tops up 0.5), and held more than the move", async () => {
    const top = setup({ fixes: true });
    held(top, 1_500_000_000n, nativeAccount(1_500_000_000n, 3_539_280));
    await moveTokens(top.c, { mint: NATIVE_MINT.toBase58(), amount: 2n * SOL, wrapSol: true });
    expect(lastIx(top).data[0]).not.toBe(9);
    expect(lastIx(top).count).toBe(5);
    const enough = setup({ fixes: true });
    held(enough, 3n * SOL, nativeAccount(3n * SOL, 3_000_000_000 + 2_039_280));
    await moveTokens(enough.c, { mint: NATIVE_MINT.toBase58(), amount: SOL, wrapSol: true });
    const l = lastIx(enough);
    // no wrap, no close: the create of the Rome account's token account and ActivateAta only
    expect(l.count).toBe(2);
    expect(l.program).not.toBe(TOKEN_PROGRAM_ID.toBase58());
  });
  it("the balance read before the action alone keeps the person's own wrapped SOL from being closed, whatever the account record says", async () => {
    const t = setup({ fixes: true });
    held(t, 1_500_000_000n, null);
    await moveTokens(t.c, { mint: NATIVE_MINT.toBase58(), amount: 2n * SOL, wrapSol: true });
    expect(lastIx(t).count).toBe(5);
  });
  it("not closed when the account holds lamports beyond its rent and its tokens (a sync would count them), or cannot be read: only a clean account is closed", async () => {
    const stray = setup({ fixes: true });
    held(stray, 0n, nativeAccount(0n, 2_039_280 + 5_000));
    await moveTokens(stray.c, { mint: NATIVE_MINT.toBase58(), amount: SOL, wrapSol: true });
    expect(lastIx(stray).count).toBe(5);
    const bad = setup({ fixes: true });
    bad.connection.getAccountInfo.mockRejectedValue(new Error("rpc down"));
    await moveTokens(bad.c, { mint: NATIVE_MINT.toBase58(), amount: SOL, wrapSol: true });
    expect(lastIx(bad).count).toBe(5);
  });
  it("the step the page runs (runSolanaStep, as steps/signers.ts calls it) closes: the same fund-move params, the switch ON, the close is the last instruction; the switch OFF, there is none", async () => {
    const SOL_MOVE = { mint: NATIVE_MINT.toBase58(), amount: SOL };
    const on = setup({ fixes: true });
    held(on, 0n, null);
    await runSolanaStep(on.c, fundMoveStep(on.c, SOL_MOVE), { mint: SOL_MOVE.mint, amount: String(SOL) });
    expect(lastIx(on).data[0]).toBe(9);
    const off = setup({ fixes: false });
    held(off, 0n, null);
    await runSolanaStep(off.c, fundMoveStep(off.c, SOL_MOVE), { mint: SOL_MOVE.mint, amount: String(SOL) });
    expect(lastIx(off).data[0]).not.toBe(9);
  });
  it("a move of a token that is not wrapped SOL never closes anything", async () => {
    const t = setup({ fixes: true });
    await moveTokens(t.c, { mint: Keypair.generate().publicKey.toBase58(), amount: 5n });
    expect(lastIx(t).count).toBe(2);
  });
  it("switch OFF (guards on): the same Move has no close, byte for byte what it was", async () => {
    const off = setup({ fixes: false });
    held(off, 0n, null);
    await moveTokens(off.c, { mint: NATIVE_MINT.toBase58(), amount: SOL, wrapSol: true });
    expect(lastIx(off).count).toBe(5);
    expect(lastIx(off).data[0]).not.toBe(9);
    expect(limitOf(off.sent[0]!)).toBe(1_000_000);
  });
});
