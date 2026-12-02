import { decodeAbiParameters, zeroAddress, type Hex } from "viem";
import { bridgeAbi } from "../routes/abis.js";
import { CallReverted } from "../routes/reader.js";
import type { ChainService } from "./chains.js";
import { ApiError } from "./errors.js";

// A chain's own coin. The bridge of each chain records which token is its gas token (gasTokenNetwork, gasTokenAddress) and, where that is not ETH,
// the token that stands for ETH (WETHToken). None of the three changes after the bridge is initialised, so each chain's are read once and kept in the process.

/** What a chain's own coin is, and where ETH is. */
export interface ChainCoin {
  networkId: number;
  /** The coin's origin: the bridge's gas token. (0, the zero address) is ETH. A token with this origin is the zero address on this chain and is sent as `value`. */
  gas: { network: number; address: Hex };
  /** ETH on a chain whose coin is not ETH: the bridge's WETHToken, which the bridge burns (no approval). Null when the coin is ETH (WETHToken is zero) and for no other reason. */
  weth: Hex | null;
  /** The coin's symbol and decimals: ETH and 18 where the gas token is ETH, else the gas token's own as the bridge stores them (gasTokenMetadata), else what the chain's facts say (null when they say nothing; never guessed). */
  symbol: string | null;
  decimals: number | null;
  /** The coin is ETH. */
  isEth: boolean;
}

export interface CoinDeps {
  chains: ChainService;
  /** A chain's bridge contract, null when not known. */
  bridgeAddress(networkId: number): Promise<Hex | null>;
  read<T>(networkId: number, to: string, abi: typeof bridgeAbi, functionName: string, args: readonly unknown[]): Promise<T>;
}

/** Whether a token's origin is this chain's gas token, i.e. the token is this chain's coin. */
export const isCoinOrigin = (coin: ChainCoin, origin: { network: number; token: string }): boolean =>
  origin.network === coin.gas.network && origin.token.toLowerCase() === coin.gas.address.toLowerCase();

export function createCoinService(deps: CoinDeps) {
  const kept = new Map<number, Promise<ChainCoin>>();

  async function load(networkId: number): Promise<ChainCoin> {
    const { chain } = await deps.chains.get(networkId);
    // Network 0 is Ethereum, the L1 every chain settles on: its coin is ETH by definition, and nothing is asked of it.
    if (networkId === 0) return { networkId, gas: { network: 0, address: zeroAddress }, weth: null, symbol: "ETH", decimals: 18, isEth: true };
    const bridge = await deps.bridgeAddress(networkId);
    if (!bridge) throw new ApiError(400, "chain_not_set_up", `${chain?.name ?? `Network ${networkId}`} is not set up yet: its bridge is not known to us.`, { chain: chain?.name ?? `Network ${networkId}` });
    const [network, address, weth, meta] = await Promise.all([
      deps.read<number>(networkId, bridge, bridgeAbi, "gasTokenNetwork", []),
      deps.read<Hex>(networkId, bridge, bridgeAbi, "gasTokenAddress", []),
      deps.read<Hex>(networkId, bridge, bridgeAbi, "WETHToken", []),
      // A bridge that has no such call (an older one) says nothing here; an outage is not an answer and fails the read.
      deps.read<Hex>(networkId, bridge, bridgeAbi, "gasTokenMetadata", []).catch((e: unknown) => (e instanceof CallReverted ? ("0x" as Hex) : Promise.reject(e))),
    ]);
    const gas = { network: Number(network), address: address.toLowerCase() as Hex };
    const isEth = gas.network === 0 && gas.address === zeroAddress;
    // The gas token's own symbol and decimals, as the bridge stores them (abi.encode(name, symbol, decimals), the metadata of every coin leaf); the chain's facts only where it stores none.
    let own: { symbol: string; decimals: number } | null = null;
    if (!isEth && meta && meta !== "0x") {
      try {
        const [, symbol, decimals] = decodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], meta);
        own = { symbol, decimals };
      } catch {
        own = null;
      }
    }
    return { networkId, gas, weth: weth === zeroAddress ? null : (weth.toLowerCase() as Hex), symbol: isEth ? "ETH" : (own?.symbol ?? chain?.nativeSymbol ?? null), decimals: isEth ? 18 : (own?.decimals ?? chain?.nativeDecimals ?? null), isEth };
  }

  return {
    /** The chain's coin, read from its bridge on first use and then kept. A failed read is not kept: the next call asks again. */
    coinOf(networkId: number): Promise<ChainCoin> {
      let coin = kept.get(networkId);
      if (!coin) {
        coin = load(networkId);
        kept.set(networkId, coin);
        coin.catch(() => kept.delete(networkId));
      }
      return coin;
    },
  };
}

export type CoinService = ReturnType<typeof createCoinService>;
