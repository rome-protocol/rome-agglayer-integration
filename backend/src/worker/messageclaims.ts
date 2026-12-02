// The message auto-claim (AGGLAYER_MESSAGE_AUTOCLAIM): the worker claims a message into the Rome chain for a receiver its owner listed, from that receiver's OWN claim key.
// The owner funds the key with Rome gas, so the key's balance is the prepayment: nothing is drawn from the hot key or from Rome, and nobody gets a claim they did not list and fund. A key that cannot cover a claim
// leaves the row at ready_to_claim, where the claim step of the API still works. The hot key never sends a message claim; this file's signer is the only way one goes out from the worker.
import { submitRomeTx } from "@rome-protocol/sdk";
import { decodeFunctionData, toFunctionSelector, type Hex, type PrivateKeyAccount } from "viem";
import { CallReverted, NodeRefused } from "../routes/reader.js";
import { scrub } from "../text.js";
import type { Transfer } from "../transfers/types.js";
import { CLAIM_MESSAGE, workerBridgeAbi } from "./abis.js";
import type { MessageClaimReads } from "./chain.js";
import { ClaimPending, type Rpc } from "./claimer.js";

const CLAIM_MESSAGE_SELECTOR = toFunctionSelector(CLAIM_MESSAGE);

/** Why a message was left for its person: each is logged at most once per row per hour and counted. */
export const SKIP_REASONS = ["not_listed", "key_short", "over_cap", "would_fail", "paused"] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

/** The gas limit a receiver's key signs is at most this much above the cap on the claim's estimate (the SDK pads an estimate by 1.3): a state that changed between the estimate and the send cannot spend far past the cap. */
export const SIGNED_GAS_OVER_CAP_NUM = 3n;
export const SIGNED_GAS_OVER_CAP_DEN = 2n;

/** The text a claim that was mined and reverted carries (ClaimReverted), and the form the worker flags the row with: "<text> (n of max)" after the n-th, or the bare text once the worker's own tries are used up. */
export const REVERTED_TEXT = "the claim transaction reverted";
const REVERTED_FLAG = new RegExp(`^${REVERTED_TEXT}(?: \\((\\d+) of \\d+\\))?$`);
/** How many reverted sends the row's own flag says it has had (a bare flag: all of them), so the count outlives a restart of the worker. */
export const revertsFlagged = (t: Pick<Transfer, "needsAttention" | "attentionReason">): number => {
  const m = t.needsAttention && t.attentionReason ? REVERTED_FLAG.exec(t.attentionReason) : null;
  return m ? (m[1] === undefined ? Number.MAX_SAFE_INTEGER : Number(m[1])) : 0;
};

/** A skip of one row is logged, and counted, at most this often. */
export const SKIP_LOG_EVERY_MS = 60 * 60 * 1000;

/** The balance a claim needs: its estimate at the gas price now, with a tenth on top (ceiling). */
export const requiredBalance = (gas: bigint, gasPrice: bigint): bigint => (gas * gasPrice * 11n + 9n) / 10n;

/** Throws unless `tx` is a `claimMessage` to `bridge` with no value, and (with `receiver`) for that receiver: the key signs nothing else. */
export function assertMessageClaim(tx: { to?: string; data?: string; value?: string }, bridge: string, receiver?: string): void {
  if (tx.to?.toLowerCase() !== bridge.toLowerCase()) throw new Error("a receiver's claim key signs claims to the Rome bridge only");
  if ((tx.data ?? "").slice(0, 10).toLowerCase() !== CLAIM_MESSAGE_SELECTOR) throw new Error("a receiver's claim key signs claimMessage only");
  if (tx.value !== undefined && BigInt(tx.value) !== 0n) throw new Error("a claim carries no value");
  if (receiver === undefined) return;
  let destination: string | undefined;
  try {
    const { args } = decodeFunctionData({ abi: workerBridgeAbi, data: tx.data as Hex });
    destination = (args as readonly unknown[] | undefined)?.[8] as string | undefined;
  } catch {
    throw new Error("a receiver's claim key signs a well-formed claimMessage only");
  }
  if (destination?.toLowerCase() !== receiver.toLowerCase()) throw new Error("a receiver's claim key signs the claims of its own receiver only");
}

/** The claim was sent, mined and reverted: the only send that spent the key's gas for nothing. Every other error of a claim (an estimate, a lock, a dropped connection, a refused send) spent none. */
export class ClaimReverted extends Error {
  constructor(readonly hash: Hex) {
    super(REVERTED_TEXT);
  }
}

/** The program's own lock text, as the proxy passes it on: a wait, never a verdict on the claim. */
const ACCOUNT_LOCKED = /AccountLocked|Account is locked:/;

export interface ReceiverClaimer {
  readonly address: Hex;
  /** The only route to a signature (an EIP-1193 provider): exported so a test can try to make it sign something else. */
  readonly provider: { request(a: { method: string; params?: unknown[] }): Promise<unknown> };
  /** Sends one claim (estimated first, so a claim that would fail costs no gas) and waits for its receipt. Returns the hash; ClaimPending when there is no receipt yet; ClaimReverted when it was mined and reverted. */
  claim(call: { to: Hex; data: Hex }): Promise<Hex>;
  /** The key has a transaction in the pool (or one of its own sends has not ended): wait for it before sending another. */
  inFlight(): Promise<boolean>;
}

/** The claim-only signer of one receiver's key. The account never leaves this file. */
export function createReceiverClaimer(o: { account: PrivateKeyAccount; bridge: Hex; receiver: Hex; rpc: Rpc; /** The most gas one claim may use (its estimate): the key signs no limit far above it. */ maxGas?: bigint; receiptTimeoutMs?: number; pollMs?: number }): ReceiverClaimer {
  const { account, bridge, receiver, rpc } = o;
  // One nonce at a time.
  let sending: Promise<unknown> = Promise.resolve();
  const oneAtATime = <T>(job: () => Promise<T>): Promise<T> => {
    const run = sending.then(job, job);
    sending = run.catch(() => undefined);
    return run;
  };
  let waiting = 0;
  const provider = {
    async request({ method, params = [] }: { method: string; params?: unknown[] }): Promise<unknown> {
      if (method === "eth_sendTransaction") {
        const tx = params[0] as { to?: string; data?: string; value?: string; gas?: string; maxFeePerGas?: string; maxPriorityFeePerGas?: string };
        assertMessageClaim(tx, bridge, receiver);
        if (o.maxGas !== undefined && BigInt(tx.gas ?? 0) > (o.maxGas * SIGNED_GAS_OVER_CAP_NUM) / SIGNED_GAS_OVER_CAP_DEN) throw new Error("a receiver's claim key signs no gas limit far above its cap");
        return oneAtATime(async () => {
          const [chainId, nonce, gasPrice] = await Promise.all([rpc<Hex>("eth_chainId"), rpc<Hex>("eth_getTransactionCount", [account.address, "pending"]), rpc<Hex>("eth_gasPrice")]);
          const raw = await account.signTransaction({
            type: "eip1559", chainId: Number(chainId), nonce: Number(nonce), to: tx.to as Hex, data: tx.data as Hex, value: 0n, gas: BigInt(tx.gas ?? 0),
            maxFeePerGas: BigInt(tx.maxFeePerGas ?? gasPrice), maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas ?? gasPrice),
          });
          return rpc("eth_sendRawTransaction", [raw]);
        });
      }
      // Reads pass through. Anything that signs or sends raw is refused.
      if (/^(eth_(send|sign)|personal_|wallet_)/.test(method)) throw new Error("a receiver's claim key signs a claim only");
      return rpc(method, params);
    },
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return {
    address: account.address,
    provider,
    async claim(call) {
      assertMessageClaim(call, bridge, receiver);
      waiting++;
      try {
        await rpc("eth_estimateGas", [{ from: account.address, to: call.to, data: call.data }]);
        const hash = await submitRomeTx(provider, { from: account.address, to: call.to, data: call.data });
        const end = Date.now() + (o.receiptTimeoutMs ?? 60_000);
        for (;;) {
          const r = await rpc<{ status: Hex } | null>("eth_getTransactionReceipt", [hash]).catch(() => null);
          if (r) {
            if (r.status !== "0x1") throw new ClaimReverted(hash);
            return hash;
          }
          if (Date.now() >= end) throw new ClaimPending(hash);
          await sleep(o.pollMs ?? 1500);
        }
      } finally {
        waiting--;
      }
    },
    async inFlight() {
      if (waiting > 0) return true;
      const [latest, pending] = await Promise.all([rpc<Hex>("eth_getTransactionCount", [account.address, "latest"]), rpc<Hex>("eth_getTransactionCount", [account.address, "pending"])]);
      return BigInt(pending) > BigInt(latest);
    },
  };
}

export interface MessageClaimDeps {
  /** The listed receivers (lower case) and their claim signers. */
  receivers: ReadonlyMap<string, ReceiverClaimer>;
  /** For a receiver (lower case) whose owner listed its senders: the origins (network and address, lower case) the worker claims for. A receiver with no entry here takes any sender. */
  origins?: ReadonlyMap<string, readonly { network: number; address: string }[]>;
  /** Flags a row for attention with a reason: the count of reverted sends is kept there, so it outlives a restart of the worker. */
  markAttention?(id: string, reason: string): Promise<unknown>;
  reads: MessageClaimReads;
  /** The bridge's claim record on Rome for a leaf: its count on its source network. */
  isClaimed(q: { sourceNetwork: number; depositCount: number }): Promise<boolean>;
  romeBridge: Hex;
  /** The most gas one claim may use (its estimate). */
  maxGas: bigint;
  /** Failed sends of one row, after which no further claim of it is sent (a claim that keeps failing would keep spending the owner's gas). */
  maxFailedSends: number;
  now?: () => number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
}

export function createMessageClaims(deps: MessageClaimDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((event: string, fields?: Record<string, unknown>) => console.log(JSON.stringify({ level: "info", time: now(), event, ...fields })));
  const skipped: Record<SkipReason, number> = { not_listed: 0, key_short: 0, over_cap: 0, would_fail: 0, paused: 0 };
  const counts = { sent: 0, failed: 0 };
  const lastLogged = new Map<string, number>();
  const failedSends = new Map<string, number>();
  const lastSkip = new Map<string, SkipReason>();

  /** Counts and logs a skip at most once per row, reason and hour; the row stays where it is. */
  function skip(t: Transfer, reason: SkipReason, fields: Record<string, unknown> = {}): undefined {
    lastSkip.set(t.id, reason);
    const key = `${t.id}|${reason}`;
    const last = lastLogged.get(key);
    if (last === undefined || now() - last >= SKIP_LOG_EVERY_MS) {
      lastLogged.set(key, now());
      skipped[reason]++;
      log("message auto-claim skipped", { id: t.id, receiver: t.recipientAddress, reason, ...fields });
    }
    return undefined;
  }

  return {
    /**
 * Claims one message into Rome from its receiver's key, when every check passes (the caller has seen the leaf unclaimed). Returns the claim's hash, or undefined: the row waits (not listed, key short, over the cap, would fail, paused,
 * its token not yet claimed, no proof yet, or a claim of the key still in the pool). A send that fails throws (the worker backs the row off); ClaimPending throws when the claim has no receipt yet. `calldata` gives the claim's call data.
 */
    async claim(t: Transfer, calldata: () => Promise<Hex | undefined>): Promise<Hex | undefined> {
      lastSkip.delete(t.id);
      const claimer = deps.receivers.get(t.recipientAddress.toLowerCase());
      if (!claimer) return skip(t, "not_listed");
      // Anyone can send a message to a listed receiver, and the key pays for the claim: with senders listed, any other sender's message is left for its person.
      const senders = deps.origins?.get(t.recipientAddress.toLowerCase());
      if (senders && !senders.some((o) => o.network === t.tokenOriginNetwork && o.address === t.tokenAddress.toLowerCase())) return skip(t, "not_listed", { why: "its sender is not one the owner listed" });
      // The worker's memory of the row's reverted sends, or the flag the row was given after the last one (a restart empties the memory, not the flag).
      const reverted = Math.max(failedSends.get(t.id) ?? 0, revertsFlagged(t));
      if (reverted >= deps.maxFailedSends) return skip(t, "would_fail", { why: "its claims failed too often" });
      // A claim of this key from an earlier run (or an earlier row) may still be in the pool: wait for it rather than send another on its nonce.
      if (await claimer.inFlight()) return undefined;
      if (await deps.reads.paused()) return skip(t, "paused");
      // A message sent with a token is claimed after the token, so the receiver finds the tokens it was told about.
      if (typeof t.claimAfter === "number" && !(await deps.isClaimed({ sourceNetwork: t.originNetwork, depositCount: t.claimAfter }))) return undefined;
      // A receiver with no code would take the value and run nothing, and the bridge would mark the leaf claimed.
      if (!(await deps.reads.hasCode(t.recipientAddress as Hex))) return skip(t, "would_fail", { why: "the receiver has no code" });
      const data = await calldata();
      if (!data) return undefined;
      const call = { to: deps.romeBridge, data };
      let gas: bigint;
      try {
        gas = await deps.reads.estimate({ from: claimer.address, ...call });
      } catch (e) {
        // A revert, or a node that refuses the call (a compute overrun), is a verdict on the claim. An outage is not: the visit fails and the row is tried again.
        // A lock is a wait: the worker backs the row off without a verdict. The lock text is only in nodeMessage, and the worker reads the error's message, so it is carried into it.
        if (e instanceof NodeRefused && ACCOUNT_LOCKED.test(`${e.message} ${e.nodeMessage}`)) throw new Error(`${e.message}: ${e.nodeMessage}`, { cause: e });
        if (e instanceof CallReverted || e instanceof NodeRefused) return skip(t, "would_fail", { why: scrub(e) });
        throw e;
      }
      if (gas > deps.maxGas) return skip(t, "over_cap", { gas: gas.toString(), maxGas: deps.maxGas.toString() });
      const need = requiredBalance(gas, await deps.reads.gasPrice());
      const have = await deps.reads.balance(claimer.address);
      if (have < need) return skip(t, "key_short", { balance: have.toString(), needed: need.toString() });
      try {
        const hash = await claimer.claim(call);
        counts.sent++;
        log("message auto-claim sent", { id: t.id, receiver: t.recipientAddress, hash, gas: gas.toString() });
        return hash;
      } catch (e) {
        if (e instanceof ClaimPending) {
          counts.sent++;
          throw e;
        }
        // Only a claim that reached the chain and reverted counts against the row: any other error sent nothing and spent no gas, and the worker's own backoff handles it.
        if (e instanceof ClaimReverted) {
          counts.failed++;
          failedSends.set(t.id, reverted + 1);
          await deps.markAttention?.(t.id, `${REVERTED_TEXT} (${reverted + 1} of ${deps.maxFailedSends})`).catch(() => undefined);
        }
        throw e;
      }
    },

    /** Why the last visit of this row left it (a skip), or undefined when it did not skip. The worker rests key_short, over_cap and would_fail rows longer than an ordinary wait. */
    lastSkip(id: string): SkipReason | undefined {
      return lastSkip.get(id);
    },

    /** A row left the worker's care (it is received): nothing about it is kept. */
    forget(id: string): void {
      failedSends.delete(id);
      lastSkip.delete(id);
      for (const reason of SKIP_REASONS) lastLogged.delete(`${id}|${reason}`);
    },

    /** How many rows the auto-claim remembers something about, for a test. */
    tracked(): number {
      return lastLogged.size + failedSends.size + lastSkip.size;
    },

    /** Prometheus text: the skips by reason (a row's skip counts once an hour, like its log line), the claims sent and the sends that failed. */
    metrics(): string {
      const skips = SKIP_REASONS.map((r) => `agglayer_worker_message_autoclaim_skipped_total{reason="${r}"} ${skipped[r]}\n`).join("");
      return (
        `# HELP agglayer_worker_message_autoclaim_skipped_total Messages the auto-claim left for their person, by reason (once per row and hour) since start.\n# TYPE agglayer_worker_message_autoclaim_skipped_total counter\n${skips}` +
        `# HELP agglayer_worker_message_autoclaim_sent_total Message claims sent from a receiver's key since start.\n# TYPE agglayer_worker_message_autoclaim_sent_total counter\nagglayer_worker_message_autoclaim_sent_total ${counts.sent}\n` +
        `# HELP agglayer_worker_message_autoclaim_failed_total Message claims that were mined and reverted since start.\n# TYPE agglayer_worker_message_autoclaim_failed_total counter\nagglayer_worker_message_autoclaim_failed_total ${counts.failed}\n`
      );
    },
  };
}

export type MessageClaims = ReturnType<typeof createMessageClaims>;
