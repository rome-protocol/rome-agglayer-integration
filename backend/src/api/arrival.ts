import type { Hex } from "viem";
import { zeroAddress } from "viem";
import type { Cache } from "../db/cache.js";
import type { Transfer } from "../transfers/types.js";
import { holdingOf } from "../worker/chain.js";
import type { RouteService } from "../routes/index.js";
import type { ChainService } from "./chains.js";
import type { CoinService } from "./coins.js";
import { evmLinkOn, originOf } from "./evmlink.js";

/** Where the token of an arrived transfer is on its EVM chain, for the wallet that is to list it. */
export interface Arrival { chainId: number; address: string; symbol: string; decimals: number }

/** A token's address on an AggLayer chain or Ethereum, once made, never changes: the answer is kept a week. A token the bridge has not made there yet (null) is never kept. Rome's answer is not kept (see `of`): a token set up as SPL later moves to its wrapper there. */
const ARRIVAL_TTL_SECONDS = 7 * 86_400;

export interface ArrivalDeps {
  romeNetworkId: number;
  chains: Pick<ChainService, "list">;
  /** A chain's bridge contract (the registry's or the config's); null when unknown. */
  bridgeAddress(networkId: number): Promise<Hex | null>;
  coins: Pick<CoinService, "coinOf">;
  read: RouteService["read"];
  /** A token's own symbol and decimals on a chain (api/tokeninfo.ts). */
  names: { nameOf(networkId: number, address: string): Promise<{ symbol: string; decimals: number } | null> };
  cache: Cache;
}

/**
 * The arrival fact (AGGLAYER_ARRIVED_ACTIONS): the address, symbol and decimals of the token a transfer delivered, on its destination, read from that chain's own bridge and from the token itself: no help from the token list or the token details switch, so a token
 * the list does not hold yet (the first bridge of a token to a chain, which makes the wrapped token as part of the claim) has one the moment it has arrived.
 * Rome: the bridge's token for the origin (`romeTokenOfOrigin`), and for a token Rome set up as SPL its wrapper, the token the wallet holds, as the worker's balance read finds it (`holdingOf`). Any other chain: the rule the token list's EVM links use (`evmLinkOn`).
 * Rome's answer is read on every request, never kept (a set-up changes it); the other chains' answers are kept.
 * Null when the chain has no token to list (its own coin, a token the bridge has not made there, an address that does not say its symbol, a chain with no wallet id, a node that does not answer): best effort, never thrown.
 */
export function createArrival(deps: ArrivalDeps) {
  const settled = new Map<string, Awaited<ReturnType<typeof holdingOf>> & object>();
  const addressOn = async (networkId: number, kind: string, t: Pick<Transfer, "tokenOriginNetwork" | "tokenAddress">): Promise<string | null> => {
    const bridge = await deps.bridgeAddress(networkId);
    if (!bridge) return null;
    if (kind === "rome") return (await holdingOf(deps.read, deps.romeNetworkId, bridge, t, settled))?.holder.toLowerCase() ?? null;
    const coin = await deps.coins.coinOf(networkId);
    const link = await evmLinkOn({ read: deps.read, born: originOf(t.tokenOriginNetwork, t.tokenAddress), chain: { id: networkId, bridge, coin } });
    return link && link !== zeroAddress ? link : null;
  };
  return {
    async of(t: Pick<Transfer, "destinationNetwork" | "tokenOriginNetwork" | "tokenAddress">): Promise<Arrival | null> {
      try {
        const chain = (await deps.chains.list()).chains.find((c) => c.networkId === t.destinationNetwork);
        if (!chain || chain.chainId === null) return null;
        const load = async (): Promise<Arrival | null> => {
          const address = await addressOn(chain.networkId, chain.kind, t);
          if (!address || address === zeroAddress) return null;
          const info = await deps.names.nameOf(chain.networkId, address);
          return info ? { chainId: chain.chainId as number, address, symbol: info.symbol, decimals: info.decimals } : null;
        };
        // Rome: the address is asked of the bridge on every read (a token set up as SPL after its first arrival, or an adapter replaced, changes it); the token's own symbol and decimals stay kept by address (api/tokeninfo.ts).
        if (chain.kind === "rome") return await load();
        const key = `arrival:${deps.romeNetworkId}:${chain.networkId}:${t.tokenOriginNetwork}:${t.tokenAddress.toLowerCase()}`;
        return await deps.cache.getOrLoad<Arrival>(key, ARRIVAL_TTL_SECONDS, load);
      } catch {
        return null;
      }
    },
  };
}

export type ArrivalService = ReturnType<typeof createArrival>;
