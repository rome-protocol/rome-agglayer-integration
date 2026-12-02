// The transfer record: one row per bridge deposit, written by the API (outbound, at send) and the
// worker (every stage after). Each stage and what moves a row along is named below.

/**
 * In order. A row only moves to a later one, and only the claim worker moves it. certified: the origin chain's block with the deposit
 * is final, so AggKit certifies it. settled: on Ethereum. ready_to_claim: the destination does not claim for the user. claimed: claimed
 * on the destination. received: delivered, so the row is closed (an EVM receiver right after the claim; a Solana wallet once the SPL is
 * in its own token account). in_rome_account is from the first schema and is no longer written: claimed says it.
 */
export const STATUSES = ["sent", "certified", "settled", "ready_to_claim", "claimed", "in_rome_account", "received"] as const;
export type TransferStatus = (typeof STATUSES)[number];

export interface NewTransfer {
  direction: "out" | "in";
  originNetwork: number;
  destinationNetwork: number;
  /** The bridge's deposit count on the origin network; with originNetwork it identifies the deposit. */
  depositCount: number;
  /**
 * The wallet that acts next on the transfer, and whose history lists it: the sender for an outbound
 * transfer, the receiving wallet for an inbound one (so "Move to my wallet" resumes from its history).
 * An EVM wallet is its address. A Solana wallet is always its Rome address, keccak256(pubkey)[12..32],
 * lowercased, which the worker fills from chain data and the app derives in the browser.
 */
  userAddress: string;
  recipientAddress: string;
  tokenOriginNetwork: number;
  tokenAddress: string;
  /** Base units, a decimal string (up to uint256). */
  amount: string;
  sourceTxHash: string;
  /** The receiver is a Solana wallet (its Rome address is userAddress): after the claim the SPL still has to be moved to its own token account. */
  toSolanaWallet?: boolean;
  /** An outbound transfer sent from a Solana wallet: its Rome address is the sender (userAddress), proved by the receipt. */
  fromSolanaWallet?: boolean;
  /** The registry record kind of the bridge this transfer goes over, fixed at record time. Defaults to agglayer. */
  bridgeKind?: string;
  /**
 * The leaf's type: 0 a token (the default), 1 a message (AGGLAYER_MESSAGES). A message row keeps the leaf's origin in tokenOriginNetwork and tokenAddress (the network the
 * message was sent from and the contract or wallet that called bridgeMessage), its value in amount, and recipientAddress is the receiver's `onMessageReceived`.
 */
  leafType?: LeafType;
  /** A message: keccak256 of its data (the leaf holds only this hash). Null for a token. */
  dataHash?: string | null;
  /** A message sent in the same transaction as a token, the deposit count (same origin network) of the token leaf, which is claimed first. Null otherwise. */
  claimAfter?: number | null;
  /**
 * When the deposit was made on its chain (its block's time). The "sent" stage is stamped with it, so a row recorded late (the worker's recorder finding it after a pause) still has "sent" before
 * the stages the chain's own times give ("certified", "settled"). Absent: the time the row is recorded.
 */
  sentAt?: Date;
  /** The deposit was posted through POST /v1/transfers (the page or the API), with or without the Solana hint. A row only the worker's recorder made is false: the recorder cannot know the wallet kind, so the auto-claim leaves such a row to its person. */
  posted?: boolean;
}

export type LeafType = 0 | 1;

/** One stage's record: the transaction that made it true (null when none does) and when. `balance` is the Solana receiver's Rome-account balance at the claim. */
export interface StageRecord {
  txHash: string | null;
  at: string;
  balance?: string;
}

export interface Transfer extends NewTransfer {
  id: string;
  toSolanaWallet: boolean;
  fromSolanaWallet: boolean;
  bridgeKind: string;
  /** Absent on a row built before messages (a test's, say): read as a token. The store always sets all three. */
  leafType?: LeafType;
  dataHash?: string | null;
  claimAfter?: number | null;
  stages: Partial<Record<TransferStatus, StageRecord>>;
  status: TransferStatus;
  needsAttention: boolean;
  attentionReason: string | null;
  claimTxHash: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** What a status page polls: small, and the shape kept in Redis. */
export interface StatusView {
  status: TransferStatus;
  needsAttention: boolean;
  claimTxHash: string | null;
  updatedAt: string;
}

export interface HistoryPage {
  items: Transfer[];
  /** Opaque; pass it back for the next page. Null on the last page. */
  nextCursor: string | null;
}
