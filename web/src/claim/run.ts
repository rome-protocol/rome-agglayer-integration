// What a Claim on <chain> or Move to my wallet click does. Knows nothing about wallets or the network: the API call, the signers
// (the same ones the Bridge button uses) and the wallet checks come in, so every path can be tested with mocks.
import type { StepView, TokenEntry, TransferView } from "../app/api";
import { planSteps, signStep, type StepSigners } from "../steps/run";
import { NotPrepared, RowError, TooBigForOne, explain } from "../wallet/errors";
import type { Ctx } from "../errors/explain";
import type { Params } from "../errors/table";
import type { ErrorView } from "../errors/view";
import type { Lane } from "../wallet/controller";
import { ClaimError, type ClaimAnswer } from "./api";
import { wordsOf } from "../errors/explain";
import { depositArrival } from "../bridge/precision";
import { alreadyLine, SAY, sentTo, type ClaimKind, type Track } from "./model";
import { splitReceive } from "./receive";
import { requireShownFee, type ShownFee } from "../steps/shownFee";
import { NOTHING_TO_UPDATE_LINE, updateId, UPDATED_LINE } from "./update";

/** What the button area of one transfer shows. `info` is a plain fact, `error` the existing error style, `done` replaces the button. */
export type ClaimUi =
  | { kind: "idle" }
  /** `noFee`: the Receive went the way that carries no bridge fee (the API's fallback), so the screen says none whatever the amount was. */
  | { kind: "busy"; line: string; noFee?: true }
  | { kind: "info"; line: string; /** The line as a row of the table, with its Details and what to do next. */ view?: ErrorView }
  /** `inRome`: the split Receive claimed to the Rome account and its move failed: the tokens are not in the wallet, whatever the record says. */
  | { kind: "error"; line: string; noFee?: true; view?: ErrorView; inRome?: true }
  /**
 * `track`: a claim the page follows (see model.ts Track). Left out, the line is a plain fact. `link`: a claim's transaction in the destination chain's explorer, or a Receive's in Solana's.
 * `recorded`: the done state came from the API's `recording` answer (no signature of ours): a later read that shows the move still to do takes it back. `inWallet`: a Receive or Move the page saw confirmed, or the API says is complete: the tokens are in the wallet and the page shows the transfer as arrived. `signature`: a Receive's Solana transaction.
 */
  | { kind: "done"; line: string; noFee?: true; track?: Track; link?: string; inWallet?: true; signature?: string; recorded?: true };

export interface ClaimerDeps {
  load(id: string, solanaWallet?: string): Promise<ClaimAnswer>;
  signers: StepSigners;
  /** The fee the page displayed under this wallet's Receive (null: none was shown; undefined: not read yet). A Receive whose fee is not exactly this is not signed (steps/shownFee.ts). */
  shownFee(solanaWallet: string): ShownFee | null | undefined;
  wallets(): { evm: string | null; solana: string | null };
  /** Opens the wallet chooser on one kind of wallet. */
  connect(lane: Lane): void;
  /** Whether this Solana wallet is the receiver the record names. */
  isReceiver(solanaWallet: string, receiver: string): Promise<boolean>;
  onUi(id: string, ui: ClaimUi): void;
  /** The record may have moved on: read it again. */
  refresh(id: string): void;
  /** After a split Receive's move failed (its claim is in the Rome account): the record read until it leaves `ready_to_claim`, so Move shows on this view. Left out, nothing reads it again. */
  settle?(id: string): Promise<TransferView | null>;
  /** After a claim or move was signed: the record once it shows it as landed, or null when it did not in time. Left out, the click ends at "sent" and the list is read once. */
  follow?(id: string, kind: ClaimKind): Promise<TransferView | null>;
  /** The record shows the claim or move as landed. */
  landed?(id: string): void;
  /** A claim's transaction in the destination chain's explorer, or null when the chain lists none. */
  txLink?(t: TransferView, hash: string): string | null;
  /** A Solana transaction (a confirmed Receive) in Solana's explorer, or null when the page does not know it. */
  solanaTxLink?(signature: string): string | null;
  /** Update: the steps for this EVM wallet and token (GET /v1/route?kind=update). */
  loadUpdate?(account: string, token: string): Promise<StepView[]>;
  /** The steps still to do, by the reads the API gave them. Asked only when the steps include the update step, so a plain claim or move makes no such read. */
  todo?(steps: StepView[]): Promise<StepView[]>;
  /** A Receive that did not go as one approval: "two-approvals" (the real message did not fit one transaction) or "two-signature" (it could not be built, so each call was signed on its own, with no fee). The API cannot see either. */
  report?(how: "two-approvals" | "two-signature"): void;
  /** The API's Solana call path, read fresh (the one the signer reads). Receive shows a "1 of 2" count only on the one-signature path, where it is exact. Left out: one-signature. */
  callPath?(): Promise<"one-signature" | "two-signature">;
}

/** The step kinds each action may sign: the API owns the steps, and a claim never runs a Solana step nor a move an EVM one. */
const KINDS: Record<ClaimKind | "update", StepView["kind"][]> = { claim: ["evm-tx"], move: ["rome-call-from-solana", "solana-instructions"], receive: ["rome-call-from-solana", "solana-instructions", "solana-receive"], update: ["evm-tx"] };

/** The step that turns a token's earlier form into the one set up since: first in a move for a token claimed before its setup, alone in an Update. */
const UPDATE_STEP = "migrate-legacy";

/** The steps of this run that the next one waits for: those whose effect the proxy can show (a step with a Rome read). With none, a call is signed as it always was. */
const awaited = (done: StepView[]): StepView[] => done.filter((s) => s.skipIf?.["read"] === "evm-call");

/** What the table's lines may name for a transfer: the chain it lands on and the token. */
const ctxOf = (t: TransferView): Ctx => ({ ...(t.destination?.name ? { chain: t.destination.name } : {}), ...(t.token?.symbol ? { sym: t.token.symbol } : {}) });
const shortOf = (a: string | undefined): string => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a ?? "that address");

/** A failure as the button area shows it: the table's line, with its Details and next steps. */
function errorUi(e: unknown, ctx: Ctx): Extract<ClaimUi, { kind: "error" }> {
  if (!(e instanceof RowError)) console.error(e);
  const view = explain(e, ctx);
  return { kind: "error", line: view.message, view };
}
/** A fact to show where an error would be (connect a wallet, wait for the proof): a row of the table, in the plain style. */
function infoUi(row: "A30" | "B11a" | "B5d", params: Params): Extract<ClaimUi, { kind: "info" }> {
  const view = explain(new RowError(row, params));
  return { kind: "info", line: view.message, view };
}

/** The one place a claim or move click goes. A second click while one is under way does nothing. */
export function createClaimer(deps: ClaimerDeps) {
  let active = false;
  return {
    get active(): boolean { return active; },
    /** Update, for an EVM wallet: the API's update steps for one token, signed in the EVM wallet. The row's state is kept under `updateId`. */
    async update(entry: TokenEntry): Promise<boolean> {
      if (active || !deps.loadUpdate) return false;
      active = true;
      const id = updateId(entry);
      const ui = (u: ClaimUi) => deps.onUi(id, u);
      try {
        const { evm } = deps.wallets();
        if (!evm) { deps.connect("evm"); ui(infoUi("A30", { variant: "kind", kind: "EVM" })); return false; }
        ui({ kind: "busy", line: "Preparing steps…" });
        let steps: StepView[];
        try {
          steps = await deps.loadUpdate(evm, entry.address);
        } catch (e) {
          ui(errorUi(e instanceof ClaimError ? e : new RowError("E6a", {}, wordsOf(e)), {}));
          return false;
        }
        if (steps.some((s) => !KINDS.update.includes(s.kind))) { ui(errorUi(new RowError("E6b"), {})); return false; }
        if (deps.todo) steps = await deps.todo(steps);
        if (steps.length === 0) { ui({ kind: "done", line: NOTHING_TO_UPDATE_LINE }); return true; }
        for (const [i, step] of steps.entries()) {
          ui({ kind: "busy", line: `Approve in your wallet · ${i + 1} of ${steps.length} · ${step.label}` });
          await signStep(step, deps.signers, { amount: "0" });
        }
        ui({ kind: "done", line: UPDATED_LINE });
        deps.refresh(id);
        return true;
      } catch (e) {
        ui(errorUi(e, {}));
        return false;
      } finally {
        active = false;
      }
    },
    async run(t: TransferView, kind: ClaimKind): Promise<void> {
      if (active) return;
      active = true;
      let noFee = false;
      let followed = false;
      let received = false;
      /** The Solana signature of a confirmed Receive, for its line and its link. */
      let signature: string | null = null;
      // A claim whose receipt came back with status 1 is claimed: the line says so, with its transaction, from then on.
      let link: string | null = null;
      const claimed = () => ({ line: SAY.claimedOn(t.destination?.name ?? "the destination"), ...(link ? { link } : {}) });
      const ui = (u: ClaimUi) => deps.onUi(t.id, noFee && (u.kind === "busy" || u.kind === "error" || u.kind === "done") ? { ...u, noFee: true } : u);
      const wrongWallet = (): void => ui(infoUi("B11a", { ...ctxOf(t), short: shortOf(t.recipient) }));
      const ctx = ctxOf(t);
      // A split Receive whose claim landed: the token is in the wallet's Rome account, so a later failure says so, not "nothing was sent".
      let claimedToRome = false;
      let settleAfter = false;
      const failed = (e: unknown) => ui(claimedToRome ? { ...errorUi(e, { ...ctx, movedIn: "claim" }), inRome: true } : errorUi(e, ctx));
      try {
        // A deposit below one Solana unit would mint nothing: Receive, Move and the Claim of an EVM address on a Rome chain refuse it before the steps are asked for or anything is signed.
        if (t.direction === "in") {
          const arrival = depositArrival(t);
          if (arrival.kind === "tooSmall") return ui({ kind: "error", line: arrival.line });
        }
        const { evm, solana } = deps.wallets();
        // A transfer into Rome is claimed by the wallet it was sent to; the wallet may have changed since the button showed.
        // A message is claimed by any wallet (its receiver is a contract), so no wallet is the wrong one.
        const wrongEvm = (): boolean => kind === "claim" && t.direction === "in" && !t.message && !!deps.wallets().evm && !sentTo(t, deps.wallets().evm);
        if (wrongEvm()) return ui(infoUi("A30", { variant: "recipient", short: shortOf(t.recipient) }));
        let wallet: string | undefined;
        if (kind === "move" || kind === "receive") {
          if (!solana) { deps.connect("solana"); return ui(infoUi("A30", { variant: "kind", kind: "Solana", use: kind })); }
          if (!(await deps.isReceiver(solana, t.recipient ?? ""))) return wrongWallet();
          wallet = solana;
        }
        ui({ kind: "busy", line: "Preparing steps…" });
        let answer: ClaimAnswer;
        try {
          answer = await deps.load(t.id, wallet);
        } catch (e) {
          if (!(e instanceof ClaimError)) return ui(errorUi(new RowError("E6a", {}, wordsOf(e)), ctx));
          const view = explain(e, { ...ctx, where: "claim", ...(kind === "receive" ? { variant: "receive" } : {}) });
          if (e.code === "bad_wallet") return wrongWallet();
          // A transfer that is already claimed or complete is a state, not a failure; one with nothing for the person to do, and one whose proof is not posted yet, are facts to wait on.
          if (view.row === "B5b") {
            deps.refresh(t.id);
            return ui(view.params["variant"] === "complete" ? { kind: "done", line: SAY.complete, inWallet: true } : { kind: "done", line: alreadyLine(t) });
          }
          // A Receive or Move that waits for the proof is clicked again by the person: it never opens a wallet prompt nobody asked for.
          if (view.row === "B4" || view.row === "B5c" || view.row === "B5d" || view.row === "B12a") return ui({ kind: "info", line: view.message, view: kind === "receive" || kind === "move" ? { ...view, retry: null, seconds: null } : view });
          return ui({ kind: "error", line: view.message, view });
        }
        if (answer.steps.length === 0) {
          deps.refresh(t.id);
          // The API's state is what the record has not caught up to: complete is arrived ("Arrived"), claimed is claimed and, for a Solana wallet, still to move ("Ready to move."). The row is done, so the button gives way to the line.
          if (answer.state === "complete") return ui({ kind: "done", line: SAY.complete, inWallet: true });
          if (answer.state === "claimed") return ui({ kind: "done", line: alreadyLine(t) });
          // The claim is on the chain and the record has not shown where the tokens are: nothing to sign, and never a Move of tokens this transfer did not bring. The line is a fact; the click is not retried by itself.
          if (answer.state === "recording") return ui({ kind: "done", line: SAY.recording, inWallet: true, recorded: true });
          return ui(infoUi("B5d", {}));
        }
        if (answer.steps.some((s) => !KINDS[kind].includes(s.kind))) return ui(errorUi(new RowError("E6b"), ctx));
        // A Receive's fee is the one the page showed under the button, or nothing is signed. A Move shows no bridge fee, so a Move step that carries one is refused whatever a Receive showed.
        if (wallet !== undefined) requireShownFee(answer.steps, kind === "receive" ? deps.shownFee(wallet) : null);
        // The API's two-signature fallback never carries a fee and the screen says none: one that does is refused, whether it is taken up front or after NotPrepared.
        if (answer.fallback) requireShownFee(answer.fallback, null);
        // A claim needs the EVM wallet only once there is something to sign: "already claimed" shows without one.
        if (kind === "claim" && !evm) { deps.connect("evm"); return ui(infoUi("A30", { variant: "kind", kind: "EVM" })); }
        // A step that went through on an earlier try is not signed again, and a call after it waits for its effect (the one-signature path).
        const steps = deps.todo && answer.steps.some((s) => s.id === UPDATE_STEP) ? await deps.todo(answer.steps) : answer.steps;
        let queue = steps;
        // On the one-signature path a Receive's count is exact. On the two-signature path (the API's call path, or its fallback taken below) a call is more than one wallet prompt, so no count is shown.
        let counted = kind !== "receive";
        if (kind === "receive") {
          const onePath = ((await deps.callPath?.()) ?? "one-signature") === "one-signature";
          const at = steps.findIndex((s) => s.kind === "solana-receive");
          // The API's call path says two-signature: the API's own fallback is taken up front, so the one-signature step is never offered.
          if (!onePath && at >= 0 && answer.fallback?.length) {
            deps.report?.("two-signature");
            noFee = true;
            queue = [...steps.slice(0, at), ...(at > 0 ? answer.fallback.filter((s) => s.id !== "claim") : answer.fallback), ...steps.slice(at + 1)];
          } else counted = onePath;
        }
        // A Move's token account and its transfer go in one transaction when the Solana fold is on (steps/fold.ts); every other step, and every Move with the fold off, is its own prompt as always.
        const folds = kind === "move" ? await planSteps(deps.signers, queue) : null;
        if (folds?.some((g) => g.length > 1)) {
          const amount = { amount: t.amount ?? "0" };
          let shown = 0;
          let total = folds.length;
          let base = 0;
          for (const group of folds) {
            const first = base;
            base += group.length;
            if (group.length > 1) {
              ui({ kind: "busy", line: `Approve in your wallet · ${shown + 1} of ${total} · ${group[group.length - 1]!.label}` });
              const result = await deps.signers.fold!.run(group, amount, awaited(queue.slice(0, first)));
              if (result.folded) { shown += 1; continue; }
              total += group.length - 1;
            }
            for (const [k, step] of group.entries()) {
              shown += 1;
              ui({ kind: "busy", line: `Approve in your wallet · ${shown} of ${total} · ${step.label}` });
              await signStep(step, deps.signers, amount, awaited(queue.slice(0, first + k)));
            }
          }
          queue = []; // every step was signed above
        }
        for (let i = 0; i < queue.length; i++) {
          const step = queue[i]!;
          ui({ kind: "busy", line: `Approve in your wallet · ${counted ? `${i + 1} of ${queue.length} · ` : ""}${step.label}${noFee ? " · Bridge fee: none" : ""}` });
          // The wallet may have changed while the steps loaded or an earlier step was signed: the one that signs is the one the transfer was sent to.
          if (wrongEvm()) return ui(infoUi("A30", { variant: "recipient", short: shortOf(t.recipient) }));
          const earlier = awaited(queue.slice(0, i));
          try {
            const hash = await signStep(step, deps.signers, { amount: t.amount ?? "0" }, earlier);
            if (hash && kind === "claim") link = deps.txLink?.(t, hash) ?? null;
            if (hash && step.kind === "solana-receive") signature = hash;
            if (kind === "receive" && step.id === "claim") claimedToRome = true;
          } catch (e) {
            // A Receive whose real message does not fit, or cannot be built, has signed nothing: it becomes two approvals, or the API's own two-signature fallback (with no fee). The claim is never signed twice.
            const split = e instanceof TooBigForOne && step.kind === "solana-receive" ? splitReceive(step) : null;
            const fallback = e instanceof NotPrepared && step.kind === "solana-receive" ? (i > 0 ? answer.fallback?.filter((s) => s.id !== "claim") : answer.fallback) : undefined;
            if (!split && !fallback?.length) throw e;
            deps.report?.(split ? "two-approvals" : "two-signature");
            // The API's fallback carries no fee: say so before the next prompt. It is the two-signature path, so no count either.
            if (!split) { noFee = true; counted = false; }
            queue = [...queue.slice(0, i), ...(split ?? fallback!), ...queue.slice(i + 1)];
            i--;
          }
        }
        // A claim is claimed once its receipt came back; the record shows it a few seconds later: the page follows the record, and the person can leave meanwhile.
        // A Receive or a Move that came back confirmed is finished: the tokens are in the wallet, and that is what the page says at once (a Receive with its Solana transaction). The record catches up in the background and changes nothing the person sees.
        followed = deps.follow !== undefined && kind === "claim";
        if (kind === "claim") ui({ kind: "done", ...claimed(), ...(followed ? { track: "waiting" as const } : {}) });
        else {
          const sigLink = signature !== null ? deps.solanaTxLink?.(signature) ?? null : null;
          ui({ kind: "done", line: kind === "move" ? SAY.moved : SAY.received, inWallet: true, ...(signature !== null ? { signature } : {}), ...(sigLink ? { link: sigLink } : {}) });
        }
        if (!followed) deps.refresh(t.id);
        received = kind === "receive" || kind === "move";
      } catch (e) {
        failed(e);
        settleAfter = claimedToRome;
      } finally {
        active = false;
      }
      // The split Receive's move failed: the page holds the record it read before the click, so it is read again, and kept read until the worker writes `claimed` (Move then shows here).
      if (settleAfter && deps.settle) {
        deps.refresh(t.id);
        const seen = await deps.settle(t.id).catch(() => null);
        if (seen) deps.refresh(t.id);
      }
      if (followed && deps.follow && kind === "claim") {
        const seen = await deps.follow(t.id, kind).catch(() => null);
        if (seen) {
          ui({ kind: "done", ...claimed(), track: "landed" });
          deps.landed?.(t.id);
        } else {
          ui({ kind: "done", ...claimed(), track: "slow" });
          deps.refresh(t.id);
        }
      }
      // A Receive or Move signed here is read until the record shows it in the wallet, with no line of its own: the lists and the followed transfer no longer poll a transfer that waits for the person, so they are read again then.
      if (received && deps.follow) {
        const seen = await deps.follow(t.id, kind).catch(() => null);
        if (seen) deps.landed?.(t.id);
        else deps.refresh(t.id);
      }
    },
  };
}
