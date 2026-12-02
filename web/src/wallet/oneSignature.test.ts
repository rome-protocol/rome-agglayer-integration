import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, type AccountMeta } from "@solana/web3.js";
import { buildUnsignedEip1559Rlp, parseV1Message, treasureWallet, type LaneSigner } from "@rome-protocol/sdk";
import * as realSdk from "@rome-protocol/sdk";
import { bytesToHex, keccak256 } from "viem";

// The proxy's answers and the submit of the two-signature path are replaced; the assembly of the DoTxUnsigned and of the v1 message is the real one.
const sdk = vi.hoisted(() => ({ emulateCallAccounts: vi.fn(), waitForReceipt: vi.fn(), submitRomeTxV1: vi.fn() }));
vi.mock("@rome-protocol/sdk", async (orig) => ({ ...(await orig<typeof import("@rome-protocol/sdk")>()), ...sdk }));

import { PossiblySent, UserFacingError, WalletFailed } from "./errors";
import { hookedSigner } from "./signer";
import { BLOCKHASH_TRY_MS, ONE_SIGNATURE_CU, ONE_SIGNATURE_HEAP_BYTES, PROXY_READ_MS, buildOneSignatureMessage, compileV1, unsignedCallHash, withTreasure } from "./oneSignature";
import { sendRomeCall, type LaneCtx } from "./solanaLane";

const hex = (u: Uint8Array) => Buffer.from(u).toString("hex");
/** The same fixed keys as the golden below: a key whose first byte is n and whose other bytes follow n. */
const k = (n: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? n : (n * 7 + i) & 0xff)));

describe("the EVM hash of a one-signature call", () => {
  const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const fromBase58 = (text: string): Uint8Array => {
    let n = 0n;
    for (const ch of text) n = n * 58n + BigInt(B58.indexOf(ch));
    const out = new Uint8Array(64);
    for (let i = 63; i >= 0; i--) { out[i] = Number(n & 0xffn); n >>= 8n; }
    return out;
  };
  // Live golden, a probe (Hadrian proxy, approve_spl): the receipt of this Solana signature is under this hash, status 0x1.
  it("is keccak256(signature || 0x00): the receipt hash of a probe's approve_spl landing", () => {
    const signature = "4UzsCSc5k6VKcmQB2NCecKpCmpZzsc6Wvb3bAgFg5dRw37RttHWHcs2KZWH83yuiXEshqFYdHHJ4baCfh9XQnRoA";
    expect(unsignedCallHash(fromBase58(signature))).toBe("0xbd83fbc8440e3befa974c208eb34d87b5385cdbdcade65dc7401726029f265eb");
  });
});

describe("the v1 message of one Rome call", () => {
  // Written by the probe's own assembly (one DoTxUnsigned and no plain instruction) from these inputs.
  const GOLDEN = "810100021c00000063b6b7b8b9babbbcbdbebfc0c1c2c3c4c5c6c7c8c9cacbcccdcecfd0d1d2d3d401060108090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425260a4748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f6061626364650c55565758595a5b5c5d5e5f606162636465666768696a6b6c6d6e6f7071727303161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f30313233340b4e4f505152535455565758595a5b5c5d5e5f606162636465666768696a6b6c020f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d7099140000000004000004000506090000010402050311deadbeef01020304";
  const payer = k(1), programId = k(2), treasure = k(3);
  const accounts: AccountMeta[] = [
    { pubkey: payer, isSigner: true, isWritable: true },
    { pubkey: k(10), isSigner: false, isWritable: true },
    { pubkey: k(11), isSigner: false, isWritable: false },
    { pubkey: k(12), isSigner: false, isWritable: true },
    { pubkey: programId, isSigner: false, isWritable: false },
  ];
  const build = () => buildOneSignatureMessage({ payer, programId, treasure, rlp: "0xdeadbeef01020304", accounts, recentBlockhash: k(99).toBase58() });

  it("is byte for byte the message the probe built: header, config, account flags, treasure wallet, tag-17 data", () => {
    expect(hex(build())).toBe(GOLDEN);
  });
  it("reads back as one signer, the config 1,350,000 CU and a 262,144 B heap, the treasure wallet writable, and one tag-17 instruction", () => {
    expect([ONE_SIGNATURE_CU, ONE_SIGNATURE_HEAP_BYTES]).toEqual([1_350_000, 262_144]);
    const m = parseV1Message(build());
    expect(m.header).toEqual({ numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 2 });
    expect(m.computeUnitLimit).toBe(1_350_000);
    expect(m.heapBytes).toBe(262_144);
    expect(m.accountKeys[0]!.equals(payer)).toBe(true);
    const ix = m.instructions[0]!;
    expect(m.instructions).toHaveLength(1);
    expect(m.accountKeys[ix.programIdIndex]!.equals(programId)).toBe(true);
    expect(ix.data[0]).toBe(17);
    expect(hex(ix.data.subarray(1))).toBe("deadbeef01020304");
    // writable accounts come before the read-only ones, and the treasure wallet is among the writable
    const writable = m.accountKeys.length - m.header.numReadonlyUnsignedAccounts;
    expect(m.accountKeys.slice(0, writable).some((a) => a.equals(treasure))).toBe(true);
  });
  it("lists the treasure wallet writable, appended when discovery left it out and made writable when it listed it read-only", () => {
    expect(withTreasure(accounts, treasure).at(-1)).toEqual({ pubkey: treasure, isSigner: false, isWritable: true });
    expect(withTreasure(accounts, treasure)).toHaveLength(accounts.length + 1);
    const listed = withTreasure([...accounts, { pubkey: treasure, isSigner: false, isWritable: false }], treasure);
    expect(listed).toHaveLength(accounts.length + 1);
    expect(listed.at(-1)!.isWritable).toBe(true);
    expect(accounts.every((a) => !a.pubkey.equals(treasure))).toBe(true);
  });
  it("refuses a signer other than the wallet, more than 64 accounts, and a message past 4,096 bytes", () => {
    const other = { pubkey: k(50), isSigner: true, isWritable: false };
    expect(() => buildOneSignatureMessage({ payer, programId, treasure, rlp: "0xaa", accounts: [...accounts, other], recentBlockhash: k(99).toBase58() })).toThrow(/only the wallet may sign/);
    const many = Array.from({ length: 70 }, (_, i) => ({ pubkey: k(100 + i), isSigner: false, isWritable: true }));
    expect(() => buildOneSignatureMessage({ payer, programId, treasure, rlp: "0xaa", accounts: many, recentBlockhash: k(99).toBase58() })).toThrow(/over 64/);
    expect(() => buildOneSignatureMessage({ payer, programId, treasure, rlp: `0x${"aa".repeat(4100)}`, accounts, recentBlockhash: k(99).toBase58() })).toThrow(/over the 4096 limit/);
  });
  it("puts the wallet first in the account list even when a call lists it later", () => {
    const m = parseV1Message(compileV1({ payer, instructions: [{ programId, keys: [{ pubkey: k(10), isSigner: false, isWritable: true }, { pubkey: payer, isSigner: true, isWritable: true }], data: Buffer.from([17]) } as never], recentBlockhash: k(99).toBase58() }));
    expect(m.accountKeys[0]!.equals(payer)).toBe(true);
  });
});

const programId = Keypair.generate().publicKey;
const CALL = { to: "0x00000000000000000000000000000000000000b1", data: "0xdeadbeef", value: "0" };
/** What the stubbed proxy answers to each read of a Rome call. */
const PROXY: Record<string, unknown> = {
  eth_estimateGas: "0x15f90", eth_getBlockByNumber: { baseFeePerGas: "0x3" }, eth_maxPriorityFeePerGas: "0x1", eth_gasPrice: "0x4", eth_getTransactionCount: "0x5",
};
const proxyFetch = () => vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
  const { method } = JSON.parse(String(init?.body)) as { method: string };
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: PROXY[method] }), { status: 200 });
});
/** The fees the SDK's own sizing gives for those answers: the parallel reads must send the same values. */
const sdkFee = async (c: LaneCtx, kp: Keypair) => realSdk.sizeSolanaLaneFee(c.proxyUrl, { from: realSdk.syntheticAddress(kp.publicKey), to: CALL.to as `0x${string}`, data: CALL.data as `0x${string}` }, { fetchImpl: proxyFetch() as never });

interface Setup { c: LaneCtx; kp: Keypair; signAuthHash: ReturnType<typeof vi.fn>; signV1Wire: ReturnType<typeof vi.fn>; sent: Uint8Array[]; connection: Record<string, ReturnType<typeof vi.fn>> }

function setup(): Setup {
  const kp = Keypair.generate();
  const sent: Uint8Array[] = [];
  const signAuthHash = vi.fn(async () => { throw new Error("signMessage must not be asked"); });
  const signV1Wire = vi.fn(async () => new Uint8Array(64).fill(7));
  const signer: LaneSigner = { payer: kp.publicKey, signAuthHash, signV1Wire };
  const connection = {
    getLatestBlockhash: vi.fn(async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 })),
    sendRawTransaction: vi.fn(async (raw: Uint8Array) => { sent.push(raw); return "5sig"; }),
    getSignatureStatuses: vi.fn(async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] })),
  };
  const fetchImpl = proxyFetch();
  const c: LaneCtx = { connection: connection as never, signer, programId: programId.toBase58(), chainId: 200010, proxyUrl: "http://localhost/proxy", fetchImpl: fetchImpl as never };
  return { c, kp, signAuthHash, signV1Wire, sent, connection };
}

const accountsFor = (kp: Keypair): AccountMeta[] => [
  { pubkey: kp.publicKey, isSigner: true, isWritable: true },
  { pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true },
  { pubkey: programId, isSigner: false, isWritable: false },
];

beforeEach(() => {
  vi.resetAllMocks();
  sdk.waitForReceipt.mockResolvedValue({ status: "0x1" });
  sdk.submitRomeTxV1.mockResolvedValue({ hash: "0xtwo", receipt: { status: "0x1" } });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("a Rome call on the one-signature path", () => {
  it("asks the wallet for the transaction only: one signTransaction, no signMessage, and sends exactly the message it showed", async () => {
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
    const hash = await sendRomeCall(s.c, CALL, { path: "one-signature" });
    expect(s.signV1Wire).toHaveBeenCalledTimes(1);
    expect(s.signAuthHash).not.toHaveBeenCalled();
    expect(sdk.submitRomeTxV1).not.toHaveBeenCalled();
    const shown = s.signV1Wire.mock.calls[0]![0] as Uint8Array;
    expect(shown[0]).toBe(0x81);
    expect(shown.length).toBeLessThanOrEqual(4096);
    expect(s.sent).toHaveLength(1);
    expect(hex(s.sent[0]!.subarray(0, -64))).toBe(hex(shown.subarray(0, -64)));
    expect(Array.from(s.sent[0]!.subarray(-64))).toEqual(new Array(64).fill(7));
    // the message is a DoTxUnsigned for this call with the treasure wallet writable; the hash is the one Rome records: keccak256(signature || 0x00)
    const m = parseV1Message(shown.subarray(0, -64));
    const ix = m.instructions[0]!;
    expect(ix.data[0]).toBe(17);
    expect(hash).toBe(keccak256(`0x${"07".repeat(64)}00`));
    expect(hash).not.toBe(keccak256(`0x02${bytesToHex(ix.data.subarray(1)).slice(2)}`));
    // the receipt is waited for under that hash, and no other
    expect(sdk.waitForReceipt.mock.calls[0]![1]).toBe(hash);
    expect(m.accountKeys.some((a) => a.equals(treasureWallet(programId, 200010, 0)))).toBe(true);
    expect(m.computeUnitLimit).toBe(1_350_000);
    expect(m.heapBytes).toBe(262_144);
  });
  it("finds the accounts for the wallet's synthetic address with the wallet as payer, and signs the nonce the proxy counts", async () => {
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
    await sendRomeCall(s.c, CALL, { path: "one-signature" });
    const [url, call, payer] = sdk.emulateCallAccounts.mock.calls[0]!;
    expect(url).toBe("http://localhost/proxy");
    expect(call).toMatchObject({ to: CALL.to, data: CALL.data });
    expect(call.from).toMatch(/^0x[0-9a-f]{40}$/);
    expect(payer).toBe(s.kp.publicKey.toBase58());
    const m = parseV1Message((s.signV1Wire.mock.calls[0]![0] as Uint8Array).subarray(0, -64));
    // the proxy said 0x5: the unsigned payload the instruction carries is the call at nonce 5 with the fees the SDK's own sizing gives and the chain id
    const want = buildUnsignedEip1559Rlp({ chainId: 200010, nonce: 5n, ...(await sdkFee(s.c, s.kp)), to: CALL.to as `0x${string}`, data: CALL.data as `0x${string}` });
    expect(`0x${hex(m.instructions[0]!.data.subarray(1))}`).toBe(want);
  });
  it("adds the flat fee as one transfer after the call, in the same transaction, and only when the step carries one", async () => {
    const to = Keypair.generate().publicKey;
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
    await sendRomeCall(s.c, CALL, { path: "one-signature", fee: { lamports: "200000", recipient: to.toBase58() } });
    const m = parseV1Message((s.signV1Wire.mock.calls[0]![0] as Uint8Array).subarray(0, -64));
    expect(m.instructions).toHaveLength(2);
    expect(m.accountKeys[m.instructions[1]!.programIdIndex]!.toBase58()).toBe("11111111111111111111111111111111");
    expect(Buffer.from(m.instructions[1]!.data).equals(SystemProgram.transfer({ fromPubkey: s.kp.publicKey, toPubkey: to, lamports: 200000n }).data)).toBe(true);
    const plain = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(plain.kp));
    await sendRomeCall(plain.c, CALL, { path: "one-signature" });
    expect(parseV1Message((plain.signV1Wire.mock.calls[0]![0] as Uint8Array).subarray(0, -64)).instructions).toHaveLength(1);
  });
  it("runs what the caller waits for before it finds the accounts", async () => {
    const s = setup();
    const order: string[] = [];
    sdk.emulateCallAccounts.mockImplementation(async () => { order.push("discover"); return accountsFor(s.kp); });
    await sendRomeCall(s.c, CALL, { path: "one-signature", before: async () => { order.push("wait"); } });
    expect(order).toEqual(["wait", "discover"]);
  });
  it("takes the two-signature way, before the wallet is asked, when the proxy refuses to find the accounts: the one case that path exists for", async () => {
    const s = setup();
    sdk.emulateCallAccounts.mockRejectedValue(new Error("rome_emulateCallAccounts: execution reverted (code -32000)"));
    expect(await sendRomeCall(s.c, CALL, { path: "one-signature", send: true })).toBe("0xtwo");
    expect(s.signV1Wire).not.toHaveBeenCalled();
    expect(s.signAuthHash).not.toHaveBeenCalled();
    expect(sdk.submitRomeTxV1).toHaveBeenCalledTimes(1);
    expect(sdk.submitRomeTxV1.mock.calls[0]![1]).toEqual({ to: CALL.to, data: CALL.data, value: 0n, relayOnRefusal: false });
  });
  it("takes the two-signature way, before the wallet is asked, when the call lists more accounts than one transaction holds", async () => {
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(Array.from({ length: 70 }, () => ({ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true })));
    expect(await sendRomeCall(s.c, CALL, { path: "one-signature" })).toBe("0xtwo");
    expect(s.signV1Wire).not.toHaveBeenCalled();
  });
  it("with the wallet guards on, never takes the two-signature way: it says the call cannot be made from a Solana wallet yet, and signs nothing", async () => {
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(Array.from({ length: 70 }, () => ({ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true })));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(sendRomeCall({ ...s.c, walletGuards: true }, CALL, { path: "one-signature" })).rejects.toThrow("This step needs an EVM wallet. Connect one to continue.");
    expect(s.signV1Wire).not.toHaveBeenCalled();
    expect(sdk.submitRomeTxV1).not.toHaveBeenCalled();
  });
  it("never falls back for a failure that is not the call being unbuildable: each one shows its own plain line, nothing is signed, and no second path is tried", async () => {
    const down = new Response("{}", { status: 500 });
    const cases: [string, (s: Setup) => void, { before?: () => Promise<void> }, string][] = [
      ["the nonce cannot be read", (s) => { (s.c.fetchImpl as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (_u: unknown, init?: { body?: unknown }) => (JSON.parse(String(init?.body)).method === "eth_getTransactionCount" ? down.clone() : proxyFetch()(_u, init))); }, {}, "Rome is not responding. Try again shortly."],
      ["the proxy cannot be reached for the accounts", () => sdk.emulateCallAccounts.mockRejectedValue(new TypeError("fetch failed")), {}, "Rome is not responding. Try again shortly."],
      ["the wait for the earlier step fails", () => undefined, { before: async () => { throw new Error("The proxy does not show the earlier step yet."); } }, "Your earlier step has not appeared yet. Try again shortly."],
      ["the blockhash cannot be read", (s) => s.connection["getLatestBlockhash"]!.mockRejectedValue(new Error("429 Too Many Requests")), {}, "Solana is not responding. Try again shortly."],
    ];
    for (const [, arrange, extra, line] of cases) {
      vi.resetAllMocks();
      const s = setup();
      sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
      sdk.submitRomeTxV1.mockResolvedValue({ hash: "0xtwo", receipt: { status: "0x1" } });
      arrange(s);
      const e = await sendRomeCall(s.c, CALL, { path: "one-signature", ...extra }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(UserFacingError);
      expect((e as Error).message).toBe(line);
      expect(s.signV1Wire).not.toHaveBeenCalled();
      expect(sdk.submitRomeTxV1).not.toHaveBeenCalled();
    }
  });
  it("is not tried the other way once the wallet signed: a transaction that fails on chain is a failure, with no second signature", async () => {
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
    s.connection["getSignatureStatuses"]!.mockResolvedValue({ value: [{ confirmationStatus: "confirmed", err: { InstructionError: [0, "Custom"] } }] });
    await expect(sendRomeCall(s.c, CALL, { path: "one-signature" })).rejects.toThrow(/rejected this step/);
    expect(s.signV1Wire).toHaveBeenCalledTimes(1);
    expect(sdk.submitRomeTxV1).not.toHaveBeenCalled();
    expect(s.sent).toHaveLength(1);
  });
  it("is not tried the other way when the visitor refuses the transaction in the wallet", async () => {
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
    s.signV1Wire.mockRejectedValue(Object.assign(new Error("User rejected the request."), { code: 4001 }));
    await expect(sendRomeCall(s.c, CALL, { path: "one-signature" })).rejects.toMatchObject({ code: 4001 });
    expect(sdk.submitRomeTxV1).not.toHaveBeenCalled();
    expect(s.sent).toHaveLength(0);
  });
  it("is not tried the other way when the send is lost after the wallet signed: the send may have landed, with no hash to record", async () => {
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
    s.connection["sendRawTransaction"]!.mockRejectedValue(new Error("blockhash not found"));
    const e = await sendRomeCall(s.c, CALL, { path: "one-signature", send: true }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PossiblySent);
    expect((e as PossiblySent).hash).toBeNull();
    expect(s.signV1Wire).toHaveBeenCalledTimes(1);
    expect(sdk.submitRomeTxV1).not.toHaveBeenCalled();
    // any other step takes the same path, and says where to look, not "Rubicon rejected this step"
    const t = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(t.kp));
    t.connection["sendRawTransaction"]!.mockRejectedValue(new Error("blockhash not found"));
    const other = await sendRomeCall(t.c, CALL, { path: "one-signature" }).catch((x: unknown) => x);
    expect(other).toBeInstanceOf(PossiblySent);
    expect((other as PossiblySent).hash).toBeNull();
    expect((other as Error).message).toBe("This step is not confirmed on Solana. Check your wallet before trying again.");
  });
  it("for the send step, a confirmed transaction whose receipt does not come may have landed, with its hash; a reverted receipt fails", async () => {
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
    sdk.waitForReceipt.mockResolvedValue(null);
    const e = await sendRomeCall(s.c, CALL, { path: "one-signature", send: true }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PossiblySent);
    expect((e as PossiblySent).hash).toMatch(/^0x[0-9a-f]{64}$/);
    // any other step (a Move, a grant, the claim of a split Receive): Solana confirmed it, only the receipt is late, so it says that and not "rejected"
    const other = await sendRomeCall(s.c, CALL, { path: "one-signature" }).catch((x: unknown) => x);
    expect(other).toBeInstanceOf(PossiblySent);
    expect((other as PossiblySent).hash).toMatch(/^0x[0-9a-f]{64}$/);
    expect((other as PossiblySent).row).toBe("A14");
    expect((other as Error).message).toBe("Confirmed on Solana. The network has not shown it yet. Check your wallet before trying again.");
    expect((other as Error).message).not.toMatch(/rejected/);
    sdk.waitForReceipt.mockResolvedValue({ status: "0x0" });
    await expect(sendRomeCall(s.c, CALL, { path: "one-signature", send: true })).rejects.toThrow(/rejected this step/);
  });
  it("sends a value when the call carries one, in the discovery and in the payload", async () => {
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
    await sendRomeCall(s.c, { ...CALL, value: "255" }, { path: "one-signature" });
    expect(sdk.emulateCallAccounts.mock.calls[0]![1].value).toBe("0xff");
  });
});

describe("every phase before and after the wallet is bounded", () => {
  const timers = () => { vi.useFakeTimers(); return () => vi.useRealTimers(); };
  const never = () => new Promise<never>(() => {});

  it("a blockhash read that hangs is tried once more after a short wait, then ends with a plain line; the wallet is not asked and the second path is not tried", async () => {
    const off = timers();
    try {
      const s = setup();
      sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
      s.connection["getLatestBlockhash"]!.mockImplementation(never);
      const run = sendRomeCall(s.c, CALL, { path: "one-signature" }).catch((x: unknown) => x);
      await vi.advanceTimersByTimeAsync(BLOCKHASH_TRY_MS - 1);
      expect(s.connection["getLatestBlockhash"]).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(s.connection["getLatestBlockhash"]).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(BLOCKHASH_TRY_MS);
      const e = await run;
      expect(e).toBeInstanceOf(UserFacingError);
      expect((e as Error).message).toBe("Solana is not responding. Try again shortly.");
      expect(s.signV1Wire).not.toHaveBeenCalled();
      expect(sdk.submitRomeTxV1).not.toHaveBeenCalled();
      expect(BLOCKHASH_TRY_MS).toBeLessThanOrEqual(8_000);
    } finally { off(); }
  });
  it("a blockhash read that hangs once and then answers goes on to ask the wallet", async () => {
    const off = timers();
    try {
      const s = setup();
      sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
      s.connection["getLatestBlockhash"]!.mockImplementationOnce(never);
      const run = sendRomeCall(s.c, CALL, { path: "one-signature" });
      await vi.advanceTimersByTimeAsync(BLOCKHASH_TRY_MS);
      expect(await run).toMatch(/^0x[0-9a-f]{64}$/);
      expect(s.connection["getLatestBlockhash"]).toHaveBeenCalledTimes(2);
      expect(s.signV1Wire).toHaveBeenCalledTimes(1);
    } finally { off(); }
  });
  it("a read from Rome that hangs ends with a plain line after a bound, and no second path", async () => {
    const off = timers();
    try {
      const s = setup();
      sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
      (s.c.fetchImpl as unknown as ReturnType<typeof vi.fn>).mockImplementation(never);
      const run = sendRomeCall(s.c, CALL, { path: "one-signature" }).catch((x: unknown) => x);
      await vi.advanceTimersByTimeAsync(PROXY_READ_MS + 1);
      const e = await run;
      expect((e as Error).message).toBe("Rome is not responding. Try again shortly.");
      expect(s.signV1Wire).not.toHaveBeenCalled();
      expect(sdk.submitRomeTxV1).not.toHaveBeenCalled();
      expect(PROXY_READ_MS).toBeLessThanOrEqual(15_000);
    } finally { off(); }
  });
  it("a send that never answers is bounded: the wire may not have gone out, and the send step is told so", async () => {
    const off = timers();
    try {
      const s = setup();
      sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
      s.connection["sendRawTransaction"]!.mockImplementation(never);
      const run = sendRomeCall(s.c, CALL, { path: "one-signature", send: true }).catch((x: unknown) => x);
      await vi.advanceTimersByTimeAsync(30_000);
      const e = await run;
      expect(e).toBeInstanceOf(PossiblySent);
      expect((e as PossiblySent).hash).toBeNull();
      expect(sdk.submitRomeTxV1).not.toHaveBeenCalled();
      // any other step says the same, as "not confirmed on Solana"
      const t = setup();
      sdk.emulateCallAccounts.mockResolvedValue(accountsFor(t.kp));
      t.connection["sendRawTransaction"]!.mockImplementation(never);
      const other = sendRomeCall(t.c, CALL, { path: "one-signature" }).catch((x: unknown) => x);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await other).toBeInstanceOf(PossiblySent);
      expect(((await other) as Error).message).toMatch(/^This step is not confirmed on Solana\./);
    } finally { off(); }
  });
  it("a status read that hangs does not stop the wait for confirmation, which ends with the not-confirmed-on-Solana line when Solana never confirms", async () => {
    const off = timers();
    try {
      const s = setup();
      sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
      s.connection["getSignatureStatuses"]!.mockImplementation(never);
      const run = sendRomeCall(s.c, CALL, { path: "one-signature" }).catch((x: unknown) => x);
      await vi.advanceTimersByTimeAsync(120_000);
      const e = await run;
      expect(e).toBeInstanceOf(PossiblySent);
      expect((e as Error).message).toMatch(/^This step is not confirmed on Solana\./);
      expect(sdk.submitRomeTxV1).not.toHaveBeenCalled();
    } finally { off(); }
  });
  it("a wallet that fails to sign shows its own reason and is not tried the other way", async () => {
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
    const failure = new WalletFailed("Transaction simulation failed: insufficient lamports for the fee");
    s.signV1Wire.mockRejectedValue(failure);
    await expect(sendRomeCall(s.c, CALL, { path: "one-signature" })).rejects.toBe(failure);
    expect(sdk.submitRomeTxV1).not.toHaveBeenCalled();
    expect(s.sent).toHaveLength(0);
  });
});

describe("what the page does before the wallet is asked", () => {
  it("asks the wallet only after every read is in, and says it answered after the wallet signed", async () => {
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
    const order: string[] = [];
    s.connection["getLatestBlockhash"]!.mockImplementation(async () => { order.push("blockhash"); return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }; });
    sdk.emulateCallAccounts.mockImplementation(async () => { order.push("accounts"); return accountsFor(s.kp); });
    const c: LaneCtx = { ...s.c, signer: hookedSigner(s.c.signer, { walletAsked: () => order.push("asked"), walletAnswered: () => order.push("answered") }) };
    await sendRomeCall(c, CALL, { path: "one-signature", before: async () => { order.push("wait"); } });
    expect(order[0]).toBe("wait");
    expect(order.indexOf("asked")).toBe(order.length - 2);
    expect(order.at(-1)).toBe("answered");
    expect(order.slice(1, -2).sort()).toEqual(["accounts", "blockhash"]);
  });
  it("reads the accounts, the nonce, the fees and the blockhash side by side, and sends the same fees and nonce the one-after-another reads gave", async () => {
    const s = setup();
    let open = 0;
    let peak = 0;
    const gate = async () => { open++; peak = Math.max(peak, open); await new Promise((r) => setTimeout(r, 15)); open--; };
    sdk.emulateCallAccounts.mockImplementation(async () => { await gate(); return accountsFor(s.kp); });
    const plain = s.c.fetchImpl as unknown as ReturnType<typeof vi.fn>;
    const inner = plain.getMockImplementation()! as (u: unknown, init?: { body?: unknown }) => Promise<Response>;
    plain.mockImplementation(async (u: unknown, init?: { body?: unknown }) => { await gate(); return inner(u, init); });
    s.connection["getLatestBlockhash"]!.mockImplementation(async () => { await gate(); return { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }; });
    await sendRomeCall(s.c, CALL, { path: "one-signature" });
    // estimateGas, the block, the tip, the gas price, the accounts, the nonce and the blockhash: seven reads
    expect(peak).toBeGreaterThanOrEqual(7);
    const m = parseV1Message((s.signV1Wire.mock.calls[0]![0] as Uint8Array).subarray(0, -64));
    const want = buildUnsignedEip1559Rlp({ chainId: 200010, nonce: 5n, ...(await sdkFee(s.c, s.kp)), to: CALL.to as `0x${string}`, data: CALL.data as `0x${string}` });
    expect(`0x${hex(m.instructions[0]!.data.subarray(1))}`).toBe(want);
  });
  it("sizes the gas as the SDK does when the estimate fails: the fallback ceiling, with every other read as it was", async () => {
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
    const inner = (s.c.fetchImpl as unknown as ReturnType<typeof vi.fn>).getMockImplementation()! as (u: unknown, init?: { body?: unknown }) => Promise<Response>;
    (s.c.fetchImpl as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (u: unknown, init?: { body?: unknown }) => {
      if (JSON.parse(String(init?.body)).method === "eth_estimateGas") return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "execution reverted" } }), { status: 200 });
      return inner(u, init);
    });
    await sendRomeCall(s.c, CALL, { path: "one-signature" });
    const m = parseV1Message((s.signV1Wire.mock.calls[0]![0] as Uint8Array).subarray(0, -64));
    const fee = await sdkFee(s.c, s.kp);
    const want = buildUnsignedEip1559Rlp({ chainId: 200010, nonce: 5n, ...fee, gasLimit: realSdk.DEFAULT_ROME_GAS_FALLBACK, to: CALL.to as `0x${string}`, data: CALL.data as `0x${string}` });
    expect(`0x${hex(m.instructions[0]!.data.subarray(1))}`).toBe(want);
  });
});

describe("the fees, when a proxy answers oddly", () => {
  const ask = async (odd: Record<string, unknown>) => {
    const s = setup();
    sdk.emulateCallAccounts.mockResolvedValue(accountsFor(s.kp));
    const inner = (s.c.fetchImpl as unknown as ReturnType<typeof vi.fn>).getMockImplementation()! as (u: unknown, init?: { body?: unknown }) => Promise<Response>;
    const answered = (method: string) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: odd[method] }), { status: 200 });
    // what the SDK's own sizing does with the same answers, read through the same stub
    const sdkWith = (c: LaneCtx) => realSdk.sizeSolanaLaneFee(c.proxyUrl, { from: realSdk.syntheticAddress(s.kp.publicKey), to: CALL.to as `0x${string}`, data: CALL.data as `0x${string}` }, {
      fetchImpl: (async (u: unknown, init?: { body?: unknown }) => { const m = JSON.parse(String(init?.body)).method as string; return m in odd ? answered(m) : inner(u, init); }) as never,
    });
    (s.c.fetchImpl as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (u: unknown, init?: { body?: unknown }) => { const m = JSON.parse(String(init?.body)).method as string; return m in odd ? answered(m) : inner(u, init); });
    await sendRomeCall(s.c, CALL, { path: "one-signature" });
    const m = parseV1Message((s.signV1Wire.mock.calls[0]![0] as Uint8Array).subarray(0, -64));
    const fee = await sdkWith(s.c);
    return { sent: `0x${hex(m.instructions[0]!.data.subarray(1))}`, want: buildUnsignedEip1559Rlp({ chainId: 200010, nonce: 5n, ...fee, to: CALL.to as `0x${string}`, data: CALL.data as `0x${string}` }) };
  };
  it("leaves out a tip that is null, as the SDK does, instead of failing the step", async () => {
    const { sent, want } = await ask({ eth_maxPriorityFeePerGas: null });
    expect(sent).toBe(want);
  });
  it("takes the fallback gas for an estimate that is null, and leaves out a gas price and a base fee that are not numbers", async () => {
    for (const odd of [{ eth_estimateGas: null }, { eth_gasPrice: "nope" }, { eth_getBlockByNumber: { baseFeePerGas: "nope" } }, { eth_getBlockByNumber: null }]) {
      const { sent, want } = await ask(odd);
      expect(sent).toBe(want);
    }
  });
});

describe("the path a Rome call takes", () => {
  it("is the two-signature way unless the one-signature path is asked for: the proxy's accounts are not even read", async () => {
    for (const o of [{}, { path: "two-signature" as const }]) {
      const s = setup();
      expect(await sendRomeCall(s.c, CALL, o)).toBe("0xtwo");
      expect(sdk.emulateCallAccounts).not.toHaveBeenCalled();
      expect(s.signV1Wire).not.toHaveBeenCalled();
    }
    expect(sdk.submitRomeTxV1).toHaveBeenCalledTimes(2);
  });
});
