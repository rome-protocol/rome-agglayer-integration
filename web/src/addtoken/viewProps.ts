import type { Wallets } from "../app/bridgeModel";
import type { SolanaNetwork } from "../app/network";
import type { AddOpen, AddState } from "./add";
import type { FactsState } from "./useMintFacts";

export interface AddViewProps {
  text: string;
  onText(t: string): void;
  facts: FactsState;
  /** The Solana cluster and explorer, from the API's chain list. */
  solana: SolanaNetwork | null;
  open: AddOpen;
  wallets: Wallets;
  add: AddState;
  onAdd(): void;
  onConnect(): void;
  /** Bridge it could not list the token now on the page. */
  bridgeFailed: boolean;
  onBridgeIt(mint: string): void;
  /** Token details are on (the new screens): a listed token shows its own logo and the Verified mark. */
  details?: boolean | undefined;
  /** The check of the mint failed: reads it again. Absent: no button under the line. */
  onRetry?: (() => void) | undefined;
}
