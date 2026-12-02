// An adapter's pass-through account P: the keyless account with no code that the adapter mints a contract recipient's shortfall into and moves on with the wrapper's own
// transfer (`SplAdapter.mint`). Anyone makes it once with the adapter's public `ensurePassThrough`; without it a claim into a contract that the escrow does not cover reverts
// `PassThroughMissing` (the leaf stays claimable). P's constructor creates its token account, makes the wrapper's PDA its SPL delegate for u64 max and gives the adapter an unlimited
// wrapper allowance, then returns empty code. Every function here is behind the PASS_THROUGH switch of the env file (default off). `ensure-passthrough` is a dry run until `--send --expect-nonce`:
// it sends one Rome transaction from the deployer's key (read from the env file, never printed) and reads P back: no code, the allowance at its maximum, the token account owned by P with the wrapper's
// PDA as delegate for u64 max, nothing in it. The address of a token account is predictable: an account anyone pre-funded there (system-owned, holding lamports) makes the creation revert, so that address is
// adopted first with the real Associated Token Account program's CreateIdempotent (the Solana payer, as `ensure-escrow` does); a token account an outsider made there with the right mint and owner needs nothing,
// because Rome's cached create is idempotent.
import { PublicKey } from "@solana/web3.js";
import { encodeFunctionData, maxUint256, parseAbi, type Address, type Hex } from "viem";
import { hasCode } from "./code.ts";
import {
  HELPER, decodedCall, helperAbi, persistOut, readIfAnswered, requireNonceForSend, same,
  type AdapterProbe, type AssetBookConfig, type AssetBookOptions, type AssetBookOutput, type Pub, type Row, type RunOptions, type Wallet,
} from "./assetbook.ts";
import {
  NO_WRAPPER_YET, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, adapterTarget, associatedAccount, classifyEscrow, createIdempotentInstruction, describeState, escrowRows, readCanonicalEscrows, wsolWrapperEnsureRow,
  type EscrowSender, type EscrowTarget, type SolanaAccount, type SolanaReader,
} from "./escrow.ts";

const U64_MAX = 18_446_744_073_709_551_615n;

export const passThroughAbi = parseAbi([
  "function passThrough() view returns (address)",
  "function hasPassThrough() view returns (bool)",
  "function ensurePassThrough() returns (address)",
]);
const allowanceAbi = parseAbi(["function allowance(address owner, address spender) view returns (uint256)"]);

const hexKey = (h: Hex): PublicKey => new PublicKey(Buffer.from(h.slice(2), "hex"));

/** The wrapper and mint of an adapter: the same target the escrow account is read for. */
export type PassThroughTarget = EscrowTarget & { adapter: Address };

/** What the SPL token account of P holds that matters here: the delegate (a COption at byte 72) and what is left of its delegation (a u64 at byte 121), and its balance (a u64 at byte 64). */
export interface PassThroughAccount {
  delegate: string | null;
  delegatedAmount: bigint;
  amount: bigint;
}

export function readTokenAccount(data: Uint8Array): PassThroughAccount {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const hasDelegate = view.getUint32(72, true) === 1;
  return {
    delegate: hasDelegate ? new PublicKey(data.subarray(76, 108)).toBase58() : null,
    delegatedAmount: view.getBigUint64(121, true),
    amount: view.getBigUint64(64, true),
  };
}

export type PassThroughState =
  | { kind: "ready"; amount: bigint; delegatedAmount: bigint }
  | { kind: "missing" }
  | { kind: "blocked"; lamports: bigint }
  | { kind: "wrong"; why: string };

export interface PassThroughFacts extends PassThroughTarget {
  pAddress: Address;
  made: boolean;
  /** P has code: it must have none. */
  hasCode: boolean;
  allowance: bigint;
  mintKey: string;
  splProgram: string;
  /** Base58 of external_auth(P) (the token account's owner), of the wrapper's PDA (the delegate the account must name) and of P's token account. */
  owner: string;
  wrapperPda: string;
  ata: string;
  state: PassThroughState;
}

/**
 * The state of P from what the chain says. Ready: made, no code, the adapter's allowance at its maximum, an initialised token account of the mint owned by external_auth(P) that names the wrapper's PDA as
 * its delegate with something left of the delegation. Missing: not made, and no account at P's token address or a token account of the mint owned by external_auth(P) that someone made there (the cached
 * create is idempotent, so `ensurePassThrough` accepts it). Blocked: not made and the token address holds lamports and no data (a stray transfer): the creation reverts until the address is adopted.
 * Anything else is wrong and is never repaired from here.
 */
export function classifyPassThrough(i: { made: boolean; hasCode: boolean; allowance: bigint; account: SolanaAccount | null; want: { splProgram: string; mint: string; owner: string; wrapperPda: string } }): PassThroughState {
  if (i.hasCode) return { kind: "wrong", why: "P has code: it must have none" };
  const token = classifyEscrow(i.account, i.want);
  if (!i.made) {
    if (token.kind === "missing" || token.kind === "exists") return { kind: "missing" };
    if (token.kind === "blocked") return token;
    return { kind: "wrong", why: `ensurePassThrough has not run, yet P's token address holds ${describeState(token)}` };
  }
  if (token.kind !== "exists") return { kind: "wrong", why: `ensurePassThrough ran, yet P's token account is ${describeState(token)}` };
  if (i.allowance !== maxUint256) return { kind: "wrong", why: `the adapter's wrapper allowance on P is ${i.allowance}, not the maximum` };
  const acc = readTokenAccount((i.account as SolanaAccount).data);
  if (acc.delegate !== i.want.wrapperPda) return { kind: "wrong", why: `P's SPL delegate is ${acc.delegate ?? "none"}, not the wrapper's PDA ${i.want.wrapperPda}` };
  if (acc.delegatedAmount === 0n) return { kind: "wrong", why: "the wrapper's delegation on P is used up" };
  return { kind: "ready", amount: acc.amount, delegatedAmount: acc.delegatedAmount };
}

export const describePassThrough = (s: PassThroughState): string =>
  s.kind === "ready" ? `ready (holds ${s.amount}, ${s.delegatedAmount} of u64 max still delegated)` : s.kind === "blocked" ? `blocked: a system account holding ${s.lamports} lamports at P's token address` : s.kind === "wrong" ? `wrong: ${s.why}` : "missing";

/** P of one adapter: derived by the chain's Helper and by the real Associated Token Account program, which must agree, then read. An adapter with no `passThrough` is not an adapter with a pass-through. */
export async function readPassThrough(pub: Pub, solana: SolanaReader, target: PassThroughTarget): Promise<PassThroughFacts> {
  const p = await readIfAnswered<Address>(pub, target.adapter, passThroughAbi, "passThrough");
  if (p === undefined) throw new Error(`${target.label}: the adapter ${target.adapter} answers no passThrough(): it is not an adapter with a pass-through account (it is replaced by a recut)`);
  const made = (await pub.readContract({ address: target.adapter, abi: passThroughAbi, functionName: "hasPassThrough" })) as boolean;
  const hasP = hasCode(await pub.getCode({ address: p }));
  const allowance = (await pub.readContract({ address: target.wrapper, abi: allowanceAbi, functionName: "allowance", args: [p, target.adapter] })) as bigint;
  const mintKey = hexKey(target.mint).toBase58();
  const mintAccount = await solana.getAccount(mintKey);
  if (mintAccount === null) throw new Error(`the mint ${mintKey} of ${target.label} does not exist on Solana`);
  if (mintAccount.owner !== TOKEN_PROGRAM_ID.toBase58() && mintAccount.owner !== TOKEN_2022_PROGRAM_ID.toBase58()) throw new Error(`the mint ${mintKey} of ${target.label} is owned by ${mintAccount.owner}, not a token program`);
  const splProgram = mintAccount.owner;
  const owner = hexKey((await pub.readContract({ address: HELPER, abi: helperAbi, functionName: "pda", args: [p] })) as Hex);
  const wrapperPda = hexKey((await pub.readContract({ address: HELPER, abi: helperAbi, functionName: "pda", args: [target.wrapper] })) as Hex).toBase58();
  const chainAta = (await pub.readContract({ address: HELPER, abi: helperAbi, functionName: "ata", args: [p, target.mint] })) as Hex;
  const ata = associatedAccount(hexKey(target.mint), owner, new PublicKey(splProgram)).toBase58();
  if (hexKey(chainAta).toBase58() !== ata) throw new Error(`${target.label}: the chain's ata(${p}, mint) is ${hexKey(chainAta).toBase58()} and the Associated Token Account program derives ${ata}: nothing is read or sent`);
  const account = await solana.getAccount(ata);
  const state = classifyPassThrough({ made, hasCode: hasP, allowance, account, want: { splProgram, mint: mintKey, owner: owner.toBase58(), wrapperPda } });
  return { ...target, pAddress: p, made, hasCode: hasP, allowance, mintKey, splProgram, owner: owner.toBase58(), wrapperPda, ata, state };
}

export interface EnsurePassThroughRun extends RunOptions {
  /** The token account the dry run printed for a blocked address: the adoption names it, as `--expect-escrow` does. */
  expectEscrow?: string | undefined;
  /** How long to wait for the readback after the send, the Rome proxy and the Solana RPC lagging (default 120 s). */
  waitMs?: number;
  pollMs?: number;
}

export interface EnsurePassThroughResult {
  sent: boolean;
  facts: PassThroughFacts;
  txHash?: Hex;
  /** The signature of the adoption of a blocked token address, when this run made one. */
  adoptSignature?: string;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Makes P with `adapter.ensurePassThrough` when it is missing, and reads it back. A dry run until `--send --expect-nonce <n>` (the deployer's transaction count the dry run printed). A P that is
 * already ready sends nothing; a wrong one stops the run; a blocked token address is adopted first (CreateIdempotent, `--expect-escrow <account>`, the Solana payer) and the call follows. After the send the readback hard-fails unless P is ready with u64 max still delegated and nothing in it.
 */
export async function ensurePassThrough(
  pub: Pub, solana: SolanaReader, wallet: Wallet | undefined, cfg: Pick<AssetBookConfig, "deployer">, o: Pick<AssetBookOptions, "log" | "gasLimit" | "legacyTx">, run: EnsurePassThroughRun, target: PassThroughTarget, sender?: EscrowSender,
): Promise<EnsurePassThroughResult> {
  requireNonceForSend(run.send, run.expectNonce);
  if (run.send) {
    if (!wallet) throw new Error("--send needs the deployer's key");
    if (!same(cfg.deployer, wallet.account.address)) throw new Error("the key in the env file is not the deployer in the config: nothing is sent");
  }
  let facts = await readPassThrough(pub, solana, target);
  o.log(`${target.label}: adapter ${target.adapter}, wrapper ${target.wrapper}, P ${facts.pAddress}, P's token account ${facts.ata}: ${describePassThrough(facts.state)}`);
  if (facts.state.kind === "ready") {
    o.log("P is in place: nothing to send");
    return { sent: false, facts };
  }
  if (facts.state.kind === "wrong") throw new Error(`${target.label}: P ${facts.pAddress} is ${describePassThrough(facts.state)}: nothing is sent`);
  let adoptSignature: string | undefined;
  if (facts.state.kind === "blocked") {
    o.log(`next step: adopt the blocked token address ${facts.ata} with the Associated Token Account program's CreateIdempotent (owner external_auth(P) ${facts.owner}); then the call below`);
    if (!run.send) {
      o.log(`dry run: nothing sent. To send both steps, add --send --expect-nonce ${await pub.getTransactionCount({ address: cfg.deployer })} --expect-escrow ${facts.ata} (the gas estimate follows the adoption).`);
      return { sent: false, facts };
    }
    if (!sender) throw new Error("the adoption needs the Solana payer key (SOLANA_PAYER_KEYPAIR in the process env)");
    if (run.expectEscrow !== facts.ata) throw new Error(`--expect-escrow is ${run.expectEscrow ?? "missing"}, P's token address is ${facts.ata}: run the dry run again; nothing is sent`);
    adoptSignature = await sender.send([createIdempotentInstruction(sender.payer, new PublicKey(facts.ata), new PublicKey(facts.owner), new PublicKey(facts.mintKey), new PublicKey(facts.splProgram))]);
    o.log(`sent the adoption: ${adoptSignature}`);
    const adoptUntil = Date.now() + (run.waitMs ?? 120_000);
    facts = await readPassThrough(pub, solana, target);
    while (facts.state.kind === "blocked" && Date.now() < adoptUntil) {
      await sleep(run.pollMs ?? 5_000);
      facts = await readPassThrough(pub, solana, target);
    }
    if (facts.state.kind !== "missing") throw new Error(`${target.label}: after the adoption ${adoptSignature} P's token address ${facts.ata} reads back as ${describePassThrough(facts.state)}: nothing more is sent`);
    o.log("read back: the token address is a token account of the mint owned by external_auth(P): the call follows");
  }
  const data = encodeFunctionData({ abi: passThroughAbi, functionName: "ensurePassThrough" });
  const nonce = await pub.getTransactionCount({ address: cfg.deployer });
  const gasPrice = await pub.getGasPrice().catch(() => 0n);
  const balance = await pub.getBalance({ address: cfg.deployer });
  o.log(`next step: make P of ${target.label}`);
  o.log(`  adapter.${decodedCall(passThroughAbi, data)}: open to anyone; the constructor of P makes its token account, the wrapper's PDA its SPL delegate for u64 max and the adapter its spender`);
  o.log(`  deployer ${cfg.deployer}: transaction count (nonce) ${nonce}, balance ${balance} wei`);
  const estimate = await pub.estimateGas({ account: cfg.deployer, to: target.adapter, data }).then((g) => g, () => undefined);
  if (estimate !== undefined) o.log(`  estimated gas ${estimate}${gasPrice > 0n ? `, about ${estimate * gasPrice} wei at gas price ${gasPrice}` : ""}`);
  else o.log("  estimated gas: unavailable (the node refused the estimate): a send will be refused");
  const enough = estimate !== undefined && (gasPrice === 0n || balance >= estimate * gasPrice);
  if (estimate !== undefined && !enough) o.log("  NOT ENOUGH: the deployer's balance does not cover the estimate");
  if (!run.send) {
    o.log(`dry run: nothing sent. To send this step, add --send --expect-nonce ${nonce}.`);
    return { sent: false, facts };
  }
  if (estimate === undefined) throw new Error(`the node refused the gas estimate: nothing is sent (ensurePassThrough of ${target.label})`);
  if (!enough) throw new Error("the deployer's balance does not cover the estimated gas: nothing is sent");
  if (run.expectNonce !== BigInt(nonce)) throw new Error(`the deployer's nonce is ${nonce}, --expect-nonce is ${run.expectNonce}: the deployer moved since the dry run was read. Run the dry run again; nothing is sent`);
  const w = wallet as Wallet;
  const hash = await w.sendTransaction({
    to: target.adapter, data,
    ...(o.gasLimit === undefined ? {} : { gas: o.gasLimit }),
    ...(o.legacyTx ? { type: "legacy" as const, gasPrice: await pub.getGasPrice() } : {}),
  } as never);
  o.log(`sent: ${hash}`);
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 600_000 });
  if (receipt.status !== "success") throw new Error(`ensurePassThrough of ${target.label} reverted in ${hash}`);
  o.log(`mined: gas used ${receipt.gasUsed}`);
  // Rome's proxy and the Solana RPC lag: the readback is polled, and any difference after the wait is an error.
  const waitMs = run.waitMs ?? 120_000;
  const pollMs = run.pollMs ?? 5_000;
  const until = Date.now() + waitMs;
  let after = await readPassThrough(pub, solana, target);
  while (after.state.kind !== "ready" && Date.now() < until) {
    await sleep(pollMs);
    after = await readPassThrough(pub, solana, target);
  }
  if (after.state.kind !== "ready") throw new Error(`${target.label}: after ${hash} P ${after.pAddress} reads back as ${describePassThrough(after.state)}`);
  if (after.state.amount !== 0n) throw new Error(`${target.label}: P holds ${after.state.amount} right after it was made: it must hold nothing`);
  if (after.state.delegatedAmount !== U64_MAX) throw new Error(`${target.label}: P's delegation is ${after.state.delegatedAmount}, not u64 max right after it was made`);
  o.log(`read back: P ${after.pAddress} has no code, the adapter's allowance is the maximum, its token account ${after.ata} is owned by external_auth(P), names the wrapper's PDA ${after.wrapperPda} as delegate for u64 max and holds nothing`);
  return { sent: true, facts: after, txHash: hash, ...(adoptSignature === undefined ? {} : { adoptSignature }) };
}

/** Keeps what a send did in the output file (`throughAccounts.<label>`): P and the transaction, not a secret. */
export function recordPassThrough(out: AssetBookOutput, o: Pick<AssetBookOptions, "outPath">, r: EnsurePassThroughResult): void {
  if (!r.sent || !r.txHash) return;
  (out.throughAccounts ??= {})[r.facts.label] = { address: r.facts.pAddress, txHash: r.txHash };
  persistOut(out, o as AssetBookOptions);
}

// ----- which adapters have a pass-through account -----

/** The check before a token's metadata operation is planned: a finished token must already have its P (a token with no wrapper yet is planned ahead, as for the escrow account). */
export async function metadataPassThroughGate(pub: Pub, solana: SolanaReader, label: string, adapter: Address | undefined, log: (line: string) => void): Promise<void> {
  const target = adapter ? await adapterTarget(pub, label, adapter) : "no adapter is recorded in the output file";
  if (typeof target === "string") {
    if (target === NO_WRAPPER_YET) {
      log(`${label}: the finish has not executed, so there is no wrapper and no pass-through account yet: after the finish executes and before the unfreeze, run ensure-passthrough --token ${label}`);
      return;
    }
    throw new Error(`${label}: the pass-through account cannot be checked (${target})`);
  }
  const facts = await readPassThrough(pub, solana, { ...target, adapter: adapter as Address });
  if (facts.state.kind !== "ready") throw new Error(`${label}: P ${facts.pAddress} is ${describePassThrough(facts.state)}: run ensure-passthrough --token ${label} first. No operation is planned`);
  log(`${label}: P ${facts.pAddress} is in place`);
}

export interface CanonicalPassThrough {
  label: string;
  facts?: PassThroughFacts;
  problem?: string;
}

/** Every canonical SPL adapter's P (the ETH adapter's too): each read, a failed read or an adapter with no `passThrough` kept as its problem. */
export async function readCanonicalPassThroughs(pub: Pub, solana: SolanaReader, probes: AdapterProbe[]): Promise<CanonicalPassThrough[]> {
  const found: CanonicalPassThrough[] = [];
  for (const p of probes) {
    if (!(p.hasCode && p.isSplAdapter)) continue;
    const label = `${p.weth ? "the ETH adapter" : "adapter"} ${p.label} ${p.adapter}`;
    try {
      const t = await adapterTarget(pub, p.label, p.adapter);
      if (typeof t === "string") found.push({ label, problem: t });
      else found.push({ label, facts: await readPassThrough(pub, solana, { ...t, adapter: p.adapter }) });
    } catch (e) {
      found.push({ label, problem: `could not be read (${(e as Error).message.split("\n")[0] ?? "no reason"})` });
    }
  }
  return found;
}

/** One verify row per adapter: FAIL unless P is ready (made, no code, the allowance at its maximum, the wrapper's PDA its delegate). */
export function passThroughRows(found: CanonicalPassThrough[]): Row[] {
  const rows: Row[] = found.map((f) => {
    const name = `pass-through account of ${f.label}`;
    if (!f.facts) return { check: `${name}: ${f.problem ?? "not read"}`, got: "not read", want: "ready", ok: false };
    const ready = f.facts.state.kind === "ready";
    return { check: `${name} ${f.facts.pAddress}${ready ? "" : ": make it with ensure-passthrough before the unfreeze"}`, got: describePassThrough(f.facts.state), want: "ready", ok: ready };
  });
  rows.push({ check: `pass-through accounts: ${found.length} adapter(s) read`, got: String(found.length), want: String(found.length), ok: true });
  return rows;
}

/** Wires the escrow-account and pass-through rows into `verify`: always, for a v6 book, whatever ESCROW_ATA and PASS_THROUGH say (those switches gate only the commands that send). */
export function wireVerifyRows(o: AssetBookOptions, pub: Pub, solana: SolanaReader, cfg: AssetBookConfig): void {
  const wsol = { e1: cfg.romeSplFactory, legacy: cfg.legacySplFactory, mint: cfg.wsolMint };
  o.escrowRows = async (probes) => [...escrowRows(await readCanonicalEscrows(pub, solana, probes, wsol)), await wsolWrapperEnsureRow(pub, cfg.romeSplFactory, cfg.wsolMint)];
  o.throughRows = async (probes) => passThroughRows(await readCanonicalPassThroughs(pub, solana, probes));
}
