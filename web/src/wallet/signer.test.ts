import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { parseV1Message, submitSolanaInstructionsV1, toLaneSigner } from "@rome-protocol/sdk";
import { createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { hookedSigner, walletLaneSigner, type StandardWalletLike } from "./signer";
import { WalletFailed, friendlyError, isRejected } from "./errors";

const CHAIN = "solana:devnet";

/** A Wallet Standard wallet that really signs with a throwaway key, so the SDK's own checks run against it. */
function keyedWallet(kp: Keypair, over: Partial<{ message: boolean; tx: boolean; tamper: boolean; shortSig: boolean; account: string }> = {}): StandardWalletLike {
  const lane = toLaneSigner(kp);
  const features: Record<string, unknown> = {};
  if (over.message !== false) {
    features["solana:signMessage"] = {
      signMessage: async (...inputs: { message: Uint8Array }[]) =>
        Promise.all(inputs.map(async (i) => ({ signature: over.shortSig ? new Uint8Array(63) : await lane.signAuthHash(i.message) }))),
    };
  }
  if (over.tx !== false) {
    features["solana:signTransaction"] = {
      signTransaction: async (...inputs: { transaction: Uint8Array }[]) =>
        Promise.all(
          inputs.map(async (i) => {
            const out = new Uint8Array(i.transaction);
            const sig = await lane.signV1Wire(i.transaction);
            if (over.tamper) out[10] = (out[10] ?? 0) ^ 0xff;
            out.set(sig, out.length - 64);
            return { signedTransaction: out };
          }),
        ),
    };
  }
  return { name: "Test wallet", accounts: [{ address: over.account ?? kp.publicKey.toBase58() }], features };
}

const ENVELOPE = new Uint8Array(Buffer.from("Rome authorization\n0x" + "ab".repeat(32)));

describe("walletLaneSigner", () => {
  it("signs the authorization message through the wallet's message feature, as given", async () => {
    const kp = Keypair.generate();
    const s = walletLaneSigner(keyedWallet(kp), kp.publicKey.toBase58(), CHAIN);
    expect(s.payer.equals(kp.publicKey)).toBe(true);
    expect(await s.signAuthHash(ENVELOPE)).toHaveLength(64);
  });

  it("a wallet that cannot sign messages or transactions cannot use the lane", async () => {
    const kp = Keypair.generate();
    await expect(walletLaneSigner(keyedWallet(kp, { message: false }), kp.publicKey.toBase58(), CHAIN).signAuthHash(ENVELOPE)).rejects.toThrow(/cannot sign this step/);
    await expect(walletLaneSigner(keyedWallet(kp, { tx: false }), kp.publicKey.toBase58(), CHAIN).signV1Wire(new Uint8Array([0x81, 1, ...new Array(64).fill(0)]))).rejects.toThrow(/cannot sign this step/);
  });

  it("refuses a short signature, a wire that is not v1, and a wallet that changed the message", async () => {
    const kp = Keypair.generate();
    const addr = kp.publicKey.toBase58();
    await expect(walletLaneSigner(keyedWallet(kp, { shortSig: true }), addr, CHAIN).signAuthHash(ENVELOPE)).rejects.toThrow(/unreadable signature/);
    const legacyWire = new Uint8Array(100); // first byte is not the v1 marker
    await expect(walletLaneSigner(keyedWallet(kp), addr, CHAIN).signV1Wire(legacyWire)).rejects.toThrow(/transaction format/);
    const wire = new Uint8Array(110); wire[0] = 0x81; wire[1] = 1;
    await expect(walletLaneSigner(keyedWallet(kp, { tamper: true }), addr, CHAIN).signV1Wire(wire)).rejects.toThrow(/altered/);
  });

  it("refuses a wallet whose active account is not the connected one", () => {
    const kp = Keypair.generate();
    const other = Keypair.generate().publicKey.toBase58();
    expect(() => walletLaneSigner(keyedWallet(kp, { account: other }), kp.publicKey.toBase58(), CHAIN)).toThrow(/another account/);
  });

  it("what the SDK sends through it is a v1 transaction with one signer and no lookup table", async () => {
    const kp = Keypair.generate();
    const mint = Keypair.generate().publicKey;
    const owner = Keypair.generate().publicKey;
    const ix = createAssociatedTokenAccountIdempotentInstruction(kp.publicKey, Keypair.generate().publicKey, owner, mint);
    let sent: Uint8Array | null = null;
    const connection = {
      rpcEndpoint: "http://localhost/unused",
      getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }),
      sendRawTransaction: async (raw: Uint8Array) => { sent = raw; return "sig"; },
      getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] }),
    };
    const signer = walletLaneSigner(keyedWallet(kp), kp.publicKey.toBase58(), CHAIN);
    await submitSolanaInstructionsV1([ix], { connection: connection as never, signer });
    expect(sent).not.toBeNull();
    const wire = sent as unknown as Uint8Array;
    expect(wire[0]).toBe(0x81); // the v1 version byte: never a legacy or v0 message
    expect(wire[1]).toBe(1); // one required signature
    const parsed = parseV1Message(wire.subarray(0, wire.length - 64));
    expect(parsed.header.numRequiredSignatures).toBe(1);
    expect(parsed.accountKeys[0]?.equals(kp.publicKey)).toBe(true);
  });
});

describe("a wallet that fails to sign", () => {
  const wireOf = () => { const w = new Uint8Array(110); w[0] = 0x81; w[1] = 1; return w; };
  const failing = (kp: Keypair, error: unknown): StandardWalletLike => ({
    name: "Test wallet", accounts: [{ address: kp.publicKey.toBase58() }],
    features: { "solana:signTransaction": { signTransaction: async () => { throw error; } } },
  });
  it("is a WalletFailed that carries the wallet's own reason, which the screen says in plain words", async () => {
    const kp = Keypair.generate();
    const e = await walletLaneSigner(failing(kp, new Error("Transaction simulation failed: insufficient lamports for the fee")), kp.publicKey.toBase58(), CHAIN).signV1Wire(wireOf()).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(WalletFailed);
    expect((e as WalletFailed).reason).toBe("Transaction simulation failed: insufficient lamports for the fee");
    expect(friendlyError(e, () => {})).toBe("Your wallet could not sign this step. Nothing was sent. Retry or choose another wallet.");
  });
  it("keeps the reason of a wallet that rejects with a plain object, which many injected wallets do", async () => {
    const kp = Keypair.generate();
    const e = await walletLaneSigner(failing(kp, { code: -32603, message: "Transaction simulation failed" }), kp.publicKey.toBase58(), CHAIN).signV1Wire(wireOf()).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(WalletFailed);
    expect((e as WalletFailed).reason).toBe("Transaction simulation failed");
  });
  it("is still a refusal when the visitor said no", async () => {
    const kp = Keypair.generate();
    const e = await walletLaneSigner(failing(kp, Object.assign(new Error("User rejected the request."), { code: 4001 })), kp.publicKey.toBase58(), CHAIN).signV1Wire(wireOf()).catch((x: unknown) => x);
    expect(isRejected(e)).toBe(true);
    expect(friendlyError(e, () => {})).toBe("You cancelled in your wallet. Nothing was sent.");
  });
});

describe("hookedSigner", () => {
  it("tells the page the wallet is asked before each request, and that it answered after the transaction is signed", async () => {
    const kp = Keypair.generate();
    const order: string[] = [];
    const inner = {
      payer: kp.publicKey,
      signAuthHash: vi.fn(async () => { order.push("auth"); return new Uint8Array(64); }),
      signV1Wire: vi.fn(async () => { order.push("tx"); return new Uint8Array(64); }),
    };
    const hooked = hookedSigner(inner, { walletAsked: () => order.push("asked"), walletAnswered: () => order.push("answered") });
    expect(hooked.payer.equals(kp.publicKey)).toBe(true);
    await hooked.signAuthHash(new Uint8Array(1));
    await hooked.signV1Wire(new Uint8Array(1));
    // the authorization message is the first of two prompts: the wallet has not finished until the transaction is signed
    expect(order).toEqual(["asked", "auth", "asked", "tx", "answered"]);
  });
  it("does not say the wallet answered when it refused", async () => {
    const answered = vi.fn();
    const inner = { payer: Keypair.generate().publicKey, signAuthHash: async () => new Uint8Array(64), signV1Wire: async () => { throw new Error("no"); } };
    await expect(hookedSigner(inner, { walletAsked: () => {}, walletAnswered: answered }).signV1Wire(new Uint8Array(1))).rejects.toThrow("no");
    expect(answered).not.toHaveBeenCalled();
  });
});
