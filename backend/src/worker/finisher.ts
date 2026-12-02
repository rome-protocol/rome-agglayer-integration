// SETUP_BY_SOLGATE (the one switch for this): the worker sends the name (`metadata`) and the finish for a setup begun by EITHER wallet kind, so the person signs `begin` only (and the logo).
// It takes every setup that is pending and not the owner's, whatever the begin was and whatever fee it paid. Per setup, each decided by the chain's state right before it sends: the key is free, the setup is
// still the one begun and open; the finish is simulated (one that would revert sends nothing, no name either); the key's reserve is checked ONCE per setup, before the name, for the name and the finish together (so the worker never
// leaves a setup half done for want of gas, and the claims, which are the bridge itself, keep going); the name is sent if it is not made, and waited for; then the finish. A name made is never sent again; a failed finish is retried
// alone. A short setup fee never stops it: the person paid what the factory posted and the factory cannot take more, so stopping would strand a paid, half-made setup; Rome pays the shortfall and the alert (api/setupfee.ts) says so.
//
// Why the worker finishes: `finish` is iterative (about ten Solana transactions, over 44 million gas on the real token), which one transaction of a Solana wallet cannot hold, and Rome's relay would charge Rome gas to the
// wallet's Rome account, which a Solana wallet never pays. The factory's `finish` is open to anyone, so the worker sends it from its own Rome account. The setup fee in SOL, which the wallet paid at `begin`, covers the cost
// (the API compares the two: api/setupfee.ts).
//
// The Solana setup relay (AGGLAYER_SOLANA_SETUP_RELAY, 2026-11-14; `relay` below) is the narrow form of this for SETUP_BY_SOLGATE off: only a setup begun by a Solana wallet (`beginFromSolana`: the factory took a lamport fee in the same
// transaction as the `Begun`, from the same caller), only `finish` (`finish` runs the whole guard itself, so a pending setup the factory refuses fails its free estimate and sends nothing; the name stays the wallet's), and only while the setup fee covers the cost: a fee, now or as paid, below the cost sends nothing (log, metric), so Rome never pays for a user's setup.
// Each setup has a limit of tries. An EVM wallet's setup is never taken.
//
// Where it reads: the factory's events in windows from the factory's deploy block, and from where it stopped after that. The place it stopped is kept (`position`, in Redis), so a restart does not read the chain from the deploy
// block again: the kept place is never past the begin of a setup still waiting, so a restart finds it again.
import { decodeEventLog, encodeEventTopics, encodeFunctionData, zeroAddress, type Abi, type Hex } from "viem";
import type { Cache } from "../db/cache.js";
import { scanLogs, tokenKeyOf } from "../routes/foreign.js";
import type { RouteReads } from "../routes/reader.js";
import { scrub } from "../text.js";
import type { RelayGaveUp } from "../db/relaygaveup.js";
import { metadataAccountOf } from "../routes/metaplex.js";
import { programOf } from "../routes/steps.js";
import { workerAdapterAbi, workerFactoryAbi, workerFactoryV6Abi } from "./abis.js";
import { ClaimPending, type HotKey } from "./claimer.js";
import { isNodeTrouble } from "./env.js";

type Read = <T>(networkId: number, to: Hex, abi: Abi, functionName: string, args: readonly unknown[]) => Promise<T>;

/** The key keeps this much Rome gas besides what a setup's two steps take up front, so claims never stall (15 USDC). */
export const RESERVE_WEI = 15n * 10n ** 18n;
// Every amount below is the proxy's estimate of that call, whatever it is: 21,000 is the floor of an emulation that succeeded, and is priced like any estimate. An emulation that fails is an error, and an error is no estimate.
/** The SDK sends each call with its estimate padded by 1.3, and the key pays at most 1.1 times the gas price: what the proxy needs in the balance before it takes the send. */
const padded = (gas: bigint): bigint => (gas * 13n) / 10n;
const maxFee = (gasPrice: bigint): bigint => (gasPrice * 11n) / 10n;

/** Wei of the gas token (USDC, 18 places) as a decimal of up to six places, for a gauge. */
const usdcOf = (wei: bigint): number => Number(wei / 10n ** 12n) / 1e6;

/** The relay's wait before it asks again about a setup whose fee does not cover the cost. */
export const RELAY_REFUSED_RECHECK_MS = 60_000;
/** A kept give-up mark is written again at most this often while the worker still holds the give-up, so it never lapses (its Redis life is a day) under a setup that stays pending. */
export const GAVE_UP_REMARK_MS = 60 * 60_000;

/** The wait after a failed finish: 30 seconds, doubling, at most half an hour. */
export const FINISH_RETRY_BASE_MS = 30_000;
export const FINISH_RETRY_CAP_MS = 30 * 60_000;
export const FINISH_EVERY_MS = 15_000;

interface Candidate {
  network: number;
  token: Hex;
  /** The adapter the `begin` made: the setup is this one while `pending` says so. */
  adapter: Hex;
  /** The block of the begin: the kept reading place never goes past the oldest setup still waiting. */
  block: number;
  attempts: number;
  nextAt: number;
  /** The reserve has been checked for this setup and held: the worker never checks it again, so the setup is not left half done. */
  reserveOk?: boolean;
  /** The setup waits for want of reserve (the log says so once). */
  held?: boolean;
  /** Book mode: the finish has landed, and the adapter is waiting to be named. */
  finished?: boolean;
  /** The relay: the lamports the Solana wallet paid at `begin`. */
  paid?: bigint;
  /** The relay: its tries are used up. */
  gaveUp?: boolean;
  /** The relay: the kept give-up mark has been read for this setup (once). */
  gaveUpRead?: boolean;
  /** The relay: when the give-up mark was last written (it is written again hourly while the give-up holds). */
  markedAt?: number;
}

/** The Solana setup relay's settings (see the header). `covers` is the setup fee watch's gate (api/setupfee.ts). */
export interface SetupRelay {
  /** `finishGas`: the proxy's estimate of this setup's own finish. */
  covers(paidLamports: bigint, finishGas: bigint): Promise<{ ok: boolean; why?: string; cost: string | null; fee: string | null; paid: string }>;
  /** The most tries of finish for one setup. */
  maxAttempts: number;
  /** Where a give-up is kept (Redis), so a restart does not start the tries again and the API can say Solgate will not finish that setup. Unset: it lives in memory only. */
  gaveUp?: RelayGaveUp;
}

/** Where the finisher stopped reading the factory's events, kept between restarts. */
export interface FinisherPosition {
  load(): Promise<number | undefined>;
  save(next: number): Promise<void>;
}

/** The place kept in Redis. The key names the Rome chain and the factory, so one factory's place is never another's; it lives a day past each pass, and a worker down longer reads from the deploy block again. */
export function finisherPosition(cache: Pick<Cache, "peek" | "refresh">, romeNetworkId: number, factory: Hex): FinisherPosition {
  const key = `finisher-next:${romeNetworkId}:${factory.toLowerCase()}`;
  return {
    load: async () => {
      const kept = (await cache.peek<number>(key))?.value;
      return typeof kept === "number" && Number.isSafeInteger(kept) && kept >= 0 ? kept : undefined;
    },
    save: async (next) => void (await cache.refresh(key, async () => next)),
  };
}

export function createSetupFinisher(o: {
  read: Read;
  reads: Pick<RouteReads, "logs" | "blockNumber">;
  romeNetworkId: number;
  factory: Hex;
  /** The factory's deploy block: where the first read of its events starts. */
  fromBlock: number;
  hotKey: Pick<HotKey, "finish" | "inFlight" | "metadata" | "estimate" | "balance" | "gasPrice">;
  /** AGGLAYER_FACTORY_V6 (book mode): the name is `metadata(origin, token, metadataAccount, bump)`. The origin's values are verified before the begin, by the origin attester (worker/attester.ts), never here. */
  v6?: boolean;
  /** Where the reading stopped last time. Unset: every start reads from `fromBlock`. A failure to read or keep it never stops a pass (the Redis cache logs its own errors). It is written every pass, one SET each 15 s, so it lives a day past the last pass. */
  position?: FinisherPosition;
  /**
 * Book mode (AGGLAYER_ASSET_BOOK): factory v2's `metadata` names only an adapter that is mapped, so the finish goes first and the name once the
 * adapter is mapped. A mapped adapter that is not named yet (a restart between the two) is named on the next pass.
 */
  bookMode?: boolean;
  /**
 * Book mode: whether the book's list admits the setup's origin (the route is open and, unless the listing is open, the registry's verified list names it). A setup that is not admitted is left alone, with no send, and asked again on a later pass; an admit that fails like an
 * outage sends nothing for that setup either.
 */
  admit?: (network: number, origin: Hex) => Promise<boolean>;
  /** AGGLAYER_SOLANA_SETUP_RELAY with SETUP_BY_SOLGATE off: only a setup a Solana wallet began, no name, finish only while the setup fee covers its cost, at most `maxAttempts` tries each. Unset: every setup, as the header says. */
  relay?: SetupRelay;
  now?: () => number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
}) {
  const now = o.now ?? Date.now;
  const log = o.log ?? ((event: string, fields?: Record<string, unknown>) => console.log(JSON.stringify({ level: "info", time: now(), event, ...fields })));
  const view = <T>(to: Hex, abi: Abi, fn: string, args: readonly unknown[] = []) => o.read<T>(o.romeNetworkId, to, abi, fn, args);
  const begunTopics = encodeEventTopics({ abi: workerFactoryAbi, eventName: "Begun" }) as Hex[];
  const candidates = new Map<Hex, Candidate>();
  let next = o.fromBlock;
  /** The kept place has been read (once, on the first pass). */
  let positionRead = o.position === undefined;
  const stats = { finished: 0, failed: 0, named: 0, refused: 0, gaveUp: 0 };
  /** The key's Rome balance at the last pass, for the gauge (null before it is read). */
  let balance: bigint | null = null;

  /** The first pass takes the kept place, never below the factory's deploy block. */
  async function readPosition(): Promise<void> {
    positionRead = true;
    try {
      const kept = await o.position!.load();
      if (kept !== undefined) next = Math.max(o.fromBlock, kept);
    } catch (e) {
      log("setup finisher position not read", { reason: scrub(e) });
    }
  }

  /** The place to keep: where the next read starts, and never past the begin of a setup that is still waiting (its begin must be read again after a restart). */
  async function savePosition(): Promise<void> {
    if (!o.position) return;
    const place = Math.min(next, ...[...candidates.values()].map((c) => c.block));
    try {
      await o.position.save(place);
    } catch (e) {
      log("setup finisher position not saved", { reason: scrub(e) });
    }
  }

  /** Reads the factory's new Begun events: every begin makes a setup to look at (the chain's own state drops the owner's, a replaced one and a done one at the visit). */
  async function scan(): Promise<void> {
    const head = await o.reads.blockNumber!.call(o.reads, o.romeNetworkId);
    if (head < next) return;
    const begun: { topics: Hex[]; data: Hex; block?: number | undefined; index?: number | undefined; tx?: Hex | undefined }[] = [];
    await scanLogs({ reads: o.reads, romeNetworkId: o.romeNetworkId, address: o.factory, topics: begunTopics, from: next, head }, async (logs) => { begun.push(...logs); });
    begun.sort((x, y) => (x.block ?? 0) - (y.block ?? 0) || (x.index ?? 0) - (y.index ?? 0));
    // The relay takes a setup only when the factory took a lamport fee from its caller in the begin's own transaction (`beginFromSolana`); the EVM wallet's begin takes USDC, and a begin of a token whose fee was paid before takes none.
    const fees: { block?: number | undefined; tx?: Hex | undefined; payer: Hex; network: number; origin: Hex; lamports: bigint }[] = [];
    if (o.relay) {
      const feeTopics = encodeEventTopics({ abi: workerFactoryAbi, eventName: "SetupFeeTaken" }) as Hex[];
      const taken: typeof begun = [];
      await scanLogs({ reads: o.reads, romeNetworkId: o.romeNetworkId, address: o.factory, topics: feeTopics, from: next, head }, async (logs) => { taken.push(...logs); });
      for (const l of taken) {
        try {
          const a = decodeEventLog({ abi: workerFactoryAbi, eventName: "SetupFeeTaken", data: l.data, topics: l.topics as [Hex, ...Hex[]] }).args as { payer: Hex; originNetwork: number; originToken: Hex; usdc: bigint; lamports: bigint };
          if (a.usdc === 0n && a.lamports > 0n) fees.push({ block: l.block, tx: l.tx, payer: a.payer.toLowerCase() as Hex, network: a.originNetwork, origin: a.originToken.toLowerCase() as Hex, lamports: BigInt(a.lamports) });
        } catch {
          continue;
        }
      }
    }
    for (const l of begun) {
      let a: { originNetwork: number; originToken: Hex; adapter: Hex; caller: Hex };
      try {
        a = decodeEventLog({ abi: workerFactoryAbi, eventName: "Begun", data: l.data, topics: l.topics as [Hex, ...Hex[]] }).args as typeof a;
      } catch {
        continue; // an event of another shape (a factory from before the caller was named) names nobody
      }
      const token = a.originToken.toLowerCase() as Hex;
      const key = tokenKeyOf(a.originNetwork, token);
      if (o.relay) {
        const fee = fees.find((f) => f.block === l.block && f.payer === a.caller.toLowerCase() && f.network === a.originNetwork && f.origin === token && (!l.tx || !f.tx || l.tx.toLowerCase() === f.tx.toLowerCase()));
        // A later begin of the token that is not a Solana wallet's replaces the one before it: the relay leaves it alone.
        if (!fee) {
          candidates.delete(key);
          continue;
        }
        candidates.set(key, { network: a.originNetwork, token, adapter: a.adapter.toLowerCase() as Hex, block: l.block ?? 0, attempts: 0, nextAt: 0, paid: fee.lamports });
        continue;
      }
      candidates.set(key, { network: a.originNetwork, token, adapter: a.adapter.toLowerCase() as Hex, block: l.block ?? 0, attempts: 0, nextAt: 0 });
    }
    next = head + 1;
  }

  /** Writes the give-up mark (one Redis SET); a write that fails is logged and tried again an hour later. */
  async function keepGaveUp(c: Candidate, fields: Record<string, unknown>): Promise<void> {
    c.markedAt = now();
    await o.relay?.gaveUp?.mark(c.adapter).catch((e: unknown) => log("setup relay give-up not kept", { ...fields, reason: scrub(e) }));
  }

  /** The relay's first gate, asked before the finish is estimated: false when the setup is given up on or its tries are used up. Without the relay it is always true. */
  async function relayTries(c: Candidate, fields: Record<string, unknown>): Promise<boolean> {
    if (!o.relay) return true;
    // A give-up kept before a restart: the setup is not tried again, and it is not counted or logged a second time.
    if (!c.gaveUp && !c.gaveUpRead && o.relay.gaveUp) {
      c.gaveUpRead = true;
      if (await o.relay.gaveUp.has(c.adapter).catch(() => false)) {
        c.gaveUp = true;
        c.attempts = Math.max(c.attempts, o.relay.maxAttempts);
      }
    }
    if (c.gaveUp) {
      if (now() - (c.markedAt ?? -Infinity) >= GAVE_UP_REMARK_MS) await keepGaveUp(c, fields);
      return false;
    }
    if (c.attempts >= o.relay.maxAttempts) {
      c.gaveUp = true;
      stats.gaveUp++;
      log("setup relay gave up", { ...fields, attempts: c.attempts, maxAttempts: o.relay.maxAttempts, action: "the setup stays pending until the wallet's own EVM wallet sends the finish or it expires" });
      await keepGaveUp(c, fields);
      return false;
    }
    return true;
  }

  /** The relay's second gate, asked right before anything is sent: false when the fee does not cover the cost of THIS setup's finish, priced from its own estimate (nothing is sent, and it is asked again in a minute). Without the relay it is always true. */
  async function relayCovers(c: Candidate, fields: Record<string, unknown>, finishGas: bigint): Promise<boolean> {
    if (!o.relay) return true;
    const r = await o.relay.covers(c.paid ?? 0n, finishGas);
    if (r.ok) return true;
    stats.refused++;
    c.nextAt = now() + RELAY_REFUSED_RECHECK_MS;
    log("setup relay refused", { ...fields, why: r.why, feeLamports: r.fee, costLamports: r.cost, paidLamports: r.paid, action: "no send: the fee in SOL does not cover the cost, so Rome does not pay it; the owner raises setupFeeLamports, or an EVM wallet sends the finish" });
    return false;
  }

  /** With the relay, the node failing to answer (a timeout, a 5xx, or an upstream failure that is not a revert) says nothing about the setup and counts for nothing (the wait stays at its base), so a long outage never uses up the tries of a setup the user paid for. True when it was that. */
  function nodeTrouble(c: Candidate, e: unknown, fields: Record<string, unknown>, what: string): boolean {
    if (!o.relay || !isNodeTrouble(e)) return false;
    c.nextAt = now() + FINISH_RETRY_BASE_MS;
    log(`${what}: the node did not answer`, { ...fields, attempt: c.attempts, reason: scrub(e) });
    return true;
  }

  /** The proxy's estimate of a call from the key: whatever it answers, 21,000 too. An error answer throws (nothing is sent on a guess). */
  const estimateOf = (call: { to: Hex; data: Hex }): Promise<bigint> => o.hotKey.estimate(call);

  /** A failed estimate of a step: a revert counts as a try; with the relay, a node that does not answer says nothing about the setup and counts for nothing. */
  function estimateFailed(c: Candidate, e: unknown, fields: Record<string, unknown>, wait: () => void, step = "finish"): void {
    if (nodeTrouble(c, e, fields, `setup ${step} not estimated`)) return;
    wait();
    log(`setup ${step} would fail`, { ...fields, attempt: c.attempts, reason: scrub(e) });
  }

  /** One setup: dropped when it is done, cancelled, replaced or the owner's; left waiting when setup is closed, the key is busy or its reserve is short; named if it is not, then finished. */
  async function visit(key: Hex, c: Candidate): Promise<void> {
    if (c.nextAt > now()) return;
    // Right before it sends, the chain decides: the key is free, the setup is still the one begun, pending and named.
    if (await o.hotKey.inFlight()) return;
    const [mapped, pending, owners] = await Promise.all([view<Hex>(o.factory, workerFactoryAbi, "adapterOf", [key]), view<Hex>(o.factory, workerFactoryAbi, "pending", [key]), view<boolean>(o.factory, workerFactoryAbi, "pendingOverride", [key])]);
    if (mapped !== zeroAddress || pending === zeroAddress || pending.toLowerCase() !== c.adapter || owners) {
      candidates.delete(key);
      return;
    }
    if (!(await view<boolean>(o.factory, workerFactoryAbi, "openSetup"))) return;
    const named = await view<boolean>(pending, workerAdapterAbi, "metadataCreated");
    const fields = { originNetwork: c.network, originToken: c.token, adapter: c.adapter };
    const wait = (): void => {
      c.attempts++;
      c.nextAt = now() + Math.min(FINISH_RETRY_BASE_MS * 2 ** (c.attempts - 1), FINISH_RETRY_CAP_MS);
    };
    // The relay never names: the wallet's own name comes first in this factory, and the finish waits for it.
    if (o.relay && (!named || !(await relayTries(c, fields)))) return;
    const finishCall = { to: o.factory, data: encodeFunctionData({ abi: workerFactoryAbi, functionName: "finish", args: [c.network, c.token] }) };
    // The finish is simulated first: one that would revert (values the factory refuses, a wrapper symbol taken) sends nothing, no name and no finish, and spends no gas.
    let finishGas: bigint;
    try {
      finishGas = await estimateOf(finishCall);
    } catch (e) {
      estimateFailed(c, e, fields, wait);
      return;
    }
    // The relay's gate prices THIS setup's finish from its own estimate.
    if (o.relay && !(await relayCovers(c, fields, finishGas))) return;
    const nameCall = { to: o.factory, data: encodeFunctionData({ abi: workerFactoryAbi, functionName: "metadata", args: [c.network, c.token] }) };
    if (!c.reserveOk) {
      // Once per setup, before the name: the balance less the up-front amounts of the name and the finish together must stay at the reserve or above.
      let nameGas = 0n;
      if (!named) {
        try {
          nameGas = await estimateOf(nameCall);
        } catch (e) {
          estimateFailed(c, e, fields, wait, "name");
          return;
        }
      }
      const price = maxFee(await o.hotKey.gasPrice());
      const need = padded(nameGas) * price + padded(finishGas) * price;
      const have = await o.hotKey.balance();
      balance = have;
      if (have < need + RESERVE_WEI) {
        if (!c.held) log("held: the key is below its reserve", { ...fields, balanceWei: have.toString(), upFrontWei: need.toString(), reserveWei: RESERVE_WEI.toString() });
        c.held = true;
        return;
      }
      c.held = false;
      c.reserveOk = true;
    }
    if (!named) {
      try {
        const hash = await o.hotKey.metadata(nameCall);
        stats.named++;
        c.attempts = 0;
        log("setup named", { ...fields, hash });
      } catch (e) {
        if (e instanceof ClaimPending) {
          wait();
          log("setup name sent", { ...fields, hash: e.hash });
          return;
        }
        stats.failed++;
        wait();
        log("setup name failed", { ...fields, attempt: c.attempts, reason: scrub(e) });
        return;
      }
    }
    try {
      const hash = await o.hotKey.finish(finishCall);
      stats.finished++;
      candidates.delete(key);
      log("setup finished", { ...fields, hash });
    } catch (e) {
      if (e instanceof ClaimPending) {
        // Sent, and no receipt yet (an iterative call can take minutes): not sent again while the key has it in the pool.
        wait();
        log("setup finish sent", { ...fields, hash: e.hash });
        return;
      }
      if (nodeTrouble(c, e, fields, "setup finish not sent")) return;
      stats.failed++;
      wait();
      log("setup finish failed", { ...fields, attempt: c.attempts, reason: scrub(e) });
    }
  }

  /** The name's call: factory v6 takes the mint's Metaplex metadata account and its bump, which the worker derives from the adapter's mint; the earlier factory takes the origin only. */
  async function nameCallOf(c: Candidate, adapter: Hex): Promise<{ to: Hex; data: Hex }> {
    if (!o.v6) return { to: o.factory, data: encodeFunctionData({ abi: workerFactoryAbi, functionName: "metadata", args: [c.network, c.token] }) };
    const { account, bump } = metadataAccountOf(programOf(await view<Hex>(adapter, workerAdapterAbi, "mintId")));
    return { to: o.factory, data: encodeFunctionData({ abi: workerFactoryV6Abi, functionName: "metadata", args: [c.network, c.token, account, bump] }) };
  }

  /**
 * Book mode, one setup. The finish first, then the name of the mapped adapter (factory v2 names only a mapped adapter). A mapped adapter that is already named is done. The key is free, the setup is the one begun and still pending, and
 * the book's list admits its origin, each decided by the chain right before it sends. The reserve is checked once per setup for the finish and the name together.
 */
  async function visitBook(key: Hex, c: Candidate): Promise<void> {
    if (c.nextAt > now()) return;
    if (await o.hotKey.inFlight()) return;
    // Factory v2 has no `pendingOverride`: an owner's setup there is prepare and finish, never a pending record, so every pending setup is anyone's to finish. Only v2's own views are read.
    const [mapped, pending] = await Promise.all([view<Hex>(o.factory, workerFactoryAbi, "adapterOf", [key]), view<Hex>(o.factory, workerFactoryAbi, "pending", [key])]);
    const fields = { originNetwork: c.network, originToken: c.token, adapter: c.adapter };
    const wait = (): void => {
      c.attempts++;
      c.nextAt = now() + Math.min(FINISH_RETRY_BASE_MS * 2 ** (c.attempts - 1), FINISH_RETRY_CAP_MS);
    };
    const name = async (adapter: Hex): Promise<void> => {
      if (await view<boolean>(adapter, workerAdapterAbi, "metadataCreated")) {
        candidates.delete(key);
        return;
      }
      const call = await nameCallOf(c, adapter);
      // The name's own estimate, right before it is sent: the key must hold what the name will take.
      let nameGas: bigint;
      try {
        nameGas = await estimateOf(call);
      } catch (e) {
        estimateFailed(c, e, fields, wait, "name");
        return;
      }
      const have = await o.hotKey.balance();
      balance = have;
      const need = padded(nameGas) * maxFee(await o.hotKey.gasPrice());
      if (have < need) {
        if (!c.held) log("held: the key cannot pay the name", { ...fields, balanceWei: have.toString(), upFrontWei: need.toString() });
        c.held = true;
        return;
      }
      c.held = false;
      try {
        const hash = await o.hotKey.metadata(call);
        stats.named++;
        candidates.delete(key);
        log("setup named", { ...fields, hash });
      } catch (e) {
        if (e instanceof ClaimPending) {
          wait();
          log("setup name sent", { ...fields, hash: e.hash });
          return;
        }
        stats.failed++;
        wait();
        log("setup name failed", { ...fields, attempt: c.attempts, reason: scrub(e) });
      }
    };
    // Finished: the adapter is mapped. Named or not, nothing of the finish is left. When the finish was not this worker's (anyone may finish a pending setup while openSetup is on), the name is sent only if the book's list admits the origin
    // (the worker's metadata is one of the paths the closed list guards); the worker's own finish asked before it was sent. Once the list has admitted it the name is this setup's to send, so it is not asked again.
    if (mapped !== zeroAddress) {
      if (o.relay) {
        candidates.delete(key);
        return;
      }
      if (!c.finished && o.admit) {
        try {
          if (!(await o.admit(c.network, c.token))) return;
        } catch (e) {
          log("setup not checked against the book", { ...fields, reason: scrub(e) });
          return;
        }
      }
      c.finished = true;
      return name(mapped);
    }
    if (pending === zeroAddress || pending.toLowerCase() !== c.adapter) {
      candidates.delete(key);
      return;
    }
    if (!(await view<boolean>(o.factory, workerFactoryAbi, "openSetup"))) return;
    if (o.admit) {
      try {
        if (!(await o.admit(c.network, c.token))) return;
      } catch (e) {
        log("setup not checked against the book", { ...fields, reason: scrub(e) });
        return;
      }
    }
    if (o.relay && !(await relayTries(c, fields))) return;
    const finishCall = { to: o.factory, data: encodeFunctionData({ abi: workerFactoryAbi, functionName: "finish", args: [c.network, c.token] }) };
    let finishGas: bigint;
    try {
      finishGas = await estimateOf(finishCall);
    } catch (e) {
      estimateFailed(c, e, fields, wait);
      return;
    }
    if (o.relay && !(await relayCovers(c, fields, finishGas))) return;
    if (!c.reserveOk) {
      // The name cannot be simulated before the finish lands, so only the finish is checked here, against the reserve: the reserve stays in the key after the finish and covers the name, which is checked with its own estimate right before it is sent (`name`).
      const price = maxFee(await o.hotKey.gasPrice());
      const need = padded(finishGas) * price;
      const have = await o.hotKey.balance();
      balance = have;
      if (have < need + RESERVE_WEI) {
        if (!c.held) log("held: the key is below its reserve", { ...fields, balanceWei: have.toString(), upFrontWei: need.toString(), reserveWei: RESERVE_WEI.toString() });
        c.held = true;
        return;
      }
      c.held = false;
      c.reserveOk = true;
    }
    try {
      const hash = await o.hotKey.finish(finishCall);
      stats.finished++;
      c.finished = true;
      c.attempts = 0;
      log("setup finished", { ...fields, hash });
    } catch (e) {
      if (e instanceof ClaimPending) {
        wait();
        log("setup finish sent", { ...fields, hash: e.hash });
        return;
      }
      if (nodeTrouble(c, e, fields, "setup finish not sent")) return;
      stats.failed++;
      wait();
      log("setup finish failed", { ...fields, attempt: c.attempts, reason: scrub(e) });
      return;
    }
    if (o.relay) return;
    // The adapter is mapped now: name it in the same visit when the chain shows it, else the next pass does.
    const now_mapped = await view<Hex>(o.factory, workerFactoryAbi, "adapterOf", [key]).catch(() => zeroAddress as Hex);
    if (now_mapped !== zeroAddress) await name(now_mapped);
  }

  return {
    /** A pass reads the factory's new events, then looks at each setup that is not done. It never throws; a failed read is logged and the next pass tries again. */
    async pass(): Promise<void> {
      try {
        if (!positionRead) await readPosition();
        await o.hotKey.balance().then((b) => { balance = b; }, (e: unknown) => log("setup finisher balance read failed", { reason: scrub(e) }));
        await scan();
        for (const [key, c] of [...candidates]) await (o.bookMode ? visitBook(key, c) : visit(key, c));
        await savePosition();
      } catch (e) {
        stats.failed++;
        log("setup finisher pass failed", { reason: scrub(e) });
      }
    },
    /** Passes until `stop` is aborted. */
    async run(stop: AbortSignal, everyMs = FINISH_EVERY_MS, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
      while (!stop.aborted) {
        await this.pass();
        await sleep(everyMs);
      }
    },
    tracked: (): { waiting: number } => ({ waiting: candidates.size }),
    /** Prometheus text: the setups waiting to be finished, and the finishes made and failed since start. */
    metrics(): string {
      const g = (name: string, type: "gauge" | "counter", help: string, v: number) => `# HELP ${name} ${help}\n# TYPE ${name} ${type}\n${name} ${v}\n`;
      return (
        g("agglayer_worker_setups_waiting_to_finish", "gauge", "Setups Solgate has not finished yet.", candidates.size) +
        g("agglayer_worker_setups_finished_total", "counter", "Setups Solgate finished since start.", stats.finished) +
        g("agglayer_worker_setup_finish_failures_total", "counter", "Failed tries to name or finish a setup (or to read for them) since start.", stats.failed) +
        g("agglayer_worker_setups_named_total", "counter", "Names (metadata) Solgate sent for a setup since start.", stats.named) +
        (o.relay ? g("agglayer_worker_setup_relay_refused_total", "counter", "Times the Solana setup relay held a setup back because the setup fee in SOL did not cover the cost (nothing sent).", stats.refused) + g("agglayer_worker_setup_relay_gave_up_total", "counter", "Setups the Solana setup relay gave up on after its tries.", stats.gaveUp) : "") +
        (balance !== null ? g("agglayer_worker_key_balance_usdc", "gauge", "The hot key's Rome balance, in USDC.", usdcOf(balance)) : "") +
        g("agglayer_worker_key_below_reserve", "gauge", "1 when a setup waits because the hot key is below its reserve (it sends no name or finish until it is topped up), 0 otherwise.", [...candidates.values()].some((c) => c.held) ? 1 : 0)
      );
    },
  };
}
