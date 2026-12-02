// What the page hands the screens: the form's state, the wallets, the lists and what a click does. One set of screens draws it (newscreens/NewScreens.tsx).
import type { ErrorView } from "../errors/view";
import type { BalancesView, ChainView, QuoteView, TokenEntry, TransferView } from "./api";
import type { ActivityFilter } from "./filterUrl";
import type { BridgeStateValue } from "./BridgeState";
import type { CustomRecipient, Direction, RomeSide, Wallets } from "./bridgeModel";
import type { QuoteState } from "../bridge/quote";
import type { TabCounts } from "../history/counts";
import type { ClaimableMessages } from "../messages/useClaimableMessages";
import type { HistoryState } from "../history/list";
import type { MoreControl } from "../newscreens/Lists";
import type { ClaimControl } from "../claim/control";
import type { AddControl } from "../addtoken/add";
import type { PanelState } from "../status/usePanel";
import type { PastedToken } from "../newscreens/origin";
import type { RunState, StepSigners } from "../steps/run";

export type Tab = "bridge" | "claim" | "activity" | "add" | "tokens" | "messages";

export interface ScreenProps {
  tab: Tab;
  chains: ChainView[] | null;
  tokens: Array<TokenEntry> | null;
  loadFailed: boolean;
  /** Reads the chains and tokens again after they could not be loaded. Left out, the note has no button. */
  onRetryLoad?: () => void;
  /** Asks for the quote again after it failed for a reason that passes. Left out, the button does nothing. */
  onRetryQuote?: () => void;
  bridge: BridgeStateValue;
  /** The connected wallets, by kind. */
  wallets: Wallets;
  /** A receiving address a link named (bridgeLinks), instead of the visitor's own wallet. */
  custom: CustomRecipient | null;
  /** "Use my wallet" under the note of a link's address: drops it. Left out, the note has no button. */
  onUseMyWallet?: () => void;
  evmChainId: number | null;
  ethereumChainId: number | null;
  romeChainId: number | null;
  direction: Direction;
  romeSide: RomeSide;
  /** The Rome chain chosen when the list has several (absent: the first on the list). */
  romeId?: number | null;
  otherId: number | null;
  mint: string | null;
  amount: string;
  balance: bigint | null;
  /** The selected token on every chain, for the connected wallets (GET /v1/balances), or null before it is read. */
  balances?: BalancesView | null;
  /** The same for a receiving address the visitor typed, when there is one. */
  recipientBalances?: BalancesView | null;
  /** The connected Solana wallet's own SOL (less the fee reserve), counted with its wrapped-SOL token account; null until read. */
  ownSol?: bigint | null;
  /** The bridge fee switch is on and no quote has named the fee yet: Max of wrapped SOL from a Solana wallet waits for it, so it never fills an amount the fee then pushes over the balance. */
  feeWait?: boolean;
  /** The chosen token is a legacy row: it only goes out, so the direction cannot be flipped. */
  exitOnly?: boolean;
  /** The quote for the form as it stands. */
  quote: QuoteState;
  /** The Bridge click: the app runs the steps. With no handler the Bridge button stays disabled. */
  onBridge?: (quote: QuoteView) => void;
  /** Where the signing is: nothing yet, under way (with the step the wallet is on), failed or cancelled, or done and sent. */
  run?: RunState;
  /** The transfer the page follows (from the address bar, the Activity tab or a send that just landed), or none. */
  panel?: PanelState | null;
  /** The connected wallets' transfers for the Activity and Claim tabs. Left out, it follows the wallets: none, or no transfers. */
  history?: HistoryState;
  /** Show more under the Claim and Activity lists, when a list goes on past the rows read. Left out, no list has it. */
  more?: { claim: MoreControl; activity: MoreControl; filtered?: MoreControl };
  /** The Activity filter in force (the switch on, the Activity tab) and what a pick does; `history` is then the filtered list and `seen` the unfiltered rows read, whose tokens the Token menu offers first. Left out: no bar. */
  filter?: { value: ActivityFilter; onChange: (f: ActivityFilter) => void; seen: readonly TransferView[] };
  /** The numbers on the Claim and Activity tabs (the screens draw them). Left out, no number shows. */
  counts?: TabCounts;
  /** The claim and move buttons. Left out, there are none. */
  claims?: ClaimControl;
  /** The messages the connected wallets sent that are ready to claim (the redesign's switch on): the app reads them once for the Messages page and the Claim tab. Left out, the Messages page reads them itself. */
  messagesReady?: ClaimableMessages;
  /** A claim signed on the Messages page moved a message on: the app reads the ready messages again. Left out, nothing is told. */
  onMessagesMoved?: () => void;
  /** The Add a token tab: the state of an add and what a click does. Left out, the tab cannot add. */
  add?: AddControl;
  /** Bridge it: opens the Bridge tab with this token selected. */
  onBridgeIt?: (mint: string) => Promise<boolean>;
  /** The Tokens tab's Bridge button: the Bridge tab opens with this token picked, in the direction it can go. Left out, the rows have no Bridge button. */
  onBridgeToken?: (t: TokenEntry) => void;
  /** a token that was just made bridgeable, as Solgate lists it: it joins the list and the Bridge tab opens on it. */
  onSendToken?: (t: TokenEntry, romeNetworkId: number) => void;
  /** A row of the Activity tab was chosen: the record the list holds for it. */
  onOpenTransfer?: (t: TransferView) => void;
  error: string | null;
  /** The same failure with its Details and next steps (errors/view.ts). */
  errorView?: ErrorView | null;
  busy: boolean;
  /** put the followed transfer away, so the form is back. */
  onCloseTransfer?: () => void;
  /** the token pasted from another chain that Rome has not seen, which the form is on, or none. */
  pasted?: PastedToken | null;
  /** a pasted token was chosen (the form moves onto it, sending into Rome), or null to leave it. */
  onPasted?: (p: PastedToken | null) => void;
  /** a token found on its home chain that no Rome chain has yet (Add a token): the Bridge tab opens on it, sending into that Rome chain. */
  onBridgeFrom?: (p: PastedToken, romeNetworkId: number) => void;
  /** the page's one set of signers, which sign the requester's setup calls. */
  signers?: StepSigners;
  onTab: (t: Tab) => void;
  onDirection: (d: Direction) => void;
  onRomeSide: (s: RomeSide) => void;
  /** A Rome chain was chosen: the page goes to Rome on it. */
  onRomeChain?: (networkId: number) => void;
  onOther: (id: number) => void;
  onMint: (mint: string) => void;
  onAmount: (text: string) => void;
  onAction: () => void;
}
