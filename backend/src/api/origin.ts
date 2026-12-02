import { zeroAddress, type Hex } from "viem";
import type { Cache } from "../db/cache.js";
import { bridgeAbi } from "../routes/abis.js";
import type { ChainService } from "./chains.js";
import type { CoinService } from "./coins.js";
import { ApiError, viaUpstream } from "./errors.js";
import { clientKey, createRateLimiter } from "./ratelimit.js";

/** Like the balances read: a page asks once for each address a person pastes. */
export const ORIGIN_LIMIT = { max: 120, windowMs: 60_000 };
/** Where a token was born never changes once the bridge has wrapped it, and an address it has not wrapped cannot become a wrapped copy later: kept five minutes, a day as the last good copy. */
const ORIGIN_TTL_SECONDS = 300;
const ORIGIN_LAST_GOOD_SECONDS = 86_400;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export interface OriginDeps {
  chains: ChainService;
  /** Each chain's own coin and WETH token (api/coins.ts): the zero address is the coin, and the WETH token is ETH. */
  coins: Pick<CoinService, "coinOf">;
  /** A chain's bridge contract, null when not known. */
  bridgeAddress(networkId: number): Promise<Hex | null>;
  read<T>(networkId: number, to: string, abi: typeof bridgeAbi, functionName: string, args: readonly unknown[]): Promise<T>;
  cache: Cache;
  /** The Rome chain this service bridges: its kept answers are its own. */
  romeNetworkId: number;
  rateLimit?: { max: number; windowMs: number; now?: () => number };
}

/** Where a token on a chain was born: the network and the token's address there. A token the chain's bridge has not wrapped was born on that chain itself; the chain's coin and its WETH token are named by what they are. */
export interface TokenOrigin { network: number; token: string }

/**
 * Where the token at an address on an AggLayer chain was born (GET /v1/tokens/origin), asked of that chain's own bridge (wrappedTokenToTokenInfo). The page asks before it
 * calls a pasted address "new to Solana": an address that is the bridge's own copy of a token born elsewhere (a Rome token on Sepolia, a token of a third chain) is that token, not a new one.
 */
export function createOriginService(deps: OriginDeps) {
  const limit = createRateLimiter(deps.rateLimit ?? ORIGIN_LIMIT);
  async function load(networkId: number, address: string): Promise<TokenOrigin> {
    const coin = await deps.coins.coinOf(networkId);
    // The zero address is the chain's own coin, named by its gas token (ETH is (0, zero); OKB on X Layer is (0, OKB on Ethereum)). The WETH token of a chain whose coin is not ETH is ETH.
    if (address === zeroAddress) return { network: coin.gas.network, token: coin.gas.address };
    if (coin.weth && address === coin.weth) return { network: 0, token: zeroAddress };
    const bridge = await deps.bridgeAddress(networkId);
    if (!bridge) throw new ApiError(400, "chain_not_set_up", "That chain's bridge is not known to us yet.");
    const [net, token] = await deps.read<readonly [number, Hex]>(networkId, bridge, bridgeAbi, "wrappedTokenToTokenInfo", [address]);
    return token === zeroAddress ? { network: networkId, token: address } : { network: Number(net), token: token.toLowerCase() };
  }
  /** The kept answer for an address on a chain, in lower case: the page's lookup and the quote ask the same key, so one read serves both. */
  const kept = async (id: number, lower: string): Promise<TokenOrigin> =>
    (await viaUpstream(deps.cache.getOrLoadStale(`origin:${deps.romeNetworkId}:${id}:${lower}`, ORIGIN_TTL_SECONDS, () => load(id, lower), ORIGIN_LAST_GOOD_SECONDS))).value;
  return {
    /** Where a token on a chain we already hold (the quote's source) was truly born, from that chain's own bridge. */
    bornOn: (networkId: number, address: string): Promise<TokenOrigin> => kept(networkId, address.toLowerCase()),
    allow: (ip: string): boolean => limit(clientKey(ip)),
    async originOf(network: string, address: string): Promise<{ network: number; address: string; born: TokenOrigin }> {
      if (!/^\d{1,9}$/.test(network ?? "")) throw new ApiError(400, "bad_network", "network must be an AggLayer network id.");
      if (!ADDRESS.test(address ?? "")) throw new ApiError(400, "bad_address", "address must be a 0x token address.");
      const id = Number(network);
      const { chain } = await viaUpstream(deps.chains.get(id));
      if (!chain || chain.kind === "rome") throw new ApiError(400, "unknown_chain", "That is not an AggLayer chain we serve.");
      const lower = address.toLowerCase();
      return { network: id, address: lower, born: await kept(id, lower) };
    },
  };
}

export type OriginService = ReturnType<typeof createOriginService>;
