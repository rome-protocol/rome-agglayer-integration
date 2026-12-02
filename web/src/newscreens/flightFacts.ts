// What the "Arriving." panel states about the transfer it follows, taken from the transfer's own record and from what the steps API answers for it. Pure: no React.
import { sayRow } from "../errors/classes";
import type { ChainView, TransferView } from "../app/api";
import { etaOf } from "../app/bridgeModel";
import { ClaimError, type ClaimAnswer } from "../claim/api";
import type { ClaimKind } from "../claim/model";
import { forgetClaimProofs } from "../claim/useClaimProof";
import { elapsedText } from "../setup/model";
import type { ShownFee } from "../steps/shownFee";
import { claimsByHand, endsOf, isTerminal } from "../status/model";
import { aboutText, lamportsText, shortSeconds } from "./model";

/**
 * The address the "to" chip shows: the transfer's own receiver, never the wallet that happens to be connected.
 * A transfer to an EVM chain names its receiver on the record. One to a Solana wallet names only the receiver's Rome address (derived from the wallet's key),
 * so the connected Solana wallet's address is shown only once that wallet is the one the record names. Otherwise there is no address to show (null).
 */
export function receiverShown(t: Pick<TransferView, "recipient">, toSolana: boolean, solanaWallet: string | null, walletIsReceiver: boolean): string | null {
  if (!toSolana) return t.recipient ?? null;
  return solanaWallet !== null && walletIsReceiver ? solanaWallet : null;
}

/** How many steps the Move takes, from the steps API's answer for this transfer; null when it cannot be read (the panel then keeps the one-signature line). */
export async function moveStepCount(load: (id: string, wallet: string) => Promise<Pick<ClaimAnswer, "steps">>, id: string, wallet: string): Promise<number | null> {
  try {
    return (await load(id, wallet)).steps.length;
  } catch {
    return null;
  }
}

/** The fee under Receive as the steps API answers: the text of the line (the amount, or "none" when the Receive carries none) and the whole fee (amount and recipient) a click must find unchanged. */
export interface FeeRead { text: string; fee: ShownFee | null }

/** What reading the fee line came to: the line, "proof_not_ready" (the API holds no proof for the transfer yet, so it has no steps to list), or null (it cannot be read). */
export type FeeOutcome = FeeRead | "proof_not_ready" | null;

async function readOutcome(load: (id: string, wallet: string) => Promise<Pick<ClaimAnswer, "steps">>, id: string, wallet: string): Promise<FeeOutcome> {
  try {
    const receive = (await load(id, wallet)).steps.find((s) => s.kind === "solana-receive");
    if (!receive) return null;
    const fee = receive.fee ? { lamports: receive.fee.lamports, recipient: receive.fee.recipient } : null;
    const text = fee === null ? "none" : lamportsText(fee.lamports);
    return text === null ? null : { text, fee };
  } catch (e) {
    return e instanceof ClaimError && e.code === "proof_not_ready" ? "proof_not_ready" : null;
  }
}

const lineOf = (o: FeeOutcome): FeeRead | null => (o === "proof_not_ready" ? null : o);

/** Reads the fee line for this transfer and wallet; null when it cannot be read. It authorizes nothing: `authorizeReceiveFee` does, once the line is on screen. */
export async function readReceiveFee(load: (id: string, wallet: string) => Promise<Pick<ClaimAnswer, "steps">>, id: string, wallet: string): Promise<FeeRead | null> {
  return lineOf(await readOutcome(load, id, wallet));
}

/** What follows "Bridge fee:" under Receive: the fee's amount, or "none"; null when it cannot be read. */
export async function receiveFee(load: (id: string, wallet: string) => Promise<Pick<ClaimAnswer, "steps">>, id: string, wallet: string): Promise<string | null> {
  return (await readReceiveFee(load, id, wallet))?.text ?? null;
}

/** The fee line of each wallet, as the last transfer of it that answered with steps showed it. */
const fees = new Map<string, FeeRead>();
/** The transfers (wallet and id) the API has answered with steps: their proof is there, so the wallet's fee is theirs too. */
const proven = new Set<string>();
/** The reads in flight, one for each transfer and wallet. */
const probing = new Map<string, Promise<FeeOutcome>>();
/** The fee under each wallet's Receive as the page displayed it (null: none), one entry for each fee line that is on screen. */
const shownReceiveFees = new Map<string, { fee: ShownFee | null }[]>();

/** Called by the fee line of this wallet's Receive once it is on screen: from then on a Receive may sign exactly this fee. Returns what takes it back, called when the line leaves the screen or changes. */
export function authorizeReceiveFee(wallet: string, fee: ShownFee | null): () => void {
  const entry = { fee };
  shownReceiveFees.set(wallet, [...(shownReceiveFees.get(wallet) ?? []), entry]);
  return () => { shownReceiveFees.set(wallet, (shownReceiveFees.get(wallet) ?? []).filter((e) => e !== entry)); };
}

/** The fee the page displayed under this wallet's Receive: undefined while no fee line of it is on screen. */
export const shownReceiveFee = (wallet: string): ShownFee | null | undefined => shownReceiveFees.get(wallet)?.at(-1)?.fee;

/**
 * The fee line for a transfer and wallet. The fee is the same for every transfer of a wallet, so once a transfer has answered with steps the wallet's fee is kept and answers for it.
 * Readiness is the transfer's own: each transfer is read once itself until it answers with steps, and "proof_not_ready" is never taken from another transfer or from the kept fee. An answer that is not known is asked again by the next call.
 */
export function feeOutcomeOfWallet(load: (id: string, wallet: string) => Promise<Pick<ClaimAnswer, "steps">>, id: string, wallet: string): Promise<FeeOutcome> {
  const key = `${wallet}\n${id}`;
  const kept = fees.get(wallet);
  if (kept && proven.has(key)) return Promise.resolve(kept);
  let read = probing.get(key);
  if (!read) {
    read = readOutcome(load, id, wallet);
    probing.set(key, read);
    void read.then((o) => {
      probing.delete(key);
      if (o !== null && o !== "proof_not_ready") { proven.add(key); fees.set(wallet, o); }
    });
  }
  return read;
}

export async function feeOfWallet(load: (id: string, wallet: string) => Promise<Pick<ClaimAnswer, "steps">>, id: string, wallet: string): Promise<FeeRead | null> {
  return lineOf(await feeOutcomeOfWallet(load, id, wallet));
}

/** For the tests: forget what was read. */
export const forgetFees = (): void => { fees.clear(); proven.clear(); probing.clear(); shownReceiveFees.clear(); forgetClaimProofs(); };

/** The line under the button before a click: one signature unless the steps API listed more for a Move. */
export function afterLine(kind: ClaimKind, toSolana: boolean, walletName: string | null, steps: number | null): string {
  const wallet = walletName ?? "your wallet";
  if (kind === "move" && steps !== null && steps > 1) return `${steps} signatures in ${wallet}. Solana fees from your wallet.`;
  return `One signature in ${wallet}. ${toSolana ? "Solana" : "Network"} fee from your wallet.`;
}

/** What a button that cannot be pressed yet says: the proof it waits for, how long that usually takes, how long it has taken, and how far along that is (null: no measured time, so the bar only moves). */
export interface ProofWait {
  button: string;
  /** What the off button says: "Claim opens about 20:15" (the usual time from the record's own time), or "opens when the proof is ready" when the usual time is over or not measured. */
  opens: string;
  line: string; elapsed: string; usual: string; progress: number | null; late: boolean;
  /** "5 min of ≈ 6", or "60 seconds of ≈ 120" when the usual time is under 3 minutes: the time so far (whole minutes, or tens of seconds) and the usual time; null when the usual time is over, not measured, or the record has no time. */
  minutes: { so: number; of: number; unit: "min" | "s" } | null;
}


const BEFORE_CLAIM: readonly TransferView["status"][] = ["sent", "certified", "settled"];

/** A claim into a Rome chain by the person's own EVM wallet (Receive on): the one claim whose proof the page asks the API about before a click. */
export function ownRomeClaim(t: TransferView, chains: ChainView[] | null | undefined, own: { receive: boolean; evm: string | null | undefined }): boolean {
  const { destination } = endsOf(t);
  const dest = destination && !destination.solana ? chains?.find((c) => c.networkId === destination.networkId) : undefined;
  return own.receive && dest?.kind === "rome" && !!own.evm && !!t.recipient && own.evm.toLowerCase() === t.recipient.toLowerCase();
}

/** The time so far and the usual time, in the unit the usual time picks (the one rule for the whole card): under 3 minutes of usual time, seconds to the nearest ten throughout; otherwise whole minutes throughout. `ms`: the time since the send; `eta`: the usual time in seconds. */
function waitUnits(ms: number, eta: number): { so: number; of: number; unit: "min" | "s" } {
  const short = shortSeconds(eta);
  return short !== null ? { so: Math.floor(ms / 10000) * 10, of: short, unit: "s" } : { so: Math.floor(ms / 60000), of: Math.max(1, Math.round(eta / 60)), unit: "min" };
}

/** "Claim opens in about 90 seconds" (usual time under 3 minutes): what is left of the usual time in the same rounding as the bar's "so far of usual", so the two add up; never under 10. From 3 minutes the countdown is as it always was: the time left rounded up to whole minutes, never under 1 ("Claim opens in ~4 min"). */
function opensIn(verb: string, u: { so: number; of: number; unit: "min" | "s" }, msLeft: number): string {
  if (u.unit === "min") return `${verb} opens in ~${Math.max(1, Math.ceil(msLeft / 60000))} min`;
  return `${verb} opens in about ${Math.max(10, u.of - u.so)} seconds`;
}

/**
 * The wait before a claim opens, for a transfer the person claims once its proof is ready (into a Solana wallet, onto a chain claimed by hand, or onto a Rome chain from their own EVM wallet with Receive on); null for any other.
 * `notReady`: the API's own answer that the proof is not ready although the record says ready_to_claim (the bridge service has none yet), which is the wait too.
 * The usual time is the chain's measured one for the direction (the API's etaInSeconds or etaOutSeconds); the time so far runs from the send: the "sent" stage (the source chain's block time), else the record's creation. `now`: milliseconds.
 * One rule for the unit, from the usual time: under 3 minutes, seconds to the nearest ten (never under ten) in the countdown, the bar and the summary, the countdown being the usual time less the time so far as the bar shows it; from 3 minutes, minutes in all of them, the countdown being the time left rounded up to whole minutes.
 */
export function proofWait(t: TransferView, chains: ChainView[] | null | undefined, now: number, own: { receive: boolean; evm: string | null | undefined }, notReady = false): ProofWait | null {
  if (t.stopped || isTerminal(t) || !(notReady || BEFORE_CLAIM.includes(t.status))) return null;
  const { destination } = endsOf(t);
  if (!destination) return null;
  const dest = chains?.find((c) => c.networkId === destination.networkId);
  const mine = ownRomeClaim(t, chains, own);
  // The worker claims this transfer (the API marks it per transfer: ETH over the floor from Ethereum to the person's own wallet, the switch on): before Ready to claim there is no claim to count down to. Any other transfer keeps its countdown (a DAI deposit, ETH below the floor, another chain's deposit: the worker never claims it), and at Ready to claim everything is as it was (the person claims).
  if (mine && t.autoClaim === true && BEFORE_CLAIM.includes(t.status)) return null;
  // With Receive off the worker claims into a Solana wallet and the person only moves it: there is no button to wait for.
  if (!((destination.solana && own.receive) || (!destination.solana && claimsByHand(dest)) || mine)) return null;
  const into = t.direction === "in";
  const l1 = chains?.find((c) => c.networkId === (into ? t.source : t.destination)?.networkId && c.kind !== "rome");
  const eta = etaOf(l1, into ? "toRome" : "fromRome");
  const sent = t.stages?.find((s) => s.status === "sent")?.at;
  const since = Date.parse(sent ?? t.createdAt ?? t.stages?.[0]?.at ?? "");
  const ms = Number.isNaN(since) ? null : Math.max(0, now - since);
  const late = eta !== null && ms !== null && ms > eta * 1000;
  const verb = "Claim";
  const opensAt = eta !== null && ms !== null && !late && !Number.isNaN(since) ? since + eta * 1000 : null;
  const units = eta === null || ms === null ? null : waitUnits(ms, eta);
  return {
    button: `Claim on ${destination.name}`,
    // The countdown is the person's one wait: "Claim opens in about 90 seconds", or "in ~4 min" from 3 minutes (the table's claim-cost line says why, under it).
    opens: opensAt !== null && units !== null ? opensIn(verb, units, opensAt - now) : `${verb} opens when the proof is ready`,
    line: sayRow("B4") ?? "",
    elapsed: ms === null ? "" : elapsedText(ms),
    usual: late ? "Still waiting." : eta === null ? "" : `About ${(aboutText(eta) ?? "").replace("≈ ", "")}.`,
    progress: eta === null || ms === null ? null : Math.min(0.95, ms / (eta * 1000)),
    late,
    minutes: late ? null : units,
  };
}
