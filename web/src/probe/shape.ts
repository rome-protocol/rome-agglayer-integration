// The transaction the probe hands a wallet: Solgate's one-signature Solana transaction for a send (a DoTxUnsigned of the bridge call, the flat fee after it when the step has one, the 1-lamport priority
// fee, the Lighthouse room), built by the app's own builder (wallet/oneSignature.ts prepareOneSignature) with the wallet guards ON and the fixes OFF, which is what Rubicon's guard
// go runs first (a flat 1,350,000 compute-unit limit). Nothing here signs or sends. The only differences from the app's own build are in net.ts (shapedFetch): a nonce Rome will refuse,
// and the account discovery and gas estimate run as a funded Rome address. The flat fee is optional: Rubicon's day-1 send carries none (the bridge fee is OFF), so give none there.
import { Connection, PublicKey } from "@solana/web3.js";
import { packSignedV1Wire } from "@rome-protocol/sdk";
import type { LaneCtx } from "../wallet/solanaLane";
import { prepareOneSignature, type CallInput } from "../wallet/oneSignature";
import { OneSignatureUnavailable } from "../errors/classes";
import { parseV1Message } from "../wallet/walletRewrite";
import { boundedFetch } from "../wallet/bounded";
import { guardedFetch, shapedFetch, ROME_READ_METHODS, SOLANA_READ_METHODS, type Fetch } from "./net";

export interface ProbeBuildInput {
  /** The connected wallet's address: the payer. */
  payer: string;
  programId: string;
  chainId: number;
  proxyUrl: string;
  /** The page's own Solana forwarder (reads only; the server answers the blockhash and nothing else). */
  solanaUrl: string;
  call: CallInput;
  /** The flat bridge fee the quote's step carries. Absent on Rubicon day 1 (the bridge fee is OFF): the transaction is then the DoTxUnsigned alone. */
  fee?: { lamports: string; recipient: string };
  /** A funded Rome address to run the call's account discovery and gas estimate as: it must hold the token and the grants the send needs, and the call must succeed as it. */
  emulateFrom: string;
  /** The network: the browser's fetch, or a fake in the tests. */
  fetchImpl: Fetch;
}

export interface ProbeShape {
  wireBytes: number;
  addresses: number;
  instructions: number;
  computeUnitLimit: number | null;
  priorityFeeLamports: string | null;
  /** The EVM call carries a nonce Rome refuses: the transaction cannot change state. */
  impossibleNonce: true;
  chainId: number;
  /** The call's account discovery and gas estimate were run as a funded Rome address that the call succeeds as (always true: the build stops otherwise). */
  fundedAddress: true;
  /** The proxy's gas estimate for the call as the funded address, before padding. */
  estimatedGas: string;
}

export interface ProbeTransaction {
  /** The v1 message the wallet is asked to sign. */
  message: Uint8Array;
  /** What is handed the wallet: the message and one zero signature slot (the form the app's own send hands a wallet). */
  sentWire: Uint8Array;
  shape: ProbeShape;
}

/** An address ProbeBuildInput cannot use, or null. */
const badKey = (s: string): boolean => { try { new PublicKey(s); return false; } catch { return true; } };

/**
 * The call must succeed as the funded address, or the probe would build a smaller transaction than the real send (the proxy lists the accounts touched before a revert, whatever
 * the exit reason) and the size and address count would pass for nothing. Asks eth_estimateGas as that address; any error stops the build.
 */
async function estimateAsFunded(romeFetch: Fetch, proxyUrl: string, from: string, call: CallInput): Promise<bigint> {
  const stopLine = (why: string) => new Error(`The call reverts as the funded address (${why}): the bridge is paused, the address holds none of the token, or it lacks the grants the send needs (the helper's approval for the wrapper and the wrapper's approval to the bridge). Nothing was built.`);
  const noAnswer = (why: string) => new Error(`The Rome proxy did not answer the gas estimate (${why}). This is not a revert: check the proxy, then build again. Nothing was built.`);
  let res: Response;
  try {
    res = await boundedFetch(romeFetch)(proxyUrl, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_estimateGas", params: [{ from, to: call.to, data: call.data, ...(BigInt(call.value) > 0n ? { value: `0x${BigInt(call.value).toString(16)}` } : {}) }] }),
    });
  } catch (e) {
    throw noAnswer(e instanceof Error ? e.message : "no answer");
  }
  let json: { result?: unknown; error?: { message?: string } };
  try {
    json = (await res.json()) as typeof json;
  } catch {
    throw noAnswer(`HTTP ${res.status}, not a JSON-RPC answer`);
  }
  if (json === null || typeof json !== "object") throw noAnswer(`HTTP ${res.status}, not a JSON-RPC answer`);
  if (json.error) throw stopLine(json.error.message ?? "the proxy refused the estimate");
  if (typeof json.result !== "string" || !/^0x[0-9a-fA-F]+$/.test(json.result)) throw noAnswer(`HTTP ${res.status}, no estimate in the answer`);
  return BigInt(json.result);
}

export async function buildProbeTransaction(i: ProbeBuildInput): Promise<ProbeTransaction> {
  if (badKey(i.payer) || badKey(i.programId)) throw new Error("The wallet or the Rome program is not a Solana address.");
  if (!/^0x[0-9a-fA-F]{40}$/.test(i.emulateFrom ?? "")) throw new Error("A funded Rome address is required: 0x and 40 hex digits. It must hold the token and the grants the send needs.");
  const solanaFetch = guardedFetch(i.fetchImpl, { methods: SOLANA_READ_METHODS, where: "the Solana endpoint" });
  const romeFetch = guardedFetch(shapedFetch(i.fetchImpl, { emulateFrom: i.emulateFrom }), { methods: ROME_READ_METHODS, where: "the Rome proxy" });
  const estimatedGas = await estimateAsFunded(romeFetch, i.proxyUrl, i.emulateFrom, i.call);
  const payer = new PublicKey(i.payer);
  const stop = (what: string) => async (): Promise<never> => { throw new Error(`The probe never signs here (${what}).`); };
  const ctx: LaneCtx = {
    connection: new Connection(i.solanaUrl, { commitment: "confirmed", fetch: solanaFetch as never }),
    signer: { payer, signAuthHash: stop("authorization"), signV1Wire: stop("signature") },
    programId: i.programId,
    chainId: i.chainId,
    proxyUrl: i.proxyUrl,
    fetchImpl: romeFetch,
    walletGuards: true,
  };
  const built = await prepareOneSignature(ctx, i.call, undefined, i.fee).catch((e: unknown) => {
    if (!(e instanceof OneSignatureUnavailable)) throw e;
    const why = e.cause instanceof Error ? e.cause.message : "no reason given";
    throw new Error(`The proxy would not find this call's accounts, or the call does not fit one transaction (${why}). The funded Rome address must hold the token and the grants the send needs.`, { cause: e });
  });
  const message = built.message;
  const parsed = parseV1Message(message);
  return {
    message,
    sentWire: packSignedV1Wire(message, new Uint8Array(64)),
    shape: {
      wireBytes: message.length + 64,
      addresses: parsed.keys.length,
      instructions: parsed.instructions.length,
      computeUnitLimit: parsed.computeUnitLimit ?? null,
      priorityFeeLamports: parsed.fee === undefined ? null : parsed.fee.toString(),
      impossibleNonce: true,
      chainId: i.chainId,
      fundedAddress: true,
      estimatedGas: estimatedGas.toString(),
    },
  };
}
