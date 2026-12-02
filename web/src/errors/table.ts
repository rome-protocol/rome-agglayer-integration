// The ONE table of what the page says when something goes wrong: the main line of every cause, whichever screen meets it. Codes, and the words of a wallet or a chain,
// never go in a line here: they travel in `Details` (view.ts). A line is a template: {wallet}, {chain}, {sym}... are filled from what the page knows (params.ts).
// `retry` is set only where trying again can work ("manual": a Retry button; "auto": the page tries again by itself and counts down). A fixed refusal has none.
import type { RowId } from "./rows";

export type Group = "A" | "B" | "C" | "D" | "E";
export type Retry = "manual" | "auto";
/** A next step beside the line. Retry is not here: it is `retry`. The host wires the ones it can do; Report is a hook the host fills. */
export type Action =
  | "connect-evm" | "connect-solana" | "choose-wallet" | "switch-chain" | "add-chain" | "copy-network" | "copy-address"
  | "open-activity" | "explorer" | "reload" | "report" | "sign-again" | "use-amount" | "review-fee" | "setup-token" | "view-asset"
  | "start-again" | "continue-setup" | "open-transfer" | "send-to-origin";

/** What a template may name. All strings; a missing one reads as its plain stand-in (params.ts). */
export type Params = Partial<Record<
  | "wallet" | "walletA" | "walletB" | "chain" | "rome" | "origin" | "sym" | "listed" | "short" | "kind" | "native" | "est" | "bal" | "held" | "min" | "max" | "unit" | "rounded"
  | "amt" | "reports" | "due" | "time" | "d" | "fee" | "step" | "account" | "n" | "variant" | "use" | "cause" | "reason" | "size" | "sent", string>>;

type Say = string | null | ((p: Params) => string | null);

export interface Entry { group: Group; say: Say; retry?: Retry; /** Retry is drawn only when this says so (a row whose variants differ: a 5xx can clear, a 4xx cannot). */ retryWhen?: (p: Params) => boolean; actions?: readonly Action[] }

/** The ten lines several causes share, word for word. */
export const SHARED = {
  CANCEL: "You cancelled in {wallet}. Nothing was sent.",
  NOTHING_SENT: "Nothing was sent.",
  FEE_ONLY: "Your {sym} did not move; only the network fee was spent.",
  SAFE_IN_BRIDGE: "Your tokens are safe in the bridge.",
  CHECK_WALLET: "Check {wallet} before trying again.",
  SOLGATE_BUSY: "Solgate is busy. Try again in a minute.",
  SOLGATE_DOWN: "Solgate is unavailable. Try again in a minute.",
  CHAIN_DOWN: "{chain} is not responding. Try again shortly.",
  OFFLINE: "You are offline. Reconnect, then try again.",
  PAGE_BUG: "Solgate could not prepare this step. Nothing was sent. Reload.",
} as const;
const S = SHARED;

/** The fee-only line reads "Your tokens" when the token is not named. */
const feeOnly = (p: Params): string => (p.sym ? S.FEE_ONLY : "Your tokens did not move; only the network fee was spent.");
const SAFE = S.SAFE_IN_BRIDGE;
/** The one proof-wait line, whichever way the transfer goes: no chain is named, because neither chain "posts the proof" (Rome's oracle posts Ethereum's root; the AggLayer settles Rome's certificate). */
const WAIT_PROOF = "Waiting for the bridge proof.";
/** "then Report" is said only where the Report button is drawn (the reports switch is on): the error note asks for those words with `reports: "on"` (ErrorNote.tsx); every other screen has no Report to point to. */
const reportOn = (p: Params): boolean => p.reports === "on";
const pageBug = (p: Params): string => (reportOn(p) ? "Solgate could not prepare this step. Nothing was sent. Reload, then Report if it happens again." : S.PAGE_BUG);

const e = (group: Group, say: Say, o: { retry?: Retry; retryWhen?: (p: Params) => boolean; actions?: readonly Action[] } = {}): Entry => ({ group, say, ...(o.retry ? { retry: o.retry } : {}), ...(o.retryWhen ? { retryWhen: o.retryWhen } : {}), ...(o.actions ? { actions: o.actions } : {}) });
const A = (say: Say, o?: { retry?: Retry; retryWhen?: (p: Params) => boolean; actions?: readonly Action[] }): Entry => e("A", say, o);
const B = (say: Say, o?: { retry?: Retry; retryWhen?: (p: Params) => boolean; actions?: readonly Action[] }): Entry => e("B", say, o);
const C = (say: Say, o?: { retry?: Retry; retryWhen?: (p: Params) => boolean; actions?: readonly Action[] }): Entry => e("C", say, o);
const D = (say: Say, o?: { retry?: Retry; retryWhen?: (p: Params) => boolean; actions?: readonly Action[] }): Entry => e("D", say, o);
const E = (say: Say, o?: { retry?: Retry; retryWhen?: (p: Params) => boolean; actions?: readonly Action[] }): Entry => e("E", say, o);

const R = "manual" as const;
const AUTO = "auto" as const;

export const TABLE: Record<RowId, Entry> = {
  // A) Wallet
  A1: A(S.CANCEL),
  A2: A((p) => p.cause ?? pageBug(p), { actions: ["report"] }),
  A3: A("{wallet} has not connected Solgate. Open {wallet} and approve the connection.", { actions: ["connect-evm"] }),
  A4: A("{wallet} cannot do this step. Use another EVM wallet.", { actions: ["choose-wallet"] }),
  A5: A("{wallet} is disconnected from every network. Open {wallet}, then retry.", { retry: R }),
  A6: A("{wallet} is not connected to {chain}. Switch networks in {wallet}.", { actions: ["switch-chain"] }),
  A7: A("{wallet} already has a request open. Approve or close it there."),
  A8: A("{wallet} could not complete this step. Try again.", { retry: R }),
  A9a: A("You cancelled in {wallet}. Nothing was sent. Add {chain} to continue.", { actions: ["add-chain"] }),
  A9b: A("{wallet} could not add {chain}. Add it manually using these network details.", { actions: ["copy-network"] }),
  A10: A("Switch {wallet} to {chain} to continue.", { actions: ["switch-chain"] }),
  A11: A("{chain} is not available from this page."),
  A12: A("{wallet} changed networks before confirmation. Switch back to {chain} and check {wallet}.", { actions: ["switch-chain"] }),
  A13: A("Your send may still be processing. Check {wallet} before sending again.", { actions: ["open-activity"] }),
  A14: A((p) => (p.variant === "seen" ? "Confirmed on Solana. {chain} has not shown it yet. Check {wallet} before trying again." : "This step is not confirmed on {chain}. Check {wallet} before trying again."), { actions: ["explorer"] }),
  A15: A((p) => (p.cause ? p.cause : `{chain} rejected this step. ${feeOnly(p)}`), { actions: ["explorer"] }),
  A16: A((p) => (p.variant === "cancelled" ? "You did not switch networks. Switch {wallet} to {chain} to continue." : "{wallet} could not switch to {chain}. Switch manually in {wallet}."), { actions: ["switch-chain"] }),
  A17: A("Switch {wallet} to {rome} to finish.", { actions: ["switch-chain"] }),
  A18a: A(null),
  A18b: A("Connect an EVM wallet to add {sym}.", { actions: ["connect-evm"] }),
  A18c: A("Switch {wallet} to {chain} to add {sym}.", { actions: ["switch-chain"] }),
  A18d: A("{wallet} cannot add tokens here. Add {sym} manually using this address.", { actions: ["copy-address"] }),
  A19: A("{wallet} switched to {short}. Stopped; nothing more was signed. Bridge again."),
  A20: A("{wallet} disconnected. Connect it to continue.", { actions: ["connect-evm"] }),
  A21: A("{wallet} disconnected. Connect it to continue.", { actions: ["connect-solana"] }),
  A22a: A("{wallet} shared no account. Open {wallet} and approve the connection.", { actions: ["connect-evm"] }),
  A22b: A((p) => (/phantom|solflare/i.test(p.wallet ?? "") ? "{wallet} has no Solana account. Add one in {wallet}, then connect again." : "{wallet} has no Solana account. Add one in {wallet}, or use Phantom or Solflare."), { actions: ["choose-wallet"] }),
  A23: A("{wallet} cannot sign Solana transactions here."),
  A24: A((p) => (p.kind === "Solana" ? "No Solana wallet found. Install Phantom or Solflare, then reload." : "No EVM wallet found. Install one, then reload."), { actions: ["reload"] }),
  A25: A("{wallet} is no longer available in this browser. Choose another wallet.", { actions: ["choose-wallet"] }),
  A26: A(null),
  A27: A("Connecting…"),
  A28: A((p) => (p.variant === "disconnected" ? "{wallet} disconnected." : p.variant === "send" ? "Your send remains in Activity." : "{wallet} switched to {short}."), { actions: ["open-activity"] }),
  A29: A("Connected {walletB}. {walletA} is disconnected."),
  A30: A((p) => (p.variant === "recipient" ? "This was sent to {short}. Connect that wallet to claim." : p.kind === "Solana" ? `Connect your Solana wallet to ${p.use === "move" ? "move it" : "claim"}.` : "Connect your {kind} wallet to claim."), { actions: ["connect-evm", "connect-solana"] }),
  A31: A("Finish with any EVM wallet.", { actions: ["connect-evm"] }),
  A32: A("{wallet} is using another account. Switch to {short} in {wallet}, then retry.", { retry: R }),
  A33: A(S.CANCEL),
  A34: A("{wallet} refused this transaction. Nothing was sent. Retry or choose another wallet.", { retry: R, actions: ["choose-wallet"] }),
  A35: A("{wallet} could not sign this step. Nothing was sent. Retry or choose another wallet.", { retry: R, actions: ["choose-wallet"] }),
  A36: A("{wallet} cannot sign this step. Use Phantom or Solflare.", { actions: ["choose-wallet"] }),
  A37: A("{wallet} does not support Solgate's transaction format. Use Phantom or Solflare.", { actions: ["choose-wallet"] }),
  A38: A("{wallet} returned an unreadable transaction. Nothing was sent. Retry or choose another wallet.", { retry: R, actions: ["choose-wallet"] }),
  A39: A("{wallet} returned an unreadable signature. Nothing was sent. Retry or choose another wallet.", { retry: R, actions: ["choose-wallet"] }),
  A40: A("{wallet} changed this transaction, so nothing was sent. Use another wallet.", { actions: ["choose-wallet"] }),
  A41: A("{wallet} has not opened the request. Open {wallet}, or retry.", { retry: R }),
  A42: A("{wallet} refused the first request. Confirm the new request in {wallet}."),
  A43: A("The first request expired. Nothing was sent. Confirm the new request in {wallet}."),
  A44: A("The transaction expired before sending. Nothing moved. Sign a new one.", { retry: R }),
  A45a: A("Enter an amount."),
  A45b: A("This step needs an EVM wallet. Connect one to continue.", { actions: ["connect-evm"] }),
  A45c: A("This page is out of date. Nothing was sent. Reload to continue.", { actions: ["reload"] }),
  A46: A(pageBug, { actions: ["reload", "report"] }),
  A47: A(null),

  // B) API codes
  B1: B(S.SOLGATE_BUSY, { retry: AUTO }),
  B2a: B("{sym} is paused on Solgate. Tokens already sent are safe in the bridge."),
  B2b: B("{sym}'s issuer froze the {account} account. Ask the issuer to unfreeze it."),
  B2c: B("Your Solana {sym} account requires memos. Disable them or claim with another wallet."),
  B2d: B("{sym} transfers are protected in {wallet}. Turn off CPI Guard, then retry.", { retry: R }),
  B2e: B(`Solana blocked the bridge's {sym} account. ${SAFE}`),
  B3: B((p) => (p.variant === "quote" ? "{chain}'s bridge is paused. Nothing was sent; your tokens stay in your wallet." : `{chain}'s bridge is paused. ${SAFE} Claim when it resumes.`)),
  B4: B(`${WAIT_PROOF} ${SAFE}`, { retry: AUTO }),
  B5a: B((p) => (p.variant === "starting" ? "Solgate is starting. Try again in a minute. Nothing was sent." : `{step} on {chain} is paused. ${SAFE}`)),
  B5b: B("Arrived.", { actions: ["explorer"] }),
  B5c: B(`${WAIT_PROOF} ${SAFE}`, { retry: AUTO }),
  B5d: B("Nothing for you to do yet."),
  B6: B((p) => (p.held ? "Only {held} {sym} is available." : "No {sym} is waiting in your Rome account."), { actions: ["use-amount"] }),
  B7a: B(`The claim on {chain} would fail. ${S.NOTHING_SENT}`),
  B7b: B(`This claim would fail on {chain}. ${S.NOTHING_SENT} ${SAFE}`, { actions: ["report"] }),
  B7c: B(`{chain} refuses this claim right now. ${SAFE} Try again later.`, { retry: R }),
  B7d: B(`This claim is too large for one {chain} transaction. ${SAFE}`, { actions: ["report"] }),
  B8: B("Claim the {sym} transfer first. This message runs afterwards.", { actions: ["open-transfer"] }),
  B9: B(`{short} has no contract on {chain}, so this message has nothing to run. ${S.NOTHING_SENT}`),
  B10: B(`Messages are paused. Your message is safe in the bridge until they reopen.`),
  B11a: B("This was sent to {short}. Connect that Solana wallet to claim.", { actions: ["connect-solana"] }),
  B11b: B(pageBug, { actions: ["reload", "report"] }),
  B12a: B(`Not ready yet. ${SAFE}`, { retry: AUTO }),
  B12b: B(`Not ready. ${SAFE} Try again later.`, { retry: R }),
  B13: B("Solgate cannot prepare this right now. Nothing was sent. Try again in a few minutes.", { retry: R }),
  B14: B((p) => (p.chain ? "Solgate does not carry {sym} to {chain}." : "Solgate does not carry {sym}.")),
  B15: B("{sym} is retired here. It can only return to {origin}.", { actions: ["send-to-origin"] }),
  B16: B(`{sym} is not set up on {chain} yet. ${SAFE}`, { actions: ["setup-token"] }),
  B17a: B("{sym} runs code on each transfer, so Solgate cannot carry it."),
  B17b: B("ETH is not available on {chain}."),
  B17c: B("{sym} is not bridged between {rome} and {chain} yet."),
  B17d: B((p) => (p.variant === "recorded" ? "Solgate cannot list {sym} because the token is no longer supported." : "{sym} cannot move between wallets, so Solgate cannot carry it.")),
  B18: B("Solgate does not support Token-2022 tokens on this route yet."),
  B19a: B("{sym} uses its issuer's bridge instead of Solgate."),
  B19b: B("This is a Wormhole copy of {sym}. Bridge the original token instead."),
  B20: B((p) => B20_LINES[p.variant ?? ""] ?? "Solgate cannot add this token."),
  B21: B("USDC uses Circle's bridge instead of Solgate."),
  B22: B("Adding {sym} is not open yet."),
  B23: B((p) => p.cause ?? pageBug(p)),
  B24a: B("{sym} was sent and should appear within a minute. Check again then.", { retry: R }),
  B24b: B("{sym} is not recorded on Solgate yet. Check again in a minute.", { retry: R }),
  B25a: B("Bridging out of {chain} is not open yet."),
  B25b: B("Bridging into {chain} is not open yet."),
  B25c: B("Adding tokens is not open yet."),
  B26: B("{sym} is not listed on Solgate."),
  B27: B("Solgate does not bridge {chain}."),
  B28: B("{sym} is not set up on {chain} yet."),
  B29a: B("No Solana token exists at that address."),
  B29b: B("Enter a valid Solana token address."),
  B30a: B("Enter an amount above 0."),
  B30b: B("{sym} moves in steps of {unit}.", { actions: ["use-amount"] }),
  B30c: B((p) => (p.min ? "Too small to arrive on {chain}. Send at least {min} {sym}." : "Too small to arrive on {chain}."), { actions: ["use-amount"] }),
  B30d: B((p) => (p.max ? "{chain} can carry at most {max} {sym} per transfer." : "That amount is more than {chain} can carry in one transfer."), { actions: ["use-amount"] }),
  B31a: B("Enter a valid {chain} address."),
  B31b: B(pageBug, { actions: ["reload", "report"] }),
  B32a: B("Use a square PNG or JPG smaller than {size} KB."),
  B32b: B("The logo approval is no longer valid. Sign again.", { actions: ["sign-again"] }),
  B32c: B("Only {short} can add this token's logo. Connect that wallet.", { actions: ["connect-evm"] }),
  B32d: B("Rome removed this token's logo. A new logo cannot be added."),
  B32e: B("{sym} already has a logo."),
  B32f: B((p) => (p.variant === "changed" ? "This setup changed. Reload to continue." : "{sym} cannot take a logo here."), { actions: ["reload"] }),
  B33: B((p) => (p.listed ? "{sym} is too similar to listed token {listed}, so it cannot be set up." : "{sym} is too similar to a listed token, so it cannot be set up.")),
  B34: B("Sent. It may take a minute to appear in Activity.", { actions: ["open-activity"] }),
  B35: B("No transfer has this ID. Check the link or find it in Activity.", { actions: ["open-activity"] }),
  B36: B("No token exists at that address on {chain}."),
  B37: B(S.SOLGATE_DOWN),
  B38: B((p) => (p.variant === "server" ? S.SOLGATE_DOWN : pageBug(p)), { retry: R, retryWhen: (p) => p.variant === "server", actions: ["reload", "report"] }),
  B39a: B(S.SOLGATE_BUSY, { retry: AUTO }),
  B39b: B("Solana is not responding. Try again shortly.", { retry: R }),
  B39c: B(pageBug, { actions: ["reload", "report"] }),

  // C) Reverts, balances, Solana and simulation
  C1: C("Solgate could not read {sym}'s name on Solana. Try again.", { retry: R }),
  C2: C("A required Solana account is not ready. Try again shortly.", { retry: R }),
  C3: C("{short} cannot receive {sym}. Use another address."),
  C4: C("{sym}'s name and symbol are not verified, so it cannot be set up."),
  C5: C("Solgate could not read {sym}'s name, so it cannot be added."),
  C6: C("This action is available only to Rome."),
  C7: C((p) => `The setup fee changed${p.due ? ` to {due}${p.native ? " {native}" : ""}` : ""}. Review it before continuing. ${feeOnly(p)}`, { actions: ["review-fee"] }),
  C8a: C("Another wallet is setting up {sym}. Continue after it finishes or expires at {time}."),
  C8b: C("Your {sym} setup is already in progress.", { actions: ["continue-setup"] }),
  C9: C("{sym} would have {d} Solana decimals; Solgate supports {min} through {max}."),
  C10: C("{sym} has not reached {rome} yet. Claim one transfer there before setup.", { actions: ["open-activity"] }),
  C11a: C("{sym} is already set up.", { actions: ["view-asset"] }),
  C11b: C("Only {short} can finish this setup. Connect that wallet.", { actions: ["connect-evm"] }),
  C11c: C("Another {sym} setup remains active until {time}."),
  C11d: C("No {sym} setup is in progress. Start again.", { actions: ["start-again"] }),
  C11e: C("Token setup is not open right now."),
  C11f: C((p) => `{sym}'s setup details changed. Start again. ${feeOnly(p)}`, { actions: ["start-again"] }),
  C11g: C("{sym}'s metadata link cannot be used, so setup cannot continue."),
  C11h: C("{sym} uses a retired token form, so it cannot be set up."),
  C11i: C("{sym} cannot be set up from {chain}."),
  C11j: C((p) => `{rome} could not reach Solana. ${feeOnly(p)}`, { retry: R }),
  C11k: C("{sym} has too many decimals for Solana."),
  C11l: C((p) => `Token setup is unavailable. ${feeOnly(p)}`, { actions: ["report"] }),
  C12: C("{sym} moves in steps of {unit}.", { actions: ["use-amount"] }),
  C13a: C((p) => (p.max ? (p.sym ? "Solana can receive at most {max} {sym} in one transfer." : "Solana can receive at most {max} in one transfer.") : "That amount is more than Solana can receive in one transfer."), { actions: ["use-amount"] }),
  C13b: C("{sym} has too many decimals for Solana."),
  C14a: C((p) => `The move to Solana failed on {rome}. ${feeOnly(p)}`, { actions: ["report"] }),
  C14b: C((p) => (p.variant === "already" ? "{sym} is already set up on Solana." : "{sym} is not set up on Solana yet."), { actions: ["setup-token", "view-asset"] }),
  C15a: C("This {sym} route is not open yet."),
  C15b: C("{sym} is blocked on Solgate."),
  C15c: C("Solgate does not carry this type of token."),
  C15d: C((p) => `{sym}'s Rome token changed or disappeared. Reload before continuing. ${feeOnly(p)}`, { actions: ["reload"] }),
  C15e: C("Solgate cannot change how {sym} is carried.", { actions: ["report"] }),
  C15f: C("Only {sym}'s issuer can do this. Connect the issuer's wallet.", { actions: ["connect-evm"] }),
  C15g: C("{sym}'s issuer approval is missing or expired. Sign a new one.", { actions: ["sign-again"] }),
  C16a: C("{sym}'s name or symbol cannot be used, so setup cannot continue."),
  C16b: C("A required Solana account is not ready. Try again shortly.", { retry: R }),
  C17: C((p) => `Solana refused {sym}'s approval. ${feeOnly(p)}`, { actions: ["report"] }),
  C18a: C("Arrived.", { actions: ["explorer"] }),
  C18b: C("The claim on {chain} failed."),
  C18c: C(`This proof is not ready on {chain}. ${SAFE} Retry later.`, { retry: R }),
  C18d: C(`Solgate prepared an invalid claim. ${SAFE}`, { actions: ["report"] }),
  C19a: C((p) => (p.est ? "Not enough {native} on {chain} for gas. Add about {est} {native} to {wallet}." : "Not enough {native} on {chain} for gas. Add some {native} to {wallet}."), { retry: R }),
  C19b: C((p) => (p.est ? "Not enough SOL in {wallet} for the Solana fee. Add about {est} SOL." : "Not enough SOL in {wallet} for the Solana fee. Add some SOL."), { retry: R }),
  C19c: C((p) => (p.est ? "Not enough SOL to open your {sym} account. Add about {est} SOL." : "Not enough SOL to open your {sym} account. Add some SOL."), { retry: R }),
  C19d: C((p) => (p.bal ? "Not enough {sym} in {wallet}. Available: {bal} {sym}." : "Not enough {sym} in {wallet}."), { actions: ["use-amount"] }),
  C20: C("Not enough {sym}.", { actions: ["use-amount"] }),
  C21: C((p) => (p.max ? (p.sym ? "Maximum: {max} {sym}." : "Maximum: {max}.") : "That is more than the maximum."), { actions: ["use-amount"] }),
  C22: C((p) => (p.min ? (p.sym ? "Too small to arrive on Solana. Send at least {min} {sym}." : "Too small to arrive on Solana. Send at least {min}.") : "Too small to arrive on Solana.")),
  C23a: C((p) => p.cause ?? `Solana rejected this step. ${feeOnly(p)}`),
  C23b: C((p) => `A Solana account was busy. ${feeOnly(p)}`, { retry: R }),
  C23c: C((p) => p.variant === "rent" ? C19c_LINE(p) : C19b_LINE(p), { retry: R }),
  C23d: C((p) => `Solana ran out of processing capacity. ${feeOnly(p)}`, { actions: ["report"] }),
  C23e: C((p) => `Solana rejected this step. ${feeOnly(p)}`, { actions: ["explorer"] }),
  C24a: C("The transaction expired before sending. Nothing moved. Sign a new one.", { retry: R }),
  C24b: C("Solana may not have accepted the transaction. Check {wallet} before sending again.", { actions: ["open-activity"] }),
  C25: C("Solana has not confirmed this step. Check {wallet} before trying again.", { actions: ["explorer"] }),
  C26: C("Solana is not responding. Try again shortly.", { retry: R }),
  C27a: C((p) => `{rome} refused to prepare this step. Nothing was sent. ${reportOn(p) ? "Retry once, then Report." : "Try again."}`, { retry: R, actions: ["report"] }),
  C27b: C("{rome} is not responding. Try again shortly.", { retry: R }),
  C28: C((p) => (p.cause ? `${p.cause} ${S.NOTHING_SENT}` : null)),
  C29: C("Your earlier step has not appeared yet. Try again shortly.", { retry: R }),
  C30: C("{rome} is not responding. Try again shortly.", { retry: R }),
  C31: C("{rome} is not responding. Try again shortly.", { retry: R }),
  C32: C("Your earlier step has not appeared yet. Try again shortly.", { retry: R }),
  C33: C((p) => (p.fee ? "The bridge fee changed to {fee}. Nothing was sent. Review the new fee." : "The bridge fee changed. Nothing was sent. Review the new fee."), { actions: ["review-fee"] }),
  C34: C((p) => (p.variant === "token" ? "{sym} is not listed, so no steps are available." : p.variant === "recipient" ? "Add a recipient to see the steps." : "{chain} is not responding, so the gas cost cannot be shown."), { retry: R }),

  // D) Network, RPC, rate limits, offline and stale data
  D1a: D(S.OFFLINE, { retry: R }),
  D1b: D("Solgate cannot get a quote right now. Try again in a minute.", { retry: R }),
  D3: D((p) => (p.variant === "offline" ? S.OFFLINE : S.SOLGATE_DOWN), { retry: R }),
  D4: D("Solgate could not load chains and tokens. Try again.", { retry: R }),
  D5: D("Solgate could not load this list. Try again.", { retry: R }),
  D6: D("Solgate cannot load your transfers. Existing transfers are unaffected.", { retry: R }),
  D7: D((p) => (p.variant === "tokens" ? "Could not load more tokens." : "Could not load more transfers."), { retry: R }),
  D8: D("Some transfers did not load.", { retry: R }),
  D9: D("Could not load tokens on {chain}.", { retry: R }),
  D10: D("Could not refresh. Solgate will keep trying."),
  D12: D((p) => p.cause ?? "Solgate cannot check tokens on {chain} right now.", { retry: R }),
  D13: D((p) => p.cause ?? "Solgate cannot check this token right now.", { retry: R }),
  D14: D("Could not open the Bridge form. Try again.", { retry: R }),
  D15: D("Solgate cannot check whether bridging is open. Nothing was sent.", { retry: R }),
  D16: D((p) => p.cause ?? "Solgate cannot prepare your steps. Nothing was sent.", { retry: R }),
  D17a: D("{rome} is not responding. Try again shortly.", { retry: R }),
  D17b: D("Solana is not responding. Try again shortly.", { retry: R }),
  D18a: D("Solana is busy. Try again shortly.", { retry: AUTO }),
  D18b: D(S.SOLGATE_BUSY, { retry: AUTO }),
  D18c: D("{rome} is busy. Try again shortly.", { retry: AUTO }),
  D19: D((p) => p.cause ?? (p.chain ? S.CHAIN_DOWN : S.SOLGATE_DOWN), { retry: R }),
  D20: D((p) => (p.variant === "server" ? S.SOLGATE_DOWN : p.variant === "known" && p.cause ? p.cause : pageBug(p)), { retry: R, actions: ["reload", "report"] }),
  D21: D((p) => p.cause ?? pageBug(p)),
  D22: D((p) => (p.variant === "offline" ? S.OFFLINE : "Could not add the logo. Try again."), { retry: R }),
  D23: D("Balance could not be loaded."),
  D24: D("Updated {n} minutes ago."),
  D25: D("Sent. It may take a minute to appear in Activity.", { actions: ["open-activity"] }),
  D26: D(`${WAIT_PROOF} ${SAFE}`, { retry: AUTO }),
  D27: D(`{chain} is not responding. Transfers involving {chain} may be delayed. ${SAFE}`),

  // E) Generic fallbacks
  E1: E((p) => (p.sent === "yes" ? "Unexpected error. Check {wallet} before trying again." : `Unexpected error. Nothing was sent. ${reportOn(p) ? "Reload, then Report if it happens again." : "Reload."}`), { actions: ["reload", "report", "open-activity"] }),
  E2: E("This page did not load.", { actions: ["reload", "open-activity"] }),
  E3: E("Page not found. There is nothing at this address."),
  E4: E((p) => `Solgate could not prepare this quote. ${reportOn(p) ? "Reload, then Report if it happens again." : "Reload."}`, { actions: ["reload", "report"] }),
  E5: E((p) => p.cause ?? "Cannot bridge this yet."),
  E6a: E("Solgate cannot prepare your steps right now. Nothing was sent. Try again in a minute.", { retry: R }),
  E6b: E(pageBug, { actions: ["reload", "report"] }),
  E7a: E((p) => p.cause ?? "Enter an amount above 0."),
  E7b: E((p) => p.cause ?? "This step did not go through."),
  E8: E("{wallet} did not return the transaction. Check {wallet} before trying again.", { actions: ["open-activity"] }),
  E9: E((p) => p.cause ?? "Could not add the logo. Try again."),
  E10: E((p) => p.cause ?? "{wallet} cannot add tokens here. Add {sym} manually using this address."),
  E11: E("{sym} cannot be bridged to Solana yet."),
  E13: E("Network details did not load. Reload to continue.", { actions: ["reload"] }),
};

/** One line for each Add-a-token refusal of the wrapper factory's metadata gate, and the grandfather list. */
export const B20_LINES: Record<string, string> = {
  no_name: "This token has no on-chain name, so Solgate cannot add it.",
  external_pointer: "This token stores its name elsewhere, so Solgate cannot add it.",
  bad_name: "{sym} has a name Solgate cannot use.",
  bad_symbol: "{sym} has a symbol Solgate cannot use.",
  grandfathered: "{sym} already has a Rome token. Use the existing token.",
};

function C19b_LINE(p: Params): string { return p.est ? "Not enough SOL in {wallet} for the Solana fee. Add about {est} SOL." : "Not enough SOL in {wallet} for the Solana fee. Add some SOL."; }
function C19c_LINE(p: Params): string { return p.est ? "Not enough SOL to open your {sym} account. Add about {est} SOL." : "Not enough SOL to open your {sym} account. Add some SOL."; }

/** What each action's button says. */
export const ACTION_LABEL: Record<Action, string | ((p: Params) => string)> = {
  "connect-evm": "Connect EVM wallet",
  "connect-solana": "Connect Solana wallet",
  "choose-wallet": "Choose wallet",
  "switch-chain": (p) => (p.chain ? `Switch to ${p.chain}` : "Switch network"),
  "add-chain": (p) => (p.chain ? `Add ${p.chain}` : "Add network"),
  "copy-network": "Copy network details",
  "copy-address": "Copy address",
  "open-activity": "Open Activity",
  explorer: "View in explorer",
  reload: "Reload",
  report: "Report",
  "sign-again": "Sign again",
  "use-amount": (p) => (p.use ? `Use ${p.use}` : "Use max"),
  "review-fee": "Review new fee",
  "setup-token": (p) => (p.sym ? `Set up ${p.sym}` : "Set up token"),
  "view-asset": "View token",
  "start-again": "Start again",
  "continue-setup": "Continue setup",
  "open-transfer": (p) => (p.sym ? `Open ${p.sym} transfer` : "Open transfer"),
  "send-to-origin": (p) => (p.origin ? `Send to ${p.origin}` : "Send to origin"),
};
