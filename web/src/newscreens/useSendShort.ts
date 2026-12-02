"use client";

import { useEffect, useState } from "react";
import type { ChainView } from "../app/api";
import type { QuoteState } from "../bridge/quote";
import { useRomeBalance, useSolBalance } from "../addtoken/balance";

/** The least SOL a Solana send can pay with: base fees for two signatures. Under this the wallet cannot send at all; above it the wallet may still be short, which only the wallet knows, so this check never refuses a send that could have gone. */
export const SOL_FLOOR_LAMPORTS = 10_000n;

/**
 * The pre-check as a plain function: the wallet is short when its coin is under what the send needs. An EVM wallet is judged against the quote's own gas cost (wei); a Solana wallet against the bridge fee and the base fees
 * (lamports). Null while a figure is not known: nothing is refused on a guess.
 */
export function shortOn(i: { lane: "evm" | "solana"; gasCost: bigint | null; evmBalance: bigint | null; solBalance: bigint | null; feeLamports: bigint; native: string }): { text: string } | null {
  if (i.lane === "evm") return i.gasCost !== null && i.evmBalance !== null && i.evmBalance < i.gasCost ? { text: `Not enough ${i.native} for gas` } : null;
  return i.solBalance !== null && i.solBalance < i.feeLamports + SOL_FLOOR_LAMPORTS ? { text: "Not enough SOL for the fee" } : null;
}

/**
 * Whether the signing wallet cannot pay for the send, known before the click: the gas coin of the sending chain (an EVM wallet, against the quote's own cost) or SOL (a Solana wallet, against the bridge
 * fee and the base fees). Null while it is not known, and whenever the wallet can pay. The balance is read again when the page is shown again, so a top-up lifts the button.
 */
export function useSendShort(i: { chain: ChainView | null; lane: "evm" | "solana"; evm: string | null; solana: string | null; quote: QuoteState; onChain: boolean }): { text: string } | null {
  const [again, setAgain] = useState(0);
  const ready = i.quote.kind === "ready" ? i.quote.quote : null;
  const cost = i.lane === "evm" && ready?.sourceGas ? BigInt(ready.sourceGas.cost) : null;
  const evmBal = useRomeBalance(i.lane === "evm" && cost !== null && i.onChain ? i.chain : null, i.evm, again);
  const solBal = useSolBalance(i.lane === "solana" && ready !== null ? i.solana : null, again);
  const native = ready?.sourceGas?.symbol ?? i.chain?.nativeSymbol ?? "gas coin";
  const found = shortOn({ lane: i.lane, gasCost: cost, evmBalance: evmBal, solBalance: ready !== null ? solBal : null, feeLamports: BigInt(ready?.fee?.lamports ?? "0"), native });
  const short = found !== null;
  useEffect(() => {
    if (!short) return undefined;
    const on = (): void => setAgain((n) => n + 1);
    window.addEventListener("focus", on);
    return () => window.removeEventListener("focus", on);
  }, [short]);
  return found;
}
