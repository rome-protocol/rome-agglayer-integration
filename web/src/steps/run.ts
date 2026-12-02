// Runs the quote's steps in order, each in the wallet that signs it, and tells the API about the send. This file knows nothing
// about wallets or the network: the signers, the quote and the record call come in, so every path can be tested with mocks.
import type { QuoteView, StepView, TransferView } from "../app/api";
import { PossiblySent, RowError, explain, isRejected } from "../wallet/errors";
import { sayRow } from "../errors/classes";
import type { ErrorView } from "../errors/view";
import type { StepHooks } from "../wallet/hooks";
import type { RecordInput } from "./record";
import { isPlanOf, singly } from "./fold";
import { requireShownFee, type ShownFee } from "./shownFee";
import type { Params } from "../errors/table";
import { fmtAmount } from "../app/format";
import { formatUnits } from "../app/units";

export type { StepHooks };

/** What the fresh quote tells a failure line: the token, the sending chain's gas coin and the gas the quote priced. A figure the quote lacks is left out, so the line reads as its plain form. */
export function quoteFacts(q: QuoteView): Params {
  const p: Params = {};
  if (q.token.symbol) p.sym = q.token.symbol;
  if (/^\d+$/.test(q.amount) && q.token.decimals !== null) {
    const amt = fmtAmount(formatUnits(BigInt(q.amount), q.token.decimals, q.token.decimals));
    if (/^\d/.test(amt) && amt !== "0") p.amt = amt;
  }
  const g = q.sourceGas;
  if (g?.symbol) {
    p.native = g.symbol;
    if (/^\d+$/.test(g.cost)) {
      const est = fmtAmount(formatUnits(BigInt(g.cost), 18, 18));
      if (/^\d/.test(est) && est !== "0") p.est = est;
    }
  }
  return p;
}

/** A step under way: its place, and where in it the page is. Shared by the Bridge and the Add a token button. */
export interface SigningState { kind: "signing"; index: number; total: number; label: string; phase: "ready" | "wallet" | "sending"; slow?: true; again?: true; flagged?: true }

/** What the Bridge button area shows. */
export type RunState =
  | { kind: "idle" }
  /** Getting fresh steps before the first prompt. */
  | { kind: "preparing" }
  /**
 * A step under way. `phase`: getting it ready (the page's own reads, nothing asked of the wallet), the wallet asked (a request is open in it), or sending
 * what the wallet signed. `slow`: the wallet has been asked for a while and has not answered.
 */
  | SigningState
  /** The send has landed (or may have) and the API is being told: no wallet prompt is open. */
  | { kind: "recording" }
  /** `sent`: the send had landed before this went wrong, so the form must not offer it again. */
  | { kind: "failed"; message: string; /** The same failure with its Details and next steps. */ view: ErrorView; cancelled: boolean; sent: boolean; /** The send in its chain's explorer, when the send has a hash and the chain lists one. */ link?: string }
  | { kind: "sent"; transfer: TransferView };

/** The line of a cancel, for a screen with no wallet name to give. */
export const CANCELLED = sayRow("A1") ?? "";

/** How long a wallet may be asked before the page says it has not opened the request (the request itself is kept). */
export const WALLET_SLOW_MS = 30_000;

/**
 * The hooks a step's signer calls as it asks the wallet: the page says "Confirm in your wallet" from the moment the wallet is asked, "Sending" once it has signed,
 * and says plainly if the wallet has not opened its request in about 30 s (the request is kept). `stop` clears the timer when the step ends, however it ends.
 */
export function stepHooks(at: { index: number; total: number; label: string }, show: (s: SigningState) => void, onHash?: (hash: string) => void): { hooks: StepHooks; stop(): void } {
  const base = { kind: "signing", index: at.index, total: at.total, label: at.label } as const;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => { if (timer !== null) clearTimeout(timer); timer = null; };
  return {
    stop,
    hooks: {
      walletAsked(again, flagged) {
        stop();
        const more = again ? { again: true as const } : flagged ? { flagged: true as const } : {};
        show({ ...base, phase: "wallet", ...more });
        timer = setTimeout(() => { timer = null; show({ ...base, phase: "wallet", slow: true, ...more }); }, WALLET_SLOW_MS);
      },
      walletAnswered() {
        stop();
        show({ ...base, phase: "sending" });
      },
      ...(onHash ? { hashed: onHash } : {}),
    },
  };
}

/** One signer per kind of step. The ones that send a transaction on Rome or an AggLayer chain give back its EVM hash once it succeeded. */
export interface StepSigners {
  /** `from`: the EVM account the run began with; the signer stops when the wallet is on another one. */
  evmTx(step: StepView, hooks?: StepHooks, from?: string): Promise<string>;
  /** `earlier`: the steps of this run that came before it, for a signer that must wait for their effect before it builds the call. `hooks`: tell the page when the wallet is asked. */
  romeCall(step: StepView, earlier?: StepView[], hooks?: StepHooks): Promise<string>;
  solanaInstructions(step: StepView, quote: { amount: string }, hooks?: StepHooks): Promise<void>;
  /** Receive: the claim, the move and the fee in one v1 transaction. Gives the Solana signature of the confirmed transaction. Throws TooBigForOne or NotPrepared, with nothing signed, when the real message does not fit or cannot be built. */
  solanaReceive?(step: StepView, hooks?: StepHooks): Promise<string | void>;
  /** The Solana fold: steps one transaction can carry are signed together. */
  fold?: StepFold;
}

/** What a signed group gives back: `folded: false` when it was refused before the wallet was asked (nothing signed), else the EVM hash of its last Rome call. */
export type GroupResult = { folded: false } | { folded: true; hash: string | null };

/**
 * Steps one Solana transaction can carry together (the Solana fold, AGGLAYER_SOLANA_FOLD). Left out, or planning every step on its own, a run is exactly what it was.
 */
export interface StepFold {
  /** The steps in groups of consecutive steps (planFold), or each on its own when the fold is off for this wallet or this call path. Never signs anything. */
  plan(steps: StepView[]): Promise<StepView[][]>;
  /** Signs a group of more than one step as ONE transaction. `earlier`: the steps of this run ahead of the group. Gives `folded: false` when the fold was refused before the wallet was asked. */
  run(group: StepView[], quote: { amount: string }, earlier: StepView[], hooks?: StepHooks): Promise<GroupResult>;
}

/** The plan of a run's steps: from the signer's fold, checked, or every step on its own when there is none, it throws, or it is not a plan of these steps. */
export async function planSteps(s: StepSigners, steps: StepView[]): Promise<StepView[][]> {
  if (!s.fold) return singly(steps);
  try {
    const plan = await s.fold.plan(steps);
    return isPlanOf(plan, steps) ? plan : singly(steps);
  } catch {
    return singly(steps);
  }
}

export interface RunDeps {
  /** A fresh quote, with the steps still to do. Throws with a plain line when there is none. */
  requote(): Promise<QuoteView>;
  /** The fee of the quote the page displayed (null: none was shown). A step whose fee is not exactly this is not signed (steps/shownFee.ts). */
  shownFee(): ShownFee | null | undefined;
  /** The steps still to do: the ones whose skipIf read does not already show them done. Never throws. */
  todo(steps: StepView[]): Promise<StepView[]>;
  signers: StepSigners;
  record(i: RecordInput): Promise<TransferView>;
  /** Writes the send down as soon as the wallet gives its hash, so a tab closed during the receipt wait keeps it. Dropped again with `forget` when the send is known to have failed. */
  remember?(i: RecordInput): void;
  forget?(i: RecordInput): void;
  /** The send's page in the explorer of the chain it was sent on, or null when that chain lists none. */
  txLink?(networkId: number, hash: string): string | null;
  wallets(): RecordInput["wallets"];
  onState(s: RunState): void;
}

/** Signs one step with the signer for its kind. Returns the EVM hash when the kind has one; a Receive gives its Solana signature (base58), the one hash it has. */
export async function signStep(step: StepView, s: StepSigners, quote: { amount: string }, earlier: StepView[] = [], hooks?: StepHooks, from?: string): Promise<string | null> {
  switch (step.kind) {
    case "evm-tx": return from ? s.evmTx(step, hooks, from) : hooks ? s.evmTx(step, hooks) : s.evmTx(step);
    case "rome-call-from-solana": return hooks ? s.romeCall(step, earlier, hooks) : earlier.length > 0 ? s.romeCall(step, earlier) : s.romeCall(step);
    case "solana-instructions": await (hooks ? s.solanaInstructions(step, { amount: quote.amount }, hooks) : s.solanaInstructions(step, { amount: quote.amount })); return null;
    case "solana-receive":
      if (!s.solanaReceive) throw new RowError("A45b");
      return (await (hooks ? s.solanaReceive(step, hooks) : s.solanaReceive(step))) ?? null;
    default: throw new RowError("A45b");
  }
}

/** The one place a Bridge click goes. A second click while one is under way does nothing. */
export function createRunner(deps: RunDeps) {
  let active = false;
  return {
    get active(): boolean { return active; },
    async start(): Promise<void> {
      if (active) return;
      active = true;
      let sent = false;
      /** The send has a hash but no receipt yet: it may have landed. */
      let possibly = false;
      /** The fund-move step has landed: the whole amount is in the wallet's Rome account, whatever the later steps do. */
      let fundMoved = false;
      /** The step under way, for the console line of a failure. */
      let underway: string | null = null;
      /** The chain of the step under way, for the line of a failure. */
      let underwayChain: string | undefined;
      /** What the fresh quote knows (the token, the gas coin and its estimate), for the line of a failure. */
      let known: Params = {};
      /** The send in the explorer, once it has a hash. */
      let link: string | null = null;
      // The wallets as they were when the Bridge was clicked: an EVM step is signed by this account, and the send is recorded under these.
      const wallets = deps.wallets();
      try {
        deps.onState({ kind: "preparing" });
        const quote = await deps.requote();
        known = quoteFacts(quote);
        const listed = quote.steps ?? [];
        if (!listed.some((s) => s.id === "send")) throw new RowError("E6b");
        // The fee a step carries is the one the page showed, or nothing is signed.
        requireShownFee(listed, deps.shownFee());
        // The quote can be 30 seconds old: what already went through on an earlier try is checked again and left out.
        const steps = await deps.todo(listed);
        let hash: string | null = null;
        // Steps one Solana transaction can carry together are a group (the fold, when its switch is on); with none, every step is its own group and the run is as it always was.
        const groups = await planSteps(deps.signers, steps);
        /** The prompts so far, and how many there will be: a group refused before the wallet is asked becomes its steps, one prompt each. */
        let shown = 0;
        let total = groups.length;
        let base = 0;
        for (const group of groups) {
          const first = base;
          base += group.length;
          const hasSend = group.some((s) => s.id === "send");
          if (group.length > 1) {
            underway = group.map((s) => s.id).join("+");
            underwayChain = group[group.length - 1]!.chain;
            const at = { index: shown + 1, total, label: group[group.length - 1]!.label };
            deps.onState({ kind: "signing", ...at, phase: "ready" });
            const { hooks, stop } = stepHooks(at, deps.onState);
            let result: GroupResult;
            try {
              result = await deps.signers.fold!.run(group, quote, steps.slice(0, first), hooks);
            } catch (e) {
              if (!hasSend || !(e instanceof PossiblySent)) throw e;
              result = { folded: true, hash: e.hash };
              possibly = true;
            } finally {
              stop();
            }
            if (result.folded) {
              shown += 1;
              if (group.some((s) => s.id === "fund-move")) fundMoved = true;
              if (hasSend) { hash = result.hash; sent = true; }
              continue;
            }
            total += group.length - 1;
          }
          for (const [k, step] of group.entries()) {
            underway = step.id;
            underwayChain = step.chain;
            shown += 1;
            const at = { index: shown, total, label: step.label };
            deps.onState({ kind: "signing", ...at, phase: "ready" });
            let written: RecordInput | null = null;
            const { hooks, stop } = stepHooks(at, deps.onState, step.id === "send" && deps.remember ? (txHash) => { written = { networkId: quote.source.networkId, txHash, wallets }; deps.remember!(written); } : undefined);
            let done: string | null;
            try {
              done = await signStep(step, deps.signers, quote, steps.slice(0, first + k), hooks, wallets.evm ?? undefined);
            } catch (e) {
              // A send the wallet hashed and the chain then refused is not kept for later; one that may have landed is.
              if (written && !(e instanceof PossiblySent)) deps.forget?.(written);
              if (step.id !== "send" || !(e instanceof PossiblySent)) throw e;
              done = e.hash;
              possibly = true;
            } finally {
              stop();
            }
            if (step.id === "fund-move") fundMoved = true;
            if (step.id === "send") { hash = done; sent = true; }
          }
        }
        underway = "recording";
        if (!hash) throw new RowError(possibly ? "A13" : "E8");
        link = deps.txLink?.(quote.source.networkId, hash) ?? null;
        deps.onState({ kind: "recording" });
        let transfer: TransferView;
        try {
          transfer = await deps.record({ networkId: quote.source.networkId, txHash: hash, wallets });
        } catch (e) {
          // With no receipt it is not known that the tokens left: say so, and not "not a bridge send" or "were sent".
          throw possibly ? new RowError("A13") : e;
        }
        deps.onState({ kind: "sent", transfer });
      } catch (e) {
        const cancelled = isRejected(e);
        // The real error goes to the console with the id of the step it came from; the screen gets the plain line, and Details holds the codes.
        if (!cancelled) console.error(underway ? `Step ${underway} failed:` : "The bridge failed before its first step:", e);
        const view = explain(e, { afterSend: sent || possibly, ...(fundMoved ? { movedIn: "fund" as const } : {}), ...known, ...(underwayChain ? { chain: underwayChain } : {}) });
        deps.onState({ kind: "failed", message: view.message, view, cancelled, sent, ...(link && sent ? { link } : {}) });
      } finally {
        active = false;
      }
    },
  };
}
