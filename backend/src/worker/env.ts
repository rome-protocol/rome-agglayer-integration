import { readFileSync } from "node:fs";
import { USER_AGENT } from "../aggkit/client.js";
import type { Rpc } from "./claimer.js";
import { RECORD_EVERY_MS, RECORD_LOOKBACK_BLOCKS, RECORD_MARGIN_BLOCKS, RECORD_WINDOW_BLOCKS } from "./recorder.js";

export interface WorkerEnv {
  /** File holding the hot key (a 0x private key). The key holds Rome gas only. Unset: the worker does not run. */
  keyPath: string | undefined;
  /** File holding the origin attester's key (AGGLAYER_ORIGIN_ATTESTER_KEY_PATH, a 0x private key; the factory's `originAttester` is its address). It holds Rome gas only and signs `verifyOrigin` only. Unset: the worker has no attester. */
  attesterKeyPath: string | undefined;
  /** Prometheus text on <host>:<port>/metrics; port 0 turns it off. The host is all interfaces in the container, like the API; the port is published on loopback only. */
  metricsPort: number;
  metricsHost: string;
  tickEveryMs: number;
  /** How often the deposit recorder (worker/recorder.ts) reads the bridges for a send the page never recorded; 0 turns it off. */
  recordEveryMs: number;
  /** Blocks behind a chain's head where the recorder first reads a chain it has no kept place for. */
  recordLookbackBlocks: number;
  /** Blocks the recorder leaves unread behind a chain's head. */
  recordMarginBlocks: number;
  /** The most blocks one eth_getLogs call of the recorder spans (at least 1). */
  recordWindowBlocks: number;
  /** What Metaplex charges as the create fee, in lamports (METADATA_CREATE_FEE_LAMPORTS, the same setting as the deploy tools): the metadata rent check adds it to the rent of 607 bytes. */
  metadataCreateFee: bigint;
}

export function loadWorkerEnv(env: Record<string, string | undefined> = process.env): WorkerEnv {
  const int = (name: string, fallback: number) => {
    const v = env[name];
    if (v === undefined || v === "") return fallback;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number`);
    return n;
  };
  const fee = (env["METADATA_CREATE_FEE_LAMPORTS"] ?? "").trim();
  if (fee !== "" && !/^[0-9]+$/.test(fee)) throw new Error("METADATA_CREATE_FEE_LAMPORTS must be a whole number of lamports");
  return { metadataCreateFee: fee === "" ? 10_000_000n : BigInt(fee), keyPath: env["CLAIM_WORKER_KEY_PATH"] || undefined, attesterKeyPath: env["AGGLAYER_ORIGIN_ATTESTER_KEY_PATH"] || undefined, metricsPort: int("WORKER_METRICS_PORT", 9102), metricsHost: env["WORKER_METRICS_HOST"] || "0.0.0.0", tickEveryMs: int("WORKER_TICK_MS", 5000),
    recordEveryMs: int("WORKER_RECORD_DEPOSITS_MS", RECORD_EVERY_MS), recordLookbackBlocks: int("WORKER_RECORD_LOOKBACK_BLOCKS", RECORD_LOOKBACK_BLOCKS),
    recordMarginBlocks: int("WORKER_RECORD_MARGIN_BLOCKS", RECORD_MARGIN_BLOCKS), recordWindowBlocks: Math.max(1, int("WORKER_RECORD_WINDOW_BLOCKS", RECORD_WINDOW_BLOCKS)) };
}

/** Reads a key file (the hot key, or with `what` the attester's). An error never carries the file's content. */
export function readHotKey(path: string, what = "claim worker"): `0x${string}` {
  const raw = readFileSync(path, "utf8").trim();
  const key = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error(`the ${what} key file does not hold a 32-byte hex key`);
  return key as `0x${string}`;
}

/** A listed receiver and its claim key (the message auto-claim). */
export interface ReceiverKey {
  receiver: `0x${string}`;
  key: `0x${string}`;
}

/**
 * Reads the claim key of every receiver the auto-claim lists (AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS). Each receiver has its own key: a file that cannot be read, one that holds no key, a key that equals the hot key, and a key two receivers share
 * all stop the start with a message that names the entry, never the key.
 */
export function readReceiverKeys(receivers: { receiver: string; keyPath: string }[], hotKey: string, read: (path: string, what: string) => `0x${string}` = readHotKey): ReceiverKey[] {
  const name = "AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS";
  const used = new Map<string, number>([[hotKey.toLowerCase(), -1]]);
  return receivers.map((r, i) => {
    let key: `0x${string}`;
    try {
      key = read(r.keyPath, "message receiver claim");
    } catch (e) {
      const why = e instanceof Error && /does not hold/.test(e.message) ? "does not hold a 32-byte hex key" : "cannot be read";
      throw new Error(`${name}[${i}]: the key file of receiver ${r.receiver} ${why}`, { cause: e });
    }
    const owner = used.get(key.toLowerCase());
    if (owner === -1) throw new Error(`${name}[${i}]: the key of receiver ${r.receiver} is the claim worker's hot key; a receiver needs its own key`);
    if (owner !== undefined) throw new Error(`${name}[${i}]: the key of receiver ${r.receiver} is also the key of entry ${owner}; each receiver needs its own key`);
    used.set(key.toLowerCase(), i);
    return { receiver: r.receiver as `0x${string}`, key };
  });
}

/**
 * The keys of the receivers the auto-claim lists, read only when it can act: AGGLAYER_MESSAGE_AUTOCLAIM on, with AGGLAYER_MESSAGES on. With either off no key file is read (a bad one cannot stop the start of a worker that claims no message), and undefined comes back.
 */
export function autoClaimKeys(
  switches: { messages: boolean; messageAutoClaim: boolean }, receivers: { receiver: string; keyPath: string }[], hotKey: string, read?: (path: string, what: string) => `0x${string}`,
): ReceiverKey[] | undefined {
  return switches.messageAutoClaim && switches.messages ? readReceiverKeys(receivers, hotKey, read) : undefined;
}

/** JSON-RPC on the Rome proxy, naming the project. A failure never carries the URL (it can carry a key). */
export function romeRpc(url: string, doFetch: typeof fetch = fetch): Rpc {
  return async <T>(method: string, params: unknown[] = []): Promise<T> => {
    const res = await doFetch(url, {
      method: "POST", headers: { "content-type": "application/json", "user-agent": USER_AGENT }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(30_000),
    }).catch((e: unknown) => {
      throw new Error(`${method}: the node did not answer (${e instanceof Error ? e.name : "error"})`);
    });
    if (!res.ok) throw new Error(`${method}: the node answered ${res.status}`);
    const body = (await res.json()) as { result?: T; error?: { code?: number; message?: string; data?: unknown } };
    if (body.error) {
      const message = String(body.error.message ?? "rpc error").slice(0, 160);
      // Error code 3 without "revert" is the node's upstream failing, like routes/reader.ts isRevert (which also reads other codes as outages; here those count as tries): no verdict on the call, so it reads like the node not answering.
      if (body.error.code === 3 && !/revert/i.test(message)) throw new Error(`${method}: the node did not answer (upstream error: ${message})`);
      // The proxy puts a custom error's selector only in `error.data` (the message holds the arguments without it): the data goes on in the text, for the callers that match a selector.
      const data = typeof body.error.data === "string" && /^0x[0-9a-fA-F]*$/.test(body.error.data) ? `, data: ${body.error.data.slice(0, 2 + 8 + 64 * 3)}` : "";
      throw new Error(`${method}: ${message}${data}`);
    }
    return body.result as T;
  };
}

/** The wording of `romeRpc` when the node does not answer, answers with a failed status or fails upstream: no verdict on the call itself. */
const NODE_TROUBLE = /the node did not answer|the node answered (?:5\d\d|429)\b/;
export const isNodeTrouble = (e: unknown): boolean => NODE_TROUBLE.test(e instanceof Error ? e.message : String(e));
