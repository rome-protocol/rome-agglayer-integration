// What the Add button does: the create-token step the API gives, signed by the connected wallet through the same signers the Bridge
// button uses, then the API is told so it can check the chain and list the token. Knows nothing about wallets or the network.
import type { StepView, TokenEntry } from "../app/api";
import { signStep, stepHooks, type SigningState, type StepSigners } from "../steps/run";
import { requireShownFee } from "../steps/shownFee";
import { RowError, explain, isRejected } from "../wallet/errors";
import type { ErrorView } from "../errors/view";
import { AddError, NOT_ON_CHAIN_YET, type CreateInput } from "./api";

export type AddState =
  | { kind: "idle" }
  | { kind: "preparing" }
  | SigningState
  /** The step is signed: waiting for the chain to show the token, then listing it. */
  | { kind: "confirming" }
  | { kind: "failed"; message: string; /** The same failure with its Details and next steps. */ view: ErrorView; cancelled: boolean }
  | { kind: "added"; token: TokenEntry };

/** What the page hands the Add a token page: the state of an add, and what a click does. */
export interface AddControl {
  state: AddState;
  start(input: AddInput): void;
  reset(): void;
  /** Opens the wallet chooser, on the Solana kind. */
  connect(): void;
}

/** Whether adding is open: the outbound switch, or not known yet. */
export type AddOpen = "open" | "closed" | "unknown";

export interface AddInput { mint: string }

export interface AdderDeps {
  loadSteps(i: CreateInput): Promise<StepView[]>;
  /** The steps still to do (the ones whose skipIf read does not already show them done). */
  todo(steps: StepView[]): Promise<StepView[]>;
  signers: StepSigners;
  record(mint: string): Promise<TokenEntry>;
  wallets(): { evm: string | null; solana: string | null };
  sleep(ms: number): Promise<void>;
  onState(s: AddState): void;
}

/** A create-token step is one call from a wallet; the API owns the steps, and nothing else is signed here. */
const KINDS: StepView["kind"][] = ["evm-tx", "rome-call-from-solana"];
/** The chain can take a moment to show the new token after the wallet's step: asked again for this long. */
const LISTING_TRIES = 8;
const LISTING_WAIT_MS = 1500;


export function createAdder(deps: AdderDeps) {
  let active = false;
  return {
    get active(): boolean { return active; },
    async start(input: AddInput): Promise<void> {
      if (active) return;
      active = true;
      let signed = false;
      try {
        const { evm, solana } = deps.wallets();
        // A Solana wallet is preferred when both are connected.
        const wallet = solana ? { lane: "solana" as const, address: solana } : evm ? { lane: "evm" as const, address: evm } : null;
        if (!wallet) throw new RowError("A20");
        deps.onState({ kind: "preparing" });
        const listed = await deps.loadSteps({ ...wallet, mint: input.mint });
        if (listed.some((s) => !KINDS.includes(s.kind))) throw new RowError("E6b");
        // The add card shows no bridge fee: a step that carries one is refused before anything is signed.
        requireShownFee(listed, null);
        // What already went through on an earlier try is checked again and left out.
        const steps = await deps.todo(listed);
        for (const [i, step] of steps.entries()) {
          const at = { index: i + 1, total: steps.length, label: step.label };
          deps.onState({ kind: "signing", ...at, phase: "ready" });
          const { hooks, stop } = stepHooks(at, deps.onState);
          try {
            await signStep(step, deps.signers, { amount: "0" }, steps.slice(0, i), hooks);
          } finally {
            stop();
          }
        }
        signed = steps.length > 0;
        deps.onState({ kind: "confirming" });
        let token: TokenEntry | null = null;
        for (let n = 1; !token; n++) {
          try {
            token = await deps.record(input.mint);
          } catch (e) {
            if (!(e instanceof AddError) || e.code !== NOT_ON_CHAIN_YET || n >= LISTING_TRIES) throw e;
            await deps.sleep(LISTING_WAIT_MS);
          }
        }
        deps.onState({ kind: "added", token });
      } catch (e) {
        const cancelled = isRejected(e);
        if (!cancelled && !(e instanceof RowError)) console.error(e);
        // Once the wallet has signed, a failure that trying again can clear (the chain does not show the token yet, the listing is down, the network dropped) is a retry case: pressing Add again skips the step and lists it.
        // A refusal of the token itself (not supported, not listed) is explained as it is: it can never succeed.
        const again = signed && (!(e instanceof AddError) || e.code === NOT_ON_CHAIN_YET || e.code === "not_recorded" || e.status >= 500);
        const view = again ? explain(new RowError("B24a", {}, e instanceof AddError ? e.code ?? `status ${e.status}` : null, e instanceof AddError ? undefined : { cause: e })) : explain(e, { where: "add", afterSend: signed });
        deps.onState({ kind: "failed", message: view.message, view, cancelled });
      } finally {
        active = false;
      }
    },
  };
}

export interface BridgeItDeps {
  /** Lists a token the chain has but the list does not carry yet (POST /v1/tokens/added). */
  record(mint: string): Promise<TokenEntry>;
  added(token: TokenEntry): void;
  /** Puts the Bridge tab on this token. */
  open(mint: string): void;
}

/** Bridge it: the Bridge tab with the token selected. A token the chain has but the list does not carry yet is listed first. False when it could not be listed. */
export async function bridgeIt(mint: string, tokens: TokenEntry[] | null, deps: BridgeItDeps): Promise<boolean> {
  if (tokens?.some((t) => t.mint === mint)) { deps.open(mint); return true; }
  try {
    const token = await deps.record(mint);
    deps.added(token);
    deps.open(token.mint);
    return true;
  } catch {
    // Not listed: the Add a token tab stays where it is, and says so.
    return false;
  }
}
