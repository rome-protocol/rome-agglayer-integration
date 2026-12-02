import type { TokenEntry, TransferView } from "../app/api";
import type { ClaimKind } from "./model";
import type { ClaimUi } from "./run";

/** Update all: the update rows it started with (their ids), and whether it is still going. */
export interface UpdateBatch { ids: string[]; running: boolean }

/** What the page hands the screens: the state of each transfer's button, and what a click does. */
export interface ClaimControl {
  uiOf(id: string): ClaimUi;
  /** A claim or move is under way: no other button is clickable until it ends. */
  busy: boolean;
  /** The API's Receive switch: an arrived transfer to a Solana wallet is received (claimed, moved and the fee, in one approval) by its receiver. Left out, it is off. */
  receive?: boolean;
  /** The API's fee switch: with it off, Receive's lines say "Bridge fee: none" and nothing is read for the amount. Left out, it is off. */
  fee?: boolean;
  /** The connected EVM wallet: a transfer into Rome is claimed by the wallet it was sent to. */
  evm?: string | null;
  /** The connected Solana wallet, which the lines under a Receive button read the fee for. */
  solana?: string | null;
  /** What the connected Solana wallet calls itself, which the line under a Receive button names. */
  solanaName?: string | null;
  /** Goes to the Activity tab, where a claim or move in flight is followed. Left out, no way there is offered. */
  toActivity?: (() => void) | undefined;
  /** Reads the Claim and Activity lists again, for the "Try again" line of a list that could not load. */
  reload?(): void;
  /** The page read this transfer: takes back a done state that came from a `recording` answer when the read shows the move still to do. */
  seen?(t: TransferView): void;
  run(t: TransferView, kind: ClaimKind): void;
  /** The tokens an EVM wallet can update, and what the Update button does. Left out, there are none. */
  updates?: TokenEntry[];
  update?(entry: TokenEntry): void;
  /** Updates these tokens one after another, each its own approval, and stops at the first that does not finish. `batch` is its progress. */
  updateAll?(entries: TokenEntry[]): void;
  batch?: UpdateBatch | null;
}
