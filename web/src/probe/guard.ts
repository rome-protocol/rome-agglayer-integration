// Runs the wallet guard (wallet/walletRewrite.ts) over a wallet's signed bytes, offline, and lists the result check by check. The verdict is the guard's own
// (checkWalletRewrite, unchanged); the per-check list is a second reading of the same rules that does not stop at the first failure, so one run names everything the wallet
// changed. A test holds the two together over a set of rewrites; if they ever disagree the report says so and the guard's verdict stands.
import { PublicKey } from "@solana/web3.js";
import { ed25519 } from "@noble/curves/ed25519";
import {
  LIGHTHOUSE_ASSERT_MAX, LIGHTHOUSE_ASSERT_MIN, LIGHTHOUSE_PROGRAM_ID, MAX_ACCOUNTS, MAX_WALLET_ADDED_PRIORITY_FEE_LAMPORTS, MAX_WALLET_COMPUTE_UNIT_LIMIT, MAX_WIRE_BYTES,
  SIGNATURE_BYTES, V1_VERSION_BYTE, checkWalletRewrite, describeRewrite, leadingLighthouse, parseV1Message, type ParsedV1, type RewriteVerdict,
} from "../wallet/walletRewrite";

export type Status = "PASS" | "FAIL" | "SKIP";
export interface CheckResult { id: string; name: string; status: Status; detail: string }
export interface GuardReport {
  /** The guard's own verdict on the returned bytes. */
  verdict: "PASS" | "FAIL";
  guard: RewriteVerdict;
  checks: CheckResult[];
  /** Each instruction the wallet appended, named, with whether the guard allows it. */
  addedInstructions: string[];
  /** Each address the wallet added (full base58). */
  addedAddresses: string[];
  /** The decoded difference in one line. */
  changes: string;
  /** The wallet returned our message byte for byte. */
  unchanged: boolean;
  /** A PASS on an unchanged return shows nothing about the mainnet rewrite (the probe's wrong nonce makes the wallet's own simulation fail, so it may skip its Lighthouse and fee/CU rewrite): not evidence. */
  inconclusive: boolean;
  /** The wallet changed the transaction (fee, compute-unit limit...) but appended no Lighthouse instruction: a PASS, but only partial evidence of the mainnet rewrite. */
  partial: boolean;
  /** The per-check list reaches the same verdict as the guard. */
  agrees: boolean;
}

const messageOf = (wire: Uint8Array): Uint8Array => {
  if (wire.length < 2 || wire[0] !== V1_VERSION_BYTE) throw new Error(`not a v1 wire (first byte 0x${(wire[0] ?? 0).toString(16)})`);
  const length = wire.length - SIGNATURE_BYTES * wire[1]!;
  if (wire[1]! < 1 || length <= 0) throw new Error(`${wire[1]} signature slot(s) do not fit a ${wire.length}-byte wire`);
  return wire.subarray(0, length);
};

const signer = (p: ParsedV1, i: number) => i < p.header.numRequiredSignatures;
const writable = (p: ParsedV1, i: number) =>
  i < Math.max(0, p.header.numRequiredSignatures - p.header.numReadonlySigned) || (i >= p.header.numRequiredSignatures && i < Math.max(0, p.keys.length - p.header.numReadonlyUnsigned));
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const flags = (p: ParsedV1): Map<string, { signer: boolean; writable: boolean }> | null => {
  const m = new Map<string, { signer: boolean; writable: boolean }>();
  for (const [i, k] of p.keys.entries()) { if (m.has(k)) return null; m.set(k, { signer: signer(p, i), writable: writable(p, i) }); }
  return m;
};
const name = (k: string | undefined): string => (k === LIGHTHOUSE_PROGRAM_ID ? "Lighthouse" : k ?? "?");
const lighthouseKind = (d: number | undefined): string => (d === undefined ? "no data" : d === 0 ? "MemoryWrite" : d === 1 ? "MemoryClose" : d >= LIGHTHOUSE_ASSERT_MIN && d <= LIGHTHOUSE_ASSERT_MAX ? "Assert" : "unknown");

const result = (id: string, title: string, fails: string[], ok: string): CheckResult => ({ id, name: title, status: fails.length ? "FAIL" : "PASS", detail: fails.length ? fails.join("; ") : ok });

export function runGuard(sentWire: Uint8Array, signedWire: Uint8Array, o: { computeNeed?: number } = {}): GuardReport {
  let a: ParsedV1 | null = null;
  let b: ParsedV1 | null = null;
  let backMsg: Uint8Array | null = null;
  const unreadable: string[] = [];
  try { a = parseV1Message(messageOf(sentWire)); } catch (e) { unreadable.push(`what we sent: ${e instanceof Error ? e.message : String(e)}`); }
  try { backMsg = messageOf(signedWire); b = parseV1Message(backMsg); } catch (e) { unreadable.push(`what the wallet returned: ${e instanceof Error ? e.message : String(e)}`); }
  const payer = a ? new PublicKey(a.keys[0]!) : null;
  const guard: RewriteVerdict = payer ? checkWalletRewrite(sentWire, signedWire, payer, o.computeNeed === undefined ? {} : { computeNeed: o.computeNeed }) : { ok: false, check: `the transaction could not be read (${unreadable.join("; ")})`, detail: "" };
  const checks: CheckResult[] = [];
  const added: string[] = [];
  const addedKeys: string[] = [];

  if (!a || !b || !backMsg || !payer) {
    checks.push({ id: "C1", name: "both transactions decode", status: "FAIL", detail: unreadable.join("; ") });
    for (const [id, n] of CHECK_NAMES) checks.push({ id, name: n, status: "SKIP", detail: "not evaluated: a transaction could not be read" });
    return { verdict: "FAIL", guard, checks, addedInstructions: [], addedAddresses: [], changes: describeRewrite(sentWire, signedWire), unchanged: false, inconclusive: false, partial: false, agrees: !guard.ok };
  }
  checks.push({ id: "C1", name: "both transactions decode", status: "PASS", detail: `${sentWire.length} bytes sent, ${signedWire.length} bytes returned` });

  checks.push(result("C2", "size: at most 4,096 bytes and 64 addresses", [
    ...(signedWire.length > MAX_WIRE_BYTES ? [`${signedWire.length} bytes`] : []), ...(b.keys.length > MAX_ACCOUNTS ? [`${b.keys.length} addresses`] : []),
  ], `${signedWire.length} bytes, ${b.keys.length} addresses`));

  checks.push(result("C3", "one signature, the payer's, payer first", [
    ...(b.header.numRequiredSignatures !== 1 || signedWire.length - backMsg.length !== SIGNATURE_BYTES ? [`the returned transaction needs ${b.header.numRequiredSignatures} signature(s) / carries ${(signedWire.length - backMsg.length) / SIGNATURE_BYTES} slot(s)`] : []),
    ...(a.keys[0] !== payer.toBase58() || b.keys[0] !== payer.toBase58() ? ["the fee payer changed"] : []),
  ], "one required signature, the payer at index 0"));

  checks.push(result("C4", "recent blockhash unchanged", same(a.blockhash, b.blockhash) ? [] : ["the recent blockhash changed"], "same blockhash"));

  const fa = flags(a);
  const fb = flags(b);
  const addrFails: string[] = [];
  if (!fa || !fb) addrFails.push("an address is listed twice");
  else {
    const extra = b.keys.length - a.keys.length;
    for (const k of fb.keys()) if (!fa.has(k)) addedKeys.push(k);
    if (extra < 0 || extra > 1) addrFails.push(`the number of addresses changed (${a.keys.length} -> ${b.keys.length})`);
    for (const [k, f] of fa) {
      const g = fb.get(k);
      if (!g) addrFails.push(`address ${k} was replaced or removed`);
      else if (g.signer !== f.signer || g.writable !== f.writable) addrFails.push(`address ${k} changed signer or writable status`);
    }
    for (const k of addedKeys) {
      if (k !== LIGHTHOUSE_PROGRAM_ID) addrFails.push(`it adds ${k}, which is not the Lighthouse program`);
      else if (fb.get(k)!.signer || fb.get(k)!.writable) addrFails.push("the added Lighthouse address is a signer or writable");
    }
    if (b.header.numReadonlySigned !== a.header.numReadonlySigned || b.header.numReadonlyUnsigned !== a.header.numReadonlyUnsigned + Math.max(0, extra)) addrFails.push("the header changed");
  }
  checks.push(result("C5", "addresses: none removed, only Lighthouse added (read-only, unsigned), flags unchanged", addrFails,
    addedKeys.length ? `Lighthouse added, the rest the same (order may differ)` : "no address added"));

  const insFails: string[] = [];
  const lead = leadingLighthouse(b);
  if (b.instructions.length < lead + a.instructions.length) insFails.push("the number of instructions changed");
  else {
    for (const [i, x] of a.instructions.entries()) {
      const y = b.instructions[lead + i]!;
      if (a.keys[x.program] !== b.keys[y.program]) insFails.push(`instruction ${i + 1} calls a different program (or the instructions were reordered)`);
      else if (x.accounts.length !== y.accounts.length || x.accounts.some((ai, k) => a!.keys[ai] !== b!.keys[y.accounts[k]!])) insFails.push(`instruction ${i + 1} has a different account list`);
      else if (!same(x.data, y.data)) insFails.push(`instruction ${i + 1} has different data`);
    }
  }
  checks.push(result("C6", "our instructions unchanged, in order, together (Lighthouse may come before and after, never between)", insFails, `${a.instructions.length} instruction(s) unchanged`));

  const appended = b.instructions.filter((_, i) => i < lead || i >= lead + a.instructions.length);
  const appFails: string[] = [];
  for (const y of appended) {
    const n = b.instructions.indexOf(y) + 1;
    const program = b.keys[y.program];
    const d = y.data[0];
    const label = `instruction ${n}: ${name(program)}${program === LIGHTHOUSE_PROGRAM_ID ? ` ${lighthouseKind(d)}` : ""} (data[0]=${d ?? "none"}, ${y.data.length} bytes, ${y.accounts.length} accounts)`;
    const why: string[] = [];
    if (program !== LIGHTHOUSE_PROGRAM_ID) why.push("calls a program other than Lighthouse");
    else if (y.data.length === 0) why.push("has no data");
    else if (d === 0 || d === 1) why.push(`is ${lighthouseKind(d)}, which writes memory`);
    else if (d! < LIGHTHOUSE_ASSERT_MIN || d! > LIGHTHOUSE_ASSERT_MAX) why.push(`is an unknown Lighthouse instruction (${d})`);
    if (y.accounts.some((ai) => { const k = b!.keys[ai]; return k === undefined || !fa?.has(k); })) why.push("uses an account that is not in our transaction");
    added.push(`${label} -> ${why.length ? `NOT ALLOWED: ${why.join(", ")}` : "allowed"}`);
    if (why.length) appFails.push(`${label}: ${why.join(", ")}`);
  }
  checks.push(result("C7", "appended instructions: only Lighthouse Assert (2 to 17) over accounts already in the transaction", appFails, appended.length ? `${appended.length} appended, all allowed` : "none appended"));

  const cuFails: string[] = [];
  if (a.computeUnitLimit !== b.computeUnitLimit) {
    if (b.computeUnitLimit === undefined) cuFails.push(`the limit was removed (it was ${a.computeUnitLimit})`);
    else if (a.computeUnitLimit === undefined) cuFails.push(`a limit was added (${b.computeUnitLimit})`);
    else {
      if (b.computeUnitLimit < a.computeUnitLimit && (o.computeNeed === undefined || b.computeUnitLimit < o.computeNeed)) cuFails.push(`lowered from ${a.computeUnitLimit} to ${b.computeUnitLimit}${o.computeNeed === undefined ? " (the build made no simulation, so no lowering is allowed)" : `, below the ${o.computeNeed} needed`}`);
      if (b.computeUnitLimit > MAX_WALLET_COMPUTE_UNIT_LIMIT) cuFails.push(`raised to ${b.computeUnitLimit}, above ${MAX_WALLET_COMPUTE_UNIT_LIMIT}`);
    }
  }
  checks.push(result("C8", "compute-unit limit not lowered, at most 1,400,000", cuFails, a.computeUnitLimit === b.computeUnitLimit ? `unchanged (${a.computeUnitLimit ?? "none"})` : `${a.computeUnitLimit ?? "none"} -> ${b.computeUnitLimit ?? "none"}`));

  checks.push(result("C9", "loaded-accounts limit and heap size unchanged", [
    ...(a.loadedAccountsDataSize !== b.loadedAccountsDataSize ? [`loaded-accounts ${a.loadedAccountsDataSize ?? "none"} -> ${b.loadedAccountsDataSize ?? "none"}`] : []),
    ...(a.heapBytes !== b.heapBytes ? [`heap ${a.heapBytes ?? "none"} -> ${b.heapBytes ?? "none"}`] : []),
  ], `loaded ${b.loadedAccountsDataSize ?? "none"}, heap ${b.heapBytes ?? "none"}`));

  const before = a.fee ?? 0n;
  const after = b.fee ?? 0n;
  checks.push(result("C10", "priority fee at most 1,000,000 lamports above ours", after > before + MAX_WALLET_ADDED_PRIORITY_FEE_LAMPORTS ? [`the wallet added ${after - before} lamports`] : [], `${before} -> ${after} lamports`));

  const verifies = (() => { try { return ed25519.verify(signedWire.subarray(backMsg.length), backMsg, payer.toBytes(), { zip215: false }); } catch { return false; } })();
  checks.push(result("C11", "signature is the payer's over the returned message (strict ed25519)", verifies ? [] : ["it does not verify"], "verifies"));

  const verdict = checks.every((c) => c.status === "PASS") ? "PASS" : "FAIL";
  const unchanged = same(sentWire.subarray(0, messageOf(sentWire).length), backMsg);
  return { verdict: guard.ok ? "PASS" : "FAIL", guard, checks, addedInstructions: added, addedAddresses: addedKeys, changes: describeRewrite(sentWire, signedWire), unchanged, inconclusive: guard.ok && unchanged, partial: guard.ok && !unchanged && !appended.some((y) => b!.keys[y.program] === LIGHTHOUSE_PROGRAM_ID), agrees: (verdict === "PASS") === guard.ok };
}

const CHECK_NAMES: [string, string][] = [
  ["C2", "size"], ["C3", "one signature, the payer's"], ["C4", "recent blockhash unchanged"], ["C5", "addresses"], ["C6", "our instructions unchanged and together"],
  ["C7", "appended instructions"], ["C8", "compute-unit limit"], ["C9", "loaded-accounts limit and heap"], ["C10", "priority fee"], ["C11", "signature"],
];

/** The verdict word: PASS-UNCHANGED, PASS (no Lighthouse appended: partial), PASS or FAIL. */
export const resultWord = (r: GuardReport): string => (r.inconclusive ? "PASS-UNCHANGED" : r.partial ? "PASS (no Lighthouse appended: partial)" : r.verdict);

/** The report as lines of text: one PASS or FAIL per check, then what the wallet added. */
export function formatReport(r: GuardReport, title: string): string {
  const lines = [`${title}`, `  GUARD VERDICT: ${resultWord(r)}${r.guard.ok ? (r.unchanged ? " (INCONCLUSIVE: the wallet returned our message unchanged, so this shows nothing about its mainnet rewrite; record it as inconclusive, not as a pass)" : r.partial ? " (the wallet changed the transaction within the known-safe list but appended no Lighthouse instruction: partial evidence only; the Lighthouse part of the mainnet rewrite is not shown)" : " (the wallet changed the transaction, within the known-safe list)") : ` (first failed check: ${r.guard.check})`}`];
  for (const c of r.checks) lines.push(`  ${c.status.padEnd(4)} ${c.id.padEnd(3)} ${c.name}${c.status === "PASS" ? "" : `: ${c.detail}`}`);
  lines.push(`  what the wallet changed: ${r.changes}`);
  if (r.addedAddresses.length) lines.push(`  addresses the wallet added: ${r.addedAddresses.map(name).join(", ")}${r.addedAddresses.some((k) => k !== LIGHTHOUSE_PROGRAM_ID) ? ` (${r.addedAddresses.join(", ")})` : ""}`);
  if (r.addedInstructions.length) { lines.push("  instructions the wallet added:"); for (const i of r.addedInstructions) lines.push(`    ${i}`); } else lines.push("  instructions the wallet added: none");
  if (!r.agrees) lines.push("  WARNING: the per-check list and the guard disagree; the guard's verdict stands.");
  return lines.join("\n");
}
