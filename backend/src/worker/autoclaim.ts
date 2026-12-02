// The auto-claim of deposits (AGGLAYER_AUTOCLAIM_DEPOSITS): the worker claims an Ethereum -> Rome token deposit to an EVM wallet from the hot key, so the tokens are in the
// recipient's Rome address with no Claim click. This file holds the eligibility, the dust floor's valuation, the caps (also asked of the hot key's other claims) and the counters; worker/index.ts routes a row here at `settled` and the hot key's
// signer (worker/claimer.ts) holds the gas bounds. Everything it does not take is today's: the row becomes Ready to claim and the person claims.
import type { Hex } from "viem";
import type { AutoClaimDepositSettings } from "../config.js";
import type { Transfer } from "../transfers/types.js";
import type { HotKey } from "./claimer.js";
import { requiredBalance } from "./messageclaims.js";

/** Why a row in scope was left for its person. Each is logged and counted once per row and hour. */
export const SKIP_REASONS = ["recorder_only", "solana_wallet", "first_claim", "stopped", "no_decimals", "below_min", "unpriced", "over_cap", "key_busy", "key_short", "gas_price", "over_gas", "would_fail", "send_failed", "unread"] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

/** A skip of one row is logged and counted at most this often. */
const SKIP_LOG_EVERY_MS = 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** A decimal string as a fraction of two whole numbers. */
function fraction(decimal: string): { n: bigint; d: bigint } {
  const [whole = "0", part = ""] = decimal.split(".");
  return { n: BigInt(`${whole}${part}`), d: 10n ** BigInt(part.length) };
}

/**
 * Whether a deposit is worth claiming: its amount in whole units (the token's own decimals) times its price in dollars is at least the floor; a token with no price row is claimed when its amount is at least `unpricedMinUnits` whole units,
 * and left when the setting says unpriced tokens are not claimed. Pure. Exported for the quote, which answers the page's send card by the same test.
 */
export function worthClaiming(s: Pick<AutoClaimDepositSettings, "minUsd" | "prices" | "unpriced" | "unpricedMinUnits">, q: { network: number; address: string; amount: bigint; decimals: number }): "ok" | "below_min" | "unpriced" {
  if (s.minUsd === undefined) return "below_min";
  const unit = 10n ** BigInt(q.decimals);
  const row = s.prices.find((p) => p.network === q.network && p.address === q.address.toLowerCase());
  if (row) {
    const price = fraction(row.usd);
    const floor = fraction(s.minUsd);
    return q.amount * price.n * floor.d >= floor.n * unit * price.d ? "ok" : "below_min";
  }
  if (!s.unpriced) return "unpriced";
  if (s.unpricedMinUnits === undefined) return "below_min";
  const least = fraction(s.unpricedMinUnits);
  return q.amount * least.d >= least.n * unit ? "ok" : "below_min";
}

/**
 * The scope checks of the worker's eligibility, in order, that need no read: a token deposit from Ethereum into Rome (anything else is "out_of_scope"), to an EVM wallet (not a Solana wallet's), that the page or the API posted (not only the recorder's).
 * Null when the row passes them. Pure; the transfer API's `autoClaim` mark asks the same function, so the two cannot drift.
 */
export function autoClaimScope(t: Pick<Transfer, "leafType" | "originNetwork" | "destinationNetwork" | "toSolanaWallet" | "posted">, romeNetworkId: number): null | "out_of_scope" | "solana_wallet" | "recorder_only" {
  if (t.leafType === 1 || t.originNetwork !== 0 || t.destinationNetwork !== romeNetworkId) return "out_of_scope";
  if (t.toSolanaWallet) return "solana_wallet";
  return t.posted === true ? null : "recorder_only";
}

export interface AutoClaimDeps {
  settings: AutoClaimDepositSettings;
  /** The switch (AGGLAYER_AUTOCLAIM_DEPOSITS), read on every use. */
  enabled(): boolean;
  romeNetworkId: number;
  /** The hot key's sends (claimed or reverted) since a time, optionally to one recipient (transfers/store.ts workerSends). */
  sends(since: Date, recipient?: string): Promise<number>;
  /** The token's first claim is the sender's (worker/chain.ts needsSendersFirstClaim). */
  firstClaimIsSenders(t: Transfer): Promise<boolean>;
  /** The book has stopped the token's route (api/guards.ts originStop). A read that fails throws: the row is left to its person. Absent: no book, nothing is stopped. */
  stopped?(t: Transfer): Promise<boolean>;
  /** The token's decimals in the units the deposit's amount is in; undefined when not known. */
  decimals(t: Transfer): Promise<number | undefined>;
  key: Pick<HotKey, "balance" | "gasPrice" | "estimate">;
  /** What the finisher keeps in the key (worker/finisher.ts RESERVE_WEI), added to the balance a claim needs; 0 with no finisher. */
  reserveWei: bigint;
  now?: () => number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
}

export function createAutoClaim(deps: AutoClaimDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((event: string, fields?: Record<string, unknown>) => console.log(JSON.stringify({ level: "info", time: now(), event, ...fields })));
  const s = deps.settings;
  const skipped = Object.fromEntries(SKIP_REASONS.map((r) => [r, 0])) as Record<SkipReason, number>;
  let sent = 0;
  const lastLogged = new Map<string, number>();
  /** Sends whose stage is not written yet: counted from here until it is, so a claim sent a moment ago is never missed by the caps. */
  const pending = new Map<string, { at: number; recipient: string }>();
  const decimals = new Map<string, number>();
  const capped = s.maxPerHour !== undefined || s.maxPerDay !== undefined || s.maxPerRecipientPerDay !== undefined;

  /** Counts and logs a skip at most once per row, reason and hour. Returns the reason. */
  function skip(t: Transfer, reason: SkipReason, fields: Record<string, unknown> = {}): SkipReason {
    const key = `${t.id}|${reason}`;
    const last = lastLogged.get(key);
    if (last === undefined || now() - last >= SKIP_LOG_EVERY_MS) {
      lastLogged.set(key, now());
      skipped[reason]++;
      log("auto-claim skipped", { id: t.id, recipient: t.recipientAddress, reason, ...fields });
    }
    return reason;
  }

  /** The hot key's sends since `since`: the stored ones, and those sent a moment ago whose stage is not written yet. */
  async function count(since: number, recipient?: string): Promise<number> {
    const stored = await deps.sends(new Date(since), recipient);
    const waiting = [...pending.values()].filter((p) => p.at >= since && (recipient === undefined || p.recipient === recipient)).length;
    return stored + waiting;
  }

  /** The caps (hour, day, this recipient's day) are reached. Never true with no cap set. */
  async function overCap(t: Transfer): Promise<boolean> {
    if (!capped) return false;
    const at = now();
    const recipient = t.recipientAddress.toLowerCase();
    if (s.maxPerHour !== undefined && (await count(at - HOUR_MS)) >= s.maxPerHour) return true;
    if (s.maxPerDay !== undefined && (await count(at - DAY_MS)) >= s.maxPerDay) return true;
    return s.maxPerRecipientPerDay !== undefined && (await count(at - DAY_MS, recipient)) >= s.maxPerRecipientPerDay;
  }

  async function decimalsOf(t: Transfer): Promise<number | undefined> {
    const key = `${t.tokenOriginNetwork}:${t.tokenAddress.toLowerCase()}`;
    const known = decimals.get(key);
    if (known !== undefined) return known;
    const read = await deps.decimals(t);
    if (read !== undefined) decimals.set(key, read);
    return read;
  }

  return {
    /** The switch is on. */
    on: (): boolean => deps.enabled(),

    /**
 * Whether the worker may claim this row, by these guards in order: an EVM wallet the page or the API recorded, a mapped token the book has not stopped, an amount worth the claim, the caps.
 * Returns null when it may (the key's balance, the gas bounds and the simulation come next, `affordable`), "out_of_scope" for a row that is none of its business, or the reason it was left (already counted). A read that fails leaves the row to its person.
 */
    async eligible(t: Transfer): Promise<null | "out_of_scope" | SkipReason> {
      // A row out of scope is none of this file's business, and nothing is counted for it.
      const scope = autoClaimScope(t, deps.romeNetworkId);
      if (scope === "out_of_scope") return scope;
      try {
        if (scope) return skip(t, scope);
        if (await deps.firstClaimIsSenders(t)) return skip(t, "first_claim");
        if (deps.stopped && (await deps.stopped(t))) return skip(t, "stopped");
        const places = await decimalsOf(t);
        if (places === undefined) return skip(t, "no_decimals");
        const worth = worthClaiming(s, { network: t.tokenOriginNetwork, address: t.tokenAddress, amount: BigInt(t.amount), decimals: places });
        if (worth !== "ok") return skip(t, worth);
        if (await overCap(t)) return skip(t, "over_cap");
        return null;
      } catch (e) {
        return skip(t, "unread", { reason: e instanceof Error ? e.message.slice(0, 160) : "error" });
      }
    },

    /** The key can pay for this claim and Rome's price is within the bound: its estimate (a claim that would fail costs nothing and is a skip) at the gas price now, with the finisher's reserve. Null when it can; the reason when not. */
    async affordable(t: Transfer, call: { to: Hex; data: Hex }): Promise<SkipReason | null> {
      try {
        const price = await deps.key.gasPrice();
        if (s.maxGasPrice !== undefined && price > s.maxGasPrice) return skip(t, "gas_price", { gasPrice: price.toString(), max: s.maxGasPrice.toString() });
        let gas: bigint;
        try {
          gas = await deps.key.estimate(call);
        } catch (e) {
          return skip(t, "would_fail", { reason: e instanceof Error ? e.message.slice(0, 160) : "error" });
        }
        if (s.maxGas !== undefined && gas > s.maxGas) return skip(t, "over_gas", { gas: gas.toString(), max: s.maxGas.toString() });
        const need = requiredBalance(gas, price) + deps.reserveWei;
        const have = await deps.key.balance();
        if (have < need) return skip(t, "key_short", { balance: have.toString(), needed: need.toString() });
        return null;
      } catch (e) {
        return skip(t, "unread", { reason: e instanceof Error ? e.message.slice(0, 160) : "error" });
      }
    },

    /** The caps are reached (for a claim the hot key sends whatever Receive says: such a row waits where it is). Counted as the skip it is. */
    async capReached(t: Transfer): Promise<boolean> {
      if (!(await overCap(t))) return false;
      skip(t, "over_cap");
      return true;
    },

    /** Counts a skip decided outside this file (the key is busy, the send failed). */
    skip,

    /** A claim of the hot key was sent (it may still be in the pool): counted by the caps until its stage is written. */
    sent(t: Transfer): void {
      sent++;
      pending.set(t.id, { at: now(), recipient: t.recipientAddress.toLowerCase() });
    },

    /** The stage of that send is written (the store counts it now), or the send is gone without spending gas: the memory lets go of it. */
    settled(id: string): void {
      pending.delete(id);
    },

    /** A row left the worker's care: nothing about its skips is kept. */
    forget(id: string): void {
      for (const reason of SKIP_REASONS) lastLogged.delete(`${id}|${reason}`);
    },

    /** How many things are remembered, for a test. */
    tracked(): number {
      return lastLogged.size + pending.size;
    },

    /** Prometheus text: the skips by reason (a row counts once an hour, like its log line) and the claims sent. */
    metrics(): string {
      const skips = SKIP_REASONS.map((r) => `autoclaim_skipped_total{reason="${r}"} ${skipped[r]}\n`).join("");
      return (
        `# HELP autoclaim_skipped_total Deposits the auto-claim left for their person, by reason (once per row and hour) since start.\n# TYPE autoclaim_skipped_total counter\n${skips}` +
        `# HELP autoclaim_sent_total Deposit claims sent from the hot key since start.\n# TYPE autoclaim_sent_total counter\nautoclaim_sent_total ${sent}\n`
      );
    },
  };
}

export type AutoClaim = ReturnType<typeof createAutoClaim>;
