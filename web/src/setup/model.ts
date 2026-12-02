// What the setup card and the progress say: the rows, what they cost, who acts. The costs are the API's (the answer's steps), never the page's.
import { formatUnits } from "../app/units";
import type { SetupAnswer, SetupStep, SetupStepId } from "./api";

type Open = Extract<SetupAnswer, { open: true }>;
type Lane = "evm" | "solana";
/** The rows of a setup, one for each thing that happens: the Solana token is made (`begin`), its logo is added (`logo`, only when an image was picked), it is named (`metadata`), the bridge path is opened (`finish`). */
export type RowId = "begin" | "logo" | "name" | "finish";
export interface Row { id: RowId; title: string }

const TITLES: Record<RowId, string> = { begin: "Make the Solana token", logo: "Add the logo", name: "Put the name on Solana", finish: "Open the bridge path" };
/** The short name of a step, as the numbered list says it: "Step 1 of 3: Begin". */
const LABELS: Record<RowId, string> = { begin: "Begin", logo: "Logo", name: "Name it", finish: "Finish" };
export const stepLabel = (i: number, n: number, id: RowId): string => `Step ${i + 1} of ${n}: ${LABELS[id]}`;

export const hasStep = (a: Open, id: SetupStepId): boolean => a.steps.some((s) => s.id === id);

/** Does Solgate's worker send this call? Only when the API says so per step (`by`, with the setup by Solgate on); never assumed from the wallet kind. */
export function solgateSends(a: Open, id: SetupStepId): boolean {
  return a.steps.find((s) => s.id === id)?.by === "solgate";
}
const rowCall = (id: Exclude<RowId, "logo">): SetupStepId => (id === "name" ? "metadata" : id);
/** Does Solgate's worker send this row? The logo is always the wallet's own signature. */
export const solgateSendsRow = (a: Open, id: RowId): boolean => id !== "logo" && solgateSends(a, rowCall(id));

/**
 * The rows to do, in the order the API lists the steps, which is the order they are done in: begin, the name, the bridge path in v1; begin, the bridge path, the name in book mode (factory v2 names only an adapter that is mapped, so the
 * name comes after the finish). A setup already begun has its first row behind it and the API lists only what is left; a setup someone else finished first has its name left, as the one step. The bridge path is always a row, unless the
 * API lists the steps of a setup that is already set up: the wallet signs it, unless the API marks it Solgate's. With an image picked (`logo`) the logo is its own row, right after begin (the adapter is known then) and before the name and
 * the finish; with none, there is no such row. Where the wallet signs the name, the image is therefore on the first token JSON Solana's indexers read; where Solgate's worker sends the name, it is not held for the logo, so the image lands before it only if the person signs the step first.
 */
export function rowsOf(a: Open, logo = false): Row[] {
  // `verify` (factory v8) is not a row: Solgate's attester verifies the token's values ahead of the first row, which waits for it (run.ts doRow).
  const rows: Row[] = a.steps.flatMap((s): Row[] => (s.id === "verify" ? [] : [{ id: s.id === "metadata" ? "name" : s.id, title: TITLES[s.id === "metadata" ? "name" : s.id] }]));
  if (!rows.some((r) => r.id === "finish") && !(a.state === "set_up" && rows.length > 0)) rows.push({ id: "finish", title: TITLES.finish });
  if (logo) rows.splice(rows.findIndex((r) => r.id === "begin") + 1, 0, { id: "logo", title: TITLES.logo });
  return rows;
}

/**
 * The whole journey of a setup, for the numbered list: the rows still to do (`rowsOf`), after the ones the API no longer lists because they are done (a begun setup has no begin, a finished one with only its name left has no begin and no finish). `at` is where
 * the first row to do stands, so a resumed setup opens on its next step with the earlier ones shown as done.
 */
export function journeyOf(a: Open, logo = false): { rows: Row[]; at: number } {
  const todo = rowsOf(a, logo);
  const before = (["begin", "name", "finish"] as const).filter((id) => !todo.some((r) => r.id === id)).map((id): Row => ({ id, title: TITLES[id] }));
  return { rows: [...before, ...todo], at: before.length };
}

const of = (a: Open, ...ids: SetupStepId[]): SetupStep[] => a.steps.filter((s) => ids.includes(s.id));
const usdcOf = (steps: SetupStep[]): number => steps.reduce((sum, s) => sum + (s.by === "solgate" ? 0 : Number(s.romeGasUsdc ?? 0)), 0);
/** A step the wallet signs that the API could not price yet (no estimate of its call): its network fee is not in the total. */
const unpricedOf = (a: Open): boolean => a.steps.some((s) => s.by !== "solgate" && s.id !== "verify" && (a.wallet === "solana" ? s.id !== "finish" && s.sol === undefined : s.romeGasUsdc === undefined));
/** What the wallet itself pays in SOL for these steps: a step Solgate's Rome account pays is not the wallet's. */
const walletSolOf = (steps: SetupStep[]): number => steps.reduce((sum, s) => sum + (s.sol?.paidBy === "wallet" ? s.sol.lamports : 0), 0) / 1e9;

/** The setup fee as the factory has it: base units of its coin (18 places for USDC on Rome, 9 for SOL). Null when there is none. */
export function feeText(a: Open): string | null {
  const fee = a.steps.find((s) => s.id === "begin")?.fee;
  return fee && BigInt(fee.amount) > 0n ? `${formatUnits(BigInt(fee.amount), fee.coin === "USDC" ? 18 : 9, 6)} ${fee.coin}` : null;
}
const feeNumber = (a: Open): number => { const f = a.steps.find((s) => s.id === "begin")?.fee; return f && BigInt(f.amount) > 0n ? Number(formatUnits(BigInt(f.amount), f.coin === "USDC" ? 18 : 9, 9)) : 0; };

/** What a setup costs the paying wallet, in the wallet's coin: an EVM wallet pays USDC (the setup fee and the Rome gas of every step), a Solana wallet pays SOL (the setup fee and the steps it signs; never Rome gas). */
export interface Cost { coin: "USDC" | "SOL"; fee: number; network: number; total: number; /** Some step has no price yet: the network fee is what the priced steps take, and the rest is priced when the wallet reaches the step. */ unpriced: boolean }
export function costOf(a: Open): Cost {
  const solana = a.wallet === "solana";
  const fee = feeNumber(a);
  const network = solana ? walletSolOf(of(a, "begin", "metadata")) : usdcOf(a.steps);
  return { coin: solana ? "SOL" : "USDC", fee, network, total: fee + network, unpriced: unpricedOf(a) };
}

/** USDC to the eye: one place, two when one would show a small figure as nothing. */
export const approxUsdc = (n: number): string => n.toFixed(n < 0.1 ? 2 : 1);
/** SOL to the eye: two places, three when two would show a small figure as nothing. */
export const approxSol = (n: number): string => n.toFixed(n < 0.02 ? 3 : 2);
const approx = (coin: Cost["coin"], n: number): string => (coin === "USDC" ? approxUsdc(n) : approxSol(n));

/** "≈ 1.2 USDC", "≈ 0.15 SOL": the one cost line. */
export function costLine(a: Open): string {
  const c = costOf(a);
  if (c.unpriced) return c.total > 0 ? `≈ ${approx(c.coin, c.total)} ${c.coin} + network fee` : "Network fee at each step";
  return `≈ ${approx(c.coin, c.total)} ${c.coin}`;
}

/** The split behind the cost line, for its tooltip: the setup fee, the network fees, and where they are paid. */
export function costTip(a: Open, rome: string): string {
  const c = costOf(a);
  const fee = feeText(a);
  // The Solana setup relay: Solgate opens the bridge path alone, from the setup fee; the wallet still names the token.
  const sends = solgateSends(a, "metadata") ? "Solgate names the token and opens the bridge path with it" : solgateSends(a, "finish") ? "Solgate opens the bridge path, paid from the setup fee" : null;
  const network = c.unpriced ? "Network fees are priced when you reach each step" : `Network fees about ${c.coin === "USDC" ? approxUsdc(c.network) : approxSol(c.network)} ${c.coin}`;
  return c.coin === "USDC"
    ? [fee && `Setup fee ${fee}`, sends, network, `Paid on ${rome}`].filter(Boolean).join("\n")
    : [fee && `Setup fee ${fee}`, sends, network].filter(Boolean).join("\n");
}

/** How many times the wallet signs: once for each row it does (the rows Solgate sends are not its), the logo's row included. */
export function signaturesOf(a: Open, logo: boolean): number {
  return rowsOf(a, logo).filter((r) => !solgateSendsRow(a, r.id)).length;
}
export const signaturesText = (n: number): string => `${n} signature${n === 1 ? "" : "s"}`;

/** What a row says before it is done: who acts. */
export function nowText(id: RowId, lane: Lane, wallet: string | null, solgate = false): string {
  const who = wallet ?? "your wallet";
  if (id === "logo") return `Sign in ${who}. No network fee`;
  if (solgate) return id === "finish" ? "Solgate does this. Nothing to sign. A few minutes" : "Solgate does this. Nothing to sign";
  if (id === "finish") return `Sign in ${who}. A few minutes`;
  return `Sign in ${who}`;
}

/** What a step has taken so far, as minutes and seconds: "0:07", "2:31". */
export function elapsedText(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
}

/** What the current step says while it works: what is happening, so there is never silent waiting. */
export function stageText(stage: "checking" | "solgate" | "signing" | "signingLogo" | "confirming" | "sending", wallet: string): string {
  switch (stage) {
    case "checking": return "Checking where this step stands.";
    case "signing": return `Confirm in ${wallet}. Then it goes on chain.`;
    case "signingLogo": return `Confirm in ${wallet}.`;
    case "confirming": return "Sent. Waiting for Rome to show it.";
    case "sending": return "Sending the logo.";
    case "solgate": return "Solgate is on it. Nothing to sign.";
  }
}

/** What a done row says it paid, from the answer the setup began with. */
export function doneText(id: RowId, a: Open): string {
  if (id === "logo") return "Added";
  if (solgateSends(a, rowCall(id))) return "Done by Solgate";
  // A Solana wallet cannot send the finish: when it is no longer listed (a resumed setup with only the name left), Solgate's relay sent it.
  if (!hasStep(a, rowCall(id))) return id === "finish" && a.wallet === "solana" ? "Done by Solgate" : "Done";
  if (id === "finish") return "";
  const steps = of(a, id === "begin" ? "begin" : "metadata");
  const fee = id === "begin" ? feeText(a) : null;
  const paid = a.wallet === "solana" ? `≈ ${approxSol(walletSolOf(steps))} SOL paid` : `${usdcOf(steps).toFixed(2)} USDC paid`;
  return fee ? `${fee} fee · ${paid}` : paid;
}

/** The tooltip on what Solana wallets will show, for a token with more places than a Solana token holds (at most 9: a Solana token keeps its supply in a 64-bit number). Null for a token that fits. */
export const decimalsTip = (decimals: number): string | null => (decimals > 9 ? `${decimals} decimals here, 9 on Solana.\nA Solana token holds 9 at most.` : null);
