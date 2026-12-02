import type { ChainView } from "./api";
import type { EvmNetwork } from "../wallet/evm";

/**
 * What a wallet is told to add for the chain with this id (wallet_addEthereumChain): the chain's public node (a Rome chain's is its proxy) and its coin's own symbol and decimals, all
 * as the API gives them. Null when the list does not name the chain, or leaves out a public https node, the symbol or the decimals: nothing is assumed (no "ETH, 18", no "USDC, 18").
 */
export function evmNetworkOf(chains: ChainView[] | null | undefined, chainId: number | null): EvmNetwork | null {
  const chain = chainId === null ? undefined : chains?.find((c) => c.chainId === chainId);
  if (!chain) return null;
  if (!chain.publicRpcUrl?.startsWith("https://") || !chain.nativeSymbol || chain.nativeDecimals == null) return null;
  return { chainId: chainId as number, name: chain.name, symbol: chain.nativeSymbol, decimals: chain.nativeDecimals, rpcUrl: chain.publicRpcUrl };
}
