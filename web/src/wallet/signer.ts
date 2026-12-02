// The two signatures a v1 send needs from a Solana wallet, over two different byte strings, through two Wallet Standard
// features: the authorization message (solana:signMessage) and the transaction wire (solana:signTransaction). A wallet
// missing either cannot use the lane, and there is no fallback. The shape is that of the Wallet Standard features,
// fitted to rome-sdk-ts's LaneSigner. This module pulls in web3.js, so it is only ever loaded after a wallet connects.
import { PublicKey } from "@solana/web3.js";
import type { LaneSigner } from "@rome-protocol/sdk";
import { RowError, WalletFailed, WalletRefused, WalletRewriteRefused, isDeliberateReject } from "./errors";
import type { StepHooks } from "./hooks";
import { checkWalletRewrite, describeRewrite } from "./walletRewrite";

export interface StandardAccount { address: string }
export interface StandardWalletLike {
  readonly name?: string;
  readonly accounts?: readonly StandardAccount[];
  readonly features: Record<string, unknown>;
}

interface SignTransactionFeature {
  signTransaction(...inputs: { account?: StandardAccount | undefined; transaction: Uint8Array; chain?: string }[]): Promise<readonly { signedTransaction: Uint8Array }[]>;
}
interface SignMessageFeature {
  signMessage(...inputs: { account?: StandardAccount | undefined; message: Uint8Array }[]): Promise<readonly { signature: Uint8Array }[]>;
}

const V1_VERSION_BYTE = 0x81;

/** What a wallet's rejection says: an Error's message, a string, or the message of the plain object many injected wallets reject with. */
function reasonOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  const message = (e as { message?: unknown } | null)?.message;
  return typeof message === "string" ? message : "";
}

/** A refusal that comes back within this long of the ask is "at once": the request, and the blockhash it carries, are still alive. */
export const FAST_REFUSAL_MS = 15_000;
/** The pause before the same request is asked again, so a wallet that is still closing its own refused window can take the new one. */
export const REASK_PAUSE_MS = 600;

/**
 * A LaneSigner that can also hand back the wallet's own signed wire. The SDK reads only `signV1Wire` (the signature, which it checks against its OWN message); the page's own
 * sends (one signature, Receive, plain instructions with the switch on) read `signWire` and broadcast exactly the bytes it returns.
 */
export interface WalletSigner extends LaneSigner {
  /**
 * Ask the wallet to sign `wire` (the message and one zero slot) and return the signed wire to broadcast. With the wallet guards off it is our message with the wallet's
 * signature, and any change is refused; on, a change is accepted only when it is on the known-safe list (walletRewrite.ts) and the wallet's wire is returned as it is.
 */
  signWire(wire: Uint8Array, o?: { computeNeed?: number; again?: boolean; onReasked?: () => void }): Promise<Uint8Array>;
}

/** What the signing sends to the console when it refuses or accepts a rewrite: the decoded difference, never a key or a signature. */
function logRewrite(kind: "refused" | "accepted", text: string): void {
  (kind === "refused" ? console.error : console.warn)(`Solana wallet rewrite ${kind}: ${text}`);
}

/**
 * `chain` is the Wallet Standard chain id the wire is for, such as `solana:devnet`. `guards` is the AGGLAYER_SOLANA_WALLET_GUARDS switch as the API serves it: off (the
 * default), the wallet must return our message byte for byte; on, the known-safe rewrites of mainnet wallets are accepted.
 */
export interface WalletSignerOptions {
  guards?: boolean;
  /**
 * The AGGLAYER_SOLANA_WALLET_FIXES switch (with the guards on): a wallet that refuses a request within FAST_REFUSAL_MS is asked ONCE more with the identical bytes, because a wallet can raise a
 * false flag on the first ask of a request and accept the second . Applies to every request: the transaction and the
 * authorization message. Any refusal then fails with the wallet's own words (WalletRefused). Off: one ask and the wallet's error as it always was.
 */
  fixes?: boolean;
  /** Called when the same request is about to be asked a second time, so the page can say so. */
  onReask?: () => void;
  /** The pause and the clock, for tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export function walletLaneSigner(wallet: StandardWalletLike, signer: string, chain: string, o: WalletSignerOptions = {}): WalletSigner {
  const guards = o.guards === true;
  const fixes = o.fixes === true;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? (() => Date.now());
  const signTx = wallet.features["solana:signTransaction"] as SignTransactionFeature | undefined;
  const signMsg = wallet.features["solana:signMessage"] as SignMessageFeature | undefined;
  const account = wallet.accounts?.find((a) => a.address === signer) ?? wallet.accounts?.[0];
  if (account && account.address !== signer) {
    throw new RowError("A32", { short: signer.length > 14 ? `${signer.slice(0, 4)}…${signer.slice(-4)}` : signer });
  }
  /**
 * One request to the wallet, with the wallet-fixes switch on: a refusal within FAST_REFUSAL_MS is asked once more, the identical request (`request` builds it from the same bytes), after a
 * short pause. Not for the visitor's own "no" (reject, denied, declined: final), not for a refusal that came after the request had been open longer than that (the visitor's choice stands:
 * the blockhash may be dead, and signAndBroadcast rebuilds a request its blockhash outlived), and not for a request that is itself the blockhash re-ask (`reask`: one re-ask for one
 * action, never two). The second refusal ends with the wallet's own words. The answer is read by the caller, so nothing but the wallet's refusal is ever asked again.
 */
  async function ask<T>(request: () => Promise<T>, reask = false, onReasked?: () => void): Promise<T> {
    if (!fixes) return request();
    const askedAt = now();
    try {
      return await request();
    } catch (e) {
      const reason = reasonOf(e);
      if (reask || now() - askedAt >= FAST_REFUSAL_MS || isDeliberateReject(reason, (e as { code?: unknown } | null)?.code)) throw new WalletRefused(reason, e);
      await sleep(REASK_PAUSE_MS);
      onReasked?.();
      o.onReask?.();
      try {
        return await request();
      } catch (second) {
        throw new WalletRefused(reasonOf(second), second);
      }
    }
  }
  /** The wallet's signed wire for `wire`, exactly as it returned it; a wallet failure is the wallet's own words, kept apart from ours. `reask`: this ask is the blockhash re-ask (see `ask`). */
  async function askWallet(wire: Uint8Array, reask = false, onReasked?: () => void): Promise<Uint8Array> {
    if (!signTx?.signTransaction) throw new RowError("A36");
    if (wire.length < 65 || wire[0] !== V1_VERSION_BYTE) throw new RowError("A37", {}, "v1 transaction");
    let answer: { signedTransaction: Uint8Array } | undefined;
    try {
      // With the switch on, a copy for each ask: a wallet that wrote into what it was handed cannot change what is asked a second time. Off: the very bytes, as always.
      [answer] = await ask(() => signTx.signTransaction({ account, transaction: fixes ? wire.slice() : wire, chain }), reask, onReasked);
    } catch (e) {
      if (e instanceof WalletRefused) throw e;
      // The wallet's own words, kept apart from ours: the page shows them as the wallet's reason (a refusal by the visitor is still read as one).
      throw new WalletFailed(reasonOf(e), e);
    }
    const got: unknown = answer?.signedTransaction;
    // Any typed-array view (a wallet may answer from another realm, where `instanceof Uint8Array` is false); copied to a plain Uint8Array of the same bytes.
    if (!ArrayBuffer.isView(got)) throw new RowError("A38", {}, "unexpected length");
    return new Uint8Array(got.buffer.slice(got.byteOffset, got.byteOffset + got.byteLength));
  }
  /** The returned wire when it is acceptable, else the refusal. Off: byte for byte our message (the wallet's signature is then checked by whoever sends it). On: the known-safe list. */
  function accept(wire: Uint8Array, returned: Uint8Array, computeNeed?: number): Uint8Array {
    if (guards) {
      const verdict = checkWalletRewrite(wire, returned, new PublicKey(signer), computeNeed === undefined ? {} : { computeNeed });
      if (!verdict.ok) {
        logRewrite("refused", `${verdict.check}; ${verdict.detail}`);
        throw new WalletRewriteRefused(verdict.check, verdict.detail);
      }
      if (verdict.changed) logRewrite("accepted", describeRewrite(wire, returned));
      return returned;
    }
    if (returned.length !== wire.length) {
      logRewrite("refused", describeRewrite(wire, returned));
      throw new RowError("A38", {}, "unexpected length");
    }
    const messageLength = wire.length - 64;
    for (let i = 0; i < messageLength; i++) {
      if (returned[i] !== wire[i]) {
        const detail = describeRewrite(wire, returned);
        logRewrite("refused", detail);
        // Off: today's words on the screen (errors.ts reads this text as SAY.changed); the decoded difference goes to the console above.
        throw new Error("The wallet altered the transaction message while signing; refusing to send it.");
      }
    }
    return returned;
  }
  return {
    payer: new PublicKey(signer),
    async signAuthHash(message) {
      if (!signMsg?.signMessage) throw new RowError("A36");
      const [answer] = fixes ? await ask(() => signMsg.signMessage({ account, message: message.slice() })) : await signMsg.signMessage({ account, message });
      if (answer?.signature?.length !== 64) throw new RowError("A39", {}, "64-byte signature expected");
      return answer.signature;
    },
    async signWire(wire, o) {
      const returned = await askWallet(wire, o?.again === true, o?.onReasked);
      return accept(wire, returned, o?.computeNeed);
    },
    async signV1Wire(wire) {
      const returned = await askWallet(wire);
      const messageLength = wire.length - 64;
      const unchanged = returned.length === wire.length && returned.every((x, i) => i >= messageLength || x === wire[i]);
      // The SDK checks this signature against its own message and broadcasts its own message, so it can only carry a wallet that changed nothing.
      if (!unchanged && guards) {
        const verdict = checkWalletRewrite(wire, returned, new PublicKey(signer));
        const detail = describeRewrite(wire, returned);
        if (verdict.ok) {
          logRewrite("refused", `this send goes the two-signature way, which can only send the transaction unchanged; ${detail}`);
          throw new WalletRewriteRefused("this step is sent the two-signature way, which cannot send a changed transaction (the one-signature way can)", detail);
        }
        logRewrite("refused", `${verdict.check}; ${verdict.detail}`);
        throw new WalletRewriteRefused(verdict.check, verdict.detail);
      }
      return accept(wire, returned).slice(messageLength);
    },
  };
}

/**
 * The same signer that tells the page when the wallet is asked: before each request (the authorization message, then the transaction), and once
 * the transaction is signed. The authorization message is the first of two prompts, so the wallet has not finished until the transaction is signed.
 */
export function hookedSigner(signer: LaneSigner & Partial<Pick<WalletSigner, "signWire">>, hooks: StepHooks): LaneSigner & Partial<Pick<WalletSigner, "signWire">> {
  return {
    payer: signer.payer,
    async signAuthHash(message) {
      hooks.walletAsked();
      return signer.signAuthHash(message);
    },
    async signV1Wire(wire) {
      hooks.walletAsked();
      const signature = await signer.signV1Wire(wire);
      hooks.walletAnswered();
      return signature;
    },
    ...(signer.signWire ? {
      async signWire(wire: Uint8Array, o?: { computeNeed?: number; again?: boolean; onReasked?: () => void }) {
        hooks.walletAsked(o?.again);
        const signed = await signer.signWire!(wire, o);
        hooks.walletAnswered();
        return signed;
      },
    } : {}),
  };
}
