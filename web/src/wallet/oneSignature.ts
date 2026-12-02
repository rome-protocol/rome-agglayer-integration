// The one-signature way to make a Rome call from a Solana wallet: a DoTxUnsigned instruction (tag 17) in a v1 transaction, so the
// wallet signs the transaction and nothing else (no authorization message). The unsigned EIP-1559 payload names no sender: Rome
// takes it from the Solana signer. The accounts come from the proxy's rome_emulateCallAccounts, the treasure wallet is added, and
// the transaction is written here (the SDK's own DoTxUnsigned assembly is a legacy transaction, which is never sent).
// Measured live: approve_spl 45,499 CU, approve 65,830, bridgeAsset 668,719 CU / 1,152 B / 23 accounts.
// Loaded only after a Solana wallet connects, like solanaLane.ts.
import { PublicKey, SystemProgram, type AccountMeta, type TransactionInstruction } from "@solana/web3.js";
import {
  DEFAULT_ROME_GAS_FALLBACK, MAX_V1_ACCOUNTS, MAX_V1_WIRE_BYTES, V1_LOADED_ACCOUNTS_DATA_SIZE, buildDoTxUnsigned, buildRome1559Fees, buildUnsignedEip1559Rlp,
  emulateCallAccounts, packSignedV1Wire, padRomeGas, syntheticAddress, treasureWallet, waitForReceipt,
} from "@rome-protocol/sdk";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { keccak256, toHex, type Hex } from "viem";
import type { LaneCtx } from "./solanaLane";
import { PROXY_READ_MS, TimedOut, boundedFetch, within } from "./bounded";
import { maybeLanded, OneSignatureUnavailable, phaseError, RowError, TooBigForOne, UserFacingError } from "./errors";
import { solanaErrorRow } from "../errors/explain";
import { joinDetails } from "../errors/view";
import { MAX_COMPUTE_UNIT_LIMIT, sizedComputeLimit } from "./computeLimit";
import { WALLET_GUARDS_PRIORITY_FEE_LAMPORTS } from "./guards";
import { leadingLighthouse, parseV1Message } from "./walletRewrite";

/** The compute-unit limit in the v1 config: the full atomic budget. */
export const ONE_SIGNATURE_CU = 1_350_000;
/** The heap in the v1 config: Rome's EVM asks for the heap frame maximum (256 KiB). */
export const ONE_SIGNATURE_HEAP_BYTES = 262_144;
/** v1 config mask bits: compute-unit limit, loaded-accounts size, heap size. */
const CONFIG_MASK = 0b100 | 0b1000 | 0b10000;
/** The two priority-fee mask bits (SIMD-0385: one u64 of lamports for the whole transaction, written first among the config values). */
const FEE_MASK = 0b11;
const V1_VERSION_BYTE = 0x81;
const SIGNATURE_BYTES = 64;

const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** Base58 of a signature, for the text of a failure that names the transaction and for the link of a confirmed one. */
export function base58(bytes: Uint8Array): string {
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = "";
  for (; n > 0n; n /= 58n) out = ALPHABET[Number(n % 58n)] + out;
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}

/** The accounts a call needs with the chain's treasure wallet (paid by execution; discovery leaves it out) added, or made writable when listed. */
export function withTreasure(accounts: AccountMeta[], treasure: PublicKey): AccountMeta[] {
  const out = accounts.map((a) => ({ ...a }));
  const have = out.find((a) => a.pubkey.equals(treasure));
  if (have) have.isWritable = true;
  else out.push({ pubkey: treasure, isSigner: false, isWritable: true });
  return out;
}

/**
 * One v1 message (no signature) from instructions: only the payer signs, the config carries the compute-unit limit, the loaded-accounts size
 * and the heap (`heap: false` leaves the heap out, as the SDK's plain message does; `computeUnits` replaces the full atomic budget). Written here because the SDK's compileV1Message takes no heap size. Layout as the SDK's parseV1Message documents. `priorityFeeLamports` (the wallet-guards switch
 * on: 1 lamport) goes in the config too, so a wallet that adds its own fee when there is none (some mainnet wallets) keeps our compute-unit limit; absent, today's exact bytes.
 */
export function compileV1(p: { payer: PublicKey; instructions: TransactionInstruction[]; recentBlockhash: string; priorityFeeLamports?: bigint; computeUnits?: number; heap?: boolean }): Uint8Array {
  const computeUnits = p.computeUnits ?? ONE_SIGNATURE_CU;
  const heap = p.heap !== false;
  type Meta = { key: PublicKey; signer: boolean; writable: boolean };
  const metas = new Map<string, Meta>();
  const add = (key: PublicKey, signer: boolean, writable: boolean) => {
    const m = metas.get(key.toBase58());
    if (m) {
      m.signer ||= signer;
      m.writable ||= writable;
    } else metas.set(key.toBase58(), { key, signer, writable });
  };
  add(p.payer, true, true);
  for (const ix of p.instructions) {
    for (const k of ix.keys) {
      if (k.isSigner && !k.pubkey.equals(p.payer)) throw new Error(`only the wallet may sign (found signer ${k.pubkey.toBase58()})`);
      add(k.pubkey, k.isSigner, k.isWritable);
    }
    add(ix.programId, false, false);
  }
  // signers first (writable, then read-only), then the others (writable, then read-only); the payer leads
  const rank = (m: Meta) => (m.key.equals(p.payer) ? 0 : m.signer ? (m.writable ? 1 : 2) : m.writable ? 3 : 4);
  const ordered = [...metas.values()].map((m, i) => ({ m, i })).sort((a, b) => rank(a.m) - rank(b.m) || a.i - b.i).map((x) => x.m);
  // With the wallet guards on (a fee in the config) one address stays free for the Lighthouse program a wallet may add.
  const accountCap = p.priorityFeeLamports === undefined ? MAX_V1_ACCOUNTS : MAX_V1_ACCOUNTS - 1;
  if (ordered.length > accountCap) throw new TooBigForOne(0, ordered.length, `the transaction lists ${ordered.length} accounts, over ${accountCap}`);
  const index = new Map(ordered.map((m, i) => [m.key.toBase58(), i]));
  const signers = ordered.filter((m) => m.signer).length;
  const roSigned = ordered.filter((m) => m.signer && !m.writable).length;
  const roUnsigned = ordered.filter((m) => !m.signer && !m.writable).length;
  const u32 = (v: number) => Uint8Array.from([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
  const fee = new Uint8Array(8);
  if (p.priorityFeeLamports !== undefined) new DataView(fee.buffer).setBigUint64(0, p.priorityFeeLamports, true);
  const parts: Uint8Array[] = [
    Uint8Array.of(V1_VERSION_BYTE, signers, roSigned, roUnsigned), u32((heap ? CONFIG_MASK : CONFIG_MASK & ~0b10000) | (p.priorityFeeLamports === undefined ? 0 : FEE_MASK)), new PublicKey(p.recentBlockhash).toBytes(),
    Uint8Array.of(p.instructions.length, ordered.length), ...ordered.map((m) => m.key.toBytes()),
    ...(p.priorityFeeLamports === undefined ? [] : [fee]),
    u32(computeUnits), u32(V1_LOADED_ACCOUNTS_DATA_SIZE), ...(heap ? [u32(ONE_SIGNATURE_HEAP_BYTES)] : []),
  ];
  for (const ix of p.instructions) parts.push(Uint8Array.of(index.get(ix.programId.toBase58())!, ix.keys.length, ix.data.length & 0xff, ix.data.length >> 8));
  for (const ix of p.instructions) parts.push(Uint8Array.from(ix.keys.map((k) => index.get(k.pubkey.toBase58())!)), ix.data);
  const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of parts) { out.set(x, at); at += x.length; }
  return out;
}

/**
 * What a wallet's two appended Lighthouse assertions and their address add to a transaction, kept free with the wallet guards on. The mainnet bridge capture measures 132 bytes
 * (the address 32, the first assertion 4 + 1 + 26, the second 4 + 1 + 64); the other wallet's assertion data was not measured, so the room is 160: a margin of 28 bytes.
 */
export const LIGHTHOUSE_ROOM_BYTES = 160;
/** The message itself, once it is known to fit with its signature: the measure of the real bytes against Solana's limit. */
export function fitted(message: Uint8Array, lighthouseRoom = false): Uint8Array {
  const wire = message.length + SIGNATURE_BYTES + (lighthouseRoom ? LIGHTHOUSE_ROOM_BYTES : 0);
  if (wire > MAX_V1_WIRE_BYTES) throw new TooBigForOne(wire, 0, `${wire} bytes, over the ${MAX_V1_WIRE_BYTES} limit`);
  return message;
}

/** The flat bridge fee: one System Program transfer from the wallet, added after the calls so a failed call takes none. The amount is the API's deploy setting, with no cap in code. */
export const U64_MAX = 18446744073709551615n; // arithmetic only: the System transfer amount is a u64
export function feeInstruction(payer: PublicKey, fee: { lamports: string; recipient: string }): TransactionInstruction {
  const lamports = /^\d+$/.test(fee.lamports) ? BigInt(fee.lamports) : -1n;
  if (lamports < 0n || lamports > U64_MAX) throw new RowError("E6b");
  return SystemProgram.transfer({ fromPubkey: payer, toPubkey: new PublicKey(fee.recipient), lamports });
}

/**
 * The message of ONE Rome call as a DoTxUnsigned: the call's accounts and the treasure wallet, the unsigned payload, the wallet as the only
 * signer. Throws when a call lists a signer other than the wallet, or the transaction would pass 64 accounts or 4,096 bytes.
 */
export function buildOneSignatureMessage(p: { payer: PublicKey; programId: PublicKey; treasure: PublicKey; rlp: Hex; accounts: AccountMeta[]; recentBlockhash: string; after?: TransactionInstruction[]; priorityFeeLamports?: bigint; computeUnits?: number }): Uint8Array {
  const ix = buildDoTxUnsigned({ programId: p.programId, unsignedRlp: p.rlp, accounts: withTreasure(p.accounts, p.treasure) });
  return fitted(compileV1({ payer: p.payer, instructions: [ix, ...(p.after ?? [])], recentBlockhash: p.recentBlockhash, ...(p.priorityFeeLamports === undefined ? {} : { priorityFeeLamports: p.priorityFeeLamports }), ...(p.computeUnits === undefined ? {} : { computeUnits: p.computeUnits }) }), p.priorityFeeLamports !== undefined);
}

/**
 * A call built and ready for the wallet: nothing has been signed. `callIndex`: the index of the call's DoTxUnsigned among the transaction's top-level instructions, which its EVM hash
 * carries (unsignedCallHash). Left out it is 0: the call is the first instruction, as when nothing is folded ahead of it. For a transaction with several Rome calls it is the last call's.
 * `computeNeed` (wallet guards on, a simulation made): the limit the message carries, which is what the transaction needs; a wallet may not lower it below that.
 */
export interface OneSignatureCall {
  message: Uint8Array;
  callIndex?: number;
  computeNeed?: number;
}

/**
 * The EVM hash Rome records for a DoTxUnsigned: keccak256(the 64-byte Solana signature ‖ the instruction's index as one byte), the index of the call's top-level instruction
 * in the transaction. It is 0 when the call is the first instruction, and the number of instructions ahead of it when the wallet's top-up is folded in (fold.ts): never taken
 * as 0 there. (keccak256(0x02 ‖ payload) is only the hash of a call the proxy composes itself, and the unsigned payload names no sender, so another wallet's identical call has
 * that same value.)
 */
export function unsignedCallHash(signature: Uint8Array, index = 0): Hex {
  if (!Number.isInteger(index) || index < 0 || index > 0xff) throw new Error(`The instruction index ${index} is not one byte.`);
  const bytes = new Uint8Array(SIGNATURE_BYTES + 1);
  bytes.set(signature, 0);
  bytes[SIGNATURE_BYTES] = index;
  return keccak256(bytes);
}

export { PROXY_READ_MS };

/** One try of the blockhash read: Solana's endpoint answers in well under a second, so a read this slow is stuck. */
export const BLOCKHASH_TRY_MS = 6_000;
/** Handing the signed transaction to Solana, and each status read while waiting for it to confirm. */
const SEND_MS = 20_000;
const STATUS_MS = 10_000;
/** The pause before the blockhash is read again after an error (a timeout needs none: its own wait was the pause). */
const RETRY_PAUSE_MS = 400;

/**
 * A fresh blockhash through the app's Solana endpoint: each try is bounded, and a try that fails is made once more, then it ends with a plain line.
 * Nothing falls back to another path: the second path reads the same blockhash.
 */
export async function latestBlockhash(c: LaneCtx): Promise<string> {
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return (await within(Promise.resolve().then(() => c.connection.getLatestBlockhash()), BLOCKHASH_TRY_MS)).blockhash;
    } catch (e) {
      last = e;
      if (attempt === 0 && !(e instanceof TimedOut)) await new Promise((r) => setTimeout(r, RETRY_PAUSE_MS));
    }
  }
  throw phaseError("solana", last);
}

/** One JSON-RPC call to the app's Solana endpoint (the same-origin forwarder), bounded. Only for what the web3.js connection has no method for (a v1 transaction's simulation). */
async function solanaRpc(c: LaneCtx, method: string, params: unknown[], ms = SEND_MS): Promise<unknown> {
  const url = (c.connection as { rpcEndpoint?: unknown }).rpcEndpoint;
  if (typeof url !== "string") throw new Error("no Solana endpoint to ask");
  const res = await boundedFetch(c.fetchImpl ?? fetch, ms)(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const json = (await res.json()) as { result?: unknown; error?: { message?: string } };
  if (json.error) throw new Error(`${method}: ${json.error.message ?? "refused"}`);
  return json.result;
}

const base64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));

/** The compute units a transaction uses, from its simulation (no signature check, a current blockhash substituted), or null when no honest figure can be had (no answer, a failed run, no units given). */
async function simulatedUnits(c: LaneCtx, message: Uint8Array): Promise<number | null> {
  try {
    const wire = packSignedV1Wire(message, new Uint8Array(SIGNATURE_BYTES));
    const r = (await solanaRpc(c, "simulateTransaction", [base64(wire), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }], STATUS_MS)) as { value?: { err?: unknown; unitsConsumed?: number } } | null;
    const v = r?.value;
    if (!v) return null;
    if (v.err) {
      console.warn("The simulation of this transaction failed; the full compute-unit limit stays.", v.err);
      return null;
    }
    return typeof v.unitsConsumed === "number" && v.unitsConsumed > 0 ? v.unitsConsumed : null;
  } catch (e) {
    console.warn("The transaction could not be simulated; the full compute-unit limit stays.", e);
    return null;
  }
}

/**
 * The message with its compute-unit limit sized from the call's own simulation (wallet guards on): `compile(cu)` writes the message with that
 * limit. It is simulated at the 1,400,000 maximum, then written with the units used plus the margin (5 percent, at least 10,000, at most 1,400,000), and that limit is the need a
 * wallet may not lower it below. Where no simulation can be made the flat 1,350,000 stays, as before (a safe value), and there is no need. Guards off: the flat limit, untouched.
 */
export async function sizeComputeLimit(c: LaneCtx, compile: (computeUnits?: number) => Uint8Array): Promise<{ message: Uint8Array; computeNeed?: number }> {
  if (!c.walletGuards) return { message: compile() };
  const units = await simulatedUnits(c, compile(MAX_COMPUTE_UNIT_LIMIT));
  if (units === null) return { message: compile() };
  const limit = sizedComputeLimit(units);
  return { message: compile(limit), computeNeed: limit };
}

export interface CallInput { to: string; data: string; value: string }

/** The synthetic's next nonce as the proxy counts it. */
export async function nextNonce(c: LaneCtx, from: Hex): Promise<bigint> {
  const res = await boundedFetch(c.fetchImpl ?? fetch)(c.proxyUrl, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionCount", params: [from, "pending"] }),
  });
  const body = (await res.json()) as { result?: unknown };
  if (!res.ok || typeof body.result !== "string" || !/^0x[0-9a-fA-F]+$/.test(body.result)) throw new RowError("C31", {}, `status ${res.status}`);
  return BigInt(body.result);
}

/** One JSON-RPC read from the proxy, answered as its `result`. */
async function proxyRead(url: string, method: string, params: unknown[], f: typeof fetch): Promise<unknown> {
  const res = await f(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const json = (await res.json()) as { result?: unknown; error?: { message: string; code: number } };
  if (json.error) throw new Error(`${method}: ${json.error.message} (code ${json.error.code})`);
  return json.result;
}

/**
 * The gas limit and the 1559 fees of a call, from the same four reads and by the same rules as the SDK's sizeSolanaLaneFee (a padded estimate with the
 * fallback ceiling when it fails; the block's base fee, the suggested tip and the gas price each optional), with the four reads made side by side:
 * none of them needs another's answer.
 */
export async function sizeFees(url: string, call: { from: Hex; to: Hex; data: Hex; value?: Hex }, f: typeof fetch, fixedGasLimit?: bigint): Promise<{ gasLimit: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }> {
  // Each answer is read inside its own guard, as the SDK does: a read that fails or answers something odd takes that read's default and fails nothing.
  // `fixedGasLimit` (a call behind the wallet's top-up in the same transaction, fold.ts): the estimate cannot be made while the Rome account holds nothing yet, so it is not asked.
  const [gasLimit, baseFeePerGas, suggestedPriorityFee, gasPrice] = await Promise.all([
    fixedGasLimit !== undefined ? Promise.resolve(fixedGasLimit) : proxyRead(url, "eth_estimateGas", [{ from: call.from, to: call.to, data: call.data, ...(call.value ? { value: call.value } : {}) }], f).then((v) => padRomeGas(BigInt(v as string))).catch(() => DEFAULT_ROME_GAS_FALLBACK),
    proxyRead(url, "eth_getBlockByNumber", ["latest", false], f).then((b) => { const v = (b as { baseFeePerGas?: string } | null)?.baseFeePerGas; return v ? BigInt(v) : undefined; }).catch(() => undefined),
    proxyRead(url, "eth_maxPriorityFeePerGas", [], f).then((v) => BigInt(v as string)).catch(() => undefined),
    proxyRead(url, "eth_gasPrice", [], f).then((v) => BigInt(v as string)).catch(() => undefined),
  ]);
  const fees = buildRome1559Fees({ ...(baseFeePerGas !== undefined ? { baseFeePerGas } : {}), ...(suggestedPriorityFee !== undefined ? { suggestedPriorityFee } : {}), ...(gasPrice !== undefined ? { gasPrice } : {}) });
  return {
    gasLimit,
    maxFeePerGas: "maxFeePerGas" in fees ? fees.maxFeePerGas : (gasPrice ?? 0n),
    maxPriorityFeePerGas: "maxPriorityFeePerGas" in fees ? fees.maxPriorityFeePerGas : 0n,
  };
}

/** What a read from Rome that failed or did not answer is called on the screen. The raw error stays as the cause, for the console. */
export const romeDidNotAnswer = (e: unknown): never => { throw e instanceof UserFacingError ? e : phaseError("rome", e); };

/**
 * Everything before the wallet is asked: find the call's accounts, fees, nonce and a blockhash, write the message. `beforeDiscovery` runs first (the
 * caller waits there for the effect of an earlier step); after it the reads that need no other read go side by side (gas and fees, accounts, nonce,
 * blockhash), since each waits on the network and none needs another's answer. Each read is bounded, and each failure is its own plain line.
 *
 * The one failure the two-signature way is kept for is OneSignatureUnavailable: the proxy refuses to find the accounts, or the call lists more than one
 * transaction holds. Nothing has been signed then. Every other failure here (a read that did not answer, the wait, the blockhash) is shown as it is.
 */
export async function prepareOneSignature(c: LaneCtx, call: CallInput, beforeDiscovery?: () => Promise<void>, flatFee?: { lamports: string; recipient: string }): Promise<OneSignatureCall> {
  const value = BigInt(call.value);
  const from = syntheticAddress(c.signer.payer);
  if (beforeDiscovery) {
    try {
      await beforeDiscovery();
    } catch (e) {
      throw e instanceof UserFacingError ? e : phaseError("earlier", e);
    }
  }
  const sized = { from, to: call.to as Hex, data: call.data as Hex, ...(value > 0n ? { value: toHex(value) } : {}) };
  const read = boundedFetch(c.fetchImpl ?? fetch);
  const [fee, accounts, nonce, blockhash] = await Promise.all([
    sizeFees(c.proxyUrl, sized, read).catch(romeDidNotAnswer),
    emulateCallAccounts(c.proxyUrl, sized, c.signer.payer.toBase58(), read).catch((e: unknown) => {
      // The proxy answered and said no (its error answer): this call cannot be made this way. Not answering is a different failure.
      if (e instanceof Error && e.message.startsWith("rome_emulateCallAccounts: ")) throw new OneSignatureUnavailable(e);
      return romeDidNotAnswer(e);
    }),
    nextNonce(c, from).catch(romeDidNotAnswer),
    latestBlockhash(c),
  ]);
  const rlp = buildUnsignedEip1559Rlp({
    chainId: c.chainId, nonce, maxPriorityFeePerGas: fee.maxPriorityFeePerGas, maxFeePerGas: fee.maxFeePerGas, gasLimit: fee.gasLimit,
    to: call.to as Hex, data: call.data as Hex, ...(value > 0n ? { value } : {}),
  });
  try {
    const compile = (computeUnits?: number) => buildOneSignatureMessage({
      payer: c.signer.payer, programId: new PublicKey(c.programId), treasure: treasureWallet(c.programId, c.chainId, 0), rlp, accounts, recentBlockhash: blockhash,
      ...(flatFee ? { after: [feeInstruction(c.signer.payer, flatFee)] } : {}),
      ...(c.walletGuards ? { priorityFeeLamports: WALLET_GUARDS_PRIORITY_FEE_LAMPORTS } : {}),
      ...(computeUnits === undefined ? {} : { computeUnits }),
    });
    // The build itself (accounts, bytes) is checked here, before anything is simulated: a call that is too big for one transaction is found the same way as before.
    const flat = compile();
    if (!c.walletGuards) return { message: flat };
    return await sizeComputeLimit(c, (cu) => (cu === undefined ? flat : compile(cu)));
  } catch (e) {
    if (e instanceof TooBigForOne) throw new OneSignatureUnavailable(e);
    throw e instanceof UserFacingError ? e : phaseError("build", e);
  }
}

/** A blockhash older than this since the wallet was asked may be judged dead: a node that answers "not valid" sooner has most likely not reached a blockhash that young. */
export const BLOCKHASH_YOUNG_MS = 20_000;
/** What Solana's send answers for a blockhash it does not know. */
const BLOCKHASH_NOT_FOUND = /blockhash not found|BlockhashNotFound/i;
/** The line shown when a transaction expired twice: nothing was sent (each was refused for its blockhash or found dead before the send, and looked up: never seen). */
export const BLOCKHASH_EXPIRED = "The transaction expired before sending. Nothing moved. Sign a new one.";

/** The message with a different recent blockhash (message offset 8, 32 bytes): nothing else in it changes, so the compute-unit limit sized from the simulation still holds. */
export function withBlockhash(message: Uint8Array, blockhash: string): Uint8Array {
  const out = message.slice();
  out.set(new PublicKey(blockhash).toBytes(), 8);
  return out;
}

const blockhashOfWire = (wire: Uint8Array): string => new PublicKey(wire.slice(8, 40)).toBase58();

/**
 * Whether a blockhash is gone, asked of the node: true only when it says "not valid" (an answer that cannot be had is "unknown", false). Used only before a send and never less than
 * BLOCKHASH_YOUNG_MS after the wallet was asked: a node answers "not valid" for a blockhash it has not reached yet too, so a blockhash that was already sent is never judged by it.
 */
async function blockhashIsDead(c: LaneCtx, blockhash: string): Promise<boolean> {
  try {
    return (await within(Promise.resolve().then(() => c.connection.isBlockhashValid(blockhash, { commitment: "confirmed" })), STATUS_MS)).value === false;
  } catch {
    return false;
  }
}

/** Whether Solana has ever seen this signature (any status, history searched): true, false, or null when the lookup cannot be answered. Only an answered "never seen" lets a transaction be asked again. */
async function signatureSeen(c: LaneCtx, signature: string): Promise<boolean | null> {
  try {
    return (await within(Promise.resolve().then(() => c.connection.getSignatureStatuses([signature], { searchTransactionHistory: true })), STATUS_MS)).value[0] != null;
  } catch {
    return null;
  }
}

/**
 * Send the signed wire without preflight and poll until Solana confirms it. The texts match what the SDK's broadcast throws, which the caller reads.
 * `watch` (the wallet-fixes switch on): a send refused as BlockhashNotFound gives back "dropped" only when the signature was looked up and was never seen. Once a send was accepted
 * the page never asks again and never sends again: it polls to the deadline, as it always did.
 */
async function broadcastAndConfirm(c: LaneCtx, signed: Uint8Array, timeoutMs = 90_000, watch = false): Promise<"confirmed" | "dropped"> {
  const expected = base58(signed.slice(-SIGNATURE_BYTES));
  let signature: string;
  try {
    signature = await within(Promise.resolve().then(() => c.connection.sendRawTransaction(signed, { skipPreflight: true })), SEND_MS);
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    if (watch && BLOCKHASH_NOT_FOUND.test(text)) {
      // Refused for its blockhash: a transaction that may have landed is looked up first and never sent again.
      const seen = await signatureSeen(c, expected);
      if (seen === false) return "dropped";
      if (seen === true) signature = expected;
      else throw new Error(`Solana transaction ${expected} may not have been sent: ${text}`, { cause: e });
    } else {
      throw new Error(`Solana transaction ${expected} may not have been sent: ${text}`, { cause: e });
    }
  }
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const status = (await within(Promise.resolve().then(() => c.connection.getSignatureStatuses([signature])), STATUS_MS)).value[0];
      if (status?.err) { const s = solanaErrorRow(status.err); throw new RowError(s.row, s.params, joinDetails(s.details)); }
      if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return "confirmed";
    } catch (e) {
      if (e instanceof UserFacingError) throw e;
      // the transaction is already sent: keep polling rather than lose it
    }
    if (Date.now() > deadline) throw new Error(`Solana transaction ${signature} not confirmed within ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/** The number of Lighthouse instructions a wallet put in front of ours in the wire it signed (0 when the wire cannot be read). */
function leadingInWire(signed: Uint8Array): number {
  try { return leadingLighthouse(parseV1Message(signed.subarray(0, signed.length - SIGNATURE_BYTES))); } catch { return 0; }
}

/** What the SDK-style broadcast throws when Solana does not confirm in time or the submit's own answer is lost. */
const SOLANA_UNCONFIRMED = /^Solana transaction \S+ (not confirmed within|may not have been sent)/;

/**
 * The wallet signs the transaction (one prompt) and it is sent and confirmed. Gives back the signature of the transaction that was sent. What is broadcast is the wire the
 * wallet returned (with the wallet guards on it may carry the wallet's known-safe changes, which walletRewrite.ts has checked); the signature is the last 64 bytes of it, and it
 * is the one Rome records the call under. Our instructions stay together and in order in every accepted rewrite, but a wallet may put Lighthouse asserts in front of them (a mainnet wallet does), which moves
 * the call's index: `o.leading`, when given, is set to the number of Lighthouse instructions in front of ours in the wire that was sent, to be added to the index the call was built with.
 *
 * With the wallet-fixes switch on (`c.walletFixes`), a blockhash that died is handled, and only BEFORE the transaction is accepted by Solana: when the wallet's
 * answer came after its blockhash was gone, or the send was refused for it, the signature is looked up first; only a transaction that was never seen is rebuilt with a fresh blockhash and
 * asked of the wallet once more (one re-ask, said to the person). A transaction that was seen is not asked again. Once a send was accepted there is no re-ask, ever. Off, exactly one ask and one send.
 */
export async function signAndBroadcast(c: LaneCtx, built: OneSignatureCall, o: { send?: boolean; leading?: { count: number } } = {}): Promise<Uint8Array> {
  const watch = c.walletFixes === true;
  // Set when the signer already asked this transaction a second time because the wallet refused it at once: that is this action's one automatic re-ask, so a dead blockhash then ends the send.
  let reasked = false;
  const ask = async (message: Uint8Array, again = false): Promise<Uint8Array> => {
    const unsigned = packSignedV1Wire(message, new Uint8Array(SIGNATURE_BYTES));
    let signed: Uint8Array;
    if (c.signer.signWire) {
      signed = await c.signer.signWire(unsigned, { ...(built.computeNeed === undefined ? {} : { computeNeed: built.computeNeed }), ...(again ? { again } : {}), onReasked: () => { reasked = true; } });
    } else {
      const signature = await c.signer.signV1Wire(unsigned);
      if (signature.length !== SIGNATURE_BYTES) throw new Error("The wallet did not return a 64-byte signature for the transaction.");
      signed = packSignedV1Wire(message, signature);
    }
    if (signed.length <= SIGNATURE_BYTES) throw new Error("The wallet did not return a 64-byte signature for the transaction.");
    return signed;
  };
  // A re-ask rebuilds the message with a fresh blockhash; a failed rebuild (the blockhash read) ends the send before the wallet is asked again.
  const again = async (message: Uint8Array): Promise<Uint8Array> => withBlockhash(message, await latestBlockhash(c));
  let message = built.message;
  let askedAt = Date.now();
  let signed = await ask(message);
  for (let asked = 1; ; asked++) {
    const signature = signed.slice(-SIGNATURE_BYTES);
    let dropped = false;
    // The wallet may have kept the request open past the blockhash's life: look at the blockhash, then at the signature, before anything is sent.
    if (watch && Date.now() - askedAt >= BLOCKHASH_YOUNG_MS && await blockhashIsDead(c, blockhashOfWire(signed))) dropped = (await signatureSeen(c, base58(signature))) === false;
    if (!dropped) {
      try {
        dropped = (await broadcastAndConfirm(c, signed, 90_000, watch)) === "dropped";
      } catch (e) {
        if (e instanceof Error && SOLANA_UNCONFIRMED.test(e.message)) throw maybeLanded(null, o.send === true, { chain: "Solana" });
        throw e;
      }
    }
    if (!dropped) {
      if (o.leading) o.leading.count = leadingInWire(signed);
      return signature;
    }
    // One automatic re-ask per action, of either kind: a fast-refusal re-ask already spent it, so the dead blockhash ends here with nothing sent.
    if (asked >= 2 || reasked) throw new RowError("A44");
    message = await again(message);
    askedAt = Date.now();
    signed = await ask(message, true);
  }
}

/** What a wrapped-SOL close counts for in the plain steps' limit. */
const CLOSE_COMPUTE_UNITS = 10_000;

/**
 * Plain Solana instructions as one v1 transaction the wallet signs, for the wallet guards ON (off, solanaLane.ts uses the SDK's own send, which accepts only our exact
 * message). The message is compiled the same way and sent through signAndBroadcast, so a wallet's known-safe changes (Lighthouse, a higher fee or limit) are accepted and
 * its signed bytes sent.
 */
export async function submitInstructions(c: LaneCtx, instructions: TransactionInstruction[]): Promise<void> {
  // As the SDK's plain message (200,000 CU per instruction, at most 1,400,000, no heap) but with the 1-lamport priority fee in the config: a wallet that sets its own fee when
  // there is none (a mainnet wallet in the captures: fee 20,000 and 240,000 CU) then keeps our fee and compute-unit limit, and the user pays no tip they did not choose.
  // The wrapped-SOL close the wallet-fixes switch adds (SPL Token CloseAccount, a few thousand units) is counted at 10,000, not a full 200,000: the limit prices some wallets' fee and the wallet's own raise of it must stay under 1,400,000.
  const isClose = (ix: TransactionInstruction) => ix.programId.equals(TOKEN_PROGRAM_ID) && ix.data[0] === 9;
  const computeUnits = Math.min(instructions.reduce((n, ix) => n + (isClose(ix) ? CLOSE_COMPUTE_UNITS : 200_000), 0), 1_400_000);
  const message = fitted(compileV1({ payer: c.signer.payer, instructions, recentBlockhash: await latestBlockhash(c), priorityFeeLamports: WALLET_GUARDS_PRIORITY_FEE_LAMPORTS, computeUnits, heap: false }), true);
  await signAndBroadcast(c, { message });
}

/**
 * Asks the wallet to sign the transaction (ONE prompt: signTransaction, never signMessage), sends it and checks the call's receipt. The wallet
 * has been asked by the time anything here can fail, so this is never tried again by another path. `send`: the bridge send (its hash is recorded, and it is said as on its way); every other step says where to look.
 * A missing receipt or an unconfirmed transaction means the step may well have landed, for every step.
 */
export async function sendOneSignature(c: LaneCtx, built: OneSignatureCall, o: { send?: boolean } = {}): Promise<string> {
  const leading = { count: 0 };
  const signature = await signAndBroadcast(c, built, { ...o, leading });
  // A call that reverts fails the whole Solana transaction, so a confirmed one ran. The receipt is the proxy's own record of it. A wallet's Lighthouse asserts in front of our instructions move its index.
  const hash = unsignedCallHash(signature, (built.callIndex ?? 0) + leading.count);
  const receipt = await waitForReceipt(c.proxyUrl, hash, { fetchImpl: boundedFetch(c.fetchImpl ?? fetch) });
  if (!receipt) throw maybeLanded(hash, o.send === true, { variant: "seen" });
  if (receipt?.status !== "0x1") throw new RowError("A15", {}, "receipt status " + String(receipt?.status ?? "none"));
  return hash;
}
