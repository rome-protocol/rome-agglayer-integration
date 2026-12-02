// Client for AggKit's bridge service (aggkit c93849d, bridgeservice/; routes under /bridge/v1).
// The two fee estimates a quote needs, and the reads the claim worker follows a deposit with (`AggkitReads`). A timeout and a small
// retry; no state, no indexer.

export interface FeeEstimate {
  gasUnits: number;
  /** What the sender pays: gas units times the gas price, in wei of the network's gas token. Decimal string. */
  cost: string;
  sampleCount: number;
  source: string;
}

export interface ClaimFee {
  applicable: "first_claim" | "repeat_claim";
  estimate: FeeEstimate;
  gasPrice: string;
  computedAt: number;
}

export interface BridgeFee {
  mechanism: "native" | "erc20_lock" | "wrapped_burn";
  estimate: FeeEstimate;
  gasPrice: string;
  computedAt: number;
}

export interface AggkitClient {
  /** Cost of `claimAsset` on `networkId` for a token that comes from `originNetwork`. */
  claimFeeEstimate(q: { networkId: number; originNetwork: number; originTokenAddress: string }): Promise<ClaimFee>;
  /** Cost of `bridgeAsset` out of `networkId` for the token at `tokenAddress` on it. */
  bridgeFeeEstimate(q: { networkId: number; tokenAddress: string }): Promise<BridgeFee>;
}

/** A deposit as the bridge service indexed it. Amounts and indexes keep the service's own types; `globalIndex` and `amount` are big. */
export interface BridgeLeaf {
  depositCount: number;
  txHash: string;
  blockTimestamp: number;
  /** The deposit's block is final on its chain, so AggSender certifies it. Undefined when the service cannot tell. */
  blockFinalized: boolean | undefined;
  leafType: number;
  globalIndex: bigint;
  originNetwork: number;
  originAddress: string;
  destinationNetwork: number;
  destinationAddress: string;
  amount: bigint;
  metadata: string;
}

/** An L1 info tree leaf. For an L2's own network id, `injectedAt` is when that chain's GER injection landed (seconds). */
export interface InfoLeaf {
  index: number;
  blockNumber: number;
  timestamp: number;
  injectedAt: number | undefined;
}

export interface ClaimProof {
  proofLocal: string[];
  proofRollup: string[];
  mainnetExitRoot: string;
  rollupExitRoot: string;
}

/** One L1 settlement of this network's certificate, newest first. */
export interface Settlement {
  txHash: string | null;
  blockNumber: number;
  blockTimestamp: number | null;
}

/** A claim as the bridge service indexed it: the transaction that made it. */
export interface ClaimRecord {
  txHash: string;
}

/** What the worker reads. Each answers undefined while the service has not indexed the thing yet (404 or 503). */
export interface AggkitReads {
  bridge(q: { networkId: number; depositCount: number }): Promise<BridgeLeaf | undefined>;
  /** The first L1 info tree index after the deposit: it exists once the deposit is settled on Ethereum. */
  l1InfoTreeIndex(q: { networkId: number; depositCount: number }): Promise<number | undefined>;
  /** Network 0: the leaf at the index. An L2's id: the first leaf at or after the index that the L2 injected (AggOracle injects only the latest root). */
  injectedLeaf(q: { networkId: number; leafIndex: number }): Promise<InfoLeaf | undefined>;
  claimProof(q: { networkId: number; leafIndex: number; depositCount: number }): Promise<ClaimProof | undefined>;
  /** The newest page of settlements of this service's own network. */
  settlements(): Promise<Settlement[]>;
  /**
 * The claim of the leaf with this global index on `networkId` (the bridge service's /claims, filtered by global index), or undefined when the service has none indexed (or answers 404 or 503). Optional: a service object
 * without it is never asked (AGGLAYER_CLAIM_DETAILS).
 */
  claim?(q: { networkId: number; globalIndex: bigint }): Promise<ClaimRecord | undefined>;
}

export class AggkitError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "AggkitError";
  }
}

export interface AggkitClientOptions {
  baseUrl: string;
  timeoutMs?: number;
  /** Extra attempts after the first, on a network error, a timeout, a 429 or a 5xx. */
  retries?: number;
  retryDelayMs?: number;
  fetch?: typeof fetch;
  userAgent?: string;
}

/** Outside requests name the project, never a person. */
export const USER_AGENT = "solgate (rome@romeprotocol.com)";

const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

function parseEstimate(v: unknown): FeeEstimate {
  const e = record(v);
  if (!e || typeof e["cost"] !== "string" || typeof e["gas_units"] !== "number") throw new AggkitError("bridge service answered with an unexpected fee estimate");
  return { gasUnits: e["gas_units"], cost: e["cost"], sampleCount: Number(e["sample_count"] ?? 0), source: String(e["source"] ?? "") };
}

function parseGasPrice(v: unknown): string {
  const g = record(v);
  if (!g || typeof g["gas_price"] !== "string") throw new AggkitError("bridge service answered with an unexpected gas price");
  return g["gas_price"];
}

export function createAggkitClient(opts: AggkitClientOptions): AggkitClient & AggkitReads {
  const root = opts.baseUrl.replace(/\/+$/, "");
  const base = root.endsWith("/bridge/v1") ? root : `${root}/bridge/v1`;
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 1500;
  const retries = opts.retries ?? 1;
  const retryDelayMs = opts.retryDelayMs ?? 100;

  async function once(url: string): Promise<unknown> {
    const signal = AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      res = await doFetch(url, { headers: { accept: "application/json", "user-agent": opts.userAgent ?? USER_AGENT }, signal });
    } catch (e) {
      throw new AggkitError(`bridge service unreachable: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) {
      const body = record(await res.json().catch(() => null));
      throw new AggkitError(`bridge service answered ${res.status}${typeof body?.["error"] === "string" ? `: ${body["error"]}` : ""}`, res.status);
    }
    try {
      return await res.json();
    } catch {
      throw new AggkitError("bridge service answered with something that is not JSON", res.status);
    }
  }

  async function get(path: string, query: Record<string, string | number>): Promise<unknown> {
    const url = `${base}${path}?${new URLSearchParams(Object.entries(query).map(([k, v]): [string, string] => [k, String(v)]))}`;
    for (let attempt = 0; ; attempt++) {
      try {
        return await once(url);
      } catch (e) {
        const retryable = e instanceof AggkitError && (e.status === undefined || e.status === 429 || e.status >= 500);
        if (!retryable || attempt >= retries) throw e;
        await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
      }
    }
  }

  /** Like `get`, with "not indexed yet" (404) and "resolving a reorg" (503) as undefined. */
  async function maybe(path: string, query: Record<string, string | number>): Promise<unknown> {
    try {
      return await get(path, query);
    } catch (e) {
      if (e instanceof AggkitError && (e.status === 404 || e.status === 503)) return undefined;
      throw e;
    }
  }
  const str = (v: unknown, what: string): string => {
    if (typeof v !== "string") throw new AggkitError(`bridge service answered with an unexpected ${what}`);
    return v;
  };
  const num = (v: unknown, what: string): number => {
    if (typeof v !== "number") throw new AggkitError(`bridge service answered with an unexpected ${what}`);
    return v;
  };

  return {
    async bridge(q) {
      const list = record(await maybe("/bridges", { network_id: q.networkId, deposit_count: q.depositCount }));
      const raw = (Array.isArray(list?.["bridges"]) ? (list["bridges"] as unknown[]) : []).map(record).find((b) => b?.["deposit_count"] === q.depositCount);
      if (!raw) return undefined;
      return {
        depositCount: q.depositCount, txHash: str(raw["tx_hash"], "bridge"), blockTimestamp: num(raw["block_timestamp"], "bridge"),
        blockFinalized: typeof raw["block_finalized"] === "boolean" ? raw["block_finalized"] : undefined, leafType: num(raw["leaf_type"], "bridge"),
        globalIndex: BigInt(str(raw["global_index"], "bridge")), originNetwork: num(raw["origin_network"], "bridge"), originAddress: str(raw["origin_address"], "bridge"),
        destinationNetwork: num(raw["destination_network"], "bridge"), destinationAddress: str(raw["destination_address"], "bridge"),
        amount: BigInt(str(raw["amount"], "bridge")), metadata: str(raw["metadata"], "bridge"),
      };
    },
    async l1InfoTreeIndex(q) {
      const body = await maybe("/l1-info-tree-index", { network_id: q.networkId, deposit_count: q.depositCount });
      return body === undefined ? undefined : num(body, "L1 info tree index");
    },
    async injectedLeaf(q) {
      const body = record(await maybe("/injected-l1-info-leaf", { network_id: q.networkId, leaf_index: q.leafIndex }));
      if (!body) return undefined;
      const injectedAt = body["injected_l2_block_timestamp"];
      // For an L2 the injection time can lag the leaf by a moment: not ready yet.
      if (q.networkId !== 0 && typeof injectedAt !== "number") return undefined;
      return { index: num(body["l1_info_tree_index"], "L1 info leaf"), blockNumber: num(body["block_num"], "L1 info leaf"), timestamp: num(body["timestamp"], "L1 info leaf"), injectedAt: typeof injectedAt === "number" ? injectedAt : undefined };
    },
    async claimProof(q) {
      const body = record(await maybe("/claim-proof", { network_id: q.networkId, leaf_index: q.leafIndex, deposit_count: q.depositCount }));
      const info = record(body?.["l1_info_tree_leaf"]);
      if (!body || !info || !Array.isArray(body["proof_local_exit_root"]) || !Array.isArray(body["proof_rollup_exit_root"])) return undefined;
      return {
        proofLocal: body["proof_local_exit_root"] as string[], proofRollup: body["proof_rollup_exit_root"] as string[],
        mainnetExitRoot: str(info["mainnet_exit_root"], "claim proof"), rollupExitRoot: str(info["rollup_exit_root"], "claim proof"),
      };
    },
    async settlements() {
      const body = record(await maybe("/settlements", { page_number: 1, page_size: 50 }));
      return (Array.isArray(body?.["settlements"]) ? (body["settlements"] as unknown[]) : []).flatMap((v) => {
        const r = record(v);
        return r && typeof r["block_number"] === "number"
          ? [{ txHash: typeof r["tx_hash"] === "string" ? r["tx_hash"] : null, blockNumber: r["block_number"], blockTimestamp: typeof r["block_timestamp"] === "number" ? r["block_timestamp"] : null }]
          : [];
      });
    },
    async claim(q) {
      const body = record(await maybe("/claims", { network_id: q.networkId, global_index: q.globalIndex.toString(), page_size: 10 }));
      const found = (Array.isArray(body?.["claims"]) ? (body["claims"] as unknown[]) : []).map(record).find((c) => {
        try {
          return typeof c?.["global_index"] === "string" && BigInt(c["global_index"]) === q.globalIndex && typeof c["tx_hash"] === "string" && c["tx_hash"] !== "";
        } catch {
          return false;
        }
      });
      return found ? { txHash: found["tx_hash"] as string } : undefined;
    },
    async claimFeeEstimate(q) {
      const body = record(await get("/claim-fee-estimate", { network_id: q.networkId, origin_network: q.originNetwork, origin_token_address: q.originTokenAddress }));
      const applicable = body?.["applicable"];
      if (!body || (applicable !== "first_claim" && applicable !== "repeat_claim")) throw new AggkitError("bridge service answered with an unexpected claim fee estimate");
      return { applicable, estimate: parseEstimate(body[applicable]), gasPrice: parseGasPrice(body["gas_price"]), computedAt: Number(body["computed_at"] ?? 0) };
    },
    async bridgeFeeEstimate(q) {
      const body = record(await get("/bridge-fee-estimate", { network_id: q.networkId, token_address: q.tokenAddress }));
      const mechanism = body?.["mechanism"];
      if (!body || (mechanism !== "native" && mechanism !== "erc20_lock" && mechanism !== "wrapped_burn")) throw new AggkitError("bridge service answered with an unexpected bridge fee estimate");
      return { mechanism, estimate: parseEstimate(body["estimate"]), gasPrice: parseGasPrice(body["gas_price"]), computedAt: Number(body["computed_at"] ?? 0) };
    },
  };
}
