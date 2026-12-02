import { describe, expect, it, vi } from "vitest";
import { Keypair, SystemProgram } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { parseV1Message, toLaneSigner } from "@rome-protocol/sdk";

// Only the Rome call is replaced, to see exactly what the lane is asked to do; the Solana instruction path is the real one.
const sdk = vi.hoisted(() => ({ submitRomeTxV1: vi.fn() }));
vi.mock("@rome-protocol/sdk", async (orig) => ({ ...(await orig<typeof import("@rome-protocol/sdk")>()), submitRomeTxV1: sdk.submitRomeTxV1 }));

import { PossiblySent } from "./errors";
import { runSolanaStep as run, sendRomeCall, type LaneCtx } from "./solanaLane";

const programId = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;

function ctx(walletBalance = 0n) {
  const kp = Keypair.generate();
  const sent: Uint8Array[] = [];
  const connection = {
    rpcEndpoint: "http://localhost/unused",
    getTokenAccountBalance: async () => ({ value: { amount: String(walletBalance) } }),
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }),
    sendRawTransaction: async (raw: Uint8Array) => { sent.push(raw); return "sig"; },
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] }),
  };
  const c: LaneCtx = { connection: connection as never, signer: toLaneSigner(kp), programId: programId.toBase58(), chainId: 200010, proxyUrl: "http://localhost/proxy" };
  return { c, sent, kp };
}
/** The visitor chose `mint` and the quote's amount is 1,000,000 base units, unless a test says otherwise. */
const runSolanaStep = (c: LaneCtx, params: Record<string, string | number | boolean>, limits: { mint: string | null; amount: string } = { mint: mint.toBase58(), amount: "1000000" }) => run(c, params, limits);
const keysOf = (wire: Uint8Array) => parseV1Message(wire.subarray(0, wire.length - 64)).accountKeys;
const fund = (kp: Keypair, over: Record<string, string | number | boolean> = {}) => ({
  op: "fund-move", programId: programId.toBase58(), chainId: 200010, mint: mint.toBase58(), amount: "1000000", wallet: kp.publicKey.toBase58(), romeAddress: "0x00", tokenProgram: TOKEN_PROGRAM_ID.toBase58(), wrapSol: false, ...over,
});

describe("a Rome call from the Solana wallet", () => {
  it("is one atomic call that is refused rather than relayed, with the step's call and value", async () => {
    sdk.submitRomeTxV1.mockResolvedValue({ hash: "0xhash", receipt: { status: "0x1" } });
    const { c } = ctx();
    expect(await sendRomeCall(c, { to: "0xbridge", data: "0xdead", value: "5" })).toBe("0xhash");
    expect(sdk.submitRomeTxV1).toHaveBeenCalledTimes(1);
    const [deps, call] = sdk.submitRomeTxV1.mock.calls[0]!;
    expect(call).toEqual({ to: "0xbridge", data: "0xdead", value: 5n, relayOnRefusal: false });
    expect(deps).toMatchObject({ chainId: 200010, programId: programId.toBase58(), proxyUrl: "http://localhost/proxy", signer: c.signer });
  });
  it("fails with a plain line when the call reverted; a hash with no receipt is a step that may have landed, said as not confirmed, never as rejected", async () => {
    const { c } = ctx();
    sdk.submitRomeTxV1.mockResolvedValue({ hash: "0xh", receipt: { status: "0x0" } });
    await expect(sendRomeCall(c, { to: "0xbridge", data: "0x", value: "0" })).rejects.toThrow(/rejected this step/);
    sdk.submitRomeTxV1.mockResolvedValue({ hash: "0xh", receipt: null });
    const e = await sendRomeCall(c, { to: "0xbridge", data: "0x", value: "0" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PossiblySent);
    expect((e as PossiblySent).row).toBe("A14");
    expect((e as Error).message).not.toMatch(/rejected/);
  });
  it("for the send step, a hash with no receipt yet is a send that may have landed, not a failure; a reverted one still fails", async () => {
    const { c } = ctx();
    sdk.submitRomeTxV1.mockResolvedValue({ hash: "0xh", receipt: null });
    const e = await sendRomeCall(c, { to: "0xbridge", data: "0x", value: "0" }, { send: true }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(PossiblySent);
    expect((e as PossiblySent).hash).toBe("0xh");
    sdk.submitRomeTxV1.mockResolvedValue({ hash: "0xh", receipt: { status: "0x0" } });
    await expect(sendRomeCall(c, { to: "0xbridge", data: "0x", value: "0" }, { send: true })).rejects.toThrow(/rejected this step/);
  });
  it("for the send step, Solana failing to confirm after the wallet signed is a send that may have landed, with no hash to record", async () => {
    const { c } = ctx();
    for (const msg of ["Solana transaction 5xSig not confirmed within 90000 ms (last status error: fetch failed)", "Solana transaction 5xSig may not have been sent: blockhash not found"]) {
      sdk.submitRomeTxV1.mockRejectedValue(new Error(msg));
      const e = await sendRomeCall(c, { to: "0xbridge", data: "0x", value: "0" }, { send: true }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(PossiblySent);
      expect((e as PossiblySent).hash).toBeNull();
      // Any other step takes the same path and says where to look; any other error stays a plain failure.
      const other = await sendRomeCall(c, { to: "0xbridge", data: "0x", value: "0" }).catch((x: unknown) => x);
      expect(other).toBeInstanceOf(PossiblySent);
      expect((other as Error).message).toMatch(/^This step is not confirmed on Solana\./);
    }
    sdk.submitRomeTxV1.mockRejectedValue(new Error("Wallet did not sign"));
    await expect(sendRomeCall(c, { to: "0xbridge", data: "0x", value: "0" }, { send: true })).rejects.not.toBeInstanceOf(PossiblySent);
  });
  it("lets the refusal of the composer through as an error: nothing is relayed after it", async () => {
    sdk.submitRomeTxV1.mockRejectedValue(new Error("external atomic plan requires iterative composition"));
    await expect(sendRomeCall(ctx().c, { to: "0xbridge", data: "0x", value: "0" })).rejects.toThrow(/iterative/);
    expect(sdk.submitRomeTxV1).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ relayOnRefusal: false }));
  });
});

describe("a plain Solana step", () => {
  it("fund-move: one v1 transaction signed by the wallet, to the Rome program, with no SOL wrapping", async () => {
    const { c, sent, kp } = ctx();
    await runSolanaStep(c, fund(kp));
    expect(sent).toHaveLength(1);
    const keys = keysOf(sent[0]!);
    expect(keys[0]?.equals(kp.publicKey)).toBe(true);
    expect(keys.some((k) => k.equals(programId))).toBe(true);
    expect(keys.some((k) => k.equals(SystemProgram.programId))).toBe(true); // creating the Rome account's token account
  });
  it("fund-move for wrapped SOL: wraps what the token account is short of in the same transaction", async () => {
    const { c, sent, kp } = ctx(400_000n);
    await runSolanaStep(c, fund(kp, { mint: NATIVE_MINT.toBase58(), wrapSol: true }), { mint: NATIVE_MINT.toBase58(), amount: "1000000" });
    expect(sent).toHaveLength(1);
    const msg = parseV1Message(sent[0]!.subarray(0, sent[0]!.length - 64));
    // The system transfer carries the shortfall: 1,000,000 asked, 400,000 already wrapped.
    const transfer = msg.instructions.find((ix) => msg.accountKeys[ix.programIdIndex]?.equals(SystemProgram.programId) && ix.data.length === 12);
    expect(transfer).toBeDefined();
    expect(Buffer.from(transfer!.data).readBigUInt64LE(4)).toBe(600_000n);
  });
  it("fund-move for wrapped SOL that is already fully wrapped adds no wrapping", async () => {
    const { c, sent, kp } = ctx(1_000_000n);
    await runSolanaStep(c, fund(kp, { mint: NATIVE_MINT.toBase58(), wrapSol: true }), { mint: NATIVE_MINT.toBase58(), amount: "1000000" });
    const msg = parseV1Message(sent[0]!.subarray(0, sent[0]!.length - 64));
    expect(msg.instructions.some((ix) => msg.accountKeys[ix.programIdIndex]?.equals(SystemProgram.programId) && ix.data.length === 12)).toBe(false);
  });
  it("wraps SOL only for the native mint, whatever the quote's wrapSol says", async () => {
    const { c, sent, kp } = ctx();
    await runSolanaStep(c, fund(kp, { wrapSol: true }));
    const msg = parseV1Message(sent[0]!.subarray(0, sent[0]!.length - 64));
    expect(msg.instructions.some((ix) => msg.accountKeys[ix.programIdIndex]?.equals(SystemProgram.programId) && ix.data.length === 12)).toBe(false);
    const w = ctx();
    await runSolanaStep(w.c, fund(w.kp, { mint: NATIVE_MINT.toBase58(), wrapSol: false }), { mint: NATIVE_MINT.toBase58(), amount: "1000000" });
    const wmsg = parseV1Message(w.sent[0]!.subarray(0, w.sent[0]!.length - 64));
    expect(wmsg.instructions.some((ix) => wmsg.accountKeys[ix.programIdIndex]?.equals(SystemProgram.programId) && ix.data.length === 12)).toBe(true);
  });
  it("create-token-account: one v1 transaction that makes the wallet's own token account", async () => {
    const { c, sent, kp } = ctx();
    await runSolanaStep(c, { op: "create-token-account", mint: mint.toBase58(), wallet: kp.publicKey.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58() });
    expect(sent).toHaveLength(1);
    expect(keysOf(sent[0]!).some((k) => k.equals(mint))).toBe(true);
    expect(keysOf(sent[0]!).some((k) => k.equals(programId))).toBe(false);
  });
  it("accepts the Token-2022 program too, and refuses any other token program", async () => {
    const { c, sent, kp } = ctx();
    await runSolanaStep(c, fund(kp, { tokenProgram: TOKEN_2022_PROGRAM_ID.toBase58() }));
    expect(sent).toHaveLength(1);
    const other = Keypair.generate().publicKey.toBase58();
    await expect(runSolanaStep(c, fund(kp, { ["tokenProgram"]: other }))).rejects.toThrow(/could not prepare this step/);
    await expect(runSolanaStep(c, { op: "create-token-account", mint: mint.toBase58(), wallet: kp.publicKey.toBase58(), ["tokenProgram"]: other })).rejects.toThrow(/could not prepare this step/);
    expect(sent).toHaveLength(1);
  });
  it("refuses a fund-move for another token than the one chosen, or for more than the quote's amount", async () => {
    const { c, sent, kp } = ctx();
    const other = Keypair.generate().publicKey.toBase58();
    await expect(runSolanaStep(c, fund(kp, { mint: other }))).rejects.toThrow(/out of date/);
    await expect(runSolanaStep(c, fund(kp, { amount: "1000001" }))).rejects.toThrow(/out of date/);
    await expect(runSolanaStep(c, fund(kp), { mint: null, amount: "1000000" })).rejects.toThrow(/out of date/);
    expect(sent).toHaveLength(0);
    await runSolanaStep(c, fund(kp, { amount: "900000" })); // less than the amount is fine: the route may move only what is short
    expect(sent).toHaveLength(1);
  });
  it("signs nothing for a step that names another wallet, another Rome program or another chain, or an op it does not know", async () => {
    const { c, sent, kp } = ctx();
    const other = Keypair.generate().publicKey;
    await expect(runSolanaStep(c, fund(kp, { wallet: other.toBase58() }))).rejects.toThrow(/another account/);
    await expect(runSolanaStep(c, fund(kp, { programId: other.toBase58() }))).rejects.toThrow(/out of date/);
    await expect(runSolanaStep(c, fund(kp, { chainId: 1 }))).rejects.toThrow(/out of date/);
    await expect(runSolanaStep(c, { op: "sweep", wallet: kp.publicKey.toBase58() })).rejects.toThrow(/could not prepare this step/);
    expect(sent).toHaveLength(0);
  });
});
