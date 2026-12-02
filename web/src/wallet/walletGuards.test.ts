// The wallet-guards switch end to end in the page's code: the signer, the one-signature send, plain instructions, Receive's message, the switch read and the error text.
// A fake Wallet Standard wallet REALLY signs with a throwaway key whatever message it returns, as Phantom and Solflare do.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, SystemProgram, type AccountMeta } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import { keccak256 } from "viem";
import { parseV1Message as sdkParse } from "@rome-protocol/sdk";

const sdk = vi.hoisted(() => ({ emulateCallAccounts: vi.fn(), waitForReceipt: vi.fn() }));
vi.mock("@rome-protocol/sdk", async (orig) => ({ ...(await orig<typeof import("@rome-protocol/sdk")>()), ...sdk }));

import { TooBigForOne, WalletFailed, WalletRewriteRefused, friendlyError } from "./errors";
import { WALLET_GUARDS_PRIORITY_FEE_LAMPORTS, readWalletGuards, readWalletSwitches } from "./guards";
import { compileV1, submitInstructions } from "./oneSignature";
import { prepareReceive, sendReceive } from "./receive";
import { hookedSigner, walletLaneSigner, type StandardWalletLike } from "./signer";
import { runSolanaStep, sendRomeCall, type LaneCtx } from "./solanaLane";
import { moveTokens } from "./moveStep.testutil";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import type { StepView } from "../app/api";
import { LIGHTHOUSE_PROGRAM_ID, parseV1Message } from "./walletRewrite";
import { encode, sorted, type MsgSpec } from "./walletRewrite.fixtures";

const CHAIN = "solana:mainnet";
const kp = Keypair.generate();
const programId = Keypair.generate().publicKey;
const CALL = { to: "0x00000000000000000000000000000000000000b1", data: "0xdeadbeef", value: "0" };
const PROXY: Record<string, unknown> = { eth_estimateGas: "0x15f90", eth_getBlockByNumber: { baseFeePerGas: "0x3" }, eth_maxPriorityFeePerGas: "0x1", eth_gasPrice: "0x4", eth_getTransactionCount: "0x5" };
const proxyFetch = () => vi.fn(async (_u: unknown, init?: { body?: unknown }) => {
  const { method } = JSON.parse(String(init?.body)) as { method: string };
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: PROXY[method] }), { status: 200 });
});
const accounts = (): AccountMeta[] => [
  { pubkey: kp.publicKey, isSigner: true, isWritable: true },
  { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
  { pubkey: programId, isSigner: false, isWritable: false },
];

type Rewrite = (message: Uint8Array) => Uint8Array;
/** What a mainnet wallet does to a parsed v1 message, written over the real parser so the rewrite is built from OUR message. */
function rewriter(o: { cu?: number; fee?: bigint; lighthouse?: boolean; data0?: number }): Rewrite {
  return (message) => {
    const m = parseV1Message(message);
    const spec: MsgSpec = {
      entries: m.keys.map((key, i) => ({ key, signer: i < m.header.numRequiredSignatures, writable: i < Math.max(0, m.header.numRequiredSignatures - m.header.numReadonlySigned) || (i >= m.header.numRequiredSignatures && i < m.keys.length - m.header.numReadonlyUnsigned) })),
      instructions: m.instructions.map((ix) => ({ program: m.keys[ix.program]!, accounts: ix.accounts.map((a) => m.keys[a]!), data: [...ix.data] })),
      blockhash: m.blockhash,
      ...(m.fee === undefined ? {} : { fee: m.fee }), ...(m.computeUnitLimit === undefined ? {} : { cu: m.computeUnitLimit }),
      ...(m.loadedAccountsDataSize === undefined ? {} : { loaded: m.loadedAccountsDataSize }), ...(m.heapBytes === undefined ? {} : { heap: m.heapBytes }),
    };
    if (o.cu !== undefined) spec.cu = o.cu;
    if (o.fee !== undefined) spec.fee = o.fee;
    if (o.lighthouse) {
      const payer = spec.entries[0]!.key;
      spec.entries = sorted([...[...spec.entries].reverse().filter((e) => e.key !== payer), spec.entries[0]!, { key: LIGHTHOUSE_PROGRAM_ID, signer: false, writable: false }].sort((a, b) => (a.key === payer ? -1 : b.key === payer ? 1 : 0)));
      spec.instructions.push({ program: LIGHTHOUSE_PROGRAM_ID, accounts: [payer], data: [o.data0 ?? 6, 1, 2] }, { program: LIGHTHOUSE_PROGRAM_ID, accounts: [spec.instructions[0]!.accounts[0]!], data: [10, 1] });
    }
    return encode(spec);
  };
}

function wallet(rewrite?: Rewrite, signKey: Keypair = kp): StandardWalletLike {
  return {
    name: "Test wallet",
    accounts: [{ address: kp.publicKey.toBase58() }],
    features: {
      "solana:signTransaction": {
        signTransaction: async (...inputs: { transaction: Uint8Array }[]) => inputs.map((i) => {
          const message = i.transaction.subarray(0, -64);
          const back = rewrite ? rewrite(message) : message;
          const out = new Uint8Array(back.length + 64);
          out.set(back);
          out.set(ed25519.sign(back, signKey.secretKey.slice(0, 32)), back.length);
          return { signedTransaction: out };
        }),
      },
      "solana:signMessage": { signMessage: async () => [{ signature: new Uint8Array(64) }] },
    },
  };
}

function ctx(rewrite: Rewrite | undefined, guards: boolean, over: { signKey?: Keypair } = {}) {
  const sent: Uint8Array[] = [];
  const connection = {
    getLatestBlockhash: vi.fn(async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 })),
    sendRawTransaction: vi.fn(async (raw: Uint8Array) => { sent.push(raw); return "5sig"; }),
    getSignatureStatuses: vi.fn(async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] })),
  };
  const c: LaneCtx = {
    connection: connection as never, signer: walletLaneSigner(wallet(rewrite, over.signKey), kp.publicKey.toBase58(), CHAIN, { guards }),
    programId: programId.toBase58(), chainId: 200010, proxyUrl: "http://localhost/proxy", fetchImpl: proxyFetch() as never, ...(guards ? { walletGuards: true } : {}),
  };
  return { c, sent };
}

beforeEach(() => {
  vi.resetAllMocks();
  sdk.emulateCallAccounts.mockImplementation(async () => accounts());
  sdk.waitForReceipt.mockResolvedValue({ status: "0x1" });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("the signer, switch ON", () => {
  const wire = () => { const w = new Uint8Array(200); w[0] = 0x81; w[1] = 1; return w; };
  it("signWire hands back the wallet's own wire (Lighthouse appended, fee and limit changed) when it is on the list, and logs what changed", async () => {
    const { c } = ctx(rewriter({ lighthouse: true, fee: 20_000n, cu: 1_400_000 }), true);
    const one = await import("./oneSignature");
    const message = one.compileV1({ payer: kp.publicKey, instructions: [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: programId, lamports: 1n })], recentBlockhash: Keypair.generate().publicKey.toBase58(), priorityFeeLamports: 1n });
    const signed = await c.signer.signWire!(new Uint8Array([...message, ...new Uint8Array(64)]));
    const m = parseV1Message(signed.subarray(0, -64));
    expect(m.instructions).toHaveLength(3);
    expect(m.fee).toBe(20_000n);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("Solana wallet rewrite accepted: "));
  });
  it("refuses a lowered limit with the check named, the decoded difference in the error and in the console", async () => {
    const { c } = ctx(rewriter({ lighthouse: true, cu: 240_000 }), true);
    const one = await import("./oneSignature");
    const message = one.compileV1({ payer: kp.publicKey, instructions: [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: programId, lamports: 1n })], recentBlockhash: Keypair.generate().publicKey.toBase58(), priorityFeeLamports: 1n });
    const err = await c.signer.signWire!(new Uint8Array([...message, ...new Uint8Array(64)])).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletRewriteRefused);
    const r = err as WalletRewriteRefused;
    expect(r.check).toMatch(/compute-unit limit was lowered from 1350000 to 240000/);
    expect(r.detail).toMatch(/compute-unit limit 1350000 -> 240000.*instruction 2 added: Lighthouse data\[0\]=6/);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("compute-unit limit 1350000 -> 240000"));
    const logged = vi.fn();
    expect(friendlyError(r, logged)).toBe("Your wallet changed this transaction, so nothing was sent. Use another wallet.");
    expect(logged).toHaveBeenCalledWith(r);
  });
  it("signV1Wire (the SDK's two-signature lane) still returns the signature of an unchanged message, and says plainly it cannot carry a changed one", async () => {
    const one = await import("./oneSignature");
    const message = one.compileV1({ payer: kp.publicKey, instructions: [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: programId, lamports: 1n })], recentBlockhash: Keypair.generate().publicKey.toBase58(), priorityFeeLamports: 1n });
    const unsigned = new Uint8Array([...message, ...new Uint8Array(64)]);
    const same = ctx(undefined, true).c.signer;
    expect(await same.signV1Wire(unsigned)).toHaveLength(64);
    const changed = ctx(rewriter({ lighthouse: true }), true).c.signer;
    await expect(changed.signV1Wire(unsigned)).rejects.toThrow(/two-signature way, which cannot send a changed transaction/);
    const lowered = ctx(rewriter({ lighthouse: true, cu: 1 }), true).c.signer;
    await expect(lowered.signV1Wire(unsigned)).rejects.toThrow(/compute-unit limit was lowered/);
    void wire;
  });
  it("a wallet's own failure stays the wallet's words", async () => {
    const w = wallet();
    (w.features["solana:signTransaction"] as { signTransaction: unknown }).signTransaction = async () => { throw new Error("User rejected the request."); };
    const s = walletLaneSigner(w, kp.publicKey.toBase58(), CHAIN, { guards: true });
    await expect(s.signWire(new Uint8Array([0x81, 1, ...new Array(70).fill(0)]))).rejects.toBeInstanceOf(WalletFailed);
  });
  it("the hooked signer tells the page when the wallet is asked and when it answered, for signWire too", async () => {
    const { c } = ctx(undefined, true);
    const hooks = { walletAsked: vi.fn(), walletAnswered: vi.fn() };
    const hooked = hookedSigner(c.signer, hooks);
    const one = await import("./oneSignature");
    const message = one.compileV1({ payer: kp.publicKey, instructions: [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: programId, lamports: 1n })], recentBlockhash: Keypair.generate().publicKey.toBase58() });
    await hooked.signWire!(new Uint8Array([...message, ...new Uint8Array(64)]));
    expect(hooks.walletAsked).toHaveBeenCalledTimes(1);
    expect(hooks.walletAnswered).toHaveBeenCalledTimes(1);
  });
});

describe("the signer, switch OFF: the strict check stays", () => {
  const unsigned = async () => {
    const one = await import("./oneSignature");
    const message = one.compileV1({ payer: kp.publicKey, instructions: [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: programId, lamports: 1n })], recentBlockhash: Keypair.generate().publicKey.toBase58() });
    return new Uint8Array([...message, ...new Uint8Array(64)]);
  };
  it("returns an unchanged message, and refuses every rewrite (Lighthouse, fee, limit) with the old words and the decoded difference", async () => {
    const wire = await unsigned();
    expect(await ctx(undefined, false).c.signer.signWire!(wire)).toHaveLength(wire.length);
    // Lighthouse makes the wire longer: the old length refusal, with the decoded difference now in the console
    await expect(ctx(rewriter({ lighthouse: true }), false).c.signer.signWire!(wire)).rejects.toThrow(/unreadable transaction/);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("instruction 2 added: Lighthouse"));
    for (const o of [{ cu: 240_000 }]) {
      const err = await ctx(rewriter(o), false).c.signer.signWire!(wire).catch((e: unknown) => e);
      // today's error and today's words on the screen; the decoded difference is in the console only
      expect(err).not.toBeInstanceOf(WalletRewriteRefused);
      expect((err as Error).message).toBe("The wallet altered the transaction message while signing; refusing to send it.");
      expect(friendlyError(err, () => undefined)).toBe("Your wallet changed this transaction, so nothing was sent. Use another wallet.");
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("compute-unit limit 1350000 -> 240000"));
    }
    await expect(ctx(rewriter({ lighthouse: true }), false).c.signer.signV1Wire(wire)).rejects.toThrow(/unreadable transaction|changed this transaction/);
  });
});

describe("a Rome call on the one-signature path, switch ON", () => {
  it("carries the 1-lamport priority fee in the config and keeps our limit and heap", async () => {
    const { c, sent } = ctx(undefined, true);
    await sendRomeCall(c, CALL, { path: "one-signature" });
    const m = parseV1Message(sent[0]!.subarray(0, -64));
    expect(m.fee).toBe(WALLET_GUARDS_PRIORITY_FEE_LAMPORTS);
    expect([m.computeUnitLimit, m.heapBytes]).toEqual([1_350_000, 262_144]);
    // the SDK's own reader sees the same message (the fee is the config's first u64)
    expect(sdkParse(sent[0]!.subarray(0, -64)).computeUnitLimit).toBe(1_350_000);
  });
  it("broadcasts the WALLET's bytes (Lighthouse appended, addresses reordered, fee raised) and records the receipt under the wallet's signature", async () => {
    const { c, sent } = ctx(rewriter({ lighthouse: true, fee: 20_000n }), true);
    const hash = await sendRomeCall(c, CALL, { path: "one-signature" });
    expect(sent).toHaveLength(1);
    const m = parseV1Message(sent[0]!.subarray(0, -64));
    expect(m.instructions).toHaveLength(3);
    expect(m.fee).toBe(20_000n);
    expect(m.instructions[0]!.data[0]).toBe(17);
    const msg = sent[0]!.subarray(0, -64);
    const sig = sent[0]!.subarray(-64);
    expect(ed25519.verify(sig, msg, kp.publicKey.toBytes())).toBe(true);
    // Rome's hash is keccak256(the transaction's signature || the call's instruction index 0): the call is still the first instruction
    expect(hash).toBe(keccak256(new Uint8Array([...sig, 0])));
    expect(sdk.waitForReceipt.mock.calls[0]![1]).toBe(hash);
  });
  it("sends nothing when the wallet lowers the limit: the refusal names the check and is not a 'may have landed'", async () => {
    const { c, sent } = ctx(rewriter({ lighthouse: true, cu: 240_000 }), true);
    const err = await sendRomeCall(c, CALL, { path: "one-signature", send: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletRewriteRefused);
    expect((err as WalletRewriteRefused).check).toMatch(/compute-unit limit was lowered/);
    expect(sent).toHaveLength(0);
  });
  it("sends nothing when the wallet appends MemoryWrite, or signs with another key", async () => {
    const a = ctx(rewriter({ lighthouse: true, data0: 0 }), true);
    await expect(sendRomeCall(a.c, CALL, { path: "one-signature" })).rejects.toThrow(/MemoryWrite/);
    expect(a.sent).toHaveLength(0);
    const b = ctx(undefined, true, { signKey: Keypair.generate() });
    await expect(sendRomeCall(b.c, CALL, { path: "one-signature" })).rejects.toThrow(/signature is not the payer's/);
    expect(b.sent).toHaveLength(0);
  });
});

describe("a Rome call on the one-signature path, switch OFF: today's behaviour", () => {
  it("has no priority fee in the config and refuses a wallet that appends Lighthouse before sending anything", async () => {
    const ok = ctx(undefined, false);
    await sendRomeCall(ok.c, CALL, { path: "one-signature" });
    const m = parseV1Message(ok.sent[0]!.subarray(0, -64));
    expect(m.fee).toBeUndefined();
    expect(m.computeUnitLimit).toBe(1_350_000);
    const bad = ctx(rewriter({ lighthouse: true }), false);
    await expect(sendRomeCall(bad.c, CALL, { path: "one-signature" })).rejects.toThrow(/unreadable transaction/);
    expect(bad.sent).toHaveLength(0);
  });
});

describe("plain instructions with the switch ON", () => {
  it("are compiled here and the wallet's signed bytes sent, Lighthouse and a higher limit accepted", async () => {
    const { c, sent } = ctx(rewriter({ lighthouse: true, fee: 20_000n }), true);
    await submitInstructions(c, [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: programId, lamports: 5n })]);
    expect(sent).toHaveLength(1);
    expect(parseV1Message(sent[0]!.subarray(0, -64)).instructions).toHaveLength(3);
  });
});

describe("Move to Rome and create-token-account with the switch ON (the plain Solana steps)", () => {
  const mint = Keypair.generate().publicKey;
  const programOf = () => TOKEN_PROGRAM_ID.toBase58();
  /** Phantom on mainnet as captured: Lighthouse appended, addresses reordered, and, ONLY when our config has no fee, its own fee (20,000) and limit (240,000). */
  const phantom: Rewrite = (message) => {
    const m = parseV1Message(message);
    return rewriter(m.fee === undefined ? { lighthouse: true, fee: 20_000n, cu: 240_000 } : { lighthouse: true })(message);
  };
  it("puts the 1-lamport fee in the config of the Move to Rome (two instructions, 400,000 CU, no heap) and accepts Phantom, which then keeps our fee and limit", async () => {
    const { c, sent } = ctx(phantom, true);
    await moveTokens(c, { mint: mint.toBase58(), amount: 1_000_000n });
    expect(sent).toHaveLength(1);
    const m = parseV1Message(sent[0]!.subarray(0, -64));
    expect(m.fee).toBe(1n);
    expect(m.computeUnitLimit).toBe(400_000);
    expect(m.heapBytes).toBeUndefined();
    expect(m.instructions).toHaveLength(4);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("Solana wallet rewrite accepted: "));
  });
  it("sends the fee in the config with the SDK's own reader agreeing, for the token program given", async () => {
    const { c, sent } = ctx(undefined, true);
    await moveTokens(c, { mint: mint.toBase58(), amount: 1_000_000n, tokenProgram: programOf() });
    const bytes = sent[0]!.subarray(0, -64);
    expect(sdkParse(bytes).computeUnitLimit).toBe(400_000);
    expect(parseV1Message(bytes).fee).toBe(1n);
  });
  it("is what the fee avoids: a wallet that sets its own fee (20,000) and limit (240,000) on a message with none is refused on a Move to Rome", async () => {
    const { c, sent } = ctx(rewriter({ lighthouse: true, fee: 20_000n, cu: 240_000 }), true);
    const err = await moveTokens(c, { mint: mint.toBase58(), amount: 1_000_000n }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WalletRewriteRefused);
    expect((err as WalletRewriteRefused).check).toMatch(/compute-unit limit was lowered from 400000 to 240000/);
    expect(sent).toHaveLength(0);
  });
  it("create-token-account carries the 1-lamport fee, 200,000 CU, and Phantom keeps it (no tip the user did not choose)", async () => {
    const { c, sent } = ctx(phantom, true);
    const step = { op: "create-token-account", wallet: kp.publicKey.toBase58(), mint: mint.toBase58(), tokenProgram: programOf() };
    await runSolanaStep(c, step, { mint: step.mint, amount: "1" });
    const m = parseV1Message(sent[0]!.subarray(0, -64));
    expect(m.fee).toBe(1n);
    expect(m.computeUnitLimit).toBe(200_000);
  });
  it("keeps one address and room for Lighthouse (160 bytes: the 132 captured plus a margin): a plain message of 64 addresses does not fit", () => {
    const many = Array.from({ length: 63 }, () => ({ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: false }));
    const ix = (keys: typeof many) => ({ programId, keys, data: Buffer.alloc(0) }) as never;
    const blockhash = Keypair.generate().publicKey.toBase58();
    // payer + 63 accounts + the program = 65 addresses with the program counted: 62 accounts keep it at 64 total, which leaves no room with the fee, so it is refused
    expect(() => compileV1({ payer: kp.publicKey, instructions: [ix(many.slice(0, 62))], recentBlockhash: blockhash })).not.toThrow();
    expect(() => compileV1({ payer: kp.publicKey, instructions: [ix(many.slice(0, 62))], recentBlockhash: blockhash, priorityFeeLamports: 1n })).toThrow(TooBigForOne);
  });
});

describe("Receive with the switch ON", () => {
  const stepFor = (): StepView => ({
    id: "receive", kind: "solana-receive", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: "Receive", oneTime: false, skipIf: null,
    receive: { parts: [{ op: "rome-call", role: "move", to: "0x00000000000000000000000000000000000000b2", data: "0xdeadbeef", value: "0", accounts: accounts().map((a) => ({ pubkey: a.pubkey.toBase58(), isSigner: a.isSigner, isWritable: a.isWritable })), feeFields: { maxFeePerGas: "1", maxPriorityFeePerGas: "0", gasLimit: "1500000" } }] },
  });
  it("carries the 1-lamport fee and the full limit, and the wallet's own bytes (Lighthouse appended) are what is sent", async () => {
    const { c, sent } = ctx(rewriter({ lighthouse: true }), true);
    const built = await prepareReceive(c, stepFor());
    const m = parseV1Message(built.message);
    expect(m.fee).toBe(1n);
    expect([m.computeUnitLimit, m.heapBytes]).toEqual([1_350_000, 262_144]);
    await sendReceive(c, built);
    expect(sent).toHaveLength(1);
    expect(parseV1Message(sent[0]!.subarray(0, -64)).instructions).toHaveLength(3);
  });
  it("refuses a wallet that lowers the limit, with nothing sent", async () => {
    const { c, sent } = ctx(rewriter({ lighthouse: true, cu: 240_000 }), true);
    const built = await prepareReceive(c, stepFor());
    await expect(sendReceive(c, built)).rejects.toBeInstanceOf(WalletRewriteRefused);
    expect(sent).toHaveLength(0);
  });
});

describe("the switch as the page reads it", () => {
  const served = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it("is on only when /v1/switches says true", async () => {
    expect(await readWalletGuards(served({ solanaWalletGuards: true }))).toBe(true);
    for (const v of [false, "true", 1, null, undefined]) expect(await readWalletGuards(served({ solanaWalletGuards: v })), String(v)).toBe(false);
    expect(await readWalletGuards(served({}))).toBe(false);
    expect(await readWalletGuards(served({ solanaWalletGuards: true }, 500))).toBe(false);
    expect(await readWalletGuards(vi.fn(async () => { throw new Error("down"); }) as unknown as typeof fetch)).toBe(false);
  });
  it("the fixes switch is on only when /v1/switches says true for solanaWalletFixes; anything else, an error or an unreadable answer is off", async () => {
    expect(await readWalletSwitches(served({ solanaWalletGuards: true, solanaWalletFixes: true }))).toEqual({ guards: true, fixes: true });
    expect(await readWalletSwitches(served({ solanaWalletGuards: true }))).toEqual({ guards: true, fixes: false });
    for (const v of [false, "true", 1, null, undefined]) expect((await readWalletSwitches(served({ solanaWalletFixes: v }))).fixes, String(v)).toBe(false);
    expect(await readWalletSwitches(served({ solanaWalletFixes: true }, 500))).toEqual({ guards: false, fixes: false });
    expect(await readWalletSwitches(vi.fn(async () => { throw new Error("down"); }) as unknown as typeof fetch)).toEqual({ guards: false, fixes: false });
  });
});
