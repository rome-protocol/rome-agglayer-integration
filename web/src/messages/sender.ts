// What the Send message button does: the steps the API builds, signed by the connected wallet through the same signers the Bridge button uses, then the API is told so it follows the message. And what Claim does for a Solana wallet.
// Knows nothing about wallets or the network: the API calls, the signers and the wallets come in, so every path can be tested with mocks.
import type { StepView } from "../app/api";
import { SAY as CLAIM_SAY } from "../claim/model";
import type { ClaimUi } from "../claim/run";
import { PossiblySent, RowError, explain, isRejected } from "../wallet/errors";
import { requireShownFee } from "../steps/shownFee";
import { signStep, stepHooks, type SigningState, type StepSigners } from "../steps/run";
import { ApiFailure } from "../errors/classes";
import { buildView, type ErrorView } from "../errors/view";
import type { MessageView } from "./api";
import type { SendAnswer, SendBody } from "./send";
import { messageView } from "./model";
import { SAY, sendable } from "./sendModel";

/** A line of the page's own for a known refusal: it names what to do, and offers no Reload, Try again or Report, as nothing is wrong with the page. */
const plain = (message: string): ErrorView => ({ ...buildView("E1", {}), message, actions: [], retry: null, reportable: false });

/** The API's refusal of a call that does not fit one v1 transaction of a Solana wallet (backend api/claim.ts assertFitsSolanaWallet). */
const TOO_LARGE_FOR_SOLANA = "message_too_large_for_solana_wallet";

/** The API's refusal of a send, or the wallet's failure, as the line the form shows. */
export function sendFailure(e: unknown, from: string, afterSend: boolean): ErrorView {
  if (e instanceof ApiFailure) {
    if (e.code === "bad_receiver") return plain(SAY.zero);
    if (e.code === TOO_LARGE_FOR_SOLANA) return plain(SAY.tooBigForSolana);
    if (e.code === "send_would_fail") return messageView(explain(new RowError("B7b", { chain: from }, e.apiMessage)));
    // A paused bridge is said in the API's own words (api/bridgepause.ts).
    if (e.code === "bridge_paused") return { ...explain(e), message: e.apiMessage, actions: [] };
  }
  return messageView(explain(e, { afterSend, chain: from }));
}

export type SendState =
  | { kind: "idle" }
  | { kind: "preparing" }
  | SigningState
  /** The send is on the chain and the API is being told. */
  | { kind: "recording" }
  | { kind: "failed"; message: string; view: ErrorView; cancelled: boolean; /** The send had landed before this went wrong: it is not offered again. */ sent: boolean; link?: string }
  /** `recorded`: the API has the message, so it shows in the list. */
  | { kind: "sent"; recorded: boolean; messages: MessageView[]; link?: string };

export interface SendInput {
  /** The sending wallet's address, and whether it is a Solana wallet. */
  wallet: string;
  solana: boolean;
  from: { networkId: number; name: string };
  to: { networkId: number; name: string };
  /** The contract on `to` that reads the message. */
  contract: string;
  data: string;
}

export interface SenderDeps {
  load(body: SendBody): Promise<SendAnswer>;
  signers: StepSigners;
  record(i: { networkId: number; txHash: string; solanaWallet?: string | null }): Promise<MessageView[] | null>;
  txLink?(networkId: number, hash: string): string | null;
  /** The facts the API says about a send, as a line to show while the wallet is asked (a receiver with no code). */
  note?(warnings: readonly string[], to: string): void;
  onState(s: SendState): void;
}

export function createMessageSender(deps: SenderDeps) {
  let active = false;
  return {
    get active(): boolean { return active; },
    async start(i: SendInput): Promise<void> {
      if (active) return;
      active = true;
      let sent = false;
      let possibly = false;
      let link: string | null = null;
      try {
        deps.onState({ kind: "preparing" });
        const answer = await deps.load({ from: i.from.networkId, to: i.to.networkId, receiver: i.contract, data: i.data, wallet: i.wallet });
        if (!sendable(answer.steps, i.solana)) throw new RowError("E6b");
        // A message send carries no bridge fee: a step that does is refused before anything is signed.
        requireShownFee(answer.steps, null);
        if (answer.warnings?.length) deps.note?.(answer.warnings, i.to.name);
        let hash: string | null = null;
        for (const [k, step] of answer.steps.entries()) {
          const at = { index: k + 1, total: answer.steps.length, label: step.label };
          deps.onState({ kind: "signing", ...at, phase: "ready" });
          const { hooks, stop } = stepHooks(at, deps.onState);
          try {
            hash = await signStep(step, deps.signers, { amount: "0" }, answer.steps.slice(0, k), hooks, i.solana ? undefined : i.wallet);
          } catch (e) {
            // A send the wallet hashed and the chain did not confirm may have landed: it is recorded all the same.
            if (!(e instanceof PossiblySent)) throw e;
            hash = e.hash;
            possibly = true;
          } finally {
            stop();
          }
          if (k === answer.steps.length - 1) sent = true;
        }
        if (!hash) throw new RowError(possibly ? "A13" : "E8");
        link = deps.txLink?.(i.from.networkId, hash) ?? null;
        deps.onState({ kind: "recording" });
        const messages = await deps.record({ networkId: i.from.networkId, txHash: hash, ...(i.solana ? { solanaWallet: i.wallet } : {}) });
        // A send the wallet hashed with no receipt, and the API has no record of it: it may never have landed (dropped, or failed on the chain). It is never said as sent, as the Bridge's A13.
        if (possibly && messages === null) throw new RowError("A13");
        deps.onState({ kind: "sent", recorded: messages !== null && messages.length > 0, messages: messages ?? [], ...(link ? { link } : {}) });
      } catch (e) {
        const cancelled = isRejected(e);
        if (!cancelled && !(e instanceof RowError) && !(e instanceof ApiFailure)) console.error(e);
        const view = sendFailure(e, i.from.name, sent || possibly);
        deps.onState({ kind: "failed", message: view.message, view, cancelled, sent: sent || possibly, ...(link ? { link } : {}) });
      } finally {
        active = false;
      }
    },
  };
}

export interface SolanaClaimDeps {
  load(id: string, solanaWallet: string): Promise<{ steps: StepView[]; message?: string }>;
  signers: StepSigners;
  wallets(): { evm: string | null; solana: string | null };
  txLink?(networkId: number, hash: string): string | null;
  onUi(id: string, ui: ClaimUi): void;
}

/** One message's Claim from a Solana wallet: the claim step the API builds for it (the same call, sent through the Solana path on Rome), signed in one v1 transaction. */
export function createSolanaClaimer(deps: SolanaClaimDeps) {
  let active = false;
  return {
    get active(): boolean { return active; },
    async run(m: { id: string; destination: { networkId: number; name: string } }): Promise<void> {
      if (active) return;
      active = true;
      const ui = (u: ClaimUi) => deps.onUi(m.id, u);
      const chain = m.destination.name;
      try {
        const solana = deps.wallets().solana;
        if (!solana) throw new RowError("A21");
        ui({ kind: "busy", line: CLAIM_SAY.checking });
        const answer = await deps.load(m.id, solana);
        if (answer.steps.length === 0) return ui({ kind: "done", line: CLAIM_SAY.alreadyArrivedOn(chain) });
        if (answer.steps.some((s) => s.kind !== "rome-call-from-solana")) throw new RowError("E6b");
        requireShownFee(answer.steps, null);
        let hash: string | null = null;
        for (const [k, step] of answer.steps.entries()) {
          ui({ kind: "busy", line: `Approve in your wallet · ${k + 1} of ${answer.steps.length} · ${step.label}` });
          hash = await signStep(step, deps.signers, { amount: "0" }, answer.steps.slice(0, k));
        }
        const link = hash ? deps.txLink?.(m.destination.networkId, hash) ?? null : null;
        ui({ kind: "done", line: CLAIM_SAY.claimedOn(chain), track: "waiting", ...(link ? { link } : {}) });
      } catch (e) {
        if (!(e instanceof RowError) && !(e instanceof ApiFailure) && !isRejected(e)) console.error(e);
        if (e instanceof ApiFailure && e.code === TOO_LARGE_FOR_SOLANA) {
          const line = plain(SAY.claimNeedsEvm(chain));
          return ui({ kind: "error", line: line.message, view: line });
        }
        const view = explain(e, { where: "claim", chain });
        ui({ kind: "error", line: view.message, view });
      } finally {
        active = false;
      }
    },
  };
}
