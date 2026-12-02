// Token-account repair (AGGLAYER_ATA_REPAIR). Rome's cached account creation refuses a token-account address that holds lamports and no data (anyone can send lamports to
// the address a claim or a send will need), where Solana's real Associated Token Account program adopts it. So before a claim to a Rome recipient is offered, and before an out-leg quote is
// built, the account is read, and a blocked one is made by one transaction of the real program, paid by the service key. Any read or send that fails stops the step (fail closed).
import { createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { Keypair, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { ApiError } from "../api/errors.js";
import { scrub } from "../text.js";
import type { SolanaAccount } from "./reader.js";

/** What sits at a token-account address: the account itself, nothing, or lamports with no data (blocked). */
export type AccountState = "token" | "missing" | "blocked";

/** Reads the state; an account that is none of the three is unexpected and is thrown, never guessed at. */
export function accountStateOf(account: SolanaAccount | null, tokenProgram: string): AccountState {
  if (account === null) return "missing";
  if (account.owner === tokenProgram) return "token";
  if (account.owner === SystemProgram.programId.toBase58() && account.data.length === 0) return "blocked";
  throw new Error("the token account address holds an account of another kind");
}

export interface AtaRepairDeps {
  /** The account at a Solana address (null when none); a failed read is thrown. */
  account(address: string): Promise<SolanaAccount | null>;
  /** The paying key, read once from the secret store and kept in memory. A failed read is thrown and tried again next time. */
  payer(): Promise<Keypair>;
  /** Sends the instruction as one Solana transaction signed by the payer, and returns once it is confirmed. */
  send(instruction: TransactionInstruction, payer: Keypair): Promise<void>;
  /** The least time between two repairs of one address (ms), and the most repairs in `windowMs`, all addresses together. */
  addressCooldownMs: number;
  maxPerWindow: number;
  windowMs: number;
  now?: () => number;
  log: (event: string, fields?: Record<string, unknown>) => void;
}

export interface AtaRepairCounts {
  blocked: number;
  repaired: number;
  /** Accounts made ahead of need (a new canonical adapter's escrow and pass-through account). */
  provisioned: number;
  failed: number;
  /** Repairs refused for the per-address cooldown or the hourly budget. */
  limited: number;
  /** Of those, the refusals because the hourly budget of all addresses was used up: the one an alert watches (/readyz `ataRepair.capped`, above 0). */
  capped: number;
}

/** An address for a log line: the ends only. */
const masked = (address: string): string => `${address.slice(0, 4)}...${address.slice(-4)}`;

export function createAtaRepair(deps: AtaRepairDeps) {
  const now = deps.now ?? Date.now;
  const lastTry = new Map<string, number>();
  const window: number[] = [];
  const inFlight = new Map<string, Promise<void>>();
  const counts: AtaRepairCounts = { blocked: 0, repaired: 0, provisioned: 0, failed: 0, limited: 0, capped: 0 };

  /** The repair itself, after the checks: one transaction, then the account is read again and must be the token account. */
  async function repair(address: string, mint: string, owner: string, tokenProgram: string): Promise<void> {
    const t = now();
    while (window.length && (window[0] as number) <= t - deps.windowMs) window.shift();
    const last = lastTry.get(address);
    const cooling = last !== undefined && t - last < deps.addressCooldownMs;
    const capped = window.length >= deps.maxPerWindow;
    if (cooling || capped) {
      // A repair of this address that finished since the read this request started from has fixed it: nothing is left to hold back.
      if (cooling && !capped && accountStateOf(await deps.account(address), tokenProgram) === "token") return;
      counts.limited += 1;
      if (capped) {
        counts.capped += 1;
        deps.log("token account repair cap reached", { address: masked(address), maxPerWindow: deps.maxPerWindow });
      } else {
        deps.log("token account repair held back", { address: masked(address) });
      }
      throw new ApiError(429, "account_repair_busy", "Your account is being prepared. Try again in a few minutes.");
    }
    lastTry.set(address, t);
    window.push(t);
    counts.blocked += 1;
    await make(address, mint, owner, tokenProgram, "repair");
  }

  /** One transaction of the real program's `CreateIdempotent`, then the account is read again and must be the token account. A failure is counted, logged without the secret, and thrown as a fixed sentence. */
  async function make(address: string, mint: string, owner: string, tokenProgram: string, what: "repair" | "provision"): Promise<void> {
    try {
      const payer = await deps.payer();
      await deps.send(createAssociatedTokenAccountIdempotentInstruction(payer.publicKey, new PublicKey(address), new PublicKey(owner), new PublicKey(mint), new PublicKey(tokenProgram)), payer);
      if (accountStateOf(await deps.account(address), tokenProgram) !== "token") throw new Error(`the account is not a token account after the ${what}`);
    } catch (e) {
      counts.failed += 1;
      deps.log(`token account ${what} failed`, { address: masked(address), reason: scrub(e) });
      throw new ApiError(503, "account_repair_failed", "We could not prepare your account just now. Try again shortly.");
    }
    if (what === "repair") counts.repaired += 1;
    else counts.provisioned += 1;
    deps.log(`token account ${what === "repair" ? "repaired" : "provisioned"}`, { address: masked(address) });
  }

  return {
    /**
 * Makes sure the token account `address` (the associated account of `owner` for `mint` under `tokenProgram`) is not blocked. It exists: nothing. Nothing there: nothing (Rome's own creation will make it). Blocked:
 * the repair, rate-limited per address and overall. A failed read, an unexpected account or a failed repair throws, so no step is offered.
 */
    async ensure(a: { address: string; mint: string; owner: string; programId: string }): Promise<AccountState> {
      const state = accountStateOf(await deps.account(a.address), a.programId);
      if (state !== "blocked") return state;
      const running = inFlight.get(a.address) ?? repair(a.address, a.mint, a.owner, a.programId).finally(() => inFlight.delete(a.address));
      inFlight.set(a.address, running);
      await running;
      return "token";
    },
    /**
 * Makes the token account `address` exist as a token account before anyone needs it (a new canonical adapter's wrapper escrow, its pass-through account): one that is missing or blocked is made by the real program. One that
 * exists: nothing. Not limited by the per-address cooldown or the hourly budget (they guard the repairs a stranger can ask for; a setup is made once). A failed read, an unexpected account or a failed send throws.
 */
    async provision(a: { address: string; mint: string; owner: string; programId: string }): Promise<void> {
      if (accountStateOf(await deps.account(a.address), a.programId) === "token") return;
      const running = inFlight.get(a.address) ?? make(a.address, a.mint, a.owner, a.programId, "provision").finally(() => inFlight.delete(a.address));
      inFlight.set(a.address, running);
      await running;
    },
    /** The counts since the process started, for /readyz. */
    counts: (): AtaRepairCounts => ({ ...counts }),
  };
}

export type AtaRepair = ReturnType<typeof createAtaRepair>;
