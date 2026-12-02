import { zeroAddress, type Hex } from "viem";
import { bridgeAbi } from "../routes/abis.js";
import { CallReverted } from "../routes/reader.js";
import { isCoinOrigin, type ChainCoin } from "./coins.js";

/** A token's origin as the coins and the bridges name it: the network it was born on and its address there, lower case. */
export type Origin = Parameters<typeof isCoinOrigin>[1];
export const originOf = (network: number, address: string): Origin => ({ network, token: String(address).toLowerCase() });

/**
 * A token's address on an AggLayer chain other than Rome, from that chain's own bridge: the one rule behind the token list's EVM links (api/presentation.ts) and the arrival fact of a transfer (api/arrival.ts).
 * `born`: where the token was born and its address there (the origin the bridges name). A token whose origin is the chain's own coin is the zero address there (no token to list). ETH on a chain whose coin is something else is the bridge's WETH (undefined when that chain has none). The chain the
 * token was born on holds it at its own address. Anything else is the copy the bridge made (null while it has made none). `known`: a copy read before, which never changes. Throws when the chain's node does not answer.
 */
export async function evmLinkOn(o: {
  read<T>(networkId: number, to: string, abi: typeof bridgeAbi, functionName: string, args: readonly unknown[]): Promise<T>;
  born: Origin;
  chain: { id: number; bridge: Hex; coin: ChainCoin };
  known?: string | null | undefined;
}): Promise<string | null | undefined> {
  const { born, chain } = o;
  if (isCoinOrigin(chain.coin, born)) return zeroAddress;
  if (born.network === 0 && born.token === zeroAddress) return chain.coin.weth ?? undefined;
  if (chain.id === born.network) return born.token;
  if (o.known) return o.known;
  const copy = await o.read<Hex>(chain.id, chain.bridge, bridgeAbi, "getTokenWrappedAddress", [born.network, born.token]).catch((e: unknown) => (e instanceof CallReverted ? zeroAddress : Promise.reject(e)));
  return copy === zeroAddress ? null : copy.toLowerCase();
}
