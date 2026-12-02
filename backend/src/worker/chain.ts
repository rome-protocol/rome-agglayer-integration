import { AbiDecodingZeroDataError, toEventSelector, pad, toHex, zeroAddress, type Abi, type Hex } from "viem";
import type { Transfer } from "../transfers/types.js";
import { erc20Abi } from "../routes/abis.js";
import { CallReverted, readContract, type RouteReads } from "../routes/reader.js";
import { workerAdapterAbi, workerBridgeAbi } from "./abis.js";
import type { Rpc } from "./claimer.js";
import type { Destination } from "./index.js";

/** The bridge's claim event: its first word is the leaf's global index (nothing in it is indexed). */
const CLAIM_EVENT_TOPIC = toEventSelector("ClaimEvent(uint256,uint32,address,address,uint256)");
/** How far back a claim made by someone else is looked for: the worker sees a claim within minutes, and a node refuses a wide range of logs. */
export const CLAIM_LOOKBACK_BLOCKS = 5000;

type Read = <T>(networkId: number, to: Hex, abi: Abi, functionName: string, args: readonly unknown[]) => Promise<T>;

/** The ERC-20 an origin (network, address) is on Rome: its own address when born there, the bridge's WETH for ETH, else the wrapper the bridge made. The zero address when there is none yet. */
export async function romeTokenOfOrigin(read: Read, romeNetworkId: number, romeBridge: Hex, originNetwork: number, originAddress: string): Promise<Hex> {
  if (originNetwork === romeNetworkId) return originAddress as Hex; // born on Rome: its own address
  // ETH has no token address: on Rome it is the ERC-20 the bridge made for it.
  if (originNetwork === 0 && originAddress.toLowerCase() === zeroAddress) return read<Hex>(romeNetworkId, romeBridge, workerBridgeAbi, "WETHToken", []);
  return read<Hex>(romeNetworkId, romeBridge, workerBridgeAbi, "getTokenWrappedAddress", [originNetwork, originAddress]);
}

/** The ERC-20 a transfer's token is on Rome (see romeTokenOfOrigin). */
export function romeTokenOf(read: Read, romeNetworkId: number, romeBridge: Hex, t: Pick<Transfer, "tokenOriginNetwork" | "tokenAddress">): Promise<Hex> {
  return romeTokenOfOrigin(read, romeNetworkId, romeBridge, t.tokenOriginNetwork, t.tokenAddress);
}

/** Where the receiver's balance of a transfer's token is read, and in what unit. A token set up as SPL (SplAdapter) is not an ERC-20: the balance is in its wrapper, in SPL units (the token's units / scale).
 * `adapter` is set for such a token; `legacy` is then the bridge's default ERC-20 for the same origin token (what a claim before the setup minted), if the token has one. */
export type Holding = { holder: Hex; scale: bigint; adapter?: Hex; legacy?: Hex };

/** `settled` keeps the answer per token address: once a token is plain, or an adapter is bound, it does not change, so later visits skip the wrapper and scale reads. */
export async function holdingOf(read: Read, romeNetworkId: number, romeBridge: Hex, t: Pick<Transfer, "tokenOriginNetwork" | "tokenAddress">, settled: Map<string, Holding>): Promise<Holding | undefined> {
  const token = await romeTokenOf(read, romeNetworkId, romeBridge, t);
  if (token === zeroAddress) return undefined;
  if (t.tokenOriginNetwork === romeNetworkId) return { holder: token, scale: 1n }; // born on Rome: a plain ERC-20
  const known = settled.get(token.toLowerCase());
  if (known) return known;
  const keep = (h: Holding): Holding => {
    settled.set(token.toLowerCase(), h);
    return h;
  };
  let wrapper: Hex;
  try {
    wrapper = await read<Hex>(romeNetworkId, token, workerAdapterAbi, "wrapper", []);
  } catch (e) {
    // A plain ERC-20 (the bridge's own wrapper) has no wrapper: that answer is a revert or empty data. Any other error is an outage and is retried.
    if (e instanceof CallReverted || e instanceof AbiDecodingZeroDataError) return keep({ holder: token, scale: 1n });
    throw e;
  }
  if (wrapper === zeroAddress) return undefined; // an adapter not bound yet: nothing held
  const scale = await read<bigint>(romeNetworkId, token, workerAdapterAbi, "scale", []);
  // ETH has no default ERC-20 to look for (computeTokenProxyAddress names a token by origin and address).
  const isEth = t.tokenOriginNetwork === 0 && t.tokenAddress.toLowerCase() === zeroAddress;
  const legacy = isEth ? undefined : ((await read<Hex>(romeNetworkId, romeBridge, workerBridgeAbi, "computeTokenProxyAddress", [t.tokenOriginNetwork, t.tokenAddress])).toLowerCase() as Hex);
  return keep({ holder: wrapper, scale, adapter: token.toLowerCase() as Hex, ...(legacy && { legacy }) });
}

/** The worker's chain reads over the route reader: the bridge's claim record on any chain, and a receiver's token balance on Rome. */
export function createDestination(o: { reads: RouteReads; romeNetworkId: number; bridgeFor(networkId: number): Promise<Hex> }): Destination {
  const read = <T>(networkId: number, to: Hex, abi: Abi, functionName: string, args: readonly unknown[]) => readContract<T>(o.reads, networkId, { to, abi, functionName, args });
  const settled = new Map<string, Holding>();
  // The bridge's gas token (Rome's placeholder): never mapped, whatever deposit names it. Read once.
  let gas: Promise<{ network: number; address: string }> | undefined;
  const gasToken = (bridge: Hex) =>
    (gas ??= Promise.all([read<number>(o.romeNetworkId, bridge, workerBridgeAbi, "gasTokenNetwork", []), read<Hex>(o.romeNetworkId, bridge, workerBridgeAbi, "gasTokenAddress", [])])
      .then(([network, address]) => ({ network: Number(network), address: address.toLowerCase() }))
      .catch((e: unknown) => {
        gas = undefined;
        throw e;
      }));
  const holding = async (t: Transfer) => holdingOf(read, o.romeNetworkId, await o.bridgeFor(o.romeNetworkId), t, settled);
  const balanceIn = (h: Holding, t: Transfer) => readContract<bigint>(o.reads, o.romeNetworkId, { to: h.holder, abi: erc20Abi, functionName: "balanceOf", args: [t.userAddress] });
  // The default ERC-20 may never have been deployed: an address with no code answers nothing, which is zero held.
  const legacyBalance = (legacy: Hex, t: Transfer) =>
    readContract<bigint>(o.reads, o.romeNetworkId, { to: legacy, abi: erc20Abi, functionName: "balanceOf", args: [t.userAddress] }).catch((e: unknown) => (e instanceof CallReverted || e instanceof AbiDecodingZeroDataError ? 0n : Promise.reject(e)));
  return {
    /**
 * the first claim of a token the bridge has never seen is the sender's. A token from another chain that the bridge has no wrapper for yet is that;
 * ETH (the bridge's WETH), a token born on Rome and the gas placeholder never are.
 */
    async needsSendersFirstClaim(t) {
      if (t.tokenOriginNetwork === o.romeNetworkId) return false;
      const token = t.tokenAddress.toLowerCase();
      if (t.tokenOriginNetwork === 0 && token === zeroAddress) return false;
      const bridge = await o.bridgeFor(o.romeNetworkId);
      const g = await gasToken(bridge);
      if (t.tokenOriginNetwork === g.network && token === g.address) return false;
      return BigInt(await read<Hex>(o.romeNetworkId, bridge, workerBridgeAbi, "getTokenWrappedAddress", [t.tokenOriginNetwork, t.tokenAddress])) === 0n;
    },
    async claimTx(q) {
      if (!o.reads.logs || !o.reads.blockNumber) return undefined;
      const head = await o.reads.blockNumber(q.networkId);
      const logs = await o.reads.logs(q.networkId, { address: await o.bridgeFor(q.networkId), topics: [CLAIM_EVENT_TOPIC], fromBlock: Math.max(0, head - CLAIM_LOOKBACK_BLOCKS), toBlock: head });
      const word = pad(toHex(q.globalIndex), { size: 32 });
      return logs.find((l) => l.data.slice(0, 66).toLowerCase() === word)?.tx;
    },
    async isClaimed(q) {
      return readContract<boolean>(o.reads, q.networkId, { to: await o.bridgeFor(q.networkId), abi: workerBridgeAbi, functionName: "isClaimed", args: [q.depositCount, q.sourceNetwork] });
    },
    /** The holder's own balance, in the holder's unit (SPL units for a token set up as SPL). The worker counts with romeHolding. */
    async romeBalance(t) {
      const h = await holding(t);
      return h && balanceIn(h, t);
    },
    /**
 * What the receiver holds of the transfer's token, in the token's own (origin) units, across both places it can sit: the adapter's wrapper (x scale)
 * and the bridge's default ERC-20 (a claim made before the setup, or by hand, minted that). `amount` is what the transfer puts in that count and
 * what Move to my wallet can take out of it: whole SPL units. `holder` names the adapter in force ("" when the token has none).
 */
    async romeHolding(t) {
      const h = await holding(t); // one token lookup for both the balance and the amount
      if (!h) return undefined;
      let balance = (await balanceIn(h, t)) * h.scale;
      if (h.legacy) balance += await legacyBalance(h.legacy, t);
      return { balance, amount: (BigInt(t.amount) / h.scale) * h.scale, holder: h.adapter ?? "", scale: h.scale }; // the bridge's mint pays value / scale
    },
  };
}

/** The reads the message auto-claim makes on the Rome chain besides the bridge's claim record (Destination.isClaimed). */
export interface MessageClaimReads {
  /** The Rome bridge is paused (`isEmergencyState`): every claim reverts. */
  paused(): Promise<boolean>;
  /** The address holds code. */
  hasCode(address: Hex): Promise<boolean>;
  /** The gas the call would use, from `from`. Throws CallReverted when it would revert, NodeRefused when the node refuses it (a compute overrun), NodeTransient when the node cannot answer just now. */
  estimate(call: { from: Hex; to: Hex; data: Hex }): Promise<bigint>;
  /** The Rome chain's gas price now. */
  gasPrice(): Promise<bigint>;
  /** An address's Rome balance, in the gas token's base units. */
  balance(address: Hex): Promise<bigint>;
}

/** The auto-claim's chain reads on Rome: the route reader's estimate, code and gas price, the bridge's pause flag, and the balance from the node (the route reader has no balance read). */
export function createMessageClaimReads(o: { reads: RouteReads; rpc: Rpc; romeNetworkId: number; bridgeFor(networkId: number): Promise<Hex> }): MessageClaimReads {
  const need = <T>(read: T | undefined, what: string): T => {
    if (!read) throw new Error(`the route reader has no ${what}`);
    return read;
  };
  return {
    async paused() {
      return readContract<boolean>(o.reads, o.romeNetworkId, { to: await o.bridgeFor(o.romeNetworkId), abi: workerBridgeAbi, functionName: "isEmergencyState", args: [] });
    },
    hasCode: (address) => need(o.reads.hasCode, "code read").call(o.reads, o.romeNetworkId, address),
    estimate: (call) => need(o.reads.estimateGas, "gas estimate").call(o.reads, o.romeNetworkId, call),
    gasPrice: () => need(o.reads.gasPrice, "gas price read").call(o.reads, o.romeNetworkId),
    async balance(address) {
      return BigInt(await o.rpc<Hex>("eth_getBalance", [address, "latest"]));
    },
  };
}
