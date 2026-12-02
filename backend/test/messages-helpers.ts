import { encodeAbiParameters, encodeEventTopics, parseAbiItem, type Hex } from "viem";
import { createTransferService } from "../src/api/transfers.js";
import type { ChainView } from "../src/api/chains.js";
import type { Switches } from "../src/config.js";
import type { TxReceipt } from "../src/routes/reader.js";
import type { NewTransfer, Transfer } from "../src/transfers/types.js";
import { OFF_SWITCHES } from "./api-helpers.js";
import type { Guards } from "../src/api/guards.js";

// AggLayer messages (AGGLAYER_MESSAGES): the fakes the unit tests of the record and claim services share. No Postgres, no Redis, no node.
export const ROME = 7;
export const OTHER = 9;
export const SEPOLIA = 0;
export const ROME_BRIDGE = "0x00000000000000000000000000000000000000b7";
export const OTHER_BRIDGE = "0x00000000000000000000000000000000000000b9";
export const ETH_BRIDGE = "0x00000000000000000000000000000000000000b0";
export const SENDER = "0x00000000000000000000000000000000000000c1";
export const RECEIVER = "0x00000000000000000000000000000000000000d1";
export const TOKEN = "0x00000000000000000000000000000000000000e1";
export const hash = (n: number): string => `0x${n.toString(16).padStart(64, "0")}`;

const EVENT = parseAbiItem("event BridgeEvent(uint8 leafType, uint32 originNetwork, address originAddress, uint32 destinationNetwork, address destinationAddress, uint256 amount, bytes metadata, uint32 depositCount)");

/** A BridgeEvent log as the bridge emits it (no indexed fields). */
export function bridgeLog(address: string, e: { leafType?: number; origin: number; from: string; destination: number; to: string; amount?: bigint; metadata?: Hex; count: number }) {
  const data = encodeAbiParameters(EVENT.inputs, [e.leafType ?? 0, e.origin, e.from as Hex, e.destination, e.to as Hex, e.amount ?? 0n, e.metadata ?? "0x", e.count]);
  return { address, topics: encodeEventTopics({ abi: [EVENT] }) as string[], data };
}
export const receiptOf = (txHash: string, logs: TxReceipt["logs"], over: Partial<TxReceipt> = {}): TxReceipt => ({ transactionHash: txHash, from: SENDER, status: "0x1", logs, ...over });

const chain = (networkId: number, name: string, kind: ChainView["kind"]): ChainView => ({
  networkId, name, kind, vm: "evm", nativeSymbol: "ETH", nativeDecimals: 18, etaSeconds: null, etaInSeconds: null, etaOutSeconds: null, autoClaim: null, claimOnChain: null, explorerUrl: "https://x.example", chainId: networkId, publicRpcUrl: null,
} as ChainView);
export const CHAINS = [chain(ROME, "Rome", "rome"), chain(OTHER, "Other Chain", "agglayer"), chain(SEPOLIA, "Sepolia", "ethereum")];

/** The store as the record service uses it, in memory: one row per (origin network, deposit count) like the table's unique key. */
export function memoryStore() {
  const rows: Transfer[] = [];
  let id = 0;
  const inserts: NewTransfer[] = [];
  const store = {
    rows, inserts,
    async insert(n: NewTransfer) {
      inserts.push(n);
      const hit = rows.find((r) => r.originNetwork === n.originNetwork && r.depositCount === n.depositCount);
      if (hit) return { transfer: hit, created: false };
      const t: Transfer = {
        ...n, id: `00000000-0000-4000-8000-${String(++id).padStart(12, "0")}`, toSolanaWallet: n.toSolanaWallet ?? false, fromSolanaWallet: n.fromSolanaWallet ?? false, bridgeKind: n.bridgeKind ?? "agglayer",
        leafType: n.leafType ?? 0, dataHash: n.dataHash ?? null, claimAfter: n.claimAfter ?? null, posted: n.posted ?? false, stages: { sent: { txHash: n.sourceTxHash, at: new Date(0).toISOString() } }, status: "sent", needsAttention: false, attentionReason: null, claimTxHash: null,
        createdAt: new Date(0), updatedAt: new Date(0), userAddress: n.userAddress.toLowerCase(), recipientAddress: n.recipientAddress.toLowerCase(), sourceTxHash: n.sourceTxHash.toLowerCase(),
      };
      // the table stores addresses lower case
      for (const k of ["tokenAddress"] as const) t[k] = t[k].toLowerCase();
      rows.push(t);
      return { transfer: t, created: true };
    },
    get: async (i: string) => rows.find((r) => r.id === i) ?? null,
    history: async (u: string) => ({ items: rows.filter((r) => r.userAddress === u), nextCursor: null }),
    claimable: async () => [] as Transfer[],
    claimablePage: async () => ({ items: [] as Transfer[], nextCursor: null }),
    markSolanaWallet: async () => null,
    async markPosted(id: string) {
      const r = rows.find((x) => x.id === id);
      if (!r || r.posted === true) return null;
      r.posted = true;
      return r;
    },
    async markFromSolanaWallet(id: string) {
      const r = rows.find((x) => x.id === id);
      if (!r || r.fromSolanaWallet) return null;
      r.fromSolanaWallet = true;
      return r;
    },
    bySourceTx: async (tx: string) => rows.filter((r) => r.sourceTxHash === tx.toLowerCase()).sort((a, b) => (a.leafType ?? 0) - (b.leafType ?? 0) || a.depositCount - b.depositCount),
  };
  return store;
}

/** The record service over fakes: receipts by (network, hash). `claim` is whatever the test needs of the claim route. */
export function makeService(o: { messages: boolean; receipts?: Map<string, TxReceipt>; claim?: Record<string, unknown>; switches?: Partial<Switches>; guards?: Guards } = { messages: false }) {
  const store = memoryStore();
  const receipts = o.receipts ?? new Map<string, TxReceipt>();
  const switches = { ...OFF_SWITCHES, outbound: true, inbound: true, messages: o.messages, ...o.switches } as unknown as Switches;
  const service = createTransferService({
    store, receipts: { receipt: async (n: number, tx: string) => receipts.get(`${n}:${tx}`) ?? null },
    bridgeAddress: async (n: number) => ({ [ROME]: ROME_BRIDGE, [OTHER]: OTHER_BRIDGE, [SEPOLIA]: ETH_BRIDGE })[n] as Hex ?? null,
    chains: { get: async (n: number) => ({ chain: CHAINS.find((c) => c.networkId === n) ?? null, stale: false }), list: async () => ({ chains: CHAINS, stale: false }) } as never,
    coins: { coinOf: async () => null } as never, tokens: { list: async () => ({ tokens: [] }) } as never,
    romeNetworkId: ROME, switches, ...(o.guards && { guards: o.guards }), claim: { cache: { getOrLoad: async (_k: string, _t: number, load: () => Promise<unknown>) => load() }, readsFor: () => undefined, read: async () => false, route: async () => ({ steps: [] }), ...o.claim } as never,
    rateLimit: { max: 1000, windowMs: 60_000 },
  });
  return { service, store, receipts };
}
