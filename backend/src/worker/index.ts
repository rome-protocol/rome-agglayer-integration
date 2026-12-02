// The claim worker: one tick loop that moves every open transfer along its stages and sends the Rome-side claims.
// It is the only writer of stages. Each tick reads the open rows of each status through the partial index, a bounded batch each,
// asks AggKit's bridge service and the destination chain what happened, and moves the row forward as far as the facts allow.
//
// sent -> certified -> settled -> [ready_to_claim] -> claimed -> received
//
// certified: the service says the deposit's block is final on its chain, so AggSender certifies it (the service has no per-deposit
// certificate state). A service that leaves the flag out is not taken as final; a deposit that already has an L1 info tree index was certified.
// settled: the deposit has an L1 info tree index, i.e. its certificate settled on Ethereum (a deposit from Ethereum has none to wait for).
// A message (AGGLAYER_MESSAGES) is never claimed by the hot key: it waits at ready_to_claim for the claim of its receiver's side (the API's claim step), and the chain's record of the claim moves it on. With the message auto-claim on
// (AGGLAYER_MESSAGE_AUTOCLAIM, worker/messageclaims.ts) a message to a listed receiver is claimed from that receiver's own, prepaid key. A message that waits on a person for more than a day is looked at once an hour.
// A deposit to Rome is claimed here by the hot key, except while Receive is on: then its receiver claims it, in Receive for a Solana wallet or
// from its own wallet for an EVM one, and the row waits at ready_to_claim until the chain shows the claim. The first claim of a token the bridge has never seen is
// the sender's, with Receive off too. The worker sets no token up. A deposit to another chain is claimed there, by the chain or by the user (ready_to_claim),
// and it is ready to claim only once that chain has injected a global exit root that covers the deposit (Ethereum and Rome are not asked).
import { toFunctionSelector, type Hex } from "viem";
import type { AggkitReads } from "../aggkit/client.js";
import { scrub } from "../text.js";
import type { TransferStore } from "../transfers/store.js";
import type { StageRecord, Transfer, TransferStatus } from "../transfers/types.js";
import type { AutoClaim } from "./autoclaim.js";
import { ClaimPending, SendReverted, type HotKey } from "./claimer.js";
import type { MessageClaims } from "./messageclaims.js";
import { claimCalldata } from "./proof.js";

export interface Destination {
  /** The bridge's own record on `networkId`: the deposit (by its count on `sourceNetwork`) was claimed. */
  isClaimed(q: { networkId: number; sourceNetwork: number; depositCount: number }): Promise<boolean>;
  /** The receiver's balance of the transfer's token in its Rome account; undefined when the token has no contract on Rome yet (nothing held). */
  romeBalance(t: Transfer): Promise<bigint | undefined>;
  /**
 * What the receiver holds of the transfer's token, counted in the token's own units across every place it can sit (a token set up as SPL: the adapter's
 * wrapper x scale plus the bridge's default ERC-20), the transfer's amount in those units (whole SPL units), and which adapter holds it ("" when none)
 * and at what scale. Absent: romeBalance and the amount as it is.
 */
  romeHolding?(t: Transfer): Promise<{ balance: bigint; amount: bigint; holder?: string; scale?: bigint } | undefined>;
  /** The transfer's token is a foreign ERC-20 the bridge has no wrapper for yet: its first claim is the sender's, never the worker's. Absent: false. */
  needsSendersFirstClaim?(t: Transfer): Promise<boolean>;
  /** The transaction that claimed the leaf with this global index on `networkId` (the bridge's claim event), or undefined when none is found in the recent blocks. Absent: never looked up. */
  claimTx?(q: { networkId: number; globalIndex: bigint }): Promise<string | undefined>;
}

export interface WorkerOptions {
  /** Rows read per status per tick. */
  batchSize: number;
  /** A tick stops taking rows after this long. */
  tickTimeoutMs: number;
  /** Failures in a row before a transfer is flagged "needs attention". It is still retried, at the capped interval. */
  maxAttempts: number;
  backoffBaseMs: number;
  backoffCapMs: number;
  /** Least time between two proof fetches for one source chain. */
  proofIntervalMs: number;
  /** After a claim lands, how often and how long to look for it on the chain (a node right after a claim can still be behind). */
  visiblePolls: number;
  pollMs: number;
  /** A row that could not move is not asked again for this long (a deposit waits minutes to settle; asking every tick is wasted calls). */
  idleMs: number;
  /** The same for a row that waits on the person (their claim, or their move to a Solana wallet): nothing the worker does moves it, so it is looked at less often. */
  waitIdleMs: number;
  /**
 * Receive on, a Solana wallet's claim is visible and its Rome account does not hold the amount: Receive's one transaction took the tokens on to the wallet in the
 * same transaction, or the node is behind. The record is moved on only after the claim has been seen this long without the amount.
 */
  receiveSettleMs: number;
  /** A message that waits on a person (ready_to_claim) for longer than this, counted from its record's creation, is looked at once every messageIdleEveryMs and not every waitIdleMs (AGGLAYER_MESSAGE_IDLE_AFTER_HOURS). */
  messageIdleAfterMs: number;
  messageIdleEveryMs: number;
  /** A message the receiver's key could not cover (key_short) is not read again for this long, however old; over_cap and would_fail rest for messageIdleEveryMs. Anyone can send a message to a listed receiver, and each visit costs proof reads and an estimate. */
  messageKeyShortIdleMs: number;
  /** AGGLAYER_CLAIM_HASH_WINDOW_SECONDS, in ms (with claimDetails): a claimed row whose claim's hash is not found yet is held at Claimed for this long, measured from its claimed stage, and asked again. 0 is today's behaviour: one read, then the mark. */
  claimHashWindowMs: number;
}

export const DEFAULT_OPTIONS: WorkerOptions = {
  batchSize: 50, tickTimeoutMs: 60_000, maxAttempts: 5, backoffBaseMs: 15_000, backoffCapMs: 10 * 60_000, proofIntervalMs: 2000, visiblePolls: 6, pollMs: 2000, idleMs: 15_000, waitIdleMs: 60_000, receiveSettleMs: 30_000, messageIdleAfterMs: 24 * 60 * 60_000, messageIdleEveryMs: 60 * 60_000, messageKeyShortIdleMs: 10 * 60_000, claimHashWindowMs: 0,
};

export interface WorkerDeps {
  store: Pick<TransferStore, "workQueue" | "advance" | "markAttention" | "clearAttention" | "touch">;
  romeNetworkId: number;
  romeBridge: Hex;
  /** The in switch, read on every use. Off: no claim is sent on Rome. */
  inboundEnabled(): boolean;
  /** AGGLAYER_CLAIM_DETAILS, read on every use. On: a claimed or received stage written with no transaction hash asks the destination's bridge service for the claim, once per row (8.3). Absent: off. */
  claimDetails?(): boolean;
  /** The Receive switch (AGGLAYER_RECEIVE), read on every use. On: the receiver claims on Rome and the worker sends no claim there. Absent: off. */
  receiveEnabled?(): boolean;
  /** Whether a chain claims for the user (null: not known). */
  autoClaim(networkId: number): boolean | null;
  /** The bridge service that covers a network: ours for Rome and Ethereum, the chain's own for another. */
  readsFor(networkId: number): AggkitReads | undefined;
  destination: Destination;
  claimer: Pick<HotKey, "claim" | "inFlight"> & Partial<Pick<HotKey, "receipt">>;
  /**
 * The auto-claim of deposits (worker/autoclaim.ts). Its caps hold for every claim the hot key sends, whatever Receive says; with its switch on (and the In switch), a deposit from Ethereum to an EVM wallet that passes its guards is claimed at settled,
 * and any other outcome is Ready to claim. Absent: the worker sends the claims it always sent, uncapped.
 */
  depositClaims?: AutoClaim;
  /** The message auto-claim (AGGLAYER_MESSAGE_AUTOCLAIM on, with AGGLAYER_MESSAGES). Absent: the worker claims no message, as it always was. */
  messageClaims?: Pick<MessageClaims, "claim" | "forget" | "metrics" | "lastSkip">;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (event: string, fields?: Record<string, unknown>) => void;
  options?: Partial<WorkerOptions>;
  /** Further Prometheus text to serve with the worker's own (the mint rent check). */
  extraMetrics?(): string;
}

interface Next {
  status: TransferStatus;
  txHash?: string | null;
  at?: Date;
  claimTxHash?: string;
  extra?: Record<string, string>;
}

// Pipeline order: the stages the worker moves itself come first, so rows that only wait on the user (a Solana wallet's "claimed" row
// waits for Move to my wallet, an outbound "ready_to_claim" row for the user's claim on Ethereum) cannot use up the tick before them.
// handle walks a row forward in one visit and idleUntil keeps a row that stopped from being read again in the tick. "received" is closed and never read.
const OPEN: TransferStatus[] = ["sent", "certified", "settled", "ready_to_claim", "claimed"];
// The program's own text (the Rome EVM program's error text "Account is locked: {0} {1:?}"; the Debug of the lock is "rw: <holder>"), as the proxy and romeRpc pass it on.
const ACCOUNT_LOCKED = /AccountLocked|Account is locked:/;
// A claim to the zero address: the adapter reverts RecipientRefused(0x0), which no retry changes (the leaf stays unclaimed). The Rome proxy's message holds the revert's arguments only (no selector), and the selector is only in the error's data,
// which romeRpc appends as ", data: 0x<selector><arguments>": the rule matches that selector followed by one zero word and nothing else, so another custom error with a zero argument is not taken for it.
const RECIPIENT_REFUSED_ZERO = new RegExp(`data:\\s*${toFunctionSelector("RecipientRefused(address)")}0{64}$`, "i");
const REFUSED_FOR_GOOD = Number.MAX_SAFE_INTEGER;
const NO_SERVICE = "No bridge service covers the destination chain, so this message cannot be made ready to claim.";
/** A flag that no later read lifts: the claim is refused for good, or no service covers the chain. Any other flag (failed reads) is lifted by the next good visit. */
const permanentAttention = (reason: string | null): boolean => reason === NO_SERVICE || (reason?.startsWith("RecipientRefused(0)") ?? false);
/** The locked account and its holder, from "Account is locked: <account> Some(rw: <holder>)". Either is absent when the text does not name it. */
const lockInfo = (reason: string): { account: string | undefined; holder: string | undefined } => ({
  account: /Account is locked:\s+([1-9A-HJ-NP-Za-km-z]{32,44})/.exec(reason)?.[1],
  holder: /\brw:\s+([1-9A-HJ-NP-Za-km-z]{32,44})/.exec(reason)?.[1],
});
const secs = (s: number) => new Date(s * 1000);

export function createWorker(deps: WorkerDeps) {
  const o: WorkerOptions = { ...DEFAULT_OPTIONS, ...deps.options };
  const { store, destination, claimer, romeNetworkId } = deps;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = deps.log ?? ((event: string, fields?: Record<string, unknown>) => console.log(JSON.stringify({ level: "info", time: now(), event, ...fields })));
  const failures = new Map<string, { n: number; nextAt: number }>();
  /** Tries a row waited on an account lock: they set the backoff but are not failures (no count toward maxAttempts). */
  const lockWaits = new Map<string, number>();
  /** Claims sent and not yet seen on the chain: their hash is kept to record when the chain shows them. */
  const sentClaims = new Map<string, string>();
  const idleUntil = new Map<string, number>();
  /** Where the walk of each status's open messages stopped: the next batch starts after it (the messages are never touched: a write shows the row again in the messages feed, GET /v1/messages?since=). Absent: from the start. */
  const messageCursor = new Map<TransferStatus, { updatedAt: Date; id: string }>();
  /** To the back of the queue after a try that moved nothing, so a stuck token does not hold the batch. A message is left as it is: its batches walk the queue by position instead. */
  const rotate = (t: Pick<Transfer, "id" | "leafType">): Promise<void> => (t.leafType === 1 ? Promise.resolve() : store.touch(t.id));
  /** Message rows now in the slow (hourly) wait: a gauge. */
  const idleMessages = new Set<string>();
  /** A Solana wallet's Rome balance read before its claim was sent: the claimed balance must show at least this plus the amount. */
  const baselines = new Map<string, bigint>();
  /** Receive on: when a Solana wallet's claim was first seen without the amount in its Rome account. */
  const claimSeen = new Map<string, number>();
  /** Rows whose first claim was left to the sender, already logged once. */
  const leftToSender = new Set<string>();
  /** A claimed row whose holder changed (the adapter replaced): the holding as first seen under the new holder, to count the drop from. */
  const rebased = new Map<string, { holder: string; balance: bigint }>();
  const lastProofAt = new Map<number, number>();
  const stats = { finishedAt: now(), tickMs: 0, seen: 0, attention: 0, ticks: 0, failed: 0, locked: 0 };

  const readsOf = (network: number): AggkitReads => {
    const r = deps.readsFor(network);
    if (!r) throw new Error(`no bridge service for network ${network}`);
    return r;
  };
  const holdingOf = async (t: Transfer): Promise<{ balance: bigint; amount: bigint; holder?: string; scale?: bigint } | undefined> => {
    if (destination.romeHolding) return destination.romeHolding(t);
    const balance = await destination.romeBalance(t);
    return balance === undefined ? undefined : { balance, amount: BigInt(t.amount) };
  };
  const claimedQ = (t: Transfer, networkId = t.destinationNetwork) => ({ networkId, sourceNetwork: t.originNetwork, depositCount: t.depositCount });

  async function settledStage(t: Transfer): Promise<Next | null> {
    const src = readsOf(t.originNetwork);
    const index = await src.l1InfoTreeIndex({ networkId: t.originNetwork, depositCount: t.depositCount });
    if (index === undefined) return null;
    // The hash and time are for the record only: a failed lookup never holds the stage back.
    const next: Next = { status: "settled", txHash: t.originNetwork === 0 ? t.sourceTxHash : null };
    try {
      const l1 = await src.injectedLeaf({ networkId: 0, leafIndex: index });
      if (l1) {
        next.at = secs(l1.timestamp);
        if (t.originNetwork !== 0) next.txHash = (await src.settlements()).find((s) => s.blockNumber === l1.blockNumber)?.txHash ?? null;
      }
    } catch {
      // keep the defaults
    }
    return next;
  }

  /**
 * Whether the destination, a chain that is neither Ethereum nor Rome, has injected a global exit root that covers the deposit: a claim there can go through. Asked of the destination's own
 * bridge service (the first injected leaf at or after the deposit's L1 info tree index, the read the claim's proof also makes). A service that answers "not yet" is an answer, and a
 * service that fails is a failed visit: the row waits. A chain with no service is held too, because the claim route cannot build its claim without that service (worker/proof.ts).
 */
  async function destinationCanAccept(t: Transfer): Promise<boolean> {
    const src = readsOf(t.originNetwork);
    const index = await src.l1InfoTreeIndex({ networkId: t.originNetwork, depositCount: t.depositCount });
    if (index === undefined) return false;
    const theirs = deps.readsFor(t.destinationNetwork);
    if (!theirs) return false;
    const injected = await theirs.injectedLeaf({ networkId: t.destinationNetwork, leafIndex: index });
    return injected !== undefined && injected.index >= index;
  }

  /** The claim's calldata on Rome (worker/proof.ts: AggOracle injects only the latest root there, so the proof is for the first injected leaf at or after the deposit's index). */
  const claimData = (t: Transfer): Promise<Hex | undefined> => claimCalldata(readsOf, t);
  /** The claim's calldata, at most one proof fetch per source chain every proofIntervalMs (the token's claim and a message's auto-claim share the limit). */
  async function spacedClaimData(t: Transfer): Promise<Hex | undefined> {
    const wait = (lastProofAt.get(t.originNetwork) ?? -Infinity) + o.proofIntervalMs - now();
    if (wait > 0) await sleep(wait);
    lastProofAt.set(t.originNetwork, now());
    return claimData(t);
  }

  /** The transaction that claimed a message, from the destination bridge's claim event for the leaf's global index. Never throws: the record loses a link, never a stage. */
  async function foundClaimTx(t: Transfer): Promise<string | undefined> {
    if (!destination.claimTx) return undefined;
    try {
      const leaf = await readsOf(t.originNetwork).bridge({ networkId: t.originNetwork, depositCount: t.depositCount });
      return leaf ? await destination.claimTx({ networkId: t.destinationNetwork, globalIndex: leaf.globalIndex }) : undefined;
    } catch (e) {
      log("claim transaction not found", { id: t.id, reason: scrub(e) });
      return undefined;
    }
  }

  /**
 * AGGLAYER_CLAIM_DETAILS: a claimed or received stage about to be written with no claim transaction (a claim made by someone else, or by the Solana path, which `isClaimed` sees as a yes or no) asks the destination's bridge service for the claim by the leaf's global index.
 * The attempt is marked in the stage record (`hashRead`, no migration), and a marked row is never asked again, whether the read found a hash, found none or failed. A read that finds none or fails leaves the stage as it would have been.
 * With a window (AGGLAYER_CLAIM_HASH_WINDOW_SECONDS above 0) a miss is no mark yet: the bridge service may not have indexed the claim in the seconds after it. On the step INTO claimed there is no claimed stage to measure from, so the stage is written with no mark (never held back,
 * the chain says the leaf is claimed) and the step to received asks once more. On the step from claimed to received, a miss or a failed read inside the window (counted from the claimed stage) holds the row at Claimed (null: the next visit asks again); past it, or with no claimed stage (or one dated ahead of the clock), the mark is written as with no window. A Solana wallet's deposit to Rome is never held at Claimed (it reads "Ready to move" for tokens already in the wallet's account): the step into claimed writes no mark, and the move reads once more and marks a miss at once.
 * Never throws: the record loses a link, never a stage.
 */
  async function withClaimHash(t: Transfer, next: Next): Promise<Next | null> {
    if (next.status !== "claimed" && next.status !== "received") return next;
    if (next.claimTxHash || next.txHash || t.claimTxHash) return next;
    if (Object.values(t.stages).some((s) => (s as { hashRead?: string } | undefined)?.hashRead !== undefined)) return next;
    const theirs = deps.readsFor(t.destinationNetwork);
    if (!theirs?.claim) return next;
    let result: "found" | "none" | "failed" = "failed";
    let hash: string | undefined;
    try {
      const leaf = await readsOf(t.originNetwork).bridge({ networkId: t.originNetwork, depositCount: t.depositCount });
      if (leaf) {
        hash = (await theirs.claim({ networkId: t.destinationNetwork, globalIndex: leaf.globalIndex }))?.txHash;
        result = hash ? "found" : "none";
      }
    } catch (e) {
      log("claim transaction not read", { id: t.id, reason: scrub(e) });
    }
    // A Solana wallet's deposit to Rome reads "Ready to move" at claimed (the tokens are already in the wallet's Rome account): its row is never held for a hash.
    const solanaWalletRow = t.toSolanaWallet && t.destinationNetwork === romeNetworkId;
    if (result !== "found" && o.claimHashWindowMs > 0) {
      if (next.status === "claimed") return next;
      if (!solanaWalletRow) {
        const since = t.stages.claimed ? Date.parse(t.stages.claimed.at) : NaN;
        // A claimed time ahead of this clock is no time to measure from (a negative age would hold the row for longer than the window).
        const age = now() - since;
        if (Number.isFinite(age) && age >= 0 && age < o.claimHashWindowMs) return null;
      }
    }
    return { ...next, ...(hash && { claimTxHash: hash, txHash: hash }), extra: { ...next.extra, hashRead: result } };
  }

  /** The claimed stage. For a Solana wallet only once a read shows the claim's amount in the receiver's Rome account (a node can be behind right after the claim). */
  async function claimedStage(t: Transfer, hash?: string): Promise<Next | null> {
    // A message is claimed by whoever the person chose (the API never has the worker send one), so the claim's transaction is looked up on the chain, once, for the record. Best effort: no answer leaves the hash out.
    if (!hash && t.leafType === 1) hash = await foundClaimTx(t);
    const next: Next = { status: "claimed", ...(hash && { claimTxHash: hash }) };
    if (t.toSolanaWallet && t.destinationNetwork === romeNetworkId) {
      // Without a read from before the claim (a restart), the amount alone has to show.
      const held = await holdingOf(t);
      if (!held || held.balance < (baselines.get(t.id) ?? 0n) + held.amount) return null;
      // The baseline for "Move to my wallet": what the receiver's Rome account holds now, claim included, and the holder and scale it was counted under.
      next.extra = { balance: held.balance.toString(), holder: held.holder ?? "", scale: (held.scale ?? 1n).toString() };
    }
    return next;
  }

  /**
 * The Rome account's count as it stood when the row became ready to claim (written into that stage), for a Solana wallet's deposit: the count the claim is measured against when no visit of this run has read one (a restart).
 * Only while the adapter in force is the one it was counted under; undefined when the stage holds none.
 */
  async function recordedBaseline(t: Transfer): Promise<bigint | undefined> {
    const ready = t.stages.ready_to_claim as (StageRecord & { holder?: string }) | undefined;
    if (ready?.balance === undefined) return undefined;
    const held = await holdingOf(t);
    if (!held || (ready.holder ?? "") !== (held.holder ?? "")) return undefined;
    return BigInt(ready.balance);
  }

  /** The stage record of a deposit that becomes ready to claim: for a Solana wallet, the Rome account's count now (the account is not touched by a claim that has not been made). A read that fails leaves it out. */
  async function readyStage(t: Transfer): Promise<Next> {
    if (!t.toSolanaWallet || t.leafType === 1) return { status: "ready_to_claim" };
    try {
      // A claim already on the chain: the count read now includes it, so it is no count from before the claim. The row waits plain; the next visit reads the claim by the count a claim of ours was measured against, or by the receiver's rule.
      if (await destination.isClaimed(claimedQ(t))) return { status: "ready_to_claim" };
      const held = await holdingOf(t);
      if (!held) return { status: "ready_to_claim" };
      baselines.set(t.id, held.balance);
      return { status: "ready_to_claim", extra: { balance: held.balance.toString(), holder: held.holder ?? "", scale: (held.scale ?? 1n).toString() } };
    } catch {
      return { status: "ready_to_claim" };
    }
  }

  async function claimOnRome(t: Transfer): Promise<Next | null> {
    // The hot key never claims a message: its receiver's side claims it, or the message auto-claim from the receiver's own key (messageOnRome). Nothing reaches here for one; this keeps it so.
    if (t.leafType === 1) return null;
    // A claim of ours is recorded by what it did; a claim someone else made (the person's own Receive, from before Receive was switched off) is read as the receiver's claim is: by the count before it.
    if (await destination.isClaimed(claimedQ(t))) return sentClaims.has(t.id) ? byWorker(await claimedStage(t, sentClaims.get(t.id))) : claimedByReceiver(t);
    if (!deps.inboundEnabled()) return null;
    // the first claim of a token the bridge has never seen is the sender's.
    if (await destination.needsSendersFirstClaim?.(t)) {
      if (!leftToSender.has(t.id)) {
        leftToSender.add(t.id);
        log("first claim left to the sender", { id: t.id });
      }
      return null;
    }
    // A claim from an earlier run may still be in the pool: wait for it rather than send the same claim again.
    if (await claimer.inFlight()) return null;
    // The caps hold for every claim the hot key sends: a row past a cap waits where it is (with Receive off there is no person's button).
    if (!sentClaims.has(t.id) && (await deps.depositClaims?.capReached(t))) return null;
    const data = await spacedClaimData(t);
    if (!data) return null;
    // Just before the claim is sent: what a Solana wallet's Rome account holds (no contract yet for the token: nothing).
    // Not again once a claim of ours may be on its way, or the read could already include it.
    if (t.toSolanaWallet && !sentClaims.has(t.id)) baselines.set(t.id, (await holdingOf(t))?.balance ?? 0n);
    let hash: string;
    try {
      hash = await claimer.claim({ to: deps.romeBridge, data });
    } catch (e) {
      if (!(e instanceof ClaimPending)) {
        // Our claim did not go out, or it reverted: the read before it may already include someone else's claim, so it is no baseline.
        baselines.delete(t.id);
        throw e;
      }
      sentClaims.set(t.id, e.hash);
      deps.depositClaims?.sent(t);
      return null;
    }
    sentClaims.set(t.id, hash);
    deps.depositClaims?.sent(t);
    return byWorker(await claimVisible(t, hash));
  }

  /** The hot key's own claim is on the record as the worker's (`by`), which the caps count. */
  const byWorker = (next: Next | null): Next | null => (next && next.status === "claimed" ? { ...next, extra: { ...next.extra, by: "worker" } } : next);

  /**
 * A deposit at settled that the auto-claim of deposits may take (its switch and the In switch are on, Receive is on, a token deposit from Ethereum): it is tried once. A claim of ours still in the pool is read, not tried again. Every outcome that is not a claim
 * made is Ready to claim, at once, where the person's own Claim is exactly today's: any skip, a failed estimate, a refused send, a mined revert (which is counted, with its hash). The worker never claims a row at ready_to_claim.
 */
  async function autoClaimOnRome(t: Transfer, auto: AutoClaim): Promise<Next | null> {
    if (await destination.isClaimed(claimedQ(t))) return sentClaims.has(t.id) ? byWorker(await claimedStage(t, sentClaims.get(t.id))) : claimedByReceiver(t);
    // A claim of ours that was sent and is not on the record yet: read, never tried again (the next tick asks the chain first).
    const hash = sentClaims.get(t.id);
    if (hash) {
      if (await claimer.inFlight()) return null;
      const receipt = await claimer.receipt?.(hash as Hex).catch(() => null);
      if (receipt && receipt.status !== "0x1") {
        sentClaims.delete(t.id);
        return { status: "ready_to_claim", extra: { by: "worker", hash } };
      }
      if (!receipt) {
        // Gone from the pool and never mined: no gas was spent, so nothing is counted.
        sentClaims.delete(t.id);
        auto.settled(t.id);
        return { status: "ready_to_claim" };
      }
      return null;
    }
    const why = await auto.eligible(t);
    if (why !== null) return readyStage(t);
    // The key has a claim of someone else's in the pool, or a finish in hand: this row goes to its person.
    if (await claimer.inFlight()) {
      auto.skip(t, "key_busy");
      return readyStage(t);
    }
    const data = await spacedClaimData(t);
    if (!data) return readyStage(t);
    const call = { to: deps.romeBridge, data };
    if ((await auto.affordable(t, call)) !== null) return readyStage(t);
    try {
      const sentHash = await claimer.claim(call);
      sentClaims.set(t.id, sentHash);
      auto.sent(t);
      return byWorker(await claimVisible(t, sentHash));
    } catch (e) {
      if (e instanceof ClaimPending) {
        sentClaims.set(t.id, e.hash);
        auto.sent(t);
        return null;
      }
      if (e instanceof SendReverted) {
        auto.sent(t);
        return { status: "ready_to_claim", extra: { by: "worker", hash: e.hash } };
      }
      auto.skip(t, "send_failed", { reason: scrub(e) });
      return readyStage(t);
    }
  }

  /** After a claim of ours landed: look for it on the chain a few times (a node right after a claim can be behind). Null: not visible yet (or its balance is not): the next tick finds it. */
  async function claimVisible(t: Transfer, hash: string): Promise<Next | null> {
    for (let i = 0; i < o.visiblePolls; i++) {
      if (await destination.isClaimed(claimedQ(t))) {
        const next = await claimedStage(t, hash);
        if (next) return next;
      }
      await sleep(o.pollMs);
    }
    return null;
  }

  /**
 * A message into Rome at ready_to_claim, with the message auto-claim on: the chain's record of its claim first (anyone's claim moves it on); else, for a receiver the owner listed, the claim from the receiver's own key
 * (worker/messageclaims.ts holds every check and the signer; the hot key is never used). A claim of the key still in the pool is waited for, as claimOnRome waits for the hot key's.
 */
  async function messageOnRome(t: Transfer, auto: NonNullable<WorkerDeps["messageClaims"]>): Promise<Next | null> {
    if (await destination.isClaimed(claimedQ(t))) return claimedStage(t, sentClaims.get(t.id));
    if (!deps.inboundEnabled()) return null; // the in switch stops every claim the worker sends on Rome
    let hash: Hex | undefined;
    try {
      hash = await auto.claim(t, () => spacedClaimData(t));
    } catch (e) {
      if (!(e instanceof ClaimPending)) throw e;
      sentClaims.set(t.id, e.hash);
      return null;
    }
    if (!hash) return null;
    sentClaims.set(t.id, hash);
    return claimVisible(t, hash);
  }

  /**
 * Receive on: the deposit's receiver claims it. Nothing to do until the chain shows the claim. For a Solana wallet the claim and the move to the wallet can be one
 * transaction, and then the Rome account never shows the amount: a claim that stays visible without it for receiveSettleMs is taken as claimed and moved on.
 * While the claim is still to come, a Solana wallet's Rome balance is read at every visit: it is the count the claim is measured against, so an account that already held the token
 * (more than the amount) is not mistaken for one that still holds this transfer, and its row is not left at claimed for good.
 */
  async function claimedByReceiver(t: Transfer): Promise<Next | null> {
    if (!(await destination.isClaimed(claimedQ(t)))) {
      if (t.toSolanaWallet) {
        try {
          const held = await holdingOf(t);
          if (held) baselines.set(t.id, held.balance);
        } catch {
          // a read that fails leaves the last one (or none): the row is looked at again at its next visit
        }
      }
      return null;
    }
    // No count from a visit of this run (a restart): the one written when the row became ready to claim.
    if (t.toSolanaWallet && !baselines.has(t.id)) {
      const recorded = await recordedBaseline(t);
      if (recorded !== undefined) baselines.set(t.id, recorded);
    }
    const next = await claimedStage(t);
    if (next || !t.toSolanaWallet) return next;
    const first = claimSeen.get(t.id) ?? now();
    claimSeen.set(t.id, first);
    if (now() - first < o.receiveSettleMs) return null;
    // The claim has been visible for the settle time and the account holds no more than it did before: the person's own Receive claimed and moved in one transaction, so the
    // move is done. The baseline the move is counted from is the one the claim would have left (before + amount), which the account is already below.
    const before = baselines.get(t.id);
    if (before === undefined) return { status: "claimed" };
    const held = await holdingOf(t);
    return { status: "claimed", extra: { balance: (before + (held?.amount ?? BigInt(t.amount))).toString(), holder: held?.holder ?? "", scale: (held?.scale ?? 1n).toString() } };
  }

  async function delivered(t: Transfer): Promise<Next | null> {
    if (!(t.toSolanaWallet && t.destinationNetwork === romeNetworkId)) return { status: "received", txHash: t.claimTxHash };
    const held = await holdingOf(t);
    if (!held) return null;
    const { balance, amount } = held;
    const holder = held.holder ?? "";
    const claimed = t.stages.claimed as (StageRecord & { holder?: string }) | undefined;
    let base: bigint | undefined = claimed?.balance === undefined ? undefined : BigInt(claimed.balance);
    if (base !== undefined) {
      // The baseline counts the default ERC-20 and the adapter's wrapper together (in the token's own units), so it fits the same adapter, and an adapter set up
      // after the claim (none then, one now). A row from before the holder was recorded was counted for a plain token only.
      const fits = claimed?.holder === undefined ? holder === "" : claimed.holder === holder || claimed.holder === "";
      if (fits) {
        rebased.delete(t.id);
      } else {
        // The adapter was replaced: the old baseline does not fit this holder. Count the drop from what it holds when first seen.
        const again = rebased.get(t.id);
        if (!again || again.holder !== holder) {
          rebased.set(t.id, { holder, balance });
          return null;
        }
        base = again.balance;
      }
    }
    return (base === undefined ? balance < amount : balance <= base - amount) ? { status: "received", txHash: null } : null;
  }

  async function nextStage(t: Transfer): Promise<Next | null> {
    switch (t.status) {
      case "sent": {
        if (t.originNetwork === 0) return settledStage(t); // a deposit from Ethereum has no certificate to wait for
        const b = await readsOf(t.originNetwork).bridge({ networkId: t.originNetwork, depositCount: t.depositCount });
        if (!b) return null;
        // Final is only what the service says is final. An omitted flag is not a yes, but an index means the deposit was certified.
        const final = b.blockFinalized === true || (await readsOf(t.originNetwork).l1InfoTreeIndex({ networkId: t.originNetwork, depositCount: t.depositCount })) !== undefined;
        return final ? { status: "certified", txHash: b.txHash, at: secs(b.blockTimestamp) } : null;
      }
      case "certified":
        return settledStage(t);
      case "settled": {
        // Receive on: the receiver claims, so the row waits as ready_to_claim (the Claim tab lists it); its own claim is then seen there.
        // A message waits for its own claim whatever Receive says: the worker never sends one.
        if (t.destinationNetwork === romeNetworkId) {
          // A deposit, a token or a message, is ready to claim once Rome has injected a root that covers it, as on any other chain: before that its claim has no proof to give,
          // so the row stays Confirmed and neither a Receive nor a claim is offered. A claim the chain already records needs no root.
          if (!(await destinationCanAccept(t)) && !(await destination.isClaimed(claimedQ(t)))) return null;
          if (deps.receiveEnabled?.() || t.leafType === 1) return autoClaims(t) && deps.depositClaims ? autoClaimOnRome(t, deps.depositClaims) : readyStage(t);
          return claimOnRome(t);
        }
        if (await destination.isClaimed(claimedQ(t))) return claimedStage(t);
        // Ethereum never claims for the user. Another chain may; until its bridge says claimed, the user may have to.
        // A message does not wait for that: a chain's bot claims messages only for receivers on its own list, so the row goes on to ready_to_claim and gets its claim step.
        if (t.destinationNetwork !== 0 && t.leafType !== 1 && deps.autoClaim(t.destinationNetwork) === true) return null;
        // Ready to claim on another chain means that chain can take the claim now: it has injected a root that covers the deposit. Ethereum has every settled root.
        if (t.destinationNetwork !== 0 && !(await destinationCanAccept(t))) {
          // A message to a chain with no bridge service waits for ever: flagged once, with the reason, so it is not left looking like a wait.
          if (t.leafType === 1 && !deps.readsFor(t.destinationNetwork) && !t.needsAttention) await store.markAttention(t.id, NO_SERVICE);
          return null;
        }
        return { status: "ready_to_claim" };
      }
      case "ready_to_claim":
        // To Rome: the receiver's claim with Receive on, else the worker's (a row Receive moved here before it was switched off).
        if (t.destinationNetwork === romeNetworkId) {
          if (t.leafType === 1 && deps.messageClaims) return messageOnRome(t, deps.messageClaims);
          return deps.receiveEnabled?.() || t.leafType === 1 ? claimedByReceiver(t) : claimOnRome(t);
        }
        return (await destination.isClaimed(claimedQ(t))) ? claimedStage(t, sentClaims.get(t.id)) : null;
      case "claimed":
        return delivered(t);
      default:
        return null;
    }
  }

  /** The auto-claim of deposits takes this row at settled: its switch and the In switch are on, and it is a token deposit from Ethereum (anything else is today's). */
  const autoClaims = (t: Transfer): boolean => deps.depositClaims?.on() === true && deps.inboundEnabled() && t.leafType !== 1 && t.originNetwork === 0;

  /** A row only the person's own transaction moves: their claim (to another chain, or to Rome with Receive on), or their move to a Solana wallet. A Receive claim seen without the amount is the worker's to settle soon. */
  const waitsOnPerson = (t: Transfer): boolean =>
    (t.status === "ready_to_claim" && (t.destinationNetwork !== romeNetworkId || deps.receiveEnabled?.() === true || t.leafType === 1) && !claimSeen.has(t.id)) || (t.status === "claimed" && t.toSolanaWallet && t.destinationNetwork === romeNetworkId);

  /** A visit of this row may send a claim of the worker's own (the hot key's on Rome with Receive off, a message's from its receiver's key). A flag its failures left is not lifted by a visit that did not send it. */
  const sendsOwnClaim = (t: Transfer): boolean =>
    t.destinationNetwork === romeNetworkId && (t.status === "settled" || t.status === "ready_to_claim") && (t.leafType === 1 ? t.status === "ready_to_claim" && deps.messageClaims !== undefined : deps.receiveEnabled?.() !== true);

  /**
 * How long a row that could not move is left alone. A message that has waited on a person for more than messageIdleAfterMs (AGGLAYER_MESSAGE_IDLE_AFTER_HOURS) since its record was made is asked once every messageIdleEveryMs:
 * the row stays open and a claim found later still moves it on, but the many old messages nobody claims stop costing a read a minute each.
 */
  function idleFor(t: Transfer): number {
    if (!waitsOnPerson(t)) return o.idleMs;
    // A message the auto-claim skipped as one it will not send soon (the key is short, the claim is over the cap or would fail) rests longer: each visit costs proof reads and an estimate, and anyone can send a message to a listed receiver.
    const skip = t.leafType === 1 && t.status === "ready_to_claim" ? deps.messageClaims?.lastSkip(t.id) : undefined;
    if (skip === "key_short") return Math.max(o.waitIdleMs, o.messageKeyShortIdleMs);
    if (skip === "over_cap" || skip === "would_fail") return Math.max(o.waitIdleMs, o.messageIdleEveryMs);
    if (t.leafType === 1 && t.status === "ready_to_claim" && now() - t.createdAt.getTime() > o.messageIdleAfterMs) {
      idleMessages.add(t.id);
      return Math.max(o.waitIdleMs, o.messageIdleEveryMs);
    }
    return o.waitIdleMs;
  }

  async function handle(t: Transfer): Promise<void> {
    idleUntil.delete(t.id);
    idleMessages.delete(t.id);
    try {
      let cur: Transfer = t;
      // As far as the facts go in one visit; a row can be several stages behind after a downtime.
      for (let i = 0; i < OPEN.length; i++) {
        if (cur.status === "received") break; // closed: nothing to wait for, nothing to remember
        let next = await nextStage(cur);
        if (next && deps.claimDetails?.() === true) next = await withClaimHash(cur, next);
        if (!next) {
          const rest = idleFor(cur);
          idleUntil.set(cur.id, now() + rest);
          // To the back of its status's queue: the queue is oldest first, so rows that cannot move would otherwise be the only ones ever read.
          await rotate(cur);
          break;
        }
        const { status, ...patch } = next;
        const moved = await store.advance(cur.id, status, patch);
        // The stage of the hot key's own send is written: the store counts it now.
        if (patch.extra?.["by"] === "worker") deps.depositClaims?.settled(cur.id);
        if (!moved) break;
        cur = moved;
        log("stage", { id: cur.id, status });
      }
      failures.delete(t.id);
      lockWaits.delete(t.id);
      // The reads worked: a flag left by failed reads comes off (a flag set by an advance is already gone). A row that waits on the person keeps its words ("Ready to receive"), not "Needs a look".
      // Only for a visit that sends no claim of its own: a flag left by failed claims of ours comes off when the claim succeeds (an advance), never by a visit that skipped it (the in switch off, a claim in flight, the sender's first claim).
      if (cur === t && t.needsAttention && !permanentAttention(t.attentionReason) && !sendsOwnClaim(t)) await store.clearAttention(t.id);
      if (cur.status === "received") {
        sentClaims.delete(t.id);
        baselines.delete(t.id);
        rebased.delete(t.id);
        claimSeen.delete(t.id);
        leftToSender.delete(t.id);
        deps.messageClaims?.forget(t.id);
        deps.depositClaims?.forget(t.id);
      }
    } catch (e) {
      const reason = scrub(e);
      const raw = e instanceof Error ? e.message : String(e);
      // AccountLocked: another transaction holds an account the claim needs (an owner operation, another claim). It is a wait, not a failure of the claim: it backs off
      // like one but never counts toward maxAttempts, so a lock does not flag the row for attention. The count is the watcher's rate; the locked account and its holder are logged when the error names them.
      if (ACCOUNT_LOCKED.test(reason)) {
        const waits = (lockWaits.get(t.id) ?? 0) + 1;
        lockWaits.set(t.id, waits);
        failures.set(t.id, { n: failures.get(t.id)?.n ?? 0, nextAt: now() + Math.min(o.backoffBaseMs * 2 ** (waits - 1), o.backoffCapMs) });
        stats.locked++;
        log("transfer waits on an account lock", { id: t.id, status: t.status, ...lockInfo(reason), reason });
        await rotate(t);
        return;
      }
      // Permanent: it is flagged at once and never tried again (the row stays at its stage; the depositor's leaf cannot be claimed).
      if (RECIPIENT_REFUSED_ZERO.test(raw)) {
        failures.set(t.id, { n: o.maxAttempts, nextAt: REFUSED_FOR_GOOD });
        stats.failed++;
        log("transfer refused for good", { id: t.id, status: t.status, reason });
        await store.markAttention(t.id, `RecipientRefused(0), the claim is refused for good: ${reason}`);
        return;
      }
      const n = (failures.get(t.id)?.n ?? 0) + 1;
      failures.set(t.id, { n, nextAt: now() + Math.min(o.backoffBaseMs * 2 ** (n - 1), o.backoffCapMs) });
      stats.failed++;
      log("transfer failed", { id: t.id, status: t.status, attempt: n, reason });
      if (n >= o.maxAttempts) await store.markAttention(t.id, reason);
      else await rotate(t); // to the back of the queue, so a stuck row does not hold the batch
    }
  }

  return {
    /**
 * One pass over the open rows. Never throws: a failed read is logged and the next tick tries again.
 * The tokens are walked first, through every status, then the messages, each with a deadline of its own: the messages that wait for their receiver's claim are many and idle, and a claim that waits for its
 * receipt can take a message's visit the whole deadline, so neither the messages' batches nor their time may push a token out of its turn.
 */
    async tick(): Promise<void> {
      const started = now();
      let seen = 0;
      let errored = false;
      /** One kind of leaf through every open status, until its own deadline. */
      const walk = async (leafType: 0 | 1): Promise<void> => {
        const deadline = now() + o.tickTimeoutMs;
        for (const status of OPEN) {
          const rows = await store.workQueue(status, o.batchSize, leafType, leafType === 1 ? messageCursor.get(status) : undefined);
          for (const t of rows) {
            if (now() >= deadline) {
              log("tick deadline", { status, leafType });
              return;
            }
            if (leafType === 1) messageCursor.set(status, { updatedAt: t.updatedAt, id: t.id });
            seen++;
            // Refused for good: never read again, but sent to the back of the queue each pass (oldest first), so such rows cannot fill the batch and keep a good row out of it.
            if (failures.get(t.id)?.nextAt === REFUSED_FOR_GOOD) {
              await rotate(t);
              continue;
            }
            // In its backoff, or waiting on the chain: left alone.
            if (Math.max(failures.get(t.id)?.nextAt ?? 0, idleUntil.get(t.id) ?? 0) > now()) continue;
            await handle(t);
          }
          // The walk of this status's messages is done when a batch comes back short: the next tick starts again from the oldest.
          if (leafType === 1 && rows.length < o.batchSize) messageCursor.delete(status);
        }
      };
      try {
        await walk(0);
        await walk(1);
      } catch (e) {
        errored = true;
        stats.failed++;
        log("tick failed", { reason: scrub(e) });
      }
      // A tick that failed outright did not finish: finishedAt stays, so the lag grows and the alert fires. A stop at a deadline is a finished tick.
      const done = errored ? {} : { finishedAt: now(), tickMs: now() - started, seen };
      Object.assign(stats, done, { ticks: stats.ticks + 1, attention: [...failures.values()].filter((f) => f.n >= o.maxAttempts).length });
    },

    /** How many rows the worker remembers something about, for a test and a check that closed rows leave nothing behind. */
    tracked(): { idle: number; failing: number; claims: number; baselines: number } {
      return { idle: idleUntil.size, failing: failures.size, claims: sentClaims.size, baselines: baselines.size };
    },

    /** Runs ticks until `stop` is aborted. */
    async run(stop: AbortSignal, everyMs = 5000): Promise<void> {
      while (!stop.aborted) {
        await this.tick();
        await sleep(everyMs);
      }
    },

    /** Prometheus text. The lag is the time since a tick last finished, so a stuck or dead worker raises it. */
    metrics(): string {
      const g = (name: string, help: string, v: number) => `# HELP ${name} ${help}\n# TYPE ${name} gauge\n${name} ${v}\n`;
      return (
        g("agglayer_worker_lag_seconds", "Seconds since the last tick finished.", (now() - stats.finishedAt) / 1000) +
        g("agglayer_worker_tick_seconds", "Duration of the last tick.", stats.tickMs / 1000) +
        g("agglayer_worker_open_rows_seen", "Open rows the last tick read.", stats.seen) +
        g("agglayer_worker_needs_attention", "Transfers in this process past their retries.", stats.attention) +
        g("agglayer_worker_failures_total", "Failed tries since start.", stats.failed) +
        `# HELP agglayer_worker_account_locked_total Claim tries that waited on an account lock since start.\n# TYPE agglayer_worker_account_locked_total counter\nagglayer_worker_account_locked_total ${stats.locked}\n` +
        g("agglayer_worker_message_idle_rows", "Messages waiting on a person for longer than the idle time, now looked at once an hour.", idleMessages.size) +
        (deps.messageClaims?.metrics() ?? "") +
        (deps.depositClaims?.metrics() ?? "") +
        (deps.extraMetrics?.() ?? "")
      );
    },
  };
}
