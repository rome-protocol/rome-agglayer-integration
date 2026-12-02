// Stub chains for the index of tokens on a Rome chain without a Solana path: Rome's bridge (its NewWrappedToken events, its mapping) and our factory (adapterOf, pending). Nothing is live.
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, keccak256, toBytes, zeroAddress, type Abi, type Hex } from "viem";
import { bridgeAbi, bridgeEventsAbi, splFactoryAbi } from "../src/routes/abis.js";
import { LOG_WINDOW, tokenKeyOf } from "../src/routes/foreign.js";
import { FinalizedRefused, readContract, type RouteReads } from "../src/routes/reader.js";
import { ROME_BRIDGE } from "./api-helpers.js";

export const BRIDGE = ROME_BRIDGE.toLowerCase() as Hex;
/** An address made at run time from a label: the repository keeps no addresses, not even test ones. */
export const fixtureAddress = (label: string): Hex => `0x${keccak256(toBytes(`rome-token-fixture:${label}`)).slice(26)}`;
export const FACTORY = fixtureAddress("factory");
export const ROME_ID = 7;
export const ADAPTER = fixtureAddress("adapter");
export const OTHER = fixtureAddress("other");

const addr = (prefix: number, n: number): Hex => `0x${prefix.toString(16).padStart(2, "0")}${n.toString(16).padStart(38, "0")}`;
/** The token numbered n on its home chain, and the bridge's default ERC-20 for it on Rome. */
export const originOf = (n: number): Hex => addr(0xa0, n);
export const wrappedOf = (n: number): Hex => addr(0xb0, n);

export interface Pending { adapter: Hex; override: boolean; since: number }
export interface Chain {
  head: number;
  /** The finalized block the node answers for the "finalized" tag: unset, it is the head (nothing recent to wait for). */
  finalized: number | null;
  /** The node refuses the "finalized" tag, like a proxy that does not serve it. */
  finalizedRefused: boolean;
  /** How many times each block tag was asked: the index reads the finalized block once a run and never the latest. */
  finalizedAsked: number;
  latestAsked: number;
  /** The bridge's logs: where they are and what they say. */
  logs: { block: number; index: number; topics: Hex[]; data: Hex }[];
  /** getTokenWrappedAddress by origin key; a token not named here is unmapped (the zero address). */
  mapped: Map<string, Hex>;
  /** wrappedTokenToTokenInfo by wrapped address. */
  info: Map<string, { network: number; token: Hex }>;
  /** The factory's adapterOf and pending, by key. */
  adapters: Map<string, Hex>;
  pending: Map<string, Pending>;
  /** pendingExpiry, in seconds. */
  expiry: number;
  /** The factory's bridge: Rome's own unless a test sets another. */
  factoryBridge: Hex;
  down: boolean;
  logsDown: boolean;
  /** The most blocks this chain's proxy answers in one eth_getLogs that names an address (1,000,000 on the proxy measured 2026-11-04; another Rome chain's can be lower). */
  window: number;
  /** One eth_getLogs fails once this many have been asked (a node that fails part way). */
  failLogsAfter: number | null;
  ranges: [number, number][];
  asked: string[];
  /** Reads of one function fail like an outage. */
  failRead: string | null;
}

export function newWrappedLog(n: number, block: number, index = 0, over: { name?: string; symbol?: string; decimals?: number; network?: number; token?: Hex; wrapped?: Hex; metadata?: Hex } = {}) {
  const metadata = over.metadata ?? encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], [over.name ?? `Token ${n}`, over.symbol ?? `T${n}`, over.decimals ?? 18]);
  return {
    block, index,
    topics: encodeEventTopics({ abi: bridgeEventsAbi, eventName: "NewWrappedToken" }) as Hex[],
    data: encodeAbiParameters([{ type: "uint32" }, { type: "address" }, { type: "address" }, { type: "bytes" }], [over.network ?? 0, over.token ?? originOf(n), over.wrapped ?? wrappedOf(n), metadata]),
  };
}

/** The chain after the bridge claimed tokens 1..count (token n at block 100 * n), each still on the bridge's default ERC-20. */
export function fakeChain(count = 0, over: Partial<Chain> = {}) {
  const c: Chain = { head: 100 * count + 50, finalized: null, finalizedRefused: false, finalizedAsked: 0, latestAsked: 0, logs: [], mapped: new Map(), info: new Map(), adapters: new Map(), pending: new Map(), expiry: 86_400, factoryBridge: BRIDGE, down: false, logsDown: false, failLogsAfter: null, window: LOG_WINDOW, ranges: [], asked: [], failRead: null, ...over };
  for (let n = 1; n <= count; n++) claimed(c, n, 100 * n);
  const keyOf = (network: number, token: Hex) => tokenKeyOf(network, token);
  let logCalls = 0;
  const reads: Pick<RouteReads, "logs" | "blockNumber" | "finalizedBlock" | "evmCall"> = {
    async blockNumber() {
      c.latestAsked += 1;
      if (c.down) throw new Error("the node did not answer");
      return c.head;
    },
    async finalizedBlock() {
      c.finalizedAsked += 1;
      if (c.down) throw new Error("the node did not answer");
      if (c.finalizedRefused) throw new FinalizedRefused("eth_getBlockByNumber: the node refused the finalized tag");
      return c.finalized ?? c.head;
    },
    async logs(_id, q) {
      logCalls += 1;
      c.ranges.push([q.fromBlock, q.toBlock]);
      // Like a Rome proxy's cap on a call that names an address (1,000,000 blocks on the proxy measured 2026-11-04): a range over the chain's window is refused.
      if (c.down || c.logsDown || q.toBlock - q.fromBlock + 1 > c.window || (c.failLogsAfter !== null && logCalls > c.failLogsAfter)) throw new Error("eth_getLogs: the node refused the call");
      if (q.address.toLowerCase() !== BRIDGE) return [];
      return c.logs.filter((l) => l.block >= q.fromBlock && l.block <= q.toBlock).map((l) => ({ topics: l.topics, data: l.data, block: l.block, index: l.index }));
    },
    async evmCall(_id, call) {
      if (c.down) throw new Error("the node did not answer");
      const to = call.to.toLowerCase();
      const abi: Abi = to === FACTORY ? splFactoryAbi : bridgeAbi;
      const d = decodeFunctionData({ abi, data: call.data });
      const args = (d.args ?? []) as unknown[];
      c.asked.push(`${to === FACTORY ? "factory" : "bridge"}:${d.functionName}`);
      if (c.failRead === d.functionName) throw new Error("the node did not answer");
      const answer = (result: unknown) => encodeFunctionResult({ abi, functionName: d.functionName, result } as never);
      const key = (typeof args[0] === "string" ? args[0] : "") as string;
      if (to === FACTORY) {
        switch (d.functionName) {
          case "adapterOf": return answer(c.adapters.get(key) ?? zeroAddress);
          case "pending": return answer(c.pending.get(key)?.adapter ?? zeroAddress);
          case "pendingOverride": return answer(c.pending.get(key)?.override ?? false);
          case "pendingSince": return answer(BigInt(c.pending.get(key)?.since ?? 0));
          case "pendingExpiry": return answer(BigInt(c.expiry));
          case "bridge": return answer(c.factoryBridge);
        }
      } else if (to === BRIDGE) {
        switch (d.functionName) {
          case "getTokenWrappedAddress": return answer(c.mapped.get(keyOf(args[0] as number, (args[1] as string).toLowerCase() as Hex)) ?? zeroAddress);
          case "wrappedTokenToTokenInfo": {
            const i = c.info.get((args[0] as string).toLowerCase());
            return answer([i?.network ?? 0, i?.token ?? zeroAddress]);
          }
        }
      }
      throw new Error(`unexpected read ${to} ${d.functionName}`);
    },
  };
  const read = <T>(networkId: number, to: Hex, abi: Abi, functionName: string, args: readonly unknown[]) => readContract<T>(reads as RouteReads, networkId, { to, abi, functionName, args });
  return { chain: c, reads, read, key: keyOf };
}

/** Token n is claimed on Rome at a block: the bridge deployed its default ERC-20 and logged it. */
export function claimed(c: Chain, n: number, block: number, index = 0, over: Parameters<typeof newWrappedLog>[3] = {}): void {
  c.logs.push(newWrappedLog(n, block, index, over));
  c.mapped.set(tokenKeyOf(over?.network ?? 0, over?.token ?? originOf(n)), over?.wrapped ?? wrappedOf(n));
  c.info.set((over?.wrapped ?? wrappedOf(n)).toLowerCase(), { network: over?.network ?? 0, token: over?.token ?? originOf(n) });
}
