import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, type AccountMeta } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { buildUnsignedEip1559Rlp, parseV1Message, treasureWallet, type LaneSigner } from "@rome-protocol/sdk";

// The proxy's answers are replaced; the DoTxUnsigned assembly and the v1 message are the real ones. Every key is made at run time.
const sdk = vi.hoisted(() => ({ emulateCallAccounts: vi.fn(), sizeSolanaLaneFee: vi.fn(), waitForReceipt: vi.fn() }));
vi.mock("@rome-protocol/sdk", async (orig) => ({ ...(await orig<typeof import("@rome-protocol/sdk")>()), ...sdk }));

import type { ReceivePart, StepView } from "../app/api";
import { NotPrepared, TooBigForOne, UserFacingError } from "./errors";
import { prepareReceive, sendReceive } from "./receive";
import type { LaneCtx } from "./solanaLane";

const programId = Keypair.generate().publicKey;
const mint = Keypair.generate().publicKey;
const feeTo = Keypair.generate().publicKey;
const FEE = { maxFeePerGas: 2n, maxPriorityFeePerGas: 1n, gasLimit: 90_000n };
const meta = (key: PublicKey, isSigner = false): AccountMeta => ({ pubkey: key, isSigner, isWritable: true });

function setup() {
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
  const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x5" }), { status: 200 }));
  const c: LaneCtx = { connection: connection as never, signer, programId: programId.toBase58(), chainId: 200010, proxyUrl: "http://localhost/proxy", fetchImpl: fetchImpl as never };
  return { c, kp, signV1Wire, signAuthHash, sent, connection };
}

const stepFor = (wallet: PublicKey, o: { claimBytes?: number; fee?: { lamports: string; recipient: string } | null; hasAccount?: boolean } = {}): StepView => ({
  id: "receive", kind: "solana-receive", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: "Receive USDT", oneTime: false, skipIf: null,
  receive: {
    parts: [
      ...(o.hasAccount ? [] : [{ op: "create-token-account" as const, mint: mint.toBase58(), wallet: wallet.toBase58(), tokenProgram: TOKEN_PROGRAM_ID.toBase58() }]),
      { op: "rome-call" as const, role: "claim" as const, to: "0x00000000000000000000000000000000000000b1" as const, data: `0x${"ab".repeat(o.claimBytes ?? 2000)}` as const, value: "0" as const, accounts: "emulate" as const, feeFields: "proxy" as const },
      { op: "rome-call" as const, role: "move" as const, to: "0x00000000000000000000000000000000000000b2" as const, data: "0xdeadbeef" as const, value: "0" as const,
        accounts: [meta(wallet, true), ...Array.from({ length: 8 }, () => meta(Keypair.generate().publicKey))].map((a) => ({ pubkey: a.pubkey.toBase58(), isSigner: a.isSigner, isWritable: a.isWritable })),
        feeFields: { maxFeePerGas: "1", maxPriorityFeePerGas: "0", gasLimit: "1500000" } },
    ],
  },
  ...(o.fee === null ? {} : { fee: o.fee ?? { lamports: "200000", recipient: feeTo.toBase58() } }),
});

beforeEach(() => {
  vi.resetAllMocks();
  sdk.sizeSolanaLaneFee.mockResolvedValue(FEE);
});

describe("the real message of a Receive", () => {
  it("is ONE v1 message: the token account, the claim and the move as Rome calls at stacked nonces, then the fee transfer, with the wallet the only signer", async () => {
    const { c, kp } = setup();
    const emu = [meta(kp.publicKey, true), meta(Keypair.generate().publicKey), meta(Keypair.generate().publicKey)];
    sdk.emulateCallAccounts.mockResolvedValue(emu);
    const step = stepFor(kp.publicKey);
    const [claim, move] = (step.receive!.parts as ReceivePart[]).filter((x): x is Extract<ReceivePart, { op: "rome-call" }> => x.op === "rome-call");
    const { message, bytes } = await prepareReceive(c, step);
    const m = parseV1Message(message);
    expect(m.header.numRequiredSignatures).toBe(1);
    expect(m.accountKeys[0]!.equals(kp.publicKey)).toBe(true);
    expect(m.instructions).toHaveLength(4);
    const progs = m.instructions.map((ix) => m.accountKeys[ix.programIdIndex]!);
    expect(progs[1]!.equals(programId)).toBe(true);
    expect(progs[2]!.equals(programId)).toBe(true);
    expect(m.instructions[1]!.data[0]).toBe(17);
    expect(m.instructions[2]!.data[0]).toBe(17);
    expect(progs[3]!.equals(SystemProgram.programId)).toBe(true);
    const fee = SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: feeTo, lamports: 200000n }).data;
    expect(Buffer.from(m.instructions[3]!.data).equals(fee)).toBe(true);
    expect(bytes).toBe(message.length + 64);
    // the claim at the proxy's next nonce (5) with the proxy-sized fee fields, the move at the one after with the API's fixed ones
    const rlp = (i: number) => `0x${Buffer.from(m.instructions[i]!.data.subarray(1)).toString("hex")}`;
    expect(rlp(1)).toBe(buildUnsignedEip1559Rlp({ chainId: 200010, nonce: 5n, ...FEE, to: claim!.to, data: claim!.data }));
    expect(rlp(2)).toBe(buildUnsignedEip1559Rlp({ chainId: 200010, nonce: 6n, maxFeePerGas: 1n, maxPriorityFeePerGas: 0n, gasLimit: 1_500_000n, to: move!.to, data: move!.data }));
    // each call lists its own accounts and the treasure wallet
    const keys = (i: number) => m.instructions[i]!.accountIndices.map((k) => m.accountKeys[k]!.toBase58());
    const treasure = treasureWallet(c.programId, c.chainId, 0).toBase58();
    expect(keys(1)).toEqual([...emu.map((a) => a.pubkey.toBase58()), treasure]);
    expect(keys(2)).toEqual([...(move!.accounts as { pubkey: string }[]).map((a) => a.pubkey), treasure]);
    expect(m.computeUnitLimit).toBe(1_350_000);
    expect(m.heapBytes).toBe(262_144);
    expect(sdk.emulateCallAccounts).toHaveBeenCalledTimes(1);
    expect(sdk.sizeSolanaLaneFee).toHaveBeenCalledTimes(1);
  });
  it.each([["5 SOL", "5000000000"], ["10 SOL", "10000000000"]])("builds a System transfer of exactly the step's fee when it is %s (no cap in the page)", async (_name, lamports) => {
    const { c, kp } = setup();
    sdk.emulateCallAccounts.mockResolvedValue([meta(kp.publicKey, true)]);
    const { message } = await prepareReceive(c, stepFor(kp.publicKey, { fee: { lamports, recipient: feeTo.toBase58() } }));
    const m = parseV1Message(message);
    const ix = m.instructions[m.instructions.length - 1]!;
    expect(m.accountKeys[ix.programIdIndex]!.equals(SystemProgram.programId)).toBe(true);
    expect(Buffer.from(ix.data).readUInt32LE(0)).toBe(2);
    expect(Buffer.from(ix.data).readBigUInt64LE(4)).toBe(BigInt(lamports));
    expect(m.accountKeys[ix.accountIndices[1]!]!.equals(feeTo)).toBe(true);
  });
  it("leaves the token account out when the wallet has one, and the fee out when the step has none", async () => {
    const { c, kp } = setup();
    sdk.emulateCallAccounts.mockResolvedValue([meta(kp.publicKey, true)]);
    const { message } = await prepareReceive(c, stepFor(kp.publicKey, { hasAccount: true, fee: null }));
    expect(parseV1Message(message).instructions).toHaveLength(2);
  });
  it("says it does not fit when the real message is over the wire limit, before anything is signed", async () => {
    const { c, kp, signV1Wire } = setup();
    sdk.emulateCallAccounts.mockResolvedValue([meta(kp.publicKey, true)]);
    await expect(prepareReceive(c, stepFor(kp.publicKey, { claimBytes: 3900 }))).rejects.toBeInstanceOf(TooBigForOne);
    expect(signV1Wire).not.toHaveBeenCalled();
  });
  it("says it does not fit when the calls list more than 64 accounts", async () => {
    const { c, kp } = setup();
    sdk.emulateCallAccounts.mockResolvedValue([meta(kp.publicKey, true), ...Array.from({ length: 70 }, () => meta(Keypair.generate().publicKey))]);
    await expect(prepareReceive(c, stepFor(kp.publicKey))).rejects.toBeInstanceOf(TooBigForOne);
  });
  it("says it could not be prepared when the proxy cannot give the accounts, with nothing signed", async () => {
    const { c, kp, signV1Wire } = setup();
    sdk.emulateCallAccounts.mockRejectedValue(new Error("emulation refused"));
    await expect(prepareReceive(c, stepFor(kp.publicKey))).rejects.toBeInstanceOf(NotPrepared);
    expect(signV1Wire).not.toHaveBeenCalled();
  });
  it("refuses a token account for another wallet and a fee that is not a number or does not fit a u64, as plain lines and not as a fallback", async () => {
    const { c, kp } = setup();
    sdk.emulateCallAccounts.mockResolvedValue([meta(kp.publicKey, true)]);
    await expect(prepareReceive(c, stepFor(Keypair.generate().publicKey))).rejects.toBeInstanceOf(UserFacingError);
    await expect(prepareReceive(c, stepFor(kp.publicKey, { fee: { lamports: "18446744073709551616", recipient: feeTo.toBase58() } }))).rejects.toBeInstanceOf(UserFacingError);
    await expect(prepareReceive(c, stepFor(kp.publicKey, { fee: { lamports: "-1", recipient: feeTo.toBase58() } }))).rejects.toBeInstanceOf(UserFacingError);
    await expect(prepareReceive(c, stepFor(kp.publicKey, { fee: { lamports: "abc", recipient: feeTo.toBase58() } }))).rejects.toBeInstanceOf(UserFacingError);
    // a token program that is neither of the two, and a call that asks for a value
    const other = stepFor(kp.publicKey);
    (other.receive!.parts[0] as { tokenProgram: string }).tokenProgram = Keypair.generate().publicKey.toBase58();
    await expect(prepareReceive(c, other)).rejects.toBeInstanceOf(UserFacingError);
    const paid = stepFor(kp.publicKey, { hasAccount: true });
    (paid.receive!.parts[0] as { value: string }).value = "1";
    await expect(prepareReceive(c, paid)).rejects.toBeInstanceOf(UserFacingError);
  });
});

describe("signing a Receive", () => {
  it("asks the wallet once, for the transaction only, sends it and waits for Solana to confirm it", async () => {
    const { c, kp, signV1Wire, signAuthHash, sent, connection } = setup();
    sdk.emulateCallAccounts.mockResolvedValue([meta(kp.publicKey, true)]);
    await sendReceive(c, await prepareReceive(c, stepFor(kp.publicKey)));
    expect(signV1Wire).toHaveBeenCalledTimes(1);
    expect(signAuthHash).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
    expect(connection.getSignatureStatuses).toHaveBeenCalled();
    expect(sdk.waitForReceipt).not.toHaveBeenCalled();
  });
  it("gives back the transaction's own signature in base58, the one Solana and the explorer know it by", async () => {
    const { c, kp, sent } = setup();
    sdk.emulateCallAccounts.mockResolvedValue([meta(kp.publicKey, true)]);
    const signature = await sendReceive(c, await prepareReceive(c, stepFor(kp.publicKey)));
    const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let n = 0n;
    for (const ch of signature) n = n * 58n + BigInt(A.indexOf(ch));
    const bytes = [...Array(64)].map((_, i) => Number((n >> BigInt(8 * (63 - i))) & 0xffn));
    expect(bytes).toEqual([...sent[0]!.slice(-64)]);
  });
  it("does not call it a plain failure when Solana's answer is lost after the wallet signed: it may have landed", async () => {
    const { c, kp, connection } = setup();
    sdk.emulateCallAccounts.mockResolvedValue([meta(kp.publicKey, true)]);
    connection.sendRawTransaction.mockRejectedValue(new Error("network down"));
    const built = await prepareReceive(c, stepFor(kp.publicKey));
    await expect(sendReceive(c, built)).rejects.toThrow("Solana has not confirmed this step. Check your wallet before trying again.");
  });
});
