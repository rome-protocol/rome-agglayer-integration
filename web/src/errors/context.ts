// What the page knows that a thrown error does not: the name each connected wallet gives itself. The wallet controller keeps it up to date; a line says its own name where it can, "your wallet" where it cannot.
type Lane = "evm" | "solana";

let names: Record<Lane, string | null> = { evm: null, solana: null };

export function setWalletNames(next: Record<Lane, string | null>): void {
  names = { evm: next.evm, solana: next.solana };
}

/** The name of the wallet of this kind; with no kind, the only connected wallet's name, or undefined when none or both are connected. */
export function walletNameOf(lane?: Lane): string | undefined {
  if (lane) return names[lane] ?? undefined;
  const both = [names.evm, names.solana].filter((n): n is string => n !== null && n !== "");
  return both.length === 1 ? both[0] : undefined;
}
