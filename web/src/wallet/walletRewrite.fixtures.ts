// Test helpers: v1 wires in the shapes of the 2026-11-07 mainnet captures , built from throwaway keys. No capture, address or
// signature of a real session is kept here: only the structure the wallets produced.
import { Keypair, PublicKey } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import { LIGHTHOUSE_PROGRAM_ID } from "./walletRewrite";

export interface Entry { key: string; signer: boolean; writable: boolean }
export interface IxSpec { program: string; accounts: string[]; data: number[] }
export interface MsgSpec {
  /** Addresses in wire order; the header is worked out from the flags. */
  entries: Entry[];
  instructions: IxSpec[];
  blockhash?: Uint8Array;
  fee?: bigint;
  cu?: number;
  loaded?: number;
  heap?: number;
}

export const kp = () => Keypair.generate();
export const b58 = (n: number) => new PublicKey(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? n : (n * 11 + i) & 0xff))).toBase58();
export const BLOCKHASH = Uint8Array.from({ length: 32 }, (_, i) => 200 - i);

/** Signers first, writable before read-only; the entry order given is kept within each class. */
export function sorted(entries: Entry[]): Entry[] {
  const rank = (e: Entry) => (e.signer ? (e.writable ? 0 : 1) : e.writable ? 2 : 3);
  return entries.map((e, i) => ({ e, i })).sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i).map((x) => x.e);
}

export function encode(m: MsgSpec): Uint8Array {
  const out: number[] = [];
  const u32 = (n: number) => out.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
  const idx = (k: string) => { const i = m.entries.findIndex((e) => e.key === k); if (i < 0) throw new Error(`fixture: ${k} not in entries`); return i; };
  const signers = m.entries.filter((e) => e.signer).length;
  let mask = 0;
  if (m.fee !== undefined) mask |= 0b11;
  if (m.cu !== undefined) mask |= 0b100;
  if (m.loaded !== undefined) mask |= 0b1000;
  if (m.heap !== undefined) mask |= 0b10000;
  out.push(0x81, signers, m.entries.filter((e) => e.signer && !e.writable).length, m.entries.filter((e) => !e.signer && !e.writable).length);
  u32(mask);
  out.push(...(m.blockhash ?? BLOCKHASH), m.instructions.length, m.entries.length);
  for (const e of m.entries) out.push(...new PublicKey(e.key).toBytes());
  if (m.fee !== undefined) { const f = Buffer.alloc(8); f.writeBigUInt64LE(m.fee); out.push(...f); }
  if (m.cu !== undefined) u32(m.cu);
  if (m.loaded !== undefined) u32(m.loaded);
  if (m.heap !== undefined) u32(m.heap);
  for (const ix of m.instructions) out.push(idx(ix.program), ix.accounts.length, ix.data.length & 0xff, ix.data.length >> 8);
  for (const ix of m.instructions) out.push(...ix.accounts.map(idx), ...ix.data);
  return new Uint8Array(out);
}

/** The message with one signature slot: zeros (what we hand the wallet) or a real signature by `signer`. */
export function wire(message: Uint8Array, signer?: Keypair, over?: Uint8Array): Uint8Array {
  const out = new Uint8Array(message.length + 64);
  out.set(message, 0);
  if (signer) out.set(ed25519.sign(over ?? message, signer.secretKey.slice(0, 32)), message.length);
  return out;
}

/** A Rome call as the page builds it: DoTxUnsigned over a few accounts, the treasure wallet, the full atomic budget, the 1-lamport fee. */
export function ours(payer: string, over: Partial<MsgSpec> = {}): MsgSpec {
  const A = b58(10), B = b58(11), C = b58(12), T = b58(13), P = b58(14);
  return {
    entries: sorted([
      { key: payer, signer: true, writable: true },
      { key: A, signer: false, writable: true }, { key: B, signer: false, writable: true }, { key: T, signer: false, writable: true },
      { key: C, signer: false, writable: false }, { key: P, signer: false, writable: false },
    ]),
    instructions: [{ program: P, accounts: [A, B, C, T], data: [17, 1, 2, 3, 4, 5] }],
    fee: 1n, cu: 1_350_000, loaded: 67_108_864, heap: 262_144,
    ...over,
  };
}

const assert = (disc: number, accounts: string[]): IxSpec => ({ program: LIGHTHOUSE_PROGRAM_ID, accounts, data: [disc, 1, 2, 3] });

/**
 * What both mainnet wallets did to Rome's transaction: appended two Lighthouse Assert instructions (AssertAccountInfoMulti 6 on the payer, AssertTokenAccountMulti 10 on
 * an existing account), added Lighthouse as one read-only unsigned address, and reordered the non-payer addresses.
 */
export function withLighthouse(m: MsgSpec, o: { reorder?: boolean } = {}): MsgSpec {
  const payer = m.entries[0]!.key;
  const base = m.entries.filter((e) => !(e.signer && e.writable && e.key === payer));
  const body = o.reorder === false ? base : [...base].reverse();
  const entries = sorted([m.entries[0]!, ...body, { key: LIGHTHOUSE_PROGRAM_ID, signer: false, writable: false }]);
  const first = m.instructions[0]!.accounts[0]!;
  return { ...m, entries, instructions: [...m.instructions, assert(6, [payer]), assert(10, [first])] };
}
