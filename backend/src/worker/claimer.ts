import { submitRomeTx } from "@rome-protocol/sdk";
import { toFunctionSelector, type Hex, type PrivateKeyAccount } from "viem";
import { CLAIM_ASSET, CLAIM_MESSAGE } from "./abis.js";

// The hot key. It holds Rome gas and no authority, and it signs two things only: a claim (a claimAsset or a claimMessage to the Rome bridge) and a finish (the factory's `finish(originNetwork, originToken)`, for a setup a Solana wallet
// began: the wallet cannot send it, it is iterative, and the setup fee in SOL pays for it), each with no value. It begins nothing (whoever wants a token pays for its setup). With the setup by Solgate on
// (SETUP_BY_SOLGATE, `name` below) it also signs the name, the factory's `metadata(originNetwork, originToken)`, with no value, for every setup that is not the owner's, whatever fee it paid (a short fee never stops it); with it off it names nothing.
// The account never leaves this file; everything else asks for a signature through the provider below, which refuses any other target, selector, value or signing method.

const SELECTORS: readonly string[] = [toFunctionSelector(CLAIM_ASSET), toFunctionSelector(CLAIM_MESSAGE)];
const FINISH = toFunctionSelector("finish(uint32,address)");
const METADATA = toFunctionSelector("metadata(uint32,address)");
/** Factory v6's name: the origin, the Metaplex metadata account and its bump. */
const METADATA_V6 = toFunctionSelector("metadata(uint32,address,bytes32,uint8)");
const ENSURE_PASS_THROUGH = toFunctionSelector("ensurePassThrough()");
/** A finish's (or a name's) whole call data: the selector and two words. */
const FINISH_LENGTH = 2 + 8 + 128;
/** Factory v6's name: the selector and four words. */
const METADATA_V6_LENGTH = 2 + 8 + 256;
/** An argument-less call: the selector only. */
const SELECTOR_ONLY_LENGTH = 2 + 8;

/** Throws unless `tx` is a claim to `bridge`. */
export function assertClaim(tx: { to?: string; data?: string; value?: string }, bridge: string): void {
  if (tx.to?.toLowerCase() !== bridge.toLowerCase()) throw new Error("the hot key signs claims to the Rome bridge only");
  if (!SELECTORS.includes((tx.data ?? "").slice(0, 10).toLowerCase())) throw new Error("the hot key signs claimAsset and claimMessage only");
  if (tx.value !== undefined && BigInt(tx.value) !== 0n) throw new Error("a claim carries no value");
}

/** Throws unless `tx` is a finish to `factory`: the factory's `finish(uint32,address)` with no value. No factory: nothing is finished. */
export function assertFinish(tx: { to?: string; data?: string; value?: string }, factory: string | undefined): void {
  if (!factory || tx.to?.toLowerCase() !== factory.toLowerCase()) throw new Error("the hot key finishes a setup on the factory only");
  if ((tx.data ?? "").slice(0, 10).toLowerCase() !== FINISH || (tx.data ?? "").length !== FINISH_LENGTH) throw new Error("the hot key signs a finish only on the factory");
  if (tx.value !== undefined && BigInt(tx.value) !== 0n) throw new Error("a finish carries no value");
}

/** Throws unless `tx` is a name to `factory`: the factory's `metadata(uint32,address)` (factory v6: `metadata(uint32,address,bytes32,uint8)`) with no value. No factory: nothing is named. */
export function assertName(tx: { to?: string; data?: string; value?: string }, factory: string | undefined, v6 = false): void {
  if (!factory || tx.to?.toLowerCase() !== factory.toLowerCase()) throw new Error("the hot key names a token on the factory only");
  const [selector, length] = v6 ? [METADATA_V6, METADATA_V6_LENGTH] : [METADATA, FINISH_LENGTH];
  if ((tx.data ?? "").slice(0, 10).toLowerCase() !== selector || (tx.data ?? "").length !== length) throw new Error("the hot key signs a metadata only on the factory");
  if (tx.value !== undefined && BigInt(tx.value) !== 0n) throw new Error("a name carries no value");
}

/** Throws unless `tx` is an `ensurePassThrough` with no value to an address `allowed` names (a canonical adapter the worker is making ready). */
export function assertPassThrough(tx: { to?: string; data?: string; value?: string }, allowed: ((to: string) => boolean) | undefined): void {
  if (!allowed || !tx.to || !allowed(tx.to)) throw new Error("the hot key makes a pass-through for a canonical adapter only");
  if ((tx.data ?? "").toLowerCase() !== ENSURE_PASS_THROUGH || (tx.data ?? "").length !== SELECTOR_ONLY_LENGTH) throw new Error("the hot key signs an ensurePassThrough only");
  if (tx.value !== undefined && BigInt(tx.value) !== 0n) throw new Error("an ensurePassThrough carries no value");
}

/** A JSON-RPC call on the Rome proxy. */
export type Rpc = <T = unknown>(method: string, params?: unknown[]) => Promise<T>;

/** A claim (or a finish) that was sent but has no receipt yet. The next tick checks the chain's own state before it sends anything. */
export class ClaimPending extends Error {
  constructor(readonly hash: Hex) {
    super("the claim was sent and has no receipt yet");
  }
}

/** A send of the hot key that was mined and reverted: the only send that spent its gas for nothing, and the one the caps count. The text is the one a revert always had ("the claim transaction reverted"). */
export class SendReverted extends Error {
  constructor(readonly hash: Hex, what: string) {
    super(`the ${what} transaction reverted`);
  }
}

/** The signed gas limit of a claim is at most this much above the cap on its estimate (the SDK pads an estimate by 1.3), as for a receiver's key (worker/messageclaims.ts). */
const SIGNED_GAS_OVER_CAP_NUM = 3n;
const SIGNED_GAS_OVER_CAP_DEN = 2n;

export interface HotKey {
  readonly address: Hex;
  /** The only route to a signature (an EIP-1193 provider): exported so a test can try to make it sign something else. */
  readonly provider: { request(a: { method: string; params?: unknown[] }): Promise<unknown> };
  /** Sends one claim (simulated first, so a stale proof costs no gas) and waits for its receipt. Returns the hash. */
  claim(call: { to: Hex; data: Hex }): Promise<Hex>;
  /** Sends one finish of a setup (simulated first, so a setup that cannot finish costs no gas) and waits for its receipt, which an iterative call can take minutes to show. Returns the hash. */
  finish(call: { to: Hex; data: Hex }): Promise<Hex>;
  /** With the setup by Solgate on: sends one name (the factory's `metadata`, one atomic transaction; simulated first) and waits for its receipt. Returns the hash. Refused when the key is not set up to name. */
  metadata(call: { to: Hex; data: Hex }): Promise<Hex>;
  /** AGGLAYER_ATA_REPAIR: sends one adapter's `ensurePassThrough` (simulated first) and waits for its receipt. Refused for an adapter the worker is not making ready. */
  passThrough(call: { to: Hex; data: Hex }): Promise<Hex>;
  /** The gas a claim, a name, a finish or a pass-through would use (a simulation: nothing is signed, nothing is sent). Throws when the call would revert. */
  estimate(call: { to: Hex; data: Hex }): Promise<bigint>;
  /** The key's Rome balance, in the gas token's base units. */
  balance(): Promise<bigint>;
  /** The receipt of one of the key's sends: its status, or null when the node has none. */
  receipt(hash: Hex): Promise<{ status: Hex } | null>;
  /** The Rome chain's gas price now. */
  gasPrice(): Promise<bigint>;
  /** The key has a transaction in the pool: wait for it before sending another. */
  inFlight(): Promise<boolean>;
}

export function createHotKey(o: { account: PrivateKeyAccount; bridge: Hex; /** The factory whose `finish` the key may send. Unset: it finishes nothing. */ factory?: Hex; /** SETUP_BY_SOLGATE: the key may also sign the factory's `metadata`. Off: it names nothing. */ name?: boolean; /** AGGLAYER_FACTORY_V6: the factory's `metadata` is the four-argument form. */ v6?: boolean; /** AGGLAYER_ATA_REPAIR: which adapters the key may send `ensurePassThrough` to. Unset: none. */ passThroughTo?: (to: string) => boolean; rpc: Rpc; /** AGGLAYER_AUTOCLAIM_MAX_GAS: the key signs no claim with a gas limit above 1.5 times it. Unset: no bound. */ maxGas?: bigint; /** AGGLAYER_AUTOCLAIM_MAX_GAS_PRICE: the key signs no claim whose max fee per gas is above it. Unset: no bound. */ maxGasPrice?: bigint; receiptTimeoutMs?: number; finishTimeoutMs?: number; pollMs?: number; onSigned?: (hash: Hex) => void }): HotKey {
  const { account, bridge, rpc } = o;
  // One nonce at a time: a claim and a finish sent together must not read the same one.
  let sending: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(job: () => Promise<T>): Promise<T> => {
    const run = sending.then(job, job);
    sending = run.catch(() => undefined);
    return run;
  };
  /** This key's sends not yet ended (a finish is iterative and can take minutes to show its receipt): the key is busy, for the claim loop and the finisher, until they end. */
  let waiting = 0;
  const provider = {
    async request({ method, params = [] }: { method: string; params?: unknown[] }): Promise<unknown> {
      if (method === "eth_sendTransaction") {
        const tx = params[0] as { to?: string; data?: string; value?: string; gas?: string; maxFeePerGas?: string; maxPriorityFeePerGas?: string };
        const selector = (tx.data ?? "").slice(0, 10).toLowerCase();
        if (selector === FINISH) assertFinish(tx, o.factory);
        else if (selector === (o.v6 === true ? METADATA_V6 : METADATA) && o.name === true) assertName(tx, o.factory, o.v6 === true);
        else if (selector === ENSURE_PASS_THROUGH) assertPassThrough(tx, o.passThroughTo);
        else assertClaim(tx, bridge);
        // The bounds are for a claim only: a finish (about 45M gas), a name and a pass-through keep their own checks.
        const isClaim = SELECTORS.includes(selector);
        if (isClaim && o.maxGas !== undefined && BigInt(tx.gas ?? 0) > (o.maxGas * SIGNED_GAS_OVER_CAP_NUM) / SIGNED_GAS_OVER_CAP_DEN) throw new Error("the hot key signs no claim with a gas limit far above its cap");
        return oneAtATime(async () => {
          const [chainId, nonce, gasPrice] = await Promise.all([rpc<Hex>("eth_chainId"), rpc<Hex>("eth_getTransactionCount", [account.address, "pending"]), rpc<Hex>("eth_gasPrice")]);
          // A type-2 send is charged at its full max fee, so the bound is on the max fee signed, not on the price read before.
          const maxFee = BigInt(tx.maxFeePerGas ?? gasPrice);
          if (isClaim && o.maxGasPrice !== undefined && maxFee > o.maxGasPrice) throw new Error("the hot key signs no claim whose max fee is above its cap");
          const raw = await account.signTransaction({
            type: "eip1559", chainId: Number(chainId), nonce: Number(nonce), to: tx.to as Hex, data: tx.data as Hex, value: 0n, gas: BigInt(tx.gas ?? 0),
            maxFeePerGas: maxFee, maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas ?? gasPrice),
          });
          return rpc("eth_sendRawTransaction", [raw]);
        });
      }
      // Reads pass through. Anything that signs or sends raw is refused.
      if (/^(eth_(send|sign)|personal_|wallet_)/.test(method)) throw new Error("the hot key signs a claim or a finish only");
      return rpc(method, params);
    },
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const checkName = (call: { to: Hex; data: Hex }): void => {
    if (o.name !== true) throw new Error("the hot key does not name a token");
    assertName(call, o.factory, o.v6 === true);
  };
  /** A name, a pass-through or a finish by its own check: the one the call's selector says. */
  const checkSetupCall = (call: { to: Hex; data: Hex }): void => {
    const selector = (call.data ?? "").slice(0, 10).toLowerCase();
    if (selector === (o.v6 === true ? METADATA_V6 : METADATA)) checkName(call);
    else if (selector === ENSURE_PASS_THROUGH) assertPassThrough(call, o.passThroughTo);
    else if (SELECTORS.includes(selector)) assertClaim(call, bridge);
    else assertFinish(call, o.factory);
  };
  async function submit(call: { to: Hex; data: Hex }, check: () => void, what: string, timeoutMs: number): Promise<Hex> {
    check();
    waiting++;
    try {
      await rpc("eth_estimateGas", [{ from: account.address, to: call.to, data: call.data }]);
      const hash = await submitRomeTx(provider, { from: account.address, to: call.to, data: call.data });
      o.onSigned?.(hash);
      const end = Date.now() + timeoutMs;
      for (;;) {
        const r = await rpc<{ status: Hex } | null>("eth_getTransactionReceipt", [hash]).catch(() => null);
        if (r) {
          if (r.status !== "0x1") throw new SendReverted(hash, what);
          return hash;
        }
        if (Date.now() >= end) throw new ClaimPending(hash);
        await sleep(o.pollMs ?? 1500);
      }
    } finally {
      waiting--;
    }
  }
  return {
    address: account.address,
    provider,
    claim: (call) => submit(call, () => assertClaim(call, bridge), "claim", o.receiptTimeoutMs ?? 60_000),
    finish: (call) => submit(call, () => assertFinish(call, o.factory), "finish", o.finishTimeoutMs ?? o.receiptTimeoutMs ?? 10 * 60_000),
    metadata: (call) => submit(call, () => checkName(call), "name", o.receiptTimeoutMs ?? 60_000),
    passThrough: (call) => submit(call, () => assertPassThrough(call, o.passThroughTo), "pass-through", o.finishTimeoutMs ?? o.receiptTimeoutMs ?? 10 * 60_000),
    async estimate(call) {
      checkSetupCall(call);
      return BigInt(await rpc<Hex>("eth_estimateGas", [{ from: account.address, to: call.to, data: call.data }]));
    },
    async balance() {
      return BigInt(await rpc<Hex>("eth_getBalance", [account.address, "latest"]));
    },
    async gasPrice() {
      return BigInt(await rpc<Hex>("eth_gasPrice"));
    },
    receipt: (hash) => rpc<{ status: Hex } | null>("eth_getTransactionReceipt", [hash]),
    async inFlight() {
      if (waiting > 0) return true;
      const [latest, pending] = await Promise.all([rpc<Hex>("eth_getTransactionCount", [account.address, "latest"]), rpc<Hex>("eth_getTransactionCount", [account.address, "pending"])]);
      return BigInt(pending) > BigInt(latest);
    },
  };
}
