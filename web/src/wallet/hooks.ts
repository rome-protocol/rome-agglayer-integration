// What a step tells the page about its wallet prompts, so the page can say "Confirm in your wallet" from the moment the wallet is asked and
// can say plainly when the wallet has not opened its request. Optional everywhere: a caller that does not care passes none.

export interface StepHooks {
  /** The wallet is being asked now: a request is due in the wallet. Said before each request, so a step with two prompts says it twice. `again`: the same transaction asked a second time because its blockhash died before it was sent (the wallet-fixes switch). `flagged`: the same request asked a second time at once because the wallet refused the first in a moment (the wallet-fixes switch). */
  walletAsked(again?: boolean, flagged?: boolean): void;
  /** The wallet has signed the last thing it was asked for: what is left is sending and checking it. */
  walletAnswered(): void;
  /** The wallet gave back the hash of the transaction, before it is mined. */
  hashed?(hash: string): void;
}
