// The origin attester (factory v8): for a token a requester wants to set up, it reads the origin token's name, symbol and decimals on the ORIGIN chain and gives them to the factory
// (`verifyOrigin(originNetwork, originToken, name, symbol, decimals)`), which stores their hash; a non-owner's `begin` and `finish` then need that hash and a `begin` must carry exactly those values. Its own key (AGGLAYER_ORIGIN_ATTESTER_KEY_PATH),
// which must be the factory's `originAttester`, signs this one call and nothing else; with no key the worker has no attester and nothing is sent. The requester's page asks through the API (a `verify` step marked `by: "solgate"`, which keeps the ask in Redis, db/attestasks.ts).
//
// The attester declines (no send, logged once) a token the factory's `verifyOrigin` would refuse (a name or symbol that fails its strict-names check, decimals above 86), or whose supply leaves no room on Solana at any allowed decimals (api/attestrules.ts, the API's own rules), a token the book's list does not admit, one it cannot read, and one that is set up already.
// A decline is never a pin: the owner's `prepare` and `finish(cutover)` repair a wrong attestation, and the owner verifies any origin by hand.
import { submitRomeTx } from "@rome-protocol/sdk";
import { BaseError, decodeFunctionData, encodeFunctionData, toFunctionSelector, zeroAddress, type Abi, type Hex, type PrivateKeyAccount } from "viem";
import { declineReason, type OriginValues } from "../api/attestrules.js";
import type { AttestAsks, OriginAsk } from "../db/attestasks.js";
import { tokenKeyOf } from "../routes/foreign.js";
import { CallReverted, NoNode } from "../routes/reader.js";
import { scrub } from "../text.js";
import { workerFactoryAbi, workerFactoryV6Abi, workerOriginTokenAbi } from "./abis.js";
import { ClaimPending, type Rpc } from "./claimer.js";

const VERIFY_ORIGIN = toFunctionSelector("verifyOrigin(uint32,address,string,string,uint8)");

/** Throws unless `tx` is a `verifyOrigin(uint32,address,string,string,uint8)` to `factory` with no value and nothing after its arguments. No factory: nothing is attested. */
export function assertAttest(tx: { to?: string; data?: string; value?: string }, factory: string | undefined): void {
  if (!factory || tx.to?.toLowerCase() !== factory.toLowerCase()) throw new Error("the attester key signs on the factory only");
  const data = (tx.data ?? "") as Hex;
  if (data.slice(0, 10).toLowerCase() !== VERIFY_ORIGIN) throw new Error("the attester key signs a verifyOrigin only");
  if (tx.value !== undefined && BigInt(tx.value) !== 0n) throw new Error("a verifyOrigin carries no value");
  const { functionName, args } = decodeFunctionData({ abi: workerFactoryV6Abi, data });
  if (functionName !== "verifyOrigin" || encodeFunctionData({ abi: workerFactoryV6Abi, functionName, args }).toLowerCase() !== data.toLowerCase()) throw new Error("the attester key signs a verifyOrigin only");
}

export interface AttesterKey {
  readonly address: Hex;
  /** The only route to a signature (an EIP-1193 provider): exported so a test can try to make it sign something else. */
  readonly provider: { request(a: { method: string; params?: unknown[] }): Promise<unknown> };
  /** Sends one `verifyOrigin` (simulated first, so a call the factory refuses costs no gas) and waits for its receipt. Returns the hash. */
  verifyOrigin(call: { to: Hex; data: Hex }): Promise<Hex>;
  /** The key has a transaction in the pool: wait for it before sending another. */
  inFlight(): Promise<boolean>;
}

export function createAttesterKey(o: { account: PrivateKeyAccount; factory: Hex; rpc: Rpc; receiptTimeoutMs?: number; pollMs?: number }): AttesterKey {
  const { account, rpc } = o;
  let waiting = 0;
  const provider = {
    async request({ method, params = [] }: { method: string; params?: unknown[] }): Promise<unknown> {
      if (method === "eth_sendTransaction") {
        const tx = params[0] as { to?: string; data?: string; value?: string; gas?: string; maxFeePerGas?: string; maxPriorityFeePerGas?: string };
        assertAttest(tx, o.factory);
        const [chainId, nonce, gasPrice] = await Promise.all([rpc<Hex>("eth_chainId"), rpc<Hex>("eth_getTransactionCount", [account.address, "pending"]), rpc<Hex>("eth_gasPrice")]);
        const raw = await account.signTransaction({
          type: "eip1559", chainId: Number(chainId), nonce: Number(nonce), to: tx.to as Hex, data: tx.data as Hex, value: 0n, gas: BigInt(tx.gas ?? 0),
          maxFeePerGas: BigInt(tx.maxFeePerGas ?? gasPrice), maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas ?? gasPrice),
        });
        return rpc("eth_sendRawTransaction", [raw]);
      }
      if (/^(eth_(send|sign)|personal_|wallet_)/.test(method)) throw new Error("the attester key signs a verifyOrigin only");
      return rpc(method, params);
    },
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return {
    address: account.address,
    provider,
    async verifyOrigin(call) {
      assertAttest(call, o.factory);
      waiting++;
      try {
        await rpc("eth_estimateGas", [{ from: account.address, to: call.to, data: call.data }]);
        const hash = await submitRomeTx(provider, { from: account.address, to: call.to, data: call.data });
        const end = Date.now() + (o.receiptTimeoutMs ?? 10 * 60_000);
        for (;;) {
          const r = await rpc<{ status: Hex } | null>("eth_getTransactionReceipt", [hash]).catch(() => null);
          if (r) {
            if (r.status !== "0x1") throw new Error("the verifyOrigin transaction reverted");
            return hash;
          }
          if (Date.now() >= end) throw new ClaimPending(hash);
          await sleep(o.pollMs ?? 1500);
        }
      } finally {
        waiting--;
      }
    },
    async inFlight() {
      if (waiting > 0) return true;
      const [latest, pending] = await Promise.all([rpc<Hex>("eth_getTransactionCount", [account.address, "latest"]), rpc<Hex>("eth_getTransactionCount", [account.address, "pending"])]);
      return BigInt(pending) > BigInt(latest);
    },
  };
}

type Read = <T>(networkId: number, to: Hex, abi: Abi, functionName: string, args: readonly unknown[]) => Promise<T>;

/** The wait before an ask that failed (a node that did not answer, a send that failed) is looked at again: 30 seconds, doubling, at most ten minutes. */
export const ATTEST_RETRY_BASE_MS = 30_000;
export const ATTEST_RETRY_CAP_MS = 10 * 60_000;
export const ATTEST_EVERY_MS = 5_000;
/** The asks one pass looks at, so a flood of asks never holds the key's pool. */
const PER_PASS = 3;
/** A declined ask is not looked at again for this long. */
const DECLINE_REST_MS = 60 * 60_000;

export function createOriginAttester(o: {
  read: Read;
  romeNetworkId: number;
  factory: Hex;
  key: Pick<AttesterKey, "address" | "verifyOrigin" | "inFlight">;
  asks: AttestAsks;
  /** The SPL headroom divisor H (AGGLAYER_SPL_HEADROOM_DIVISOR), the same the API picks decimals with. */
  headroomDivisor: bigint;
  /** Whether the book's list admits the origin (the route is open and, unless the listing is open, the registry's verified list names it). Unset: every ask. */
  admit?: (network: number, origin: Hex) => Promise<boolean>;
  now?: () => number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
}) {
  const now = o.now ?? Date.now;
  const log = o.log ?? ((event: string, fields?: Record<string, unknown>) => console.log(JSON.stringify({ level: "info", time: now(), event, ...fields })));
  const stats = { attested: 0, declined: 0, failed: 0 };
  const tries = new Map<Hex, { n: number; nextAt: number }>();
  /** An ask declined or not admitted: not looked at again until it lapses (the API makes it again while a page waits, so a changed token is looked at then). */
  const declined = new Map<Hex, number>();
  let wrongKeyLogged = false;
  const view = <T>(network: number, to: Hex, abi: Abi, fn: string, args: readonly unknown[] = []) => o.read<T>(network, to, abi, fn, args);

  const later = (key: Hex): void => {
    const n = (tries.get(key)?.n ?? 0) + 1;
    tries.set(key, { n, nextAt: now() + Math.min(ATTEST_RETRY_BASE_MS * 2 ** (n - 1), ATTEST_RETRY_CAP_MS) });
  };
  const decline = async (a: OriginAsk, key: Hex, why: string): Promise<void> => {
    stats.declined++;
    declined.set(key, now());
    log("origin not attested", { originNetwork: a.network, originToken: a.asset, why });
    await o.asks.done(a.network, a.asset);
  };

  /** An ask is due when it is not waiting out a failed try and was not declined within the last hour (the API makes a declined ask again while a page waits). */
  const due = (a: OriginAsk): boolean => {
    const key = tokenKeyOf(a.network, a.asset);
    if ((tries.get(key)?.nextAt ?? 0) > now()) return false;
    const lapsed = declined.get(key);
    return lapsed === undefined || now() - lapsed >= DECLINE_REST_MS;
  };

  /** One ask. Each step is decided by the chain's state right before it sends. */
  async function visit(a: OriginAsk): Promise<void> {
    const key = tokenKeyOf(a.network, a.asset);
    const fields = { originNetwork: a.network, originToken: a.asset };
    if ((tries.get(key)?.nextAt ?? 0) > now()) return;
    const lapsed = declined.get(key);
    if (lapsed !== undefined) {
      if (now() - lapsed < DECLINE_REST_MS) return;
      declined.delete(key);
    }
    const [hash, mapped] = await Promise.all([view<Hex>(o.romeNetworkId, o.factory, workerFactoryV6Abi, "verifiedMetadata", [key]), view<Hex>(o.romeNetworkId, o.factory, workerFactoryAbi, "adapterOf", [key])]);
    // Any hash closes the ask, the factory's `CLEARED` sentinel (0x...01, the owner closed the token's open path) included: the attester never re-attests it, and the factory would revert `AlreadyVerified`.
    if (BigInt(hash) !== 0n || mapped !== zeroAddress) {
      tries.delete(key);
      await o.asks.done(a.network, a.asset);
      return;
    }
    try {
      if (o.admit && !(await o.admit(a.network, a.asset))) return await decline(a, key, "the book's list does not admit it");
    } catch (e) {
      log("origin not checked against the book", { ...fields, reason: scrub(e) });
      return later(key);
    }
    let values: OriginValues;
    let supply: bigint;
    try {
      const [name, symbol, decimals, total] = await Promise.all(
        (["name", "symbol", "decimals", "totalSupply"] as const).map((fn) => view<string | number | bigint>(a.network, a.asset, workerOriginTokenAbi, fn)),
      );
      values = { name: name as string, symbol: symbol as string, decimals: Number(decimals) };
      supply = BigInt(total as bigint);
    } catch (e) {
      // A token that answers no such call is not attestable; a node that fails to answer says nothing about it.
      if (e instanceof CallReverted || e instanceof BaseError || e instanceof NoNode) return await decline(a, key, "the origin chain does not give its name, symbol, decimals and total supply");
      log("origin not read", { ...fields, reason: scrub(e) });
      return later(key);
    }
    let minOpen: number;
    try {
      minOpen = Number(await view<number>(o.romeNetworkId, o.factory, workerFactoryV6Abi, "minOpenSplDecimals"));
    } catch (e) {
      log("origin not read", { ...fields, reason: scrub(e) });
      return later(key);
    }
    const why = declineReason(values, supply, minOpen, o.headroomDivisor);
    if (why) return await decline(a, key, why === "name" ? "its name or symbol fails the factory's strict-names check" : why === "decimals" ? "its decimals are above 86" : "its supply leaves no room on Solana");
    try {
      const sent = await o.key.verifyOrigin({ to: o.factory, data: encodeFunctionData({ abi: workerFactoryV6Abi, functionName: "verifyOrigin", args: [a.network, a.asset, values.name, values.symbol, values.decimals] }) });
      stats.attested++;
      tries.delete(key);
      log("origin attested", { ...fields, name: values.name, symbol: values.symbol, decimals: values.decimals, hash: sent });
      await o.asks.done(a.network, a.asset);
    } catch (e) {
      if (e instanceof ClaimPending) log("origin attestation sent", { ...fields, hash: e.hash });
      else {
        stats.failed++;
        log("origin attestation failed", { ...fields, attempt: (tries.get(key)?.n ?? 0) + 1, reason: scrub(e) });
      }
      later(key);
    }
  }

  return {
    /** One pass over the asks. It never throws; a failed read is logged and the next pass tries again. */
    async pass(): Promise<void> {
      try {
        const asks = await o.asks.list();
        if (asks.length === 0) return;
        const set = (await view<Hex>(o.romeNetworkId, o.factory, workerFactoryV6Abi, "originAttester")).toLowerCase();
        if (set !== o.key.address.toLowerCase()) {
          if (!wrongKeyLogged) log("origin attester off: the key is not the factory's originAttester", { key: o.key.address, originAttester: set });
          wrongKeyLogged = true;
          return;
        }
        wrongKeyLogged = false;
        if (await o.key.inFlight()) return;
        // Only the asks that are due count toward a round of the attester; asks that wait out a failed try must not hold the ones behind them.
        for (const a of asks.filter(due).slice(0, PER_PASS)) await visit(a);
      } catch (e) {
        stats.failed++;
        log("origin attester pass failed", { reason: scrub(e) });
      }
    },
    /** Passes until `stop` is aborted. */
    async run(stop: AbortSignal, everyMs = ATTEST_EVERY_MS, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
      while (!stop.aborted) {
        await this.pass();
        await sleep(everyMs);
      }
    },
    /** Prometheus text: the origins attested, declined and failed since start. */
    metrics(): string {
      const g = (name: string, help: string, v: number) => `# HELP ${name} ${help}\n# TYPE ${name} counter\n${name} ${v}\n`;
      return (
        g("agglayer_worker_origins_attested_total", "Origins the attester verified (verifyOrigin) since start.", stats.attested) +
        g("agglayer_worker_origins_declined_total", "Origins the attester declined since start.", stats.declined) +
        g("agglayer_worker_origin_attest_failures_total", "Failed tries of the origin attester since start.", stats.failed)
      );
    },
  };
}
