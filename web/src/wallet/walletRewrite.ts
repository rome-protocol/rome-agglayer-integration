// What a Solana wallet may change in a v1 transaction before signing it, and nothing beyond that. On mainnet the common wallets
// rewrite Rome's v1 transactions: they append Lighthouse assertion instructions, reorder the addresses, and one also raises the priority fee and changes the
// compute-unit limit. The strict rule (the wallet returns our bytes exactly) therefore refuses every mainnet wallet. With the AGGLAYER_SOLANA_WALLET_GUARDS switch on, the
// page accepts the wallet's returned message ONLY when it is on the known-safe list below, and then broadcasts the WALLET'S signed bytes.
//
// Differences in what is accepted: the page's own check is byte equality of the message when the switch is off; the wire is capped at 4,096 bytes and 64
// addresses; every refusal carries the decoded difference; the signature is verified with the strict noble verifier; a lowering of the compute-unit limit is accepted down to
// `computeNeed`, but the page signs a limit equal to its need, so in practice no lowering is accepted; Lighthouse asserts are accepted before the page's instructions as well as after.
//
// The wallet's answer is accepted only when ALL of these hold (each refusal names the failed check):
// - the same version byte, one required signature = the payer at index 0, the same recent blockhash;
// - our instructions all present, unchanged, in order and together (same program, same ordered accounts with flags, same data); the wallet may put instructions before them or after them, never between;
// - the added instructions, before or after ours, are only Lighthouse Assert (data[0] 2..17) with data, over accounts already in our message (a mainnet wallet puts them on both sides);
// - the Lighthouse program is the only new address, read-only and unsigned; every existing address keeps its signer and writable flags; the order may differ;
// - the compute-unit limit may rise, up to 1,400,000, and never fall below what our own simulation says the transaction needs (`computeNeed`: the simulated units plus the 20,000 Lighthouse allowance plus the margin);
// where the page has no simulation the limit may not fall at all; the loaded-accounts limit and the heap size are unchanged;
// - the priority fee may rise by at most 1,000,000 lamports over ours (a lowered or dropped fee is harmless and accepted);
// - the whole wire is within 4,096 bytes, and the one 64-byte signature is the payer's and verifies over the RETURNED message.
import { PublicKey } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";

export const V1_VERSION_BYTE = 0x81;
export const SIGNATURE_BYTES = 64;
/** Solana's limit on a serialized v1 transaction. */
export const MAX_WIRE_BYTES = 4096;
/** Solana's limit on the addresses of a v1 transaction (the SDK's MAX_V1_ACCOUNTS). */
export const MAX_ACCOUNTS = 64;
/** The most priority fee a wallet may add on top of ours: 0.001 SOL. SIMD-0385's fee is ONE u64 of lamports for the whole transaction. */
export const MAX_WALLET_ADDED_PRIORITY_FEE_LAMPORTS = 1_000_000n;
/** The most a wallet may raise the compute-unit limit to: the Solana per-transaction maximum. */
export const MAX_WALLET_COMPUTE_UNIT_LIMIT = 1_400_000;
/**
 * Lighthouse, the open-source account-assertion program wallets append (github.com/Jac0xb/lighthouse). Its instruction numbering is the first data byte: 0 MemoryWrite and 1
 * MemoryClose write a memory account (refused); 2..17 are the Assert family, read-only checks that fail the transaction when state differs. The mainnet program is immutable
 * (upgrade authority null, checked 2026-11-07); re-check before relying on it.
 */
export const LIGHTHOUSE_PROGRAM_ID = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
export const LIGHTHOUSE_ASSERT_MIN = 2;
export const LIGHTHOUSE_ASSERT_MAX = 17;

interface Header { numRequiredSignatures: number; numReadonlySigned: number; numReadonlyUnsigned: number }
interface Ix { program: number; accounts: number[]; data: Uint8Array }
export interface ParsedV1 {
  header: Header;
  blockhash: Uint8Array;
  keys: string[];
  instructions: Ix[];
  /** Total priority fee in lamports (SIMD-0385), absent when the message sets none. */
  fee?: bigint;
  computeUnitLimit?: number;
  loadedAccountsDataSize?: number;
  heapBytes?: number;
}

/** A v1 wire (`message ‖ n × 64-byte signature slots`) split into its message and the slot count. */
function splitWire(wire: Uint8Array): { message: Uint8Array; slots: number } {
  if (wire.length < 2 || wire[0] !== V1_VERSION_BYTE) throw new Error(`not a v1 wire (first byte 0x${(wire[0] ?? 0).toString(16)})`);
  const slots = wire[1]!;
  const messageLength = wire.length - SIGNATURE_BYTES * slots;
  if (slots < 1 || messageLength <= 0) throw new Error(`${slots} signature slot(s) do not fit a ${wire.length}-byte wire`);
  return { message: wire.subarray(0, messageLength), slots };
}

/** A v1 MESSAGE decoded exactly: bytes left over after the last instruction are an error. */
export function parseV1Message(message: Uint8Array): ParsedV1 {
  const view = new DataView(message.buffer, message.byteOffset, message.byteLength);
  const need = (off: number, n: number, what: string) => { if (off + n > message.length) throw new Error(`truncated reading ${what}`); };
  need(0, 42, "the fixed header");
  if (message[0] !== V1_VERSION_BYTE) throw new Error(`not a v1 message (first byte 0x${message[0]!.toString(16)})`);
  const header: Header = { numRequiredSignatures: message[1]!, numReadonlySigned: message[2]!, numReadonlyUnsigned: message[3]! };
  const mask = view.getUint32(4, true);
  if ((mask & ~0b11111) !== 0) throw new Error(`unknown config mask bits (0b${mask.toString(2)})`);
  const feeBits = mask & 0b11;
  if (feeBits !== 0 && feeBits !== 0b11) throw new Error(`partial priority-fee bits (0b${mask.toString(2)})`);
  const blockhash = message.slice(8, 40);
  const instructionCount = message[40]!;
  const keyCount = message[41]!;
  let off = 42;
  const keys: string[] = [];
  for (let i = 0; i < keyCount; i++) { need(off, 32, `address ${i}`); keys.push(new PublicKey(message.slice(off, off + 32)).toBase58()); off += 32; }
  const out: ParsedV1 = { header, blockhash, keys, instructions: [] };
  if (feeBits === 0b11) { need(off, 8, "the priority fee"); out.fee = view.getBigUint64(off, true); off += 8; }
  if (mask & 0b100) { need(off, 4, "the compute-unit limit"); out.computeUnitLimit = view.getUint32(off, true); off += 4; }
  if (mask & 0b1000) { need(off, 4, "the loaded-accounts limit"); out.loadedAccountsDataSize = view.getUint32(off, true); off += 4; }
  if (mask & 0b10000) { need(off, 4, "the heap size"); out.heapBytes = view.getUint32(off, true); off += 4; }
  const heads: { program: number; accounts: number; dataLength: number }[] = [];
  for (let i = 0; i < instructionCount; i++) { need(off, 4, `instruction ${i + 1}'s header`); heads.push({ program: message[off]!, accounts: message[off + 1]!, dataLength: view.getUint16(off + 2, true) }); off += 4; }
  for (const [i, h] of heads.entries()) {
    need(off, h.accounts + h.dataLength, `instruction ${i + 1}`);
    out.instructions.push({ program: h.program, accounts: [...message.subarray(off, off + h.accounts)], data: message.slice(off + h.accounts, off + h.accounts + h.dataLength) });
    off += h.accounts + h.dataLength;
  }
  if (off !== message.length) throw new Error(`${message.length - off} trailing byte(s) after the last instruction`);
  return out;
}

/** How many instructions at the start of the message call Lighthouse: the ones a wallet put in front of ours (our own first instruction is never Lighthouse). */
export function leadingLighthouse(p: ParsedV1): number {
  let n = 0;
  while (n < p.instructions.length && p.keys[p.instructions[n]!.program] === LIGHTHOUSE_PROGRAM_ID) n++;
  return n;
}

const isSigner = (p: ParsedV1, i: number) => i < p.header.numRequiredSignatures;
const isWritable = (p: ParsedV1, i: number) =>
  i < Math.max(0, p.header.numRequiredSignatures - p.header.numReadonlySigned) || (i >= p.header.numRequiredSignatures && i < Math.max(0, p.keys.length - p.header.numReadonlyUnsigned));

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const short = (b58: string | undefined) => (b58 === undefined ? "?" : b58 === LIGHTHOUSE_PROGRAM_ID ? "Lighthouse" : `${b58.slice(0, 4)}…${b58.slice(-4)}`);
const lamports = (n: bigint | undefined) => `${n ?? 0n} lamports`;
const ed25519Verify = (sig: Uint8Array, message: Uint8Array, key: Uint8Array): boolean => {
  try { return ed25519.verify(sig, message, key, { zip215: false }); } catch { return false; }
};

/**
 * The decoded difference between what we sent and what the wallet returned, as one line: the config fields, the addresses, the instructions. Never throws. No payer address
 * and no signature is printed; an address that is not ours is shortened.
 */
export function describeRewrite(sentWire: Uint8Array, returned: Uint8Array): string {
  let a: ParsedV1;
  let b: ParsedV1;
  try {
    a = parseV1Message(splitWire(sentWire).message);
  } catch (e) {
    return `what we sent could not be decoded (${e instanceof Error ? e.message : String(e)})`;
  }
  try {
    b = parseV1Message(splitWire(returned).message);
  } catch (e) {
    return `the returned transaction could not be decoded (${e instanceof Error ? e.message : String(e)}; ${returned.length} bytes, we sent ${sentWire.length})`;
  }
  const parts: string[] = [];
  if (sentWire.length !== returned.length) parts.push(`size ${sentWire.length} -> ${returned.length} bytes`);
  if (a.header.numRequiredSignatures !== b.header.numRequiredSignatures || a.header.numReadonlySigned !== b.header.numReadonlySigned || a.header.numReadonlyUnsigned !== b.header.numReadonlyUnsigned) {
    parts.push(`header ${a.header.numRequiredSignatures}/${a.header.numReadonlySigned}/${a.header.numReadonlyUnsigned} -> ${b.header.numRequiredSignatures}/${b.header.numReadonlySigned}/${b.header.numReadonlyUnsigned}`);
  }
  if (!same(a.blockhash, b.blockhash)) parts.push("recent blockhash changed");
  if (a.fee !== b.fee) parts.push(`priority fee ${a.fee === undefined ? "none" : lamports(a.fee)} -> ${b.fee === undefined ? "none" : lamports(b.fee)}`);
  if (a.computeUnitLimit !== b.computeUnitLimit) parts.push(`compute-unit limit ${a.computeUnitLimit ?? "none"} -> ${b.computeUnitLimit ?? "none"}`);
  if (a.loadedAccountsDataSize !== b.loadedAccountsDataSize) parts.push(`loaded-accounts limit ${a.loadedAccountsDataSize ?? "none"} -> ${b.loadedAccountsDataSize ?? "none"}`);
  if (a.heapBytes !== b.heapBytes) parts.push(`heap ${a.heapBytes ?? "none"} -> ${b.heapBytes ?? "none"}`);
  const had = new Set(a.keys);
  const has = new Set(b.keys);
  const added = b.keys.filter((k) => !had.has(k));
  const removed = a.keys.filter((k) => !has.has(k));
  if (added.length) parts.push(`addresses added: ${added.map((k) => `${short(k)}${isSigner(b, b.keys.indexOf(k)) ? " (signer)" : ""}${isWritable(b, b.keys.indexOf(k)) ? " (writable)" : " (read-only)"}`).join(", ")}`);
  if (removed.length) parts.push(`addresses removed: ${removed.map(short).join(", ")}`);
  const flagChanged = a.keys.filter((k, i) => has.has(k) && (isSigner(a, i) !== isSigner(b, b.keys.indexOf(k)) || isWritable(a, i) !== isWritable(b, b.keys.indexOf(k))));
  if (flagChanged.length) parts.push(`signer/writable changed on: ${flagChanged.map(short).join(", ")}`);
  if (!added.length && !removed.length && a.keys.some((k, i) => b.keys[i] !== k)) parts.push("addresses reordered");
  if (a.instructions.length !== b.instructions.length) parts.push(`instructions ${a.instructions.length} -> ${b.instructions.length}`);
  const resolved = (p: ParsedV1, x: Ix) => ({ program: p.keys[x.program], accounts: x.accounts.map((i) => p.keys[i]) });
  const lead = leadingLighthouse(b);
  for (const [i, x] of a.instructions.entries()) {
    const y = b.instructions[lead + i];
    if (!y) continue;
    const rx = resolved(a, x);
    const ry = resolved(b, y);
    if (rx.program !== ry.program) parts.push(`instruction ${i + 1} program ${short(rx.program)} -> ${short(ry.program)}`);
    else if (rx.accounts.length !== ry.accounts.length || rx.accounts.some((k, j) => k !== ry.accounts[j])) parts.push(`instruction ${i + 1} accounts changed`);
    else if (!same(x.data, y.data)) parts.push(`instruction ${i + 1} data changed`);
  }
  for (const [i, y] of b.instructions.entries()) {
    if (i >= lead && i < lead + a.instructions.length) continue;
    parts.push(`instruction ${i + 1} added: ${short(b.keys[y.program])} data[0]=${y.data[0] ?? "none"} (${y.data.length} bytes, ${y.accounts.length} accounts)`);
  }
  return parts.length ? parts.join("; ") : "no difference in the decoded fields";
}

export type RewriteVerdict = { ok: true; changed: boolean } | { ok: false; check: string; detail: string };

/**
 * `sentWire` is what the page handed the wallet (`message ‖ one zero slot`), `returned` is what the wallet gave back. Accepts the returned wire only when it is on the
 * known-safe list; otherwise says which check failed and, in `detail`, what exactly differs. `changed` is false when the wallet returned our message byte for byte.
 * `computeNeed` is the compute-unit limit our simulation says the transaction needs (units plus the Lighthouse allowance plus the margin, which is the limit the page signed): a wallet may lower the limit to it or above it, not below, so in practice it may not lower it. Absent, the limit may not fall.
 */
export function checkWalletRewrite(sentWire: Uint8Array, returned: Uint8Array, payer: PublicKey, o: { computeNeed?: number } = {}): RewriteVerdict {
  const no = (check: string): RewriteVerdict => ({ ok: false, check, detail: describeRewrite(sentWire, returned) });
  let sent: ParsedV1;
  let back: ParsedV1;
  let sentMsg: Uint8Array;
  let backMsg: Uint8Array;
  try {
    sentMsg = splitWire(sentWire).message;
    sent = parseV1Message(sentMsg);
    ({ message: backMsg } = splitWire(returned));
    back = parseV1Message(backMsg);
  } catch (e) {
    return no(`the returned transaction could not be read (${e instanceof Error ? e.message : String(e)})`);
  }
  if (returned.length > MAX_WIRE_BYTES) return no(`the returned transaction is ${returned.length} bytes, over the ${MAX_WIRE_BYTES} a transaction may hold`);
  if (back.keys.length > MAX_ACCOUNTS) return no(`the returned transaction lists ${back.keys.length} addresses, over the ${MAX_ACCOUNTS} a transaction may hold`);
  if (back.header.numRequiredSignatures !== 1 || returned.length - backMsg.length !== SIGNATURE_BYTES) return no("the returned transaction needs more than one signature");
  // The one address a wallet may add is the Lighthouse program (checked below), read-only and unsigned, so the read-only unsigned count grows by exactly that many.
  const extra = back.keys.length - sent.keys.length;
  if (extra < 0 || extra > 1) return no("the number of addresses changed");
  if (back.header.numReadonlySigned !== sent.header.numReadonlySigned || back.header.numReadonlyUnsigned !== sent.header.numReadonlyUnsigned + extra) return no("the header changed");
  if (sent.keys[0] !== payer.toBase58() || back.keys[0] !== payer.toBase58()) return no("the fee payer changed");
  if (!same(sent.blockhash, back.blockhash)) return no("the recent blockhash changed");

  const flagsOf = (p: ParsedV1) => {
    const m = new Map<string, { signer: boolean; writable: boolean }>();
    for (const [i, k] of p.keys.entries()) { if (m.has(k)) return null; m.set(k, { signer: isSigner(p, i), writable: isWritable(p, i) }); }
    return m;
  };
  const fa = flagsOf(sent);
  const fb = flagsOf(back);
  if (!fa || !fb) return no("an address is listed twice");
  if (fb.size !== fa.size + extra) return no("the number of addresses changed");
  for (const [addr, f] of fa) {
    const g = fb.get(addr);
    if (!g) return no("an address was replaced");
    if (g.signer !== f.signer || g.writable !== f.writable) return no("an address changed signer or writable status");
  }
  if (extra === 1) {
    const added = [...fb.keys()].find((k) => !fa.has(k))!;
    if (added !== LIGHTHOUSE_PROGRAM_ID) return no("it adds an address other than the Lighthouse program");
    const f = fb.get(added)!;
    if (f.signer || f.writable) return no("the added Lighthouse address is a signer or writable");
  }

  // Ours together, in order, unchanged. The wallet may put Lighthouse asserts before them and after them, never between.
  const lead = leadingLighthouse(back);
  if (back.instructions.length < lead + sent.instructions.length) return no("the number of instructions changed");
  for (const [i, x] of sent.instructions.entries()) {
    const y = back.instructions[lead + i]!;
    const n = i + 1;
    if (sent.keys[x.program] !== back.keys[y.program]) return no(`instruction ${n} calls a different program (or the instructions were reordered)`);
    if (x.accounts.length !== y.accounts.length || x.accounts.some((ai, k) => sent.keys[ai] !== back.keys[y.accounts[k]!])) return no(`instruction ${n} has a different account list`);
    if (!same(x.data, y.data)) return no(`instruction ${n} has different data`);
  }
  for (const [i, y] of back.instructions.entries()) {
    if (i >= lead && i < lead + sent.instructions.length) continue;
    const n = i + 1;
    if (back.keys[y.program] !== LIGHTHOUSE_PROGRAM_ID) return no(`added instruction ${n} calls a program other than Lighthouse`);
    if (y.data.length === 0) return no(`added Lighthouse instruction ${n} has no data`);
    const d = y.data[0]!;
    if (d === 0 || d === 1) return no(`added Lighthouse instruction ${n} is ${d === 0 ? "MemoryWrite" : "MemoryClose"}, which writes memory`);
    if (d < LIGHTHOUSE_ASSERT_MIN || d > LIGHTHOUSE_ASSERT_MAX) return no(`added Lighthouse instruction ${n} is an unknown Lighthouse instruction (${d})`);
    if (y.accounts.some((ai) => { const k = back.keys[ai]; return k === undefined || !fa.has(k); })) return no(`added Lighthouse instruction ${n} uses an account that is not in the transaction`);
  }

  // A wallet may raise the compute-unit limit. It may lower it only while the new limit still covers what our simulation says the transaction needs (units plus the Lighthouse allowance plus the margin);
  // below that the transaction would fail on chain. With no simulation, our limit is all we know the transaction needs, so it may not fall.
  if (sent.computeUnitLimit !== back.computeUnitLimit) {
    if (back.computeUnitLimit === undefined) return no(`the compute-unit limit was removed (it was ${sent.computeUnitLimit})`);
    if (sent.computeUnitLimit === undefined) return no(`the compute-unit limit was added (${back.computeUnitLimit})`);
    if (back.computeUnitLimit < sent.computeUnitLimit) {
      if (o.computeNeed === undefined) return no(`the compute-unit limit was lowered from ${sent.computeUnitLimit} to ${back.computeUnitLimit}; our message set the limit this transaction needs`);
      if (back.computeUnitLimit < o.computeNeed) return no(`the compute-unit limit was lowered from ${sent.computeUnitLimit} to ${back.computeUnitLimit}, below the ${o.computeNeed} our simulation says this transaction needs; it would fail on chain`);
    }
    if (back.computeUnitLimit > MAX_WALLET_COMPUTE_UNIT_LIMIT) return no(`the compute-unit limit was raised to ${back.computeUnitLimit}, above the ${MAX_WALLET_COMPUTE_UNIT_LIMIT} allowed`);
  }
  if (sent.loadedAccountsDataSize !== back.loadedAccountsDataSize) return no("the loaded-accounts-data limit changed");
  if (sent.heapBytes !== back.heapBytes) return no("the heap size changed");

  const before = sent.fee ?? 0n;
  const after = back.fee ?? 0n;
  if (after > before + MAX_WALLET_ADDED_PRIORITY_FEE_LAMPORTS) return no(`the wallet added a priority fee of ${lamports(after - before)}, above the ${lamports(MAX_WALLET_ADDED_PRIORITY_FEE_LAMPORTS)} allowed`);

  if (!ed25519Verify(returned.subarray(backMsg.length), backMsg, payer.toBytes())) return no("the signature is not the payer's over the returned message");
  return { ok: true, changed: !same(sentWire.subarray(0, sentMsg.length), backMsg) };
}
