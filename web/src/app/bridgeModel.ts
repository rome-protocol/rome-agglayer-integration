// What the bridge form shows and which button it offers, as pure functions of the form and the wallets. Up to two wallets
// are connected at once, one Solana and one EVM; the chain that sends decides which of them signs, and the chain that
// receives decides whose address the funds are delivered to.
import type { ChainView, QuoteView, Switches, TransferView } from "./api";
import type { AmountCheck, QuoteState } from "../bridge/quote";
import type { BridgeStateValue } from "./BridgeState";
import { isZeroEvmAddress, sameAddress } from "./address";
import { otherIdOfTransfer, romeChainOf, romeNameOf } from "./rome";
import { groupDigits } from "./units";
import { sayRow } from "../errors/classes";

export type Direction = "toRome" | "fromRome";
export type { Lane } from "../wallet/controller";
import type { Lane } from "../wallet/controller";
/** The home side of a transfer (the tab): Rome itself (an EVM wallet signs there) or Solana (a Solana wallet signs there). */
export type RomeSide = "rome" | "solana";

/** The address of the connected wallet of each kind, or null. */
export interface Wallets { evm: string | null; solana: string | null }
/** An address named for a receiving side (by a link), before it is tied to that side. */
export interface RecipientInput { lane: Lane; address: string }
/** A named address belongs to the receiving chain it was named for ("solana", "rome:<network id>", or "other:<network id>"), not only to its kind. */
export interface CustomRecipient extends RecipientInput { side: string }

export interface FormState {
  direction: Direction;
  romeSide: RomeSide;
  /** The network id of the Rome chain chosen when the chain list has several; absent or unlisted: the first Rome chain on the list. */
  romeId?: number | null | undefined;
  /** The network id of the AggLayer chain on the other side. */
  otherId: number | null;
  chains: ChainView[] | null;
  bridge: BridgeStateValue;
  /** The connected wallets, by kind. */
  wallets: Wallets;
  /** An address a link named for the receiving side, instead of the visitor's own wallet. */
  custom: CustomRecipient | null;
  /** The network an EVM wallet is on now. */
  evmChainId: number | null;
  /** From the API's chain list; null until it has loaded. */
  ethereumChainId: number | null;
  romeChainId: number | null;
  /** What the quote for this form says. */
  quote: QuoteState;
  /** A handler for the Bridge button is wired. Signing is a later slice, so the app passes none yet. */
  canBridge: boolean;
  /** What the typed amount is: empty, past the balance, past the token's limit, or fine. Decided before any quote is asked. */
  amountCheck: AmountCheck;
  /** The sending wallet cannot pay for the send, known before the click (the gas coin on the sending chain, or the SOL for the Solana fee): the button says so. Left out: nothing is known. */
  gas?: { text: string } | null;
}

/** The page opens sending out of the home side (You send from Solana / Rome), unless only the in switch is on: then it opens going into it. */
export const startDirection = (s: Switches): Direction => (s.inbound && !s.outbound ? "toRome" : "fromRome");

export const flip = (d: Direction): Direction => (d === "toRome" ? "fromRome" : "toRome");

export type Side = { kind: "other"; chain: ChainView | null } | { kind: "rome"; chain: ChainView | null } | { kind: "solana" };

/** Who sends and who receives. */
export function sidesOf(s: Pick<FormState, "romeSide" | "direction" | "chains" | "otherId" | "romeId">): { send: Side; receive: Side } {
  const other: Side = { kind: "other", chain: s.chains?.find((c) => c.networkId === s.otherId) ?? null };
  const home: Side = s.romeSide === "solana" ? { kind: "solana" } : { kind: "rome", chain: romeChainOf(s.chains, s.romeId) };
  return s.direction === "toRome" ? { send: other, receive: home } : { send: home, receive: other };
}

/** Which receiving chain a typed address was typed for. */
export const sideKey = (side: Side): string => (side.kind === "other" ? `other:${side.chain?.networkId ?? ""}` : side.kind === "rome" && side.chain ? `rome:${side.chain.networkId}` : side.kind);

/** The home side the page opens on: Solana, then Rome. */
export const START_SIDE: RomeSide = "solana";

/** The home side the first connected wallet sets: a Solana wallet opens Solana, an EVM wallet alone opens the Rome chain. It stays once set while any wallet is connected, and goes when none is. */
export function sideOfFirstWallet(wallets: Wallets, current: RomeSide | null): RomeSide | null {
  if (wallets.solana === null && wallets.evm === null) return null;
  return current ?? (wallets.solana !== null ? "solana" : "rome");
}

/** The tab and direction a transfer belongs on, read from its record. into the home side is toRome, out of it fromRome. A transfer in names its
 * receiver (toSolanaWallet); a transfer out names its sender (fromSolanaWallet). While the record does not say, the tab stays as it is (null).
 * Null too when the record has no direction. */
export function homeOf(t: Pick<TransferView, "direction" | "toSolanaWallet" | "fromSolanaWallet">): { direction: Direction; romeSide: RomeSide | null } | null {
  if (t.direction === "in") return { direction: "toRome", romeSide: t.toSolanaWallet ? "solana" : "rome" };
  if (t.direction === "out") return { direction: "fromRome", romeSide: typeof t.fromSolanaWallet === "boolean" ? (t.fromSolanaWallet ? "solana" : "rome") : null };
  return null;
}

/** Bridge back from a transfer: the direction the other way round (a transfer in goes back out; with no direction on the record, the form's own flipped) and the AggLayer chain the transfer went over. */
export function backOf(t: Pick<TransferView, "direction" | "source" | "destination">, current: Direction, chains: ChainView[] | null | undefined): { direction: Direction; otherId: number | null } {
  const direction: Direction = t.direction === "in" ? "fromRome" : t.direction === "out" ? "toRome" : current === "toRome" ? "fromRome" : "toRome";
  return { direction, otherId: otherIdOfTransfer(t, chains) };
}

export const sideName = (side: Side): string => (side.kind === "solana" ? "Solana" : side.kind === "rome" ? romeNameOf(side.chain) : side.chain?.name ?? "the other chain");

/** The kind of wallet that acts on a side: Solana is Solana; Rome and every AggLayer chain are EVM. */
export const laneOf = (side: Side): Lane => (side.kind === "solana" ? "solana" : "evm");
/** The sending chain decides the signer: the Solana wallet on Solana, the EVM wallet everywhere else. */
export const signerLane = (send: Side): Lane => laneOf(send);
/** The kinds of wallet a route needs, Solana first: the set of the sending side's kind and the receiving side's. Rome <-> an AggLayer chain is one EVM wallet. */
export const needed = (send: Side, receive: Side): Lane[] => (["solana", "evm"] as Lane[]).filter((l) => l === laneOf(send) || l === laneOf(receive));

export const shortAddress = (a: string): string => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** Who receives: the visitor's own wallet on the receiving side by default, or the address they typed. */
export type Recipient =
  | { kind: "mine"; lane: Lane; address: string }
  | { kind: "custom"; lane: Lane; address: string }
  | { kind: "none"; lane: Lane };

export function recipientOf(receive: Side, wallets: Wallets, custom: CustomRecipient | null): Recipient {
  const lane = laneOf(receive);
  const mine = wallets[lane];
  // An address a link named for one chain applies only while that chain is the one receiving. It is the connected wallet's own when it is that wallet's address, whenever that is asked (the wallet may connect after the link was applied).
  if (custom && custom.lane === lane && custom.side === sideKey(receive)) return mine && sameAddress(lane, mine, custom.address) ? { kind: "mine", lane, address: mine } : { kind: "custom", lane, address: custom.address };
  return mine ? { kind: "mine", lane, address: mine } : { kind: "none", lane };
}

/** The EVM network id a side lives on, or null when the app does not know it: each chain's own id, as the API's chain list gives it. */
export function evmChainIdOf(side: Side, s: Pick<FormState, "ethereumChainId" | "romeChainId">): number | null {
  if (side.kind === "rome") return s.romeChainId;
  if (side.kind !== "other" || !side.chain) return null;
  return side.chain.chainId ?? (side.chain.kind === "ethereum" ? s.ethereumChainId : null);
}

/** The API's measured time for a send between Rome and the chain, in the direction it goes (toRome: into Rome; fromRome: out of it). Null when none is measured. The one old time stands only when the API sends no time per direction. */
export function etaOf(chain: Pick<ChainView, "etaSeconds" | "etaInSeconds" | "etaOutSeconds"> | null | undefined, direction: Direction): number | null {
  if (!chain) return null;
  const own = direction === "toRome" ? chain.etaInSeconds : chain.etaOutSeconds;
  return own === undefined ? chain.etaSeconds : own;
}

export type ButtonState =
  | { kind: "connect"; lane: Lane; text: string; disabled: false }
  | { kind: "closed"; text: string; disabled: true }
  /** The switches are still being read: nothing says whether bridging is open. */
  | { kind: "loading"; text: string; disabled: true }
  /** The switches could not be read: pressing reads them again. */
  | { kind: "reload"; text: string; disabled: false }
  /** The quote failed for a reason that passes (the API did not answer, a rate limit): pressing asks again. */
  | { kind: "again"; text: string; disabled: false }
  | { kind: "recipient"; text: string; disabled: true }
  | { kind: "amount"; text: string; disabled: true }
  | { kind: "balance"; text: string; disabled: true }
  | { kind: "large"; text: string; disabled: true }
  | { kind: "quoting"; text: string; disabled: true }
  | { kind: "unavailable"; text: string; disabled: true }
  /** The wallet cannot pay the gas or the fee: its coin is short. */
  | { kind: "gas"; text: string; disabled: true }
  | { kind: "switch"; text: string; disabled: false; chainId: number }
  | { kind: "ready"; text: string; disabled: boolean };

const LOADING: ButtonState = { kind: "loading", text: "Loading…", disabled: true };
const RELOAD: ButtonState = { kind: "reload", text: "Solgate is unavailable. Retry", disabled: false };


/** The short reason a refused quote puts on the disabled button: a paused token or bridge in two words, every other refusal in its own line. */
function refusalOnButton(q: Extract<QuoteState, { kind: "error" }>): string {
  const p = q.view.params;
  if (q.view.row === "B2a") return `${p.sym ?? "This token"} is paused`;
  if (q.view.row === "B3" && p.chain) return `${p.chain} bridge paused`;
  // A cause with a step of its own (Reload) is said under the button with that step; the button only says it cannot go.
  if (q.view.actions.includes("reload")) return "Cannot bridge this yet";
  return q.view.message;
}

export function buttonState(s: FormState): ButtonState {
  // The wallet signs on the side that sends, so that side decides which kind of wallet is needed.
  const { send, receive } = sidesOf(s);
  const lane = signerLane(send);
  if (!s.wallets[lane]) return { kind: "connect", lane, text: lane === "solana" ? "Connect a Solana wallet" : "Connect an EVM wallet", disabled: false };
  // "Not open" is said only once the switches have been read and are off; before that, and after a failed read, the page says so.
  if (s.bridge.kind === "loading") return LOADING;
  if (s.bridge.kind === "failed") return RELOAD;
  const flag = s.bridge.kind === "ready" && (s.direction === "toRome" ? s.bridge.switches.inbound : s.bridge.switches.outbound);
  if (!flag) return { kind: "closed", text: sayRow(s.direction === "toRome" ? "B25b" : "B25a", { chain: sideName(s.direction === "toRome" ? receive : send) }) ?? "", disabled: true };
  const want = evmChainIdOf(send, s);
  if (lane === "evm" && want !== null && s.evmChainId !== want) return { kind: "switch", text: `Switch to ${sideName(send)}`, disabled: false, chainId: want };
  // The amount is judged before the address and before any quote: a zero or a too big amount is never priced.
  const check = s.amountCheck;
  if (check.kind === "empty") return { kind: "amount", text: "Enter an amount", disabled: true };
  if (check.kind === "over") return { kind: "balance", text: `Not enough ${check.symbol}`, disabled: true };
  if (check.kind === "large") return { kind: "large", text: "Amount too large", disabled: true };
  const to = recipientOf(receive, s.wallets, s.custom);
  if (to.kind === "none" || (to.lane === "evm" && isZeroEvmAddress(to.address))) return { kind: "recipient", text: "Add a receiving address", disabled: true };
  const q = s.quote;
  if (q.kind === "idle" || q.kind === "loading") return { kind: "quoting", text: "Getting your quote…", disabled: true };
  // Only a cause where trying again can work offers a button to ask again; any other refusal is said on the disabled button itself.
  if (q.kind === "error" && q.view.retry !== null) return { kind: "again", text: q.view.retry === "auto" ? "Trying again soon" : "Try again", disabled: false };
  if (q.kind === "error") return { kind: "unavailable", text: refusalOnButton(q), disabled: true };
  if (!q.quote.steps || q.quote.steps.length === 0) return { kind: "unavailable", text: "Cannot bridge this yet", disabled: true };
  if (s.gas) return { kind: "gas", text: s.gas.text, disabled: true };
  return { kind: "ready", text: `Bridge ${groupDigits(q.amount)} ${q.symbol}`, disabled: !s.canBridge };
}

/** What the big button does when pressed: connect or switch through onAction, or hand the quote to onBridge. Nothing when disabled. */
export function pressed(btn: ButtonState, quote: QuoteState, h: { onAction: () => void; onBridge?: ((q: QuoteView) => void) | undefined; onReload?: (() => void) | undefined; onAgain?: (() => void) | undefined }): void {
  if (btn.disabled) return;
  if (btn.kind === "reload") { h.onReload?.(); return; }
  if (btn.kind === "again") { h.onAgain?.(); return; }
  if (btn.kind === "ready") { if (quote.kind === "ready") h.onBridge?.(quote.quote); return; }
  h.onAction();
}
