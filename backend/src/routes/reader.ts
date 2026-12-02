import { decodeFunctionResult, encodeFunctionData, type Abi, type Hex } from "viem";
import { USER_AGENT } from "../aggkit/client.js";
import { scrub } from "../text.js";

/** An eth_call the node answered with an execution revert (an answer, not an outage). */
export class CallReverted extends Error {
  /** The revert data (a custom error's selector and arguments), when the node gives it: how a caller reads which error the contract raised. */
  constructor(message?: string, readonly data?: Hex) {
    super(message);
  }
}

/**
 * Rome's node answers an upstream (Solana RPC) failure under load with the same JSON-RPC error code as an execution revert (code 3, "upstream request failed; details are in the proxy log", "Signer not found, or more than one signer was found",
 * "rpc client error... GetMultipleAccounts... 503"). That is an outage for a moment, not an answer about the call: a read that is tried again usually works. Rome's wording for a revert says so ("execution reverted").
 */
export class NodeTransient extends Error {
  /** The node's own words, for a caller that tells the person (a claim that keeps being refused). */
  constructor(message?: string, readonly nodeMessage: string = "") {
    super(message);
  }
}

/**
 * The node answered a call with the generic server error (-32000) that is not a revert (a compute overrun such as "Too many CU for atomic transaction", "AccountLocked", a program rule): an answer about the call, not an outage. A caller that asks twice and
 * gets it twice may tell the person the call is refused. Any other code (a rate limit, -32603 for the node's own upstream failure, another provider's limit code) is an outage, never this.
 */
export class NodeRefused extends Error {
  constructor(message?: string, readonly nodeMessage: string = "") {
    super(message);
  }
}

/** The JSON-RPC code Rome's node gives an error about the call itself that is not a revert. Every other code that is not 3 is an outage. */
const SERVER_ERROR = -32000;

/**
 * Whether the node's error answer is a revert: its message says so ("execution reverted", also inside "Emulation reverted:..."). Revert data is no sign: the node attaches an Error(string) payload (0x08c379a0...) to its upstream failures too
 * (measured on the Rome test chain under load, 2026-11-11). Any other error code 3 is the node having a bad moment (NodeTransient).
 */
function isRevert(error: { code?: number; message?: string; data?: unknown }): boolean {
  return /revert/i.test(String(error.message ?? ""));
}

/** The node does not give a finalized block: it refuses the "finalized" tag, or answers with no block. Not an outage: a node that does not answer is an ordinary error. */
export class FinalizedRefused extends Error {}

/** The chain reads behind a route: what is already done, so the steps list only what is short. */
export interface RouteReads {
  /** eth_call on a chain, by AggLayer network id. `from` is for a simulation. */
  evmCall(networkId: number, call: { to: string; data: Hex; from?: string }): Promise<Hex>;
  /** Whether a Solana account exists. */
  solanaAccountExists(address: string): Promise<boolean>;
  /** eth_estimateGas of a call on a chain, by AggLayer network id: what a signed call would use. Throws CallReverted when the call reverts (the estimate cannot run). Read by the setup steps' prices, a message claim's cost and the quote's send estimate from a Rome chain. */
  estimateGas?(networkId: number, call: { to: string; data: Hex; from?: string; value?: Hex }): Promise<bigint>;
  /** Whether an address holds code (eth_getCode) on a chain, by AggLayer network id. Only a message claim's receiver check reads it. */
  hasCode?(networkId: number, address: string): Promise<boolean>;
  /** The code at an address (eth_getCode, "0x" when none) on a chain, by AggLayer network id. Only the Look up card's code answer (GET /v1/messages/code) reads it. */
  codeOf?(networkId: number, address: string): Promise<string>;
  /** The chain's gas price now (eth_gasPrice, in the chain's base units per gas), by AggLayer network id. Read by the setup steps' prices, a message claim's cost and the quote's send estimate from a Rome chain. */
  gasPrice?(networkId: number): Promise<bigint>;
  /** One storage slot of a contract (eth_getStorageAt), by AggLayer network id: the EIP-1967 slot of a pasted token, for the card's "upgradeable" line (book mode). */
  storageAt?(networkId: number, address: string, slot: Hex): Promise<Hex>;
  /** The chain's latest block number, by AggLayer network id. Only the foreign-token list reads it. */
  blockNumber?(networkId: number): Promise<number>;
  /** The chain's finalized block number (the "finalized" tag), by AggLayer network id: a block at or below it can no longer be replaced. Throws FinalizedRefused when the node does not serve the tag. Only the Rome token index reads it. */
  finalizedBlock?(networkId: number): Promise<number>;
  /** eth_getLogs of one contract's events in one range of blocks (the node refuses a wide one: Rome's proxy caps a call that names an address at 1,000,000 blocks since 2026-11-04, measured on the Rome test chain), by AggLayer network id. Only the foreign-token list reads it. */
  logs?(networkId: number, q: { address: string; topics: (Hex | null)[]; fromBlock: number; toBlock: number }): Promise<{ topics: Hex[]; data: Hex; /** The block of the log, and its index in the block, when the node says. */ block?: number; index?: number; /** The transaction that emitted it, when the node says. */ tx?: Hex }[]>;
}

/** One typed read: encode, eth_call, decode. */
export async function readContract<T>(reads: RouteReads, networkId: number, c: { to: string; abi: Abi; functionName: string; args: readonly unknown[]; from?: string }): Promise<T> {
  const data = encodeFunctionData({ abi: c.abi, functionName: c.functionName, args: c.args });
  const out = await reads.evmCall(networkId, { to: c.to, data, ...(c.from && { from: c.from }) });
  return decodeFunctionResult({ abi: c.abi, functionName: c.functionName, data: out }) as T;
}

/** How many times a read is tried when the node fails it for a moment (a revert is an answer and is never tried again), and the wait before the first new try (doubling). */
export const READ_TRIES = 4;
export const READ_RETRY_MS = 300;

/** `read`, tried up to `tries` times when it fails for any reason but a revert (an answer). Only the last failure is thrown. `retryIf` narrows what is tried again: an error it refuses is thrown at once. */
export async function retried<T>(read: () => Promise<T>, o: { tries?: number | undefined; waitMs?: number | undefined; retryIf?: ((e: unknown) => boolean) | undefined } = {}): Promise<T> {
  const tries = o.tries ?? READ_TRIES;
  for (let n = 1; ; n++) {
    try {
      return await read();
    } catch (e) {
      if (e instanceof CallReverted || e instanceof NoNode || n >= tries || (o.retryIf && !o.retryIf(e))) throw e;
      await new Promise((resolve) => setTimeout(resolve, (o.waitMs ?? READ_RETRY_MS) * 2 ** (n - 1)));
    }
  }
}

/** How many eth_getLogs one process has in flight at once, by default. Rome's proxy answers at most proxy_get_logs_max_concurrent (4 on the Rome test chain and on Rubicon) across every client and refuses the rest at once with -32005; the API and the worker are two processes, so 2 each keeps them together within 4. */
export const LOGS_AT_ONCE = 2;
/** How many times an eth_getLogs the proxy refused as busy is tried, and the wait before the first new try (doubling). */
export const LOGS_BUSY_TRIES = 6;
export const LOGS_BUSY_RETRY_MS = 300;

/** A counting gate: at most `cap` jobs run at once, the rest wait their turn in order. */
export class Gate {
  private active = 0;
  private waiting: (() => void)[] = [];
  constructor(public cap: number) {}
  async run<T>(job: () => Promise<T>): Promise<T> {
    if (this.active >= this.cap) await new Promise<void>((resolve) => this.waiting.push(resolve));
    else this.active += 1;
    try {
      return await job();
    } finally {
      // The slot goes to the next waiter, or is freed.
      const next = this.waiting.shift();
      if (next) next();
      else this.active -= 1;
    }
  }
}

/** The one gate of this process: every createRouteReads without its own `logsAtOnce` shares it, so the API's several readers stay within the cap together. */
const processLogsGate = new Gate(LOGS_AT_ONCE);

/** Sets how many eth_getLogs this process has in flight at once (the setting AGGLAYER_LOGS_AT_ONCE). Called once at start. */
export function setLogsAtOnce(n: number): void {
  if (!Number.isInteger(n) || n < 1) throw new Error("the logs-at-once cap must be a whole number of at least 1");
  processLogsGate.cap = n;
}

/** The node's own answer to an eth_getLogs it refused, its code and message in the error text (the message cut short, any URL taken out: a URL can carry a key). */
export class LogsRefused extends Error {
  constructor(readonly code: number | undefined, readonly nodeMessage: string) {
    super(`eth_getLogs: the node refused the call (code ${code ?? "none"}: ${nodeMessage})`);
  }
  /** The proxy is at its limit of log queries in flight (-32005 "too many concurrent log queries, retry"): a moment later it answers. A range refusal ("max 1000000") has the same code and is not this. */
  get busy(): boolean {
    return /too many concurrent log queries/i.test(this.nodeMessage);
  }
}

type RpcBody = { result?: unknown; error?: { code?: number; message?: string; data?: unknown } };

/** One JSON-RPC call over fetch, naming the project. An error never names the URL (it can carry a key). */
async function jsonRpc(doFetch: typeof fetch, timeoutMs: number, url: string, method: string, params: unknown[]): Promise<RpcBody> {
  const res = await doFetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": USER_AGENT },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  }).catch(() => {
    throw new Error(`${method}: the node did not answer`);
  });
  if (!res.ok) throw new Error(`${method}: the node answered ${res.status}`);
  return (await res.json()) as RpcBody;
}

/** A transaction receipt as a node returns it: only the fields the transfer record reads. */
export interface TxReceipt {
  transactionHash: string;
  from: string;
  status: string;
  /** The block the transaction is in (hex), when the node says it. */
  blockNumber?: string;
  logs: { address: string; topics: string[]; data: string }[];
}

/** The chain has no node configured. */
export class NoNode extends Error {}

/** The receipt of a transaction on a chain, by AggLayer network id. Null when the node does not know the transaction (not mined yet, or not on this chain). */
export interface ReceiptReads {
  receipt(networkId: number, txHash: string): Promise<TxReceipt | null>;
  /** When a block was made (the node's own block time). Null when the node does not say. Optional: a reader without it leaves the record's "sent" time at the time the deposit was recorded. */
  blockTime?(networkId: number, blockNumber: string): Promise<Date | null>;
}

export function createReceiptReads(opts: { rpcFor: (networkId: number) => Promise<string | null>; timeoutMs?: number; fetch?: typeof fetch }): ReceiptReads {
  return {
    async receipt(networkId, txHash) {
      const url = await opts.rpcFor(networkId);
      if (!url) throw new NoNode(`no node for network ${networkId}`);
      const body = await jsonRpc(opts.fetch ?? fetch, opts.timeoutMs ?? 5000, url, "eth_getTransactionReceipt", [txHash]);
      if (body.error) throw new Error("eth_getTransactionReceipt: the node refused the call");
      return (body.result as TxReceipt | null | undefined) ?? null;
    },
    async blockTime(networkId, blockNumber) {
      const url = await opts.rpcFor(networkId);
      if (!url) throw new NoNode(`no node for network ${networkId}`);
      const body = await jsonRpc(opts.fetch ?? fetch, opts.timeoutMs ?? 5000, url, "eth_getBlockByNumber", [blockNumber, false]);
      if (body.error) throw new Error("eth_getBlockByNumber: the node refused the call");
      const stamp = (body.result as { timestamp?: unknown } | null | undefined)?.timestamp;
      const secs = typeof stamp === "string" && /^0x[0-9a-fA-F]+$/.test(stamp) ? Number(BigInt(stamp)) : null;
      return secs !== null && Number.isSafeInteger(secs) && secs > 0 ? new Date(secs * 1000) : null;
    },
  };
}

/**
 * JSON-RPC over fetch. URLs can carry keys, so an error never names one. `rpcFor` answers null for a chain with no node.
 * The user agent is the project's own contact.
 */
export function createRouteReads(opts: { rpcFor: (networkId: number) => Promise<string | null>; solanaRpc: () => Promise<string>; timeoutMs?: number; fetch?: typeof fetch; /** A cap of eth_getLogs in flight for these reads alone (a test); unset: the process's shared cap (setLogsAtOnce). */ logsAtOnce?: number; /** The wait before the first new try of a busy eth_getLogs (default LOGS_BUSY_RETRY_MS, doubling); a test sets it short. */ logsRetryMs?: number }): RouteReads {
  const doFetch = opts.fetch ?? fetch;
  const gate = opts.logsAtOnce ? new Gate(opts.logsAtOnce) : processLogsGate;
  const rpc = (url: string, method: string, params: unknown[]) => jsonRpc(doFetch, opts.timeoutMs ?? 2000, url, method, params);
  return {
    async evmCall(networkId, call) {
      const url = await opts.rpcFor(networkId);
      if (!url) throw new NoNode(`no node for network ${networkId}`);
      const body = await rpc(url, "eth_call", [call, "latest"]);
      const msg = String(body.error?.message ?? "");
      // A revert is an answer, and so is the node's -32000 (NodeRefused); any other error (rate limit, bad request, the node's own upstream failure under load) is an outage and says nothing about the account.
      if (body.error && isRevert(body.error)) throw new CallReverted(msg.slice(0, 200), typeof body.error.data === "string" && /^0x[0-9a-fA-F]*$/.test(body.error.data) ? (body.error.data as Hex) : undefined);
      if (body.error?.code === 3) throw new NodeTransient(`eth_call: the node could not answer just now (${msg.slice(0, 120)})`, msg.slice(0, 200));
      if (body.error?.code === SERVER_ERROR) throw new NodeRefused("eth_call: the node refused the call", msg.slice(0, 200));
      if (body.error) throw new Error("eth_call: the node refused the call");
      if (typeof body.result !== "string") throw new Error("eth_call: no result");
      return body.result as Hex;
    },
    async estimateGas(networkId, call) {
      const url = await opts.rpcFor(networkId);
      if (!url) throw new Error(`no node for network ${networkId}`);
      const body = await rpc(url, "eth_estimateGas", [call]);
      const msg = String(body.error?.message ?? "");
      if (body.error && isRevert(body.error)) throw new CallReverted(msg.slice(0, 200));
      if (body.error?.code === 3) throw new NodeTransient(`eth_estimateGas: the node could not answer just now (${msg.slice(0, 120)})`, msg.slice(0, 200));
      // The node refuses an estimate that needs too many compute units with -32000 ("Too many CU for atomic transaction are needed"), which is not worded as a revert.
      if (body.error?.code === SERVER_ERROR) throw new NodeRefused("eth_estimateGas: the node refused the call", msg.slice(0, 200));
      if (body.error || typeof body.result !== "string" || !/^0x[0-9a-fA-F]+$/.test(body.result)) throw new Error("eth_estimateGas: the node refused the call");
      return BigInt(body.result);
    },
    async hasCode(networkId, address) {
      const url = await opts.rpcFor(networkId);
      if (!url) throw new Error(`no node for network ${networkId}`);
      const body = await rpc(url, "eth_getCode", [address, "latest"]);
      if (body.error || typeof body.result !== "string" || !/^0x[0-9a-fA-F]*$/.test(body.result)) throw new Error("eth_getCode: the node refused the call");
      return !/^0x0*$/.test(body.result);
    },
    async codeOf(networkId, address) {
      const url = await opts.rpcFor(networkId);
      if (!url) throw new Error(`no node for network ${networkId}`);
      const body = await rpc(url, "eth_getCode", [address, "latest"]);
      if (body.error || typeof body.result !== "string" || !/^0x[0-9a-fA-F]*$/.test(body.result)) throw new Error("eth_getCode: the node refused the call");
      return body.result;
    },
    async gasPrice(networkId) {
      const url = await opts.rpcFor(networkId);
      if (!url) throw new Error(`no node for network ${networkId}`);
      const body = await rpc(url, "eth_gasPrice", []);
      if (body.error || typeof body.result !== "string" || !/^0x[0-9a-fA-F]+$/.test(body.result)) throw new Error("eth_gasPrice: the node refused the call");
      return BigInt(body.result);
    },
    async storageAt(networkId, address, slot) {
      const url = await opts.rpcFor(networkId);
      if (!url) throw new Error(`no node for network ${networkId}`);
      const body = await rpc(url, "eth_getStorageAt", [address, slot, "latest"]);
      if (body.error || typeof body.result !== "string" || !/^0x[0-9a-fA-F]*$/.test(body.result)) throw new Error("eth_getStorageAt: the node refused the call");
      return body.result as Hex;
    },
    async blockNumber(networkId) {
      const url = await opts.rpcFor(networkId);
      if (!url) throw new Error(`no node for network ${networkId}`);
      const body = await rpc(url, "eth_blockNumber", []);
      if (body.error || typeof body.result !== "string" || !/^0x[0-9a-fA-F]+$/.test(body.result)) throw new Error("eth_blockNumber: the node refused the call");
      return Number(BigInt(body.result));
    },
    async finalizedBlock(networkId) {
      const url = await opts.rpcFor(networkId);
      if (!url) throw new Error(`no node for network ${networkId}`);
      const body = await rpc(url, "eth_getBlockByNumber", ["finalized", false]);
      // An error, or an answer with no block number, is the node saying it has no finalized block to give: never a reason to read to the latest block instead.
      const n = (body.result as { number?: unknown } | null | undefined)?.number;
      if (body.error || typeof n !== "string" || !/^0x[0-9a-fA-F]+$/.test(n)) throw new FinalizedRefused("eth_getBlockByNumber: the node gave no finalized block");
      return Number(BigInt(n));
    },
    async logs(networkId, q) {
      const url = await opts.rpcFor(networkId);
      if (!url) throw new Error(`no node for network ${networkId}`);
      // Each try takes its own place in the gate, so the wait between tries never holds a slot. Only a "busy" refusal is tried again; any other failure is thrown as it is.
      const body = await retried(
        () => gate.run(async () => {
          // A background read: allowed longer than a request's read.
          const b = await jsonRpc(doFetch, 15_000, url, "eth_getLogs", [{ address: q.address, topics: q.topics, fromBlock: `0x${q.fromBlock.toString(16)}`, toBlock: `0x${q.toBlock.toString(16)}` }]);
          if (b.error) throw new LogsRefused(typeof b.error.code === "number" ? b.error.code : undefined, scrub(String(b.error.message ?? "")));
          return b;
        }),
        { tries: LOGS_BUSY_TRIES, waitMs: opts.logsRetryMs ?? LOGS_BUSY_RETRY_MS, retryIf: (e) => e instanceof LogsRefused && e.busy },
      );
      if (!Array.isArray(body.result)) throw new Error("eth_getLogs: the node refused the call");
      const num = (v: unknown) => (typeof v === "string" && /^0x[0-9a-fA-F]+$/.test(v) ? Number(BigInt(v)) : undefined);
      return (body.result as { topics: Hex[]; data: Hex; blockNumber?: unknown; logIndex?: unknown; transactionHash?: unknown }[]).map((l) => ({ topics: l.topics, data: l.data, ...(num(l.blockNumber) !== undefined && { block: num(l.blockNumber) as number }), ...(num(l.logIndex) !== undefined && { index: num(l.logIndex) as number }), ...(typeof l.transactionHash === "string" && /^0x[0-9a-fA-F]{64}$/.test(l.transactionHash) && { tx: l.transactionHash as Hex }) }));
    },
    async solanaAccountExists(address) {
      const body = await rpc(await opts.solanaRpc(), "getAccountInfo", [address, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }]);
      if (body.error) throw new Error("getAccountInfo failed");
      return (body.result as { value: unknown } | undefined)?.value != null;
    },
  };
}

/** The balances behind /v1/balances that an eth_call does not cover: a chain's own coin, and a Solana token account. */
export interface BalanceReads {
  /** The coin balance of an address on a chain, by AggLayer network id. */
  nativeBalance(networkId: number, address: string): Promise<bigint>;
  /** The amount in a Solana token account; an account that does not exist holds zero. */
  solanaTokenBalance(account: string): Promise<bigint>;
}

export function createBalanceReads(opts: { rpcFor: (networkId: number) => Promise<string | null>; solanaRpc: () => Promise<string>; timeoutMs?: number; fetch?: typeof fetch }): BalanceReads {
  const doFetch = opts.fetch ?? fetch;
  const rpc = (url: string, method: string, params: unknown[]) => jsonRpc(doFetch, opts.timeoutMs ?? 2000, url, method, params);
  return {
    async nativeBalance(networkId, address) {
      const url = await opts.rpcFor(networkId);
      if (!url) throw new Error(`no node for network ${networkId}`);
      const body = await rpc(url, "eth_getBalance", [address, "latest"]);
      if (body.error || typeof body.result !== "string") throw new Error("eth_getBalance failed");
      return BigInt(body.result);
    },
    async solanaTokenBalance(account) {
      const body = await rpc(await opts.solanaRpc(), "getTokenAccountBalance", [account, { commitment: "confirmed" }]);
      // An account the wallet has not made yet is an answer: it holds nothing.
      if (body.error && /could not find account/i.test(String(body.error.message))) return 0n;
      const amount = (body.result as { value?: { amount?: unknown } } | undefined)?.value?.amount;
      if (body.error || typeof amount !== "string" || !/^\d+$/.test(amount)) throw new Error("getTokenAccountBalance failed");
      return BigInt(amount);
    },
  };
}

/** A Solana account as `getAccountInfo` returns it. */
export interface SolanaAccount {
  /** The owning program, base58. */
  owner: string;
  data: Buffer;
}

/** Whole-account Solana reads, for a pasted mint's facts. */
export interface SolanaReads {
  /** The account, or null when it does not exist. */
  account(address: string): Promise<SolanaAccount | null>;
}

export function createSolanaReads(opts: { solanaRpc: () => Promise<string>; timeoutMs?: number; fetch?: typeof fetch }): SolanaReads {
  const doFetch = opts.fetch ?? fetch;
  return {
    async account(address) {
      const body = await jsonRpc(doFetch, opts.timeoutMs ?? 3000, await opts.solanaRpc(), "getAccountInfo", [address, { encoding: "base64", commitment: "confirmed" }]);
      if (body.error) throw new Error("getAccountInfo failed");
      const value = (body.result as { value?: { owner?: unknown; data?: unknown } | null } | undefined)?.value;
      if (value === undefined) throw new Error("getAccountInfo: no result");
      if (value === null) return null;
      const data = value.data;
      if (typeof value.owner !== "string" || !Array.isArray(data) || typeof data[0] !== "string") throw new Error("getAccountInfo: unexpected answer");
      return { owner: value.owner, data: Buffer.from(data[0], "base64") };
    },
  };
}
