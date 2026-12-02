import type { ChainView } from "./api";
import { romeChainOf } from "./rome";

// The network facts the page needs (the Rome chain id, Ethereum's chain id, the Solana cluster and its explorer) come from the API's chain list,
// which reads them from the registry. Nothing here is a build setting and nothing has a testnet default.

export interface SolanaNetwork {
  /** The cluster the Rome chain settles on, in the registry's own words (its chain record's solana.cluster). */
  cluster: string;
  /** The explorer's base URL, without a trailing slash. */
  explorerUrl: string;
}

export interface NetworkFacts {
  romeChainId: number | null;
  ethereumChainId: number | null;
  solana: SolanaNetwork | null;
}

/** What the chain list says of the network, for the chosen Rome chain (the first one while none is chosen). Every field is null until the list has loaded, or when the registry leaves it out. */
export function networkOf(chains: ChainView[] | null, romeId?: number | null): NetworkFacts {
  const rome = romeChainOf(chains, romeId);
  const ethereum = chains?.find((c) => c.kind === "ethereum");
  return { romeChainId: rome?.chainId ?? null, ethereumChainId: ethereum?.chainId ?? null, solana: rome?.solana ?? null };
}

/** The Wallet Standard chain a wallet signs for: its name for the main network is "mainnet", the registry's is "mainnet-beta". */
export const walletChainOf = (cluster: string): string => `solana:${cluster === "mainnet-beta" ? "mainnet" : cluster}`;
