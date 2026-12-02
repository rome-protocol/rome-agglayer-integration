// A wrapper's escrow account: ata(external_auth(wrapper), mint), the token account that holds every contract balance of the wrapper, the adapter's bridge-out escrow included.
// Rome's cached account creation refuses a token-account address that is system-owned with lamports (AccountAlreadyExists), and anyone can send lamports to a predictable
// address, so the account is created at setup with Solana's real Associated Token Account program (CreateIdempotent adopts such an address). The chain's Helper precompile
// derives the address (`ata(address,bytes32)`, the same derivation the wrapper uses); it is checked against the real program's own derivation before anything is read or sent.
// Every function is behind the ESCROW_ATA switch of the env file (default off). The Solana payer key comes from the process env only (SOLANA_PAYER_KEYPAIR) and is never printed.
import { Connection, Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { submitSolanaInstructionsV1 } from "@rome-protocol/sdk";
import { hexToBytes, type Address, type Hex } from "viem";
import {
  adapterAbi, base58ToBytes32, bridgeScanStart, codeHasSelector, creationBlockOf, HELPER, helperAbi, persistOut, predecessorBooks, readCanonicalAdapters, readIfAnswered, same, ZERO32,
  type AdapterProbe, type AssetBookConfig, type AssetBookOptions, type AssetBookOutput, type Pub, type Row,
} from "./assetbook.ts";
import { readCode } from "./code.ts";
import { USER_AGENT } from "./foreign.ts";

const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const wrapperAbi = [{ type: "function", name: "token_by_mint", stateMutability: "view", inputs: [{ name: "mint", type: "bytes32" }], outputs: [{ type: "address" }] }] as const;

/** A Solana account as the escrow check needs it. */
export interface SolanaAccount {
  owner: string;
  lamports: bigint;
  data: Uint8Array;
}

export interface SolanaReader {
  getAccount(address: string): Promise<SolanaAccount | null>;
}

/** Sends one v1 transaction of the given instructions, paid and signed by `payer`; returns its signature once confirmed. */
export interface EscrowSender {
  payer: PublicKey;
  send(instructions: TransactionInstruction[]): Promise<string>;
}

export interface EscrowTarget {
  label: string;
  wrapper: Address;
  mint: Hex;
}

export type EscrowState = { kind: "exists" } | { kind: "missing" } | { kind: "blocked"; lamports: bigint } | { kind: "wrong"; why: string };

export interface EscrowFacts extends EscrowTarget {
  /** Base58 of the mint, of its token program, of external_auth(wrapper) and of the escrow account. */
  mintKey: string;
  splProgram: string;
  owner: string;
  ata: string;
  state: EscrowState;
}

const hexKey = (h: Hex): PublicKey => new PublicKey(Buffer.from(h.slice(2), "hex"));
// The Token, Token-2022 and Associated Token Account programs, as 32 bytes (a Solana program id is public).
export const TOKEN_PROGRAM_ID = hexKey("0x06ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37913a8cf5857eff00a9");
export const TOKEN_2022_PROGRAM_ID = hexKey("0x06ddf6e1ee758fde18425dbce46ccddab61afc4d83b90d27febdf928d8a18bfc");
export const ASSOCIATED_TOKEN_PROGRAM_ID = hexKey("0x8c97258f4e2489f1bb3d1029148e0d830b5a1399daff1084048e7bd8dbe9f859");

/** The associated token account of an owner (an off-curve one included) for a mint: the real program's own derivation. */
export const associatedAccount = (mint: PublicKey, ownerKey: PublicKey, program: PublicKey): PublicKey =>
  PublicKey.findProgramAddressSync([ownerKey.toBuffer(), program.toBuffer(), mint.toBuffer()], ASSOCIATED_TOKEN_PROGRAM_ID)[0];

/** The program's CreateIdempotent (instruction 1): creates the account, or adopts a system-owned address holding lamports, and does nothing when it is already right. */
export function createIdempotentInstruction(payer: PublicKey, account: PublicKey, ownerKey: PublicKey, mint: PublicKey, program: PublicKey): TransactionInstruction {
  const keys = [
    { pubkey: payer, isSigner: true, isWritable: true },
    { pubkey: account, isSigner: false, isWritable: true },
    { pubkey: ownerKey, isSigner: false, isWritable: false },
    { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: program, isSigner: false, isWritable: false },
  ];
  return new TransactionInstruction({ programId: ASSOCIATED_TOKEN_PROGRAM_ID, keys, data: Buffer.from([1]) });
}
const TOKEN_ACCOUNT_BYTES = 165;
const ACCOUNT_TYPE_TOKEN = 2;

/**
 * What the chain holds at the escrow address. Missing: no account. Blocked: a system-owned account with lamports and no data (what a stray transfer leaves), which Rome's own
 * creation refuses and the real program adopts. Exists: an initialised token account of the mint's token program, with the mint and owner wanted. Anything else is wrong and is never overwritten.
 */
export function classifyEscrow(account: SolanaAccount | null, want: { splProgram: string; mint: string; owner: string }): EscrowState {
  if (account === null) return { kind: "missing" };
  if (account.owner === SystemProgram.programId.toBase58()) {
    return account.data.length === 0 && account.lamports > 0n ? { kind: "blocked", lamports: account.lamports } : { kind: "wrong", why: "a system account that is not an empty one holding lamports" };
  }
  if (account.owner !== want.splProgram) return { kind: "wrong", why: `owned by ${account.owner}, not the mint's token program ${want.splProgram}` };
  const d = account.data;
  const legacy = want.splProgram === TOKEN_PROGRAM_ID.toBase58();
  if (legacy ? d.length !== TOKEN_ACCOUNT_BYTES : d.length < TOKEN_ACCOUNT_BYTES || (d.length > TOKEN_ACCOUNT_BYTES && d[TOKEN_ACCOUNT_BYTES] !== ACCOUNT_TYPE_TOKEN)) return { kind: "wrong", why: `${d.length} bytes: not a token account` };
  if (d[108] === 0) return { kind: "wrong", why: "a token account that is not initialised" };
  if (new PublicKey(d.subarray(0, 32)).toBase58() !== want.mint) return { kind: "wrong", why: "a token account of another mint" };
  if (new PublicKey(d.subarray(32, 64)).toBase58() !== want.owner) return { kind: "wrong", why: "a token account of another owner" };
  return { kind: "exists" };
}

/** The escrow account of one wrapper: derived by the chain's Helper and by the real program, which must agree, then read. */
export async function readEscrow(pub: Pub, solana: SolanaReader, target: EscrowTarget): Promise<EscrowFacts> {
  const mintKey = hexKey(target.mint).toBase58();
  const mintAccount = await solana.getAccount(mintKey);
  if (mintAccount === null) throw new Error(`the mint ${mintKey} of ${target.label} does not exist on Solana`);
  if (mintAccount.owner !== TOKEN_PROGRAM_ID.toBase58() && mintAccount.owner !== TOKEN_2022_PROGRAM_ID.toBase58()) throw new Error(`the mint ${mintKey} of ${target.label} is owned by ${mintAccount.owner}, not a token program`);
  const splProgram = mintAccount.owner;
  const owner = (await pub.readContract({ address: HELPER, abi: helperAbi, functionName: "pda", args: [target.wrapper] })) as Hex;
  const chainAta = (await pub.readContract({ address: HELPER, abi: helperAbi, functionName: "ata", args: [target.wrapper, target.mint] })) as Hex;
  const ownerKey = hexKey(owner);
  const ata = associatedAccount(hexKey(target.mint), ownerKey, new PublicKey(splProgram)).toBase58();
  if (hexKey(chainAta).toBase58() !== ata) throw new Error(`${target.label}: the chain's ata(${target.wrapper}, mint) is ${hexKey(chainAta).toBase58()} and the Associated Token Account program derives ${ata}: nothing is created`);
  const state = classifyEscrow(await solana.getAccount(ata), { splProgram, mint: mintKey, owner: ownerKey.toBase58() });
  return { ...target, mintKey, splProgram, owner: ownerKey.toBase58(), ata, state };
}

export const describeState = (s: EscrowState): string => (s.kind === "blocked" ? `blocked: a system account holding ${s.lamports} lamports` : s.kind === "wrong" ? `wrong: ${s.why}` : s.kind);

export interface EnsureRun {
  send: boolean;
  /** The escrow account the dry run printed: a send names it, the Solana counterpart of --expect-nonce. */
  expectEscrow?: string | undefined;
}

export interface EnsureResult {
  sent: boolean;
  facts: EscrowFacts;
  signature?: string;
}

/**
 * Creates the escrow account with the real Associated Token Account program's CreateIdempotent when it is missing or blocked, and reads it back (owned by the mint's token program, mint
 * and owner as wanted). A dry run until `send`; a send needs the account the dry run printed. An account that is already right sends nothing; a wrong one stops the run.
 */
export async function ensureEscrow(pub: Pub, solana: SolanaReader, sender: EscrowSender | undefined, o: Pick<AssetBookOptions, "log">, run: EnsureRun, target: EscrowTarget): Promise<EnsureResult> {
  const facts = await readEscrow(pub, solana, target);
  o.log(`${target.label}: wrapper ${target.wrapper}, mint ${facts.mintKey} (${facts.splProgram}), owner external_auth(wrapper) ${facts.owner}, escrow account ${facts.ata}: ${describeState(facts.state)}`);
  if (facts.state.kind === "exists") {
    o.log("the escrow account is in place: nothing to send");
    return { sent: false, facts };
  }
  if (facts.state.kind === "wrong") throw new Error(`${target.label}: the escrow address ${facts.ata} holds ${describeState(facts.state)}: it is never overwritten, nothing is sent`);
  o.log(`next step: ${facts.state.kind === "blocked" ? "adopt the blocked address" : "create the account"} with the Associated Token Account program's CreateIdempotent`);
  if (!run.send) {
    o.log(`dry run: nothing sent. To send, add --send --expect-escrow ${facts.ata}`);
    return { sent: false, facts };
  }
  if (!sender) throw new Error("--send needs the Solana payer key (SOLANA_PAYER_KEYPAIR in the process env)");
  if (run.expectEscrow !== facts.ata) throw new Error(`--expect-escrow is ${run.expectEscrow ?? "missing"}, the escrow account is ${facts.ata}: run the dry run again; nothing is sent`);
  const ix = createIdempotentInstruction(sender.payer, new PublicKey(facts.ata), new PublicKey(facts.owner), new PublicKey(facts.mintKey), new PublicKey(facts.splProgram));
  const signature = await sender.send([ix]);
  o.log(`sent: ${signature}`);
  const after = await readEscrow(pub, solana, target);
  if (after.state.kind !== "exists") throw new Error(`${target.label}: after ${signature} the escrow account ${after.ata} reads back as ${describeState(after.state)}`);
  o.log(`read back: the escrow account is a token account of the mint's token program, mint and owner as wanted`);
  return { sent: true, facts: after, signature };
}

/** Keeps what a send did in the output file (`escrow.<label>`): the account and the signature, not a secret. */
export function recordEscrow(out: AssetBookOutput, o: AssetBookOptions, r: EnsureResult): void {
  if (!r.sent || !r.signature) return;
  (out.escrow ??= {})[r.facts.label] = { ata: r.facts.ata, signature: r.signature };
  persistOut(out, o);
}

// ----- which wrappers have an escrow account -----

/** The reason adapterTarget gives for an adapter whose finish has not executed: a caller that plans ahead of the finish tells it apart from a real fault. */
export const NO_WRAPPER_YET = "the adapter has no wrapper yet (finish has not run)";

/** The wrapper and mint of a v5 SPL adapter, or the reason it has none (a canonical adapter that is not finished has no wrapper). */
export async function adapterTarget(pub: Pub, label: string, adapter: Address): Promise<EscrowTarget | string> {
  const wrapper = await readIfAnswered<Address>(pub, adapter, adapterAbi, "wrapper");
  const mint = await readIfAnswered<Hex>(pub, adapter, adapterAbi, "mintId");
  if (wrapper === undefined || mint === undefined) return "it answers no wrapper() and mintId()";
  if (same(wrapper, ZERO_ADDRESS)) return NO_WRAPPER_YET;
  if (mint === ZERO32) return "the adapter has no mint";
  return { label, wrapper, mint };
}

/**
 * The check before a token's metadata operation is planned. A token whose finish has not executed has no wrapper: the operation is planned (Rubicon schedules it before the finish) and the
 * escrow account is made after the finish, with verify and escrow-check as the gate of the unfreeze. A finished token must already have its escrow account.
 */
export async function metadataEscrowGate(pub: Pub, solana: SolanaReader, label: string, adapter: Address | undefined, log: (line: string) => void): Promise<void> {
  const target = adapter ? await adapterTarget(pub, label, adapter) : "no adapter is recorded in the output file";
  if (target === NO_WRAPPER_YET) {
    log(`${label}: the finish has not executed, so there is no wrapper and no escrow account yet: after the finish executes and before the unfreeze, run ensure-escrow --token ${label}`);
    return;
  }
  if (typeof target === "string") throw new Error(`${label}: the escrow account cannot be checked (${target})`);
  const facts = await readEscrow(pub, solana, target);
  if (facts.state.kind !== "exists") throw new Error(`${label}: the wrapper's escrow account ${facts.ata} is ${describeState(facts.state)}: run ensure-escrow --token ${label} first. No operation is planned`);
  log(`${label}: the wrapper's escrow account ${facts.ata} exists`);
}

/** The wrapper factory's wrapper of a Solana mint (wSOL): the wrapper factory first, then Rome's earlier factory for a grandfathered one. */
export async function mintWrapperTarget(pub: Pub, label: string, e1: Address, legacy: Address, mint: Hex): Promise<EscrowTarget | string> {
  for (const factory of [e1, legacy]) {
    const wrapper = await readIfAnswered<Address>(pub, factory, wrapperAbi, "token_by_mint", [mint]);
    if (wrapper !== undefined && !same(wrapper, ZERO_ADDRESS)) return { label, wrapper, mint };
  }
  return "neither E1 nor the earlier factory has a wrapper of the mint";
}

/** A Solana mint given as base58 or as 32 bytes of hex (the zero key refused). */
export function parseSolanaMint(text: string): Hex {
  const t = text.trim();
  let mint: Hex;
  try {
    mint = /^0x[0-9a-fA-F]{64}$/.test(t) ? (t.toLowerCase() as Hex) : base58ToBytes32(t);
  } catch (e) {
    throw new Error(`--e1-mint must be a Solana mint in base58 or 32 bytes of hex (${(e as Error).message})`, { cause: e });
  }
  if (mint === ZERO32) throw new Error("--e1-mint must be a Solana mint in base58 or 32 bytes of hex (the zero key)");
  return mint;
}

/** The escrow target of a Solana mint registered in the wrapper factory: W is the wrapper factory's wrapper of the mint and nothing else (never the earlier factory), labelled `e1:<mint in base58>`. */
export async function e1MintTarget(pub: Pub, e1: Address, mintArg: string): Promise<EscrowTarget | string> {
  const mint = parseSolanaMint(mintArg);
  const wrapper = await readIfAnswered<Address>(pub, e1, wrapperAbi, "token_by_mint", [mint]);
  if (wrapper === undefined || same(wrapper, ZERO_ADDRESS)) return "E1 has no wrapper of the mint: register it in E1 first";
  return { label: `e1:${new PublicKey(hexToBytes(mint)).toBase58()}`, wrapper, mint };
}

/** One verify row: the wrapper factory's wSOL wrapper dispatches `ensure_account(address)`, which the adapter calls on a claim to a wallet whose escrow is empty; a wrapper of a wrapper factory older than fef8cc6 reverts every such claim. */
export async function wsolWrapperEnsureRow(pub: Pub, e1: Address, mint: Hex | undefined): Promise<Row> {
  const check = "E1's wSOL wrapper has ensure_account(address) (the adapter needs E1 at fef8cc6 or later)";
  if (!mint) return { check: `${check}: the config has no wsolMint`, got: "not read", want: "present", ok: false };
  const wrapper = await readIfAnswered<Address>(pub, e1, wrapperAbi, "token_by_mint", [mint]);
  if (wrapper === undefined || same(wrapper, ZERO_ADDRESS)) return { check: `${check}: E1 has no wrapper of the mint yet`, got: "no wrapper", want: "present", ok: false };
  const ok = codeHasSelector(await readCode(pub, wrapper), "ensure_account(address)");
  return { check: `${check} ${wrapper}`, got: ok ? "present" : "absent", want: "present", ok };
}

export interface CanonicalEscrow {
  /** The adapter's label (or the wrapper's), what it needs and what was found. */
  label: string;
  facts?: EscrowFacts;
  problem?: string;
}

export interface WsolSource {
  e1: Address;
  legacy: Address;
  /** The config's wsolMint: absent is a failed row, never a skipped one. */
  mint?: Hex | undefined;
}

/** Every canonical SPL adapter's escrow account and the wSOL wrapper's (a config without wsolMint is a problem row): each one read, a failed read kept as its problem. */
export async function readCanonicalEscrows(pub: Pub, solana: SolanaReader, probes: AdapterProbe[], wsol: WsolSource): Promise<CanonicalEscrow[]> {
  const found: CanonicalEscrow[] = [];
  const one = async (label: string, resolve: () => Promise<EscrowTarget | string>) => {
    try {
      const t = await resolve();
      if (typeof t === "string") found.push({ label, problem: t });
      else found.push({ label, facts: await readEscrow(pub, solana, t) });
    } catch (e) {
      found.push({ label, problem: `could not be read (${(e as Error).message.split("\n")[0] ?? "no reason"})` });
    }
  };
  for (const p of probes) {
    if (p.hasCode && p.isSplAdapter) await one(`${p.weth ? "the ETH adapter" : "adapter"} ${p.label} ${p.adapter}`, () => adapterTarget(pub, p.label, p.adapter));
  }
  const wsolMint = wsol.mint;
  await one("the wSOL wrapper", async () => (wsolMint ? mintWrapperTarget(pub, "wSOL", wsol.e1, wsol.legacy, wsolMint) : "the config has no wsolMint, so E1's wSOL wrapper cannot be checked: add it to the config"));
  return found;
}

/** One verify row per escrow account: FAIL unless it exists as a token account of the mint, owned by external_auth(wrapper). */
export function escrowRows(found: CanonicalEscrow[]): Row[] {
  const rows: Row[] = found.map((f) => {
    const name = `escrow account of ${f.label}`;
    if (!f.facts) return { check: `${name}: ${f.problem ?? "not read"}`, got: "not read", want: "exists", ok: false };
    return { check: `${name} ${f.facts.ata} (wrapper ${f.facts.wrapper})${f.facts.state.kind === "exists" ? "" : ": create it with ensure-escrow before the unfreeze"}`, got: describeState(f.facts.state), want: "exists", ok: f.facts.state.kind === "exists" };
  });
  rows.push({ check: `escrow accounts: ${found.length} wrapper(s) read`, got: String(found.length), want: String(found.length), ok: true });
  return rows;
}

/** Every canonical adapter of the chain, as `verify` reads them: the bridge's mapping events and the books' Mapped events, each origin read live, and the WETH slot. */
export async function readChainProbes(pub: Pub, cfg: AssetBookConfig, out: AssetBookOutput, o: Pick<AssetBookOptions, "logWindow">): Promise<AdapterProbe[]> {
  if (!out.book) throw new Error("the output file has no book: run deploy first");
  const scanFrom = await bridgeScanStart(pub, cfg.bridge, cfg);
  const timelockTx = cfg.predecessor ? cfg.timelockCreationTx : (out.txs["timelock"] as Hex | undefined);
  if (!timelockTx || !out.timelock) throw new Error("the timelock's creation transaction is not known (a successor book's config needs timelockCreationTx): the books' Mapped events cannot be scanned");
  const lowest = await creationBlockOf(pub, timelockTx, out.timelock, "timelock");
  const books: Address[] = [out.book, ...(await predecessorBooks(pub, cfg.predecessor))];
  return (await readCanonicalAdapters(pub, cfg, books, scanFrom.block, lowest, o.logWindow ?? 5_000n)).probes;
}

/** The read-only check: the escrow account of every canonical SPL adapter of the chain (and the wSOL wrapper's), read the way `verify` reads the canonical adapters. */
export async function checkChainEscrows(pub: Pub, solana: SolanaReader, cfg: AssetBookConfig, out: AssetBookOutput, o: Pick<AssetBookOptions, "logWindow">): Promise<CanonicalEscrow[]> {
  return readCanonicalEscrows(pub, solana, await readChainProbes(pub, cfg, out, o), { e1: cfg.romeSplFactory, legacy: cfg.legacySplFactory, mint: cfg.wsolMint });
}

// ----- the Solana side -----

const fetchWithAgent: typeof fetch = (input, init) => fetch(input, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), "user-agent": USER_AGENT } });

/** Reads accounts over JSON-RPC at `confirmed`, as the project (User-Agent). */
export function rpcSolanaReader(url: string, doFetch: typeof fetch = fetch): SolanaReader {
  return {
    async getAccount(address) {
      const res = await doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": USER_AGENT },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [address, { encoding: "base64", commitment: "confirmed" }] }),
        signal: AbortSignal.timeout(15_000),
      });
      const j = (await res.json()) as { result?: { value: { owner: string; lamports: number; data: [string, string] } | null }; error?: { message?: string } };
      if (j.result === undefined) throw new Error(`getAccountInfo(${address}) failed${j.error?.message ? `: ${j.error.message}` : ""}`);
      const v = j.result.value;
      return v === null ? null : { owner: v.owner, lamports: BigInt(v.lamports), data: new Uint8Array(Buffer.from(v.data[0], "base64")) };
    },
  };
}

/** The Solana payer from the process env (SOLANA_PAYER_KEYPAIR: the 64 key bytes as a JSON array, as the Solana CLI writes them). `redactions` lists what must be scrubbed from any message. */
export function loadSolanaPayer(env: NodeJS.ProcessEnv): { keypair: Keypair; redactions: string[] } {
  const raw = (env["SOLANA_PAYER_KEYPAIR"] ?? "").trim();
  if (!raw) throw new Error("SOLANA_PAYER_KEYPAIR is not set in the process env (read it from the secret store into this one process; it is never printed)");
  let bytes: unknown;
  try {
    bytes = JSON.parse(raw);
  } catch {
    throw new Error("SOLANA_PAYER_KEYPAIR is not a JSON array of 64 bytes");
  }
  if (!Array.isArray(bytes) || bytes.length !== 64 || bytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) throw new Error("SOLANA_PAYER_KEYPAIR is not a JSON array of 64 bytes");
  const keypair = Keypair.fromSecretKey(Uint8Array.from(bytes as number[]));
  return { keypair, redactions: [raw, Buffer.from(keypair.secretKey).toString("hex")].filter((s) => s.length > 0) };
}

/** Sends as one v1 transaction through the SDK's composer, with the project's User-Agent on every request. */
export function rpcSolanaSender(url: string, keypair: Keypair): EscrowSender {
  const connection = new Connection(url, { commitment: "confirmed", httpHeaders: { "user-agent": USER_AGENT } });
  return { payer: keypair.publicKey, send: async (ixs) => (await submitSolanaInstructionsV1(ixs, { connection, signer: keypair, fetchImpl: fetchWithAgent })).signature };
}
