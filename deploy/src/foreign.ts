// Deploys the SPL adapter factory (contracts/src/SplAdapterFactory.sol) for a bridge, hands it the
// bridge-manager role, and sets ETH up as SPL (3 and 7). Every step
// reads its effect back before the next one is estimated (the Rome proxy and RPCs lag), and a run can be
// repeated: finished steps are skipped. Open setup is never switched on here: that is a separate step.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  encodeDeployData, encodeFunctionData, isAddress, keccak256, parseAbi, toHex,
  type Account, type Address, type Chain, type Hex, type PublicClient, type Transport, type WalletClient,
} from "viem";
import type { Artifact } from "./artifacts.ts";
import { hasCode } from "./code.ts";
import { refuseGasLimitForRomeCreation, treatAsRome } from "./rome-chain.ts";

type Pub = PublicClient<Transport, Chain>;
type Wallet = WalletClient<Transport, Chain, Account>;

const ZERO: Address = "0x0000000000000000000000000000000000000000";
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
// A mint account is 82 bytes. Its rent-exempt minimum is read from the chain, never built in.
export const MINT_ACCOUNT_BYTES = 82;
// The Metaplex metadata account is allocated at its maximum size whatever the name is (MAX_METADATA_LEN, 607).
// CreateMetadataAccountV3 takes from the payer that account's rent plus a fixed create fee of 10,000,000
// lamports (levy in the Metaplex programs deployed on devnet, slot 363,279,440, and mainnet, slot 380,725,176;
// the rent-based get_create_fee of newer mpl-token-metadata source is not in them): the adapter's PDA must
// hold exactly that sum, since lamports left in it below an empty account's minimum fail the call.
export const METADATA_ACCOUNT_BYTES = 607;
// Metaplex's create fee is a setting (METADATA_CREATE_FEE_LAMPORTS in the env file); this is only its default today.
export const DEFAULT_METADATA_CREATE_FEE = 10_000_000n;
// The usual contract size limit; Rome's own is to verify on the chain.
const EIP170_BYTES = 24_576;
export const USER_AGENT = "solgate (rome@romeprotocol.com)";

const bridgeAbi = parseAbi([
  "function bridgeManager() view returns (address)",
  "function WETHToken() view returns (address)",
  "function setBridgeManager(address newManager)",
]);
const adapterAbi = parseAbi(["function metadataCreated() view returns (bool)"]);
const tokenAbi = parseAbi([
  "function circulating() view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);

// The supply of the bridge's WETH as the factory reads it: both circulating (an ETH adapter, including one an
// earlier factory made, has no totalSupply) and totalSupply (a plain ERC-20) are read, and a non-zero answer from
// either is supply (a custom WETH can answer circulating == 0 and totalSupply > 0). The read that gave the
// number is named; circulating is named first when both are non-zero. A function the token does not have (the call
// reverts or returns no data) is "not answered"; a token that answers neither stops the step and the owner decides by
// hand. Any other failure (the RPC, the network) is rethrown, never counted as "not answered".
export interface WethSupply { supply: bigint; read: "circulating()" | "totalSupply()" }
async function wethSupply(rd: <T>(address: Address, abi: Artifact["abi"], fn: string, args?: unknown[]) => Promise<T>, weth: Address): Promise<WethSupply> {
  const answers: Array<{ read: WethSupply["read"]; value: bigint }> = [];
  for (const fn of ["circulating", "totalSupply"] as const) {
    try {
      const v = await rd<unknown>(weth, tokenAbi as Artifact["abi"], fn);
      if (typeof v === "bigint") answers.push({ read: `${fn}()`, value: v });
    } catch (e) {
      if (!isMissingFunction(e)) throw e;
    }
  }
  if (answers.length === 0) throw new Error(`the bridge's WETH ${weth} answers neither circulating() nor totalSupply(); stopping, the owner decides by hand (setSovereignWETH)`);
  const nonZero = answers.find((a) => a.value !== 0n);
  return nonZero ? { supply: nonZero.value, read: nonZero.read } : { supply: 0n, read: answers[0]!.read };
}

export interface ForeignConfig {
  bridge: Address;
  romeSplFactory: Address;
  // The sovereign admin: the bridge manager today, the factory's owner, and the key that runs these scripts.
  admin: Address;
  // Rome's wrapper symbol for ETH; empty takes the automatic one.
  ethWrapperSymbol: string;
}

export function parseForeignConfig(input: unknown): ForeignConfig {
  const raw = (input ?? {}) as Record<string, unknown>;
  const errors: string[] = [];
  const addr = (name: string): Address => {
    const v = raw[name];
    if (typeof v !== "string" || !isAddress(v, { strict: false }) || same(v, ZERO)) {
      errors.push(`${name} must be a non-zero address`);
      return ZERO;
    }
    return v as Address;
  };
  const cfg: ForeignConfig = { bridge: addr("bridge"), romeSplFactory: addr("romeSplFactory"), admin: addr("admin"), ethWrapperSymbol: "" };
  const sym = raw["ethWrapperSymbol"];
  if (sym !== undefined) {
    if (typeof sym !== "string") errors.push("ethWrapperSymbol must be a string");
    else cfg.ethWrapperSymbol = sym;
  }
  if (errors.length > 0) throw new Error(`invalid config:\n- ${errors.join("\n- ")}`);
  return cfg;
}

// The rent-exempt minimum of an account of `bytes` bytes on the Solana chain now.
export async function readRentFor(bytes: number, solanaRpc: string, doFetch: typeof fetch = fetch): Promise<bigint> {
  const res = await doFetch(solanaRpc, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": USER_AGENT },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMinimumBalanceForRentExemption", params: [bytes, { commitment: "confirmed" }] }),
    signal: AbortSignal.timeout(15_000),
  });
  const j = (await res.json()) as { result?: unknown; error?: { message?: string } };
  const n = j.result;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n <= 0) {
    throw new Error(`getMinimumBalanceForRentExemption(${bytes}) did not return a positive whole number of lamports${j.error?.message ? `: ${j.error.message}` : ""}`);
  }
  return BigInt(n);
}

// The rent-exempt minimum of a mint account on the Solana chain now.
export function readMintRent(solanaRpc: string, doFetch: typeof fetch = fetch): Promise<bigint> {
  return readRentFor(MINT_ACCOUNT_BYTES, solanaRpc, doFetch);
}

// What CreateMetadataAccountV3 takes from the payer on the Solana chain now: the rent-exempt minimum of a
// 607-byte account plus Metaplex's create fee (a setting; 10,000,000 lamports unless the env file says otherwise).
export async function readMetadataRent(
  solanaRpc: string,
  doFetch: typeof fetch = fetch,
  createFee: bigint = DEFAULT_METADATA_CREATE_FEE,
): Promise<bigint> {
  const account = await readRentFor(METADATA_ACCOUNT_BYTES, solanaRpc, doFetch);
  return account + createFee;
}

// True when a read failed because the contract has no such function (it reverted, or returned no data): the
// factory live on the Rome test chain before the metadata change has no metadataRentLamports.
function isMissingFunction(e: unknown): boolean {
  const names = ["ContractFunctionRevertedError", "ContractFunctionZeroDataError"];
  const walk = (e as { walk?: (fn: (x: unknown) => boolean) => unknown } | null)?.walk;
  if (typeof walk === "function") return Boolean(walk.call(e, (x: unknown) => names.includes((x as { name?: string } | null)?.name ?? "")));
  return names.includes((e as { name?: string } | null)?.name ?? "");
}

// The registry is a repository, read from GitHub's raw files at a ref the caller names. The base
// (--registry-url, a raw-file base URL ending in /<ref>) and the chain's directory (--registry-chain-dir) are always named
// by the caller: the script keeps no default for either. The bearer token is REGISTRY_AUTH_TOKEN in the environment, never a flag.
export const INTERNAL_REGISTRY_RAW_BASE = "https://raw.githubusercontent.com/rome-protocol/registry/";
export function requireRegistryFlags(url: string | undefined, chainDir: string | undefined, token?: string): { url: string; chainDir: string; token?: string } {
  const missing = [url?.trim() ? "" : `--registry-url <${INTERNAL_REGISTRY_RAW_BASE}<ref>>`, chainDir?.trim() ? "" : "--registry-chain-dir <the chain's folder under chains/>"].filter(Boolean);
  if (missing.length > 0) throw new Error(`the registry is not named: pass ${missing.join(" and ")}; the script has no default for the ref or the chain`);
  const base = (url as string).trim();
  if (/jsdelivr|rome-registry/i.test(base)) throw new Error(`the registry is the repository named below, not a public copy: pass --registry-url ${INTERNAL_REGISTRY_RAW_BASE}<ref>`);
  const bearer = token?.trim();
  if (base.startsWith(INTERNAL_REGISTRY_RAW_BASE) && !bearer) throw new Error("REGISTRY_AUTH_TOKEN is required to read the registry repository (a token that can read the repository, set in the environment, not on the command line)");
  return { url: base, chainDir: (chainDir as string).trim(), ...(bearer ? { token: bearer } : {}) };
}

// The live ERC20SPLFactory of the chain, from the registry's contracts.json.
export async function readRegistryFactory(baseUrl: string, chainDir: string, doFetch: typeof fetch = fetch, token?: string): Promise<Address> {
  const url = `${baseUrl.replace(/\/+$/, "")}/chains/${chainDir}/contracts.json`;
  const res = await doFetch(url, {
    // The token goes only to the internal registry's raw files, never to another host a flag may name.
    headers: { accept: "application/json", "user-agent": USER_AGENT, ...(token && url.startsWith(INTERNAL_REGISTRY_RAW_BASE) ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`registry answered ${res.status} for contracts.json`);
  const list = (await res.json()) as unknown;
  const live = (Array.isArray(list) ? list : []).find((c) => c?.name === "ERC20SPLFactory")?.versions?.find((v: { status?: string }) => v?.status === "live")?.address as string | undefined;
  if (!live || !isAddress(live, { strict: false })) throw new Error("the registry has no live ERC20SPLFactory for this chain");
  return live as Address;
}

export interface ForeignOutput {
  schema: 1;
  chainId: number;
  admin: Address;
  bridge: Address;
  romeSplFactory: Address;
  factory?: Address;
  mintRentLamports?: string;
  metadataRentLamports?: string;
  ethAdapter?: Address;
  // The salt of ownerBeginEth, chosen when that transaction is first planned and kept, so the transaction a dry run estimates is the one a send sends.
  ethSalt?: Hex;
  // The transaction the last dry run planned: its exact payload, hash and estimate. A --send sends only a transaction whose fresh plan has this very hash.
  plan?: PlannedTx;
  txs: Record<string, string>;
  gasUsed: Record<string, string>;
}

export interface ForeignOptions {
  log: (line: string) => void;
  outPath?: string;
  gasLimit?: bigint;
  legacyTx?: boolean;
  // ETH as SPL (deploy) and its checks (verify) run only when asked: it replaces the bridge's WETHToken.
  eth?: boolean;
  // deploy and rollback send only when this is true (the CLI's --send): without it they run every check, print the plan, the balance and the
  // estimates, and send nothing.
  send?: boolean;
  readRent: () => Promise<bigint>;
  readMetadataRent: () => Promise<bigint>;
  // The live ERC20SPLFactory the registry lists for this chain: the config's romeSplFactory must be it.
  readRegistryFactory: () => Promise<Address>;
  // How long a step's effect may take to show on the read-back, and how often to look.
  waitMs?: number;
  pollMs?: number;
}

export function loadForeignOutput(path: string): ForeignOutput {
  if (!existsSync(path)) throw new Error(`${path} does not exist: run deploy first`);
  return JSON.parse(readFileSync(path, "utf8")) as ForeignOutput;
}

const ethKey = (pub: Pub, factory: Address, abi: Artifact["abi"]) =>
  pub.readContract({ address: factory, abi, functionName: "tokenKey", args: [0, ZERO] }) as Promise<Hex>;

function session(pub: Pub, wallet: Wallet | undefined, f: Artifact, o: ForeignOptions, out: ForeignOutput) {
  const persist = () => {
    if (!o.outPath) return;
    mkdirSync(dirname(o.outPath), { recursive: true });
    writeFileSync(o.outPath, `${JSON.stringify(out, null, 2)}\n`);
  };
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const until = async (name: string, isDone: () => Promise<boolean>) => {
    const deadline = Date.now() + (o.waitMs ?? 120_000);
    while (!(await isDone())) {
      if (Date.now() > deadline) throw new Error(`${name}: sent, but its effect did not show on the read-back in time; run again to resume`);
      await sleep(o.pollMs ?? 3_000);
    }
  };
  const w = (): Wallet => {
    if (!wallet) throw new Error("this command sends: DEPLOYER_PRIVATE_KEY is required in the env file");
    return wallet;
  };
  const opts = async () => ({
    ...(o.gasLimit === undefined ? {} : { gas: o.gasLimit }),
    ...(o.legacyTx ? { type: "legacy" as const, gasPrice: await pub.getGasPrice() } : {}),
  });
  const settle = async (name: string, hash: Hex) => {
    // "latest" only: the Rome proxy rejects the finalized and safe tags.
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 600_000 });
    if (r.status !== "success") throw new Error(`${name} reverted in ${hash}`);
    out.txs[name] = hash;
    out.gasUsed[name] = r.gasUsed.toString();
    o.log(`${name}: gas used ${r.gasUsed}`);
    return r;
  };
  // A write that is skipped when its effect is already there, and waited on until it shows.
  const step = async (name: string, isDone: () => Promise<boolean>, to: Address, abi: Artifact["abi"], fn: string, args: unknown[]) => {
    if (await isDone()) return o.log(`${name}: already done, skipped`);
    const hash = await w().writeContract({ address: to, abi, functionName: fn, args, ...(await opts()) });
    await settle(name, hash);
    persist();
    await until(name, isDone);
  };
  const rd = <T>(address: Address, abi: Artifact["abi"], functionName: string, args: unknown[] = []) =>
    pub.readContract({ address, abi, functionName, args }) as Promise<T>;
  return { persist, until, w, opts, settle, step, rd, abi: f.abi };
}

// An output file belongs to one chain, admin, bridge and Rome factory: every command checks it before it reads or sends.
function assertOutputMatches(out: ForeignOutput, chainId: number, cfg: ForeignConfig, path: string | undefined): void {
  if (out.chainId !== chainId || !same(out.admin, cfg.admin) || !same(out.bridge, cfg.bridge) || !same(out.romeSplFactory, cfg.romeSplFactory)) {
    throw new Error(`${path ?? "the output file"} belongs to another chain, admin or bridge${path ? "; use a new --out" : ""}`);
  }
}

function freshOutput(chainId: number, cfg: ForeignConfig, o: ForeignOptions): ForeignOutput {
  const fresh: ForeignOutput = { schema: 1, chainId, admin: cfg.admin, bridge: cfg.bridge, romeSplFactory: cfg.romeSplFactory, txs: {}, gasUsed: {} };
  if (!o.outPath || !existsSync(o.outPath)) return fresh;
  const prev = loadForeignOutput(o.outPath);
  assertOutputMatches(prev, chainId, cfg, o.outPath);
  return prev;
}

// ---- the plan: what a dry run prints and a send checks first -----------------------------------------------------------------------
// One transaction a run. The steps after the factory depend on what the step before them did (the factory's address, the adapter the begin call makes),
// so a dry run cannot estimate them all: it plans and estimates the NEXT transaction, and --send sends exactly that one, after checking that the key's
// balance covers its full cost plus a margin. Run again (a dry run first) for the step after it.

// The margin on the cost bound (the estimate, or the --gas-limit): the gas price and the estimate can move between the dry run and the send.
export const BALANCE_MARGIN_PERCENT = 120n;

// What a send is, byte for byte: who sends it on which chain, to whom (null for a creation), with what data and value.
interface Payload { chainId: number; from: Address; to: Address | null; data: Hex; value: bigint }

// The hash of a payload: what a dry run records and a send compares with the fresh plan's.
export function hashPayload(p: { chainId: number; from: string; to: string | null; data: string; value: string | bigint }): Hex {
  return keccak256(toHex(JSON.stringify([p.chainId, p.from.toLowerCase(), p.to === null ? null : p.to.toLowerCase(), p.data.toLowerCase(), String(p.value)])));
}

// What the dry run records in the output file for the next transaction.
export interface PlannedTx {
  name: string;
  chainId: number;
  from: Address;
  to: Address | null;
  data: Hex;
  value: string;
  hash: Hex;
  // The node's estimate, when it gave one.
  estimate?: string;
  // How the payload was simulated: the node's estimate, else an eth_call of the exact payload, else not at all.
  simulation: "estimate" | "eth_call" | "failed";
}

// The result of simulating one payload. The node's estimate is asked first. Rome's proxy can refuse eth_estimateGas for a large atomic creation (around 1.25M gas and up) that a
// send still fits (around 1.35M): only then is the exact payload run as an eth_call (with the --gas-limit as its gas, when one is named), and an eth_call that fails is a failed
// simulation whatever else is named. A --gas-limit alone is never a simulation.
// On a Rome chain an eth_call of a CREATION answers ok even when the creation would revert, so for a creation there the node's estimate is the only simulation: when it fails,
// no eth_call is tried, and no --gas-limit is accepted (a creation is the factory deploy, and a limit nobody simulated is what the send would use).
interface Sim { how: "estimate" | "eth_call" | "failed"; gas?: bigint; estimateError?: string; callError?: string; romeCreation?: boolean }

// A creation on a Rome chain. Rome is asked of the node (rome-chain.ts), never read from a list of ids, and an undecided chain counts as Rome (fail closed).
const isRomeCreation = async (pub: Pub, tx: Payload): Promise<boolean> => tx.to === null && (await treatAsRome(pub));

// The one rule of rome-chain.ts, for the factory creation.
async function refuseGasLimitForFactory(pub: Pub, name: string, tx: Payload, o: ForeignOptions): Promise<void> {
  if (tx.to === null && o.gasLimit !== undefined) refuseGasLimitForRomeCreation(name, tx.chainId, o.gasLimit, await treatAsRome(pub));
}

const shortMessage = (e: unknown): string => (e instanceof Error ? (e as { shortMessage?: string }).shortMessage ?? e.message : String(e)).split("\n")[0] ?? "failed";

async function simulate(pub: Pub, tx: Payload, gasLimit: bigint | undefined): Promise<Sim> {
  const base = { account: tx.from, ...(tx.to === null ? {} : { to: tx.to }), data: tx.data, ...(tx.value > 0n ? { value: tx.value } : {}) };
  let estimateError: string;
  try {
    return { how: "estimate", gas: await pub.estimateGas(base as never) };
  } catch (e) {
    estimateError = shortMessage(e);
  }
  if (await isRomeCreation(pub, tx)) return { how: "failed", estimateError, romeCreation: true };
  try {
    await pub.call({ ...base, ...(gasLimit === undefined ? {} : { gas: gasLimit }) } as never);
    return { how: "eth_call", estimateError };
  } catch (e) {
    return { how: "failed", estimateError, callError: shortMessage(e) };
  }
}

interface PlanRow { text: string; tx?: Payload; sim?: Sim }

// The row of a transaction still to do, with how it simulated.
function simText(name: string, sim: Sim, what = "to do"): string {
  if (sim.how === "estimate") return `${name}: ${what}, estimated ${sim.gas} gas`;
  if (sim.how === "eth_call") return `${name}: ${what}, but its estimate fails (${sim.estimateError}); the exact call simulates (eth_call) ok: a send then needs --gas-limit`;
  if (sim.romeCreation) return `${name}: ${what}, but its estimate fails (${sim.estimateError}) and on a Rome chain an eth_call of a creation is no simulation (it answers ok even if the creation would revert): nothing can be sent, and --gas-limit is refused for it; the node's estimate must answer`;
  return `${name}: ${what}, but its estimate fails (${sim.estimateError}) and its eth_call simulation fails (${sim.callError}): nothing can be sent`;
}

// One write: "already done", or "to do" with its payload and how the node simulates it from the key.
async function planCall(pub: Pub, who: Address, chainId: number, name: string, isDone: () => Promise<boolean>, to: Address, abi: Artifact["abi"], fn: string, args: unknown[], gasLimit: bigint | undefined): Promise<PlanRow & { done: boolean }> {
  if (await isDone()) return { text: `${name}: already done`, done: true };
  const tx: Payload = { chainId, from: who, to, data: encodeFunctionData({ abi, functionName: fn, args } as never), value: 0n };
  const sim = await simulate(pub, tx, gasLimit);
  return { text: simText(name, sim), tx, sim, done: false };
}

const record = (name: string, row: PlanRow): PlannedTx => {
  const tx = row.tx as Payload;
  const sim = row.sim as Sim;
  return {
    name, chainId: tx.chainId, from: tx.from, to: tx.to, data: tx.data, value: tx.value.toString(), hash: hashPayload(tx),
    ...(sim.gas === undefined ? {} : { estimate: sim.gas.toString() }), simulation: sim.how,
  };
};

// The gate of a send: the transaction a fresh plan builds must be the one a dry run recorded, byte for byte (the hash is recomputed from the recorded fields, so an edited file
// does not pass), and it must simulate now. Throws, naming why, before anything is sent.
async function gateSend(pub: Pub, name: string, row: PlanRow, saved: PlannedTx | undefined, o: ForeignOptions): Promise<void> {
  const tx = row.tx as Payload;
  const sim = row.sim as Sim;
  if (!saved) {
    throw new Error(`${name}: no dry run of this transaction is recorded in the output file: run it without --send first (the dry run records the exact payload), then add --send; nothing sent`);
  }
  const fresh = hashPayload(tx);
  let recorded: boolean;
  try {
    recorded = saved.name === name && saved.hash === fresh && hashPayload(saved) === fresh;
  } catch {
    recorded = false;
  }
  if (!recorded) {
    throw new Error(`${name}: the transaction a fresh plan builds (payload hash ${fresh}) is not the one the dry run recorded (${saved.name}, ${String(saved.hash)}): something changed since it. Run the dry run again, review it, then send; nothing sent`);
  }
  await refuseGasLimitForFactory(pub, name, tx, o);
  if (sim.romeCreation) {
    throw new Error(`${name}: not simulated successfully: the node's estimate fails (${sim.estimateError}), and on a Rome chain an eth_call of a creation is no simulation (it answers ok even when the creation would revert). --gas-limit is refused for a creation on a Rome chain: the node's estimate must answer; nothing sent`);
  }
  if (sim.how === "failed") {
    throw new Error(`${name}: not simulated successfully: the node's estimate fails (${sim.estimateError}) and so does an eth_call of the exact payload (${sim.callError}). A --gas-limit never stands in for a simulation; fix the cause; nothing sent`);
  }
  if (sim.how === "eth_call" && o.gasLimit === undefined) {
    throw new Error(`${name}: the node's estimate fails (${sim.estimateError}), though an eth_call of the exact payload succeeds, so name the gas with --gas-limit (the call was simulated with it, and the balance is checked against it); nothing sent`);
  }
}

// The fee the send will set, which is what the balance gate prices the cost at: Rome charges the FULL maxFeePerGas of a type-2 transaction (no refund of the unused part; known Rome EVM
// behaviour), so eth_gasPrice would understate it. A type-2 send leaves the fees to the wallet client, so this asks for the same estimate it makes
// (maxFeePerGas); a chain without a base fee is sent as legacy, and --legacy-tx sets gasPrice itself.
async function sendFee(pub: Pub, o: ForeignOptions): Promise<{ perGas: bigint; what: string }> {
  if (o.legacyTx) return { perGas: await pub.getGasPrice(), what: "the gasPrice of the --legacy-tx send" };
  try {
    return { perGas: (await pub.estimateFeesPerGas()).maxFeePerGas, what: "the maxFeePerGas of the type-2 send (Rome charges it in full)" };
  } catch {
    return { perGas: (await pub.estimateFeesPerGas({ type: "legacy" })).gasPrice, what: "the gasPrice of the send (the chain has no base fee, so it is sent as legacy)" };
  }
}

// Prints the plan with the balance and the cost of the ONE transaction this run would send. A send refuses unless the gate passes (a recorded dry run of the same payload, a simulation that
// succeeds now) and the balance covers the cost bound (the estimate, or the --gas-limit the caller names) at the gas price plus the margin.
async function reportPlan(pub: Pub, who: Address, rows: PlanRow[], tx: { name: string; row: PlanRow } | undefined, send: boolean, o: ForeignOptions, saved?: PlannedTx): Promise<void> {
  const [balance, fee] = await Promise.all([pub.getBalance({ address: who }), sendFee(pub, o)]);
  const gasPrice = fee.perGas;
  const bound = tx ? (o.gasLimit ?? tx.row.sim?.gas) : undefined;
  const need = bound === undefined ? 0n : (bound * gasPrice * BALANCE_MARGIN_PERCENT) / 100n;
  const covered = balance >= need;
  const lines = [send ? "plan:" : "plan (a dry run: nothing is sent):", ...rows.map((r) => `  ${r.text}`)];
  if (tx) {
    const how = bound === undefined ? "no estimate" : o.gasLimit !== undefined ? `the --gas-limit ${bound}` : `the estimate ${bound}`;
    lines.push(`this run sends ${send ? "" : "(with --send) "}only ${tx.name}. Cost bound: ${how} gas at ${gasPrice} wei a gas (${fee.what}) plus 20% = ${need} wei`);
  }
  lines.push(`balance of ${who}: ${balance} wei${tx && bound !== undefined ? ` (${covered ? "covers" : "does NOT cover"} that)` : ""}`);
  o.log(lines.join("\n"));
  if (!tx) {
    o.log("nothing to send.");
    return;
  }
  if (send) {
    await gateSend(pub, tx.name, tx.row, saved, o);
    if (bound === undefined) throw new Error(`${tx.name}: no cost bound: nothing sent`);
    if (!covered) throw new Error(`the balance of ${who} (${balance} wei) does not cover the ${need} wei ${tx.name} needs (its cost bound plus 20%); nothing sent`);
  } else {
    o.log("dry run: the payload is recorded in the output file. Add --send to send that one transaction, then run deploy again (a dry run first) for the next.");
  }
}

// The step a run would send, with what it needs to be sent.
interface NextTx { name: string; row: PlanRow; run: () => Promise<void> }
interface DeployPlan { rows: PlanRow[]; next?: NextTx; note?: string }

// What deploy still has to do. The same checks as a send's, so a dry run stops where a send would. Reads only, except that the ETH salt is chosen
// and written to the output file when ownerBeginEth is first planned.
async function planDeploy(pub: Pub, wallet: Wallet, cfg: ForeignConfig, art: Artifact, o: ForeignOptions, out: ForeignOutput): Promise<DeployPlan> {
  const who = wallet.account.address;
  const s = session(pub, wallet, art, o, out);
  const rows: PlanRow[] = [];
  const later = (names: string[]) => names.forEach((n) => rows.push({ text: `${n}: to do in a later run (no estimate until the step before it exists)` }));
  const ethNames = o.eth ? ["ownerBeginEth", "metadataEth", "finishEth"] : [];
  const factory = out.factory;
  if (!factory || !hasCode(await pub.getCode({ address: factory }))) {
    const data = encodeDeployData({ abi: art.abi, bytecode: art.bytecode, args: [cfg.bridge, cfg.romeSplFactory, cfg.admin] });
    const tx: Payload = { chainId: out.chainId, from: who, to: null, data, value: 0n };
    await refuseGasLimitForFactory(pub, "factory", tx, o);
    const sim = await simulate(pub, tx, o.gasLimit);
    const row: PlanRow = { text: simText("factory", sim, "deploy"), tx, sim };
    rows.push(row);
    later(["setMintRentLamports", "setMetadataRentLamports", "setBridgeManager", ...ethNames]);
    const run = async () => {
      const runtime = (art.deployedBytecode.length - 2) / 2;
      if (runtime > EIP170_BYTES) o.log(`warning: the factory's runtime is ${runtime} bytes, over EIP-170's ${EIP170_BYTES}: the chain must allow it, or the deploy reverts`);
      const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode, args: [cfg.bridge, cfg.romeSplFactory, cfg.admin], ...(await s.opts()) });
      const r = await s.settle("factory", hash);
      if (!r.contractAddress) throw new Error("factory: no contract address in the receipt");
      out.factory = r.contractAddress;
      s.persist();
      await s.until("factory", async () => hasCode(await pub.getCode({ address: r.contractAddress as Address })));
    };
    return { rows, next: { name: "factory", row, run } };
  }
  rows.push({ text: `factory: already deployed at ${factory}` });
  const f = <T>(fn: string, args: unknown[] = []) => s.rd<T>(factory, art.abi, fn, args);
  const bridge = <T>(fn: string) => s.rd<T>(cfg.bridge, bridgeAbi as Artifact["abi"], fn);

  // The read-backs before anything moves: a wrong build stops here, not after the role moved.
  for (const [fn, want, what] of [["owner", cfg.admin, "the admin"], ["bridge", cfg.bridge, "the config's bridge"], ["romeSplFactory", cfg.romeSplFactory, "the config's romeSplFactory"]] as const) {
    const got = await f<Address>(fn);
    if (!same(got, want)) throw new Error(`factory.${fn}() is ${got}, not ${what} ${want}; stopping before the role moves`);
  }
  // Open setup stays OFF.
  if (await f<boolean>("openSetup")) throw new Error("openSetup() is true on this factory: it ships off and is switched on only as its own go; stopping");
  // No worker and no daily cap: the factory has neither. The setup fee, the fee recipients and the `uri` base are the owner's own settings, made by hand at the deploy slice, not here.

  const rent = await o.readRent();
  out.mintRentLamports = rent.toString();
  try {
    await f<bigint>("metadataRentLamports");
  } catch (e) {
    // A factory without metadataRentLamports is the one deployed before the metadata change: it cannot be set up here, a new factory is deployed instead.
    if (!isMissingFunction(e)) throw e;
    throw new Error(`the factory ${factory} has no metadataRentLamports(): it is a factory from before the adapter's metadata. This script works only with the metadata factory: deploy a new factory (without --out of the old one) instead`, { cause: e });
  }
  const metadata = await o.readMetadataRent();
  out.metadataRentLamports = metadata.toString();
  // The current bridge manager gives the factory the role.
  const manager = await bridge<Address>("bridgeManager");
  if (!same(manager, factory) && !same(manager, cfg.admin)) {
    throw new Error(`the bridge's manager is ${manager}, neither the admin nor the factory: only the current manager can hand the role over; stopping`);
  }

  let next: NextTx | undefined;
  // One write of the sequence: planned (done, or estimated) until the first that is not done, which is this run's transaction; the rest are for later runs.
  const write = async (name: string, isDone: () => Promise<boolean>, to: Address, abi: Artifact["abi"], fn: string, args: unknown[]) => {
    if (next) return void rows.push((await isDone()) ? { text: `${name}: already done` } : { text: `${name}: to do in a later run (after the step before it)` });
    const row = await planCall(pub, who, out.chainId, name, isDone, to, abi, fn, args, o.gasLimit);
    rows.push(row);
    if (!row.done) next = { name, row, run: () => s.step(name, isDone, to, abi, fn, args) };
  };
  await write("setMintRentLamports", async () => (await f<bigint>("mintRentLamports")) === rent, factory, art.abi, "setMintRentLamports", [rent]);
  await write("setMetadataRentLamports", async () => (await f<bigint>("metadataRentLamports")) === metadata, factory, art.abi, "setMetadataRentLamports", [metadata]);
  await write("setBridgeManager", async () => same(await bridge<Address>("bridgeManager"), factory), cfg.bridge, bridgeAbi as Artifact["abi"], "setBridgeManager", [factory]);

  // ETH as SPL, only with --eth (a separate step): it makes the bridge's WETHToken the adapter, which is not an ERC-20, so everything that reads ETH on Rome as an
  // ERC-20 must be ready first. Only while the bridge's WETH has no supply (old WETH cannot migrate): checked here as an early, friendly stop, and enforced by
  // finishEth itself (OldWethHasSupply), atomically with the replacement. Three calls, as a token's setup cannot be one transaction: ownerBeginEth, then
  // metadataEth (the mint's name in a wallet: its own atomic step, a raw CPI is refused in begin and in finish), then finishEth.
  const result = (note?: string): DeployPlan => ({ rows, ...(next ? { next } : note ? { note } : {}) });
  if (!o.eth) return result("ETH step skipped: run deploy --eth as its own go, once the app reads ETH as SPL");
  const key = await ethKey(pub, factory, art.abi);
  const adapterOf = () => f<Address>("adapterOf", [key]);
  const pendingOf = () => f<Address>("pending", [key]);
  const weth = await bridge<Address>("WETHToken");
  const adapter = await adapterOf();
  if (!same(adapter, ZERO)) {
    if (!same(weth, adapter)) throw new Error(`the factory's ETH adapter is ${adapter} but the bridge's WETH is ${weth}; stopping`);
    rows.push({ text: "ETH setup: already done (the factory's ETH adapter exists and is the bridge's WETH)" });
    out.ethAdapter = adapter;
    return result("ethSetup: already done, skipped");
  }
  if (next) {
    later(ethNames);
    return result();
  }
  const pending = await pendingOf();
  const begun = !same(pending, ZERO);
  const found = same(weth, ZERO) ? undefined : await wethSupply(s.rd, weth);
  if (found && found.supply !== 0n) {
    s.persist();
    throw new Error(begun
      ? `ETH step not finished: the bridge's WETH ${weth} now has a supply of ${found.supply} (read by ${found.read}). Old WETH cannot migrate: return it to L1 first, then run deploy again (the begin call is done and the run resumes from it)`
      : `ETH step not run: the bridge's WETH ${weth} has a supply of ${found.supply} (read by ${found.read}). Old WETH cannot migrate: return it to L1 first, then run deploy again (everything before this step is done)`);
  }
  if (!begun) {
    // The salt is chosen once and kept in the output file: the call a dry run estimates is the call a send sends.
    out.ethSalt ??= keccak256(toHex(crypto.getRandomValues(new Uint8Array(32))));
    s.persist();
    await write("ownerBeginEth", async () => !same(await pendingOf(), ZERO) || !same(await adapterOf(), ZERO), factory, art.abi, "ownerBeginEth", [cfg.ethWrapperSymbol, out.ethSalt, false]);
    later(["metadataEth", "finishEth"]);
    return result();
  }
  // The metadata of the pending adapter, once: skipped when its metadataCreated is already true (a resumed run).
  const named = await s.rd<boolean>(pending, adapterAbi as Artifact["abi"], "metadataCreated");
  rows.push({ text: "ownerBeginEth: already done" });
  await write("metadataEth", async () => s.rd<boolean>(pending, adapterAbi as Artifact["abi"], "metadataCreated"), factory, art.abi, "metadataEth", []);
  if (!named) later(["finishEth"]);
  else await write("finishEth", async () => !same(await adapterOf(), ZERO) && same(await bridge<Address>("WETHToken"), await adapterOf()), factory, art.abi, "finishEth", []);
  return result();
}

export interface DeployResult {
  out: ForeignOutput;
  // The transaction this run sent (a send), or the one it would send (a dry run); absent when nothing is left to do.
  step?: string;
  sent: boolean;
}

// One step of deploy: the next transaction is planned and estimated, and with send it is the only one sent, after the balance check; every run is a fresh plan.
export async function deployForeign(pub: Pub, wallet: Wallet, cfg: ForeignConfig, factoryArt: Artifact, o: ForeignOptions): Promise<DeployResult> {
  if (!same(cfg.admin, wallet.account.address)) {
    throw new Error("the key in the env file is not the admin in the config: the admin is the factory's owner and the bridge manager that hands the role over");
  }
  if (!hasCode(await pub.getCode({ address: cfg.bridge }))) throw new Error("the bridge address has no code on this chain");
  // Rome's own SPL factory: it must have code and be the registry's live one before anything is deployed or handed over.
  if (!hasCode(await pub.getCode({ address: cfg.romeSplFactory }))) {
    throw new Error(`romeSplFactory ${cfg.romeSplFactory} has no code on this chain: a wrong address would make every setup fail after it spent the cap and the rent; stopping`);
  }
  const live = await o.readRegistryFactory();
  o.log(`romeSplFactory: config ${cfg.romeSplFactory}, registry's live ERC20SPLFactory ${live}`);
  if (!same(live, cfg.romeSplFactory)) {
    throw new Error(`romeSplFactory ${cfg.romeSplFactory} is not the registry's live ERC20SPLFactory ${live}; stopping before the role moves`);
  }
  const send = o.send === true;
  // The output file is how one run hands the next its factory and its salt: a send without one would lose both.
  if (send && !o.outPath) throw new Error("deploy sends one transaction a run and needs --out: the output file carries the factory and the ETH salt to the next run");
  const out = freshOutput(await pub.getChainId(), cfg, o);
  // What the last dry run recorded: a send compares the fresh plan with it. It is used once: whatever this run does, the next send needs its own dry run.
  const saved = out.plan;
  const plan = await planDeploy(pub, wallet, cfg, factoryArt, o, out);
  const s = session(pub, wallet, factoryArt, o, out);
  await reportPlan(pub, wallet.account.address, plan.rows, plan.next ? { name: plan.next.name, row: plan.next.row } : undefined, send, o, saved);
  if (plan.note) o.log(plan.note);
  if (!plan.next) {
    delete out.plan;
    if (send || saved) s.persist();
    if (out.ethAdapter) o.log(`ETH adapter ${out.ethAdapter}`);
    return { out, sent: false };
  }
  if (!send) {
    // The dry run records the exact payload of the transaction a send would make, its hash and its estimate.
    out.plan = record(plan.next.name, plan.next.row);
    s.persist();
    return { out, step: plan.next.name, sent: false };
  }
  await plan.next.run();
  delete out.plan;
  s.persist();
  o.log(`${plan.next.name}: done. Run deploy again (a dry run first) for the next step; when it says nothing to send, run verify.`);
  return { out, step: plan.next.name, sent: true };
}

export interface Row { check: string; got: string; want: string; ok: boolean }

// Read only. Every row must match; the caller exits non-zero otherwise.
export async function verifyForeign(pub: Pub, cfg: ForeignConfig, out: ForeignOutput, factoryArt: Artifact, o: ForeignOptions, expectOpenSetup = false): Promise<Row[]> {
  if (!out.factory) throw new Error("the output file has no factory: run deploy first");
  assertOutputMatches(out, await pub.getChainId(), cfg, undefined);
  const factory = out.factory;
  const s = session(pub, undefined, factoryArt, o, out);
  const f = <T>(fn: string, args: unknown[] = []) => s.rd<T>(factory, factoryArt.abi, fn, args);
  const b = <T>(fn: string) => s.rd<T>(cfg.bridge, bridgeAbi as Artifact["abi"], fn);
  const rows: Row[] = [];
  const add = (check: string, got: unknown, want: unknown) => {
    const g = String(got);
    const w = String(want);
    rows.push({ check, got: g, want: w, ok: g.toLowerCase() === w.toLowerCase() });
  };
  add("bridge.bridgeManager() is the factory", await b<Address>("bridgeManager"), factory);
  add("factory.bridge()", await f<Address>("bridge"), cfg.bridge);
  add("factory.romeSplFactory()", await f<Address>("romeSplFactory"), cfg.romeSplFactory);
  add("factory.owner() is the admin", await f<Address>("owner"), cfg.admin);
  add(`factory.openSetup() is ${expectOpenSetup ? "on" : "off"}`, await f<boolean>("openSetup"), expectOpenSetup);
  add("factory.mintRentLamports() is the chain's current rent", await f<bigint>("mintRentLamports"), await o.readRent());
  // The factory deployed before the adapter's metadata has no metadataRentLamports: its row is skipped, the rest still verify.
  let metadataRent: bigint | undefined;
  try {
    metadataRent = await f<bigint>("metadataRentLamports");
  } catch (e) {
    if (!isMissingFunction(e)) throw e;
  }
  if (metadataRent === undefined) {
    rows.push({ check: "factory.metadataRentLamports() is the chain's current metadata cost", got: "skipped", want: "skipped: this factory is from before the adapter's metadata and has no such function", ok: true });
  } else {
    add("factory.metadataRentLamports() is the chain's current metadata cost (rent(607) + the METADATA_CREATE_FEE_LAMPORTS setting)", metadataRent, await o.readMetadataRent());
  }
  if (o.eth) {
    const key = await ethKey(pub, factory, factoryArt.abi);
    const adapter = await f<Address>("adapterOf", [key]);
    add("ETH: bridge.WETHToken() is the factory's ETH adapter", await b<Address>("WETHToken"), adapter);
    add("ETH: the adapter is not zero", !same(adapter, ZERO), true);
    if (!same(adapter, ZERO)) {
      add("ETH: factory.isAdapter()", await f<boolean>("isAdapter", [adapter]), true);
      const t = (fn: string) => s.rd<unknown>(adapter, tokenAbi as Artifact["abi"], fn);
      add("ETH: adapter name", await t("name"), "Ether");
      add("ETH: adapter symbol", await t("symbol"), "ETH");
      add("ETH: adapter decimals", await t("decimals"), 18);
    }
  }
  o.log(rows.map((r) => `${r.ok ? "ok  " : "FAIL"} ${r.check}: ${r.got}${r.ok ? "" : ` (want ${r.want})`}`).join("\n"));
  return rows;
}

// The owner gives the role back to the admin in one call, then the role is read back.
export async function rollbackForeign(pub: Pub, wallet: Wallet, cfg: ForeignConfig, out: ForeignOutput, factoryArt: Artifact, o: ForeignOptions): Promise<void> {
  if (!out.factory) throw new Error("the output file has no factory: nothing to roll back");
  assertOutputMatches(out, await pub.getChainId(), cfg, undefined);
  const factory = out.factory;
  const s = session(pub, wallet, factoryArt, o, out);
  const ownBridge = await s.rd<Address>(factory, factoryArt.abi, "bridge");
  if (!same(ownBridge, cfg.bridge)) throw new Error(`the factory's bridge is ${ownBridge}, not the config's ${cfg.bridge}: it would give the role back on another bridge; stopping`);
  const owner = await s.rd<Address>(factory, factoryArt.abi, "owner");
  if (!same(owner, wallet.account.address)) throw new Error(`the key is not the factory's owner (${owner}): only the owner can hand the role back`);
  const manager = () => s.rd<Address>(cfg.bridge, bridgeAbi as Artifact["abi"], "bridgeManager");
  const isDone = async () => same(await manager(), cfg.admin);
  const row = await planCall(pub, wallet.account.address, out.chainId, "rollbackSetBridgeManager", isDone, factory, factoryArt.abi, "setBridgeManager", [cfg.admin], o.gasLimit);
  const saved = out.plan;
  await reportPlan(pub, wallet.account.address, [row], row.done ? undefined : { name: "rollbackSetBridgeManager", row }, o.send === true, o, saved);
  if (o.send !== true) {
    // A dry run records the exact payload of the rollback transaction in the output file (the file the deploy wrote), for the send to match.
    if (!row.done) out.plan = record("rollbackSetBridgeManager", row);
    else delete out.plan;
    if (!row.done || saved) s.persist();
    return;
  }
  await s.step("rollbackSetBridgeManager", isDone, factory, factoryArt.abi, "setBridgeManager", [cfg.admin]);
  delete out.plan;
  s.persist();
  const now = await manager();
  if (!same(now, cfg.admin)) throw new Error(`rollback failed: bridgeManager() is ${now}, want ${cfg.admin}`);
  o.log(`rolled back: bridgeManager() is the admin ${now}. WETHToken() is untouched: if ETH was set up it stays the adapter`);
}

// The factory's own limit on the metadata uri: the base plus "0x" and the adapter's 40 hex digits must fit Metaplex's 200 bytes (setUriBase reverts UriTooLong).
export const MAX_URI_BYTES = 200;
export const URI_ADDRESS_BYTES = 42;

// Refuses a base the factory would refuse, or one that is no https URL: before anything is read or sent.
export function checkUriBase(url: string): void {
  if (!/^https:\/\/\S+$/.test(url)) throw new Error("the uri base must be an https URL with no spaces, such as https://<host>/<path>/");
  const bytes = new TextEncoder().encode(url).length;
  if (bytes + URI_ADDRESS_BYTES > MAX_URI_BYTES) throw new Error(`the uri base is too long: ${bytes} bytes plus the adapter's address (${URI_ADDRESS_BYTES}) must fit ${MAX_URI_BYTES}`);
}

// The factory owner sets the base of the Metaplex metadata `uri`. It must be set before the first token is named: tokens already named
// keep the uri they were made with. A dry run (send false) reads the factory, simulates the call from the key and sends nothing. A send reads uriBase back.
// Returns "already" (nothing to do), "dry-run" or "set".
export async function setUriBase(pub: Pub, wallet: Wallet, cfg: ForeignConfig, out: ForeignOutput, factoryArt: Artifact, o: ForeignOptions, url: string, send: boolean): Promise<"already" | "dry-run" | "set"> {
  checkUriBase(url);
  if (!out.factory) throw new Error("the output file has no factory: run deploy first");
  assertOutputMatches(out, await pub.getChainId(), cfg, undefined);
  const factory = out.factory;
  const rd = <T>(functionName: string) => pub.readContract({ address: factory, abi: factoryArt.abi, functionName, args: [] }) as Promise<T>;
  const ownBridge = await rd<Address>("bridge");
  if (!same(ownBridge, cfg.bridge)) throw new Error(`the factory's bridge is ${ownBridge}, not the config's ${cfg.bridge}: stopping`);
  const owner = await rd<Address>("owner");
  if (!same(owner, wallet.account.address)) throw new Error(`the key is not the factory's owner (${owner}): only the owner can set the uri base`);
  const current = await rd<string>("uriBase");
  o.log(`uriBase() is now ${current === "" ? "empty" : current}; to set: ${url}`);
  if (current === url) {
    o.log("uriBase() is already that value: nothing to send");
    return "already";
  }
  await pub.simulateContract({ account: wallet.account.address, address: factory, abi: factoryArt.abi, functionName: "setUriBase", args: [url] });
  o.log("simulation of setUriBase from the key (eth_call): ok");
  if (!send) {
    o.log("dry run: nothing sent. Add --send to send it.");
    return "dry-run";
  }
  const hash = await wallet.writeContract({ address: factory, abi: factoryArt.abi, functionName: "setUriBase", args: [url], ...(o.gasLimit === undefined ? {} : { gas: o.gasLimit }), ...(o.legacyTx ? { type: "legacy" as const, gasPrice: await pub.getGasPrice() } : {}) });
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 600_000 });
  if (r.status !== "success") throw new Error(`setUriBase reverted in ${hash}`);
  o.log(`setUriBase: gas used ${r.gasUsed}`);
  // The Rome proxy and RPCs lag: look again until the value shows.
  const deadline = Date.now() + (o.waitMs ?? 120_000);
  let now = await rd<string>("uriBase");
  while (now !== url && Date.now() < deadline) {
    await new Promise((res) => setTimeout(res, o.pollMs ?? 3_000));
    now = await rd<string>("uriBase");
  }
  if (now !== url) throw new Error(`setUriBase: sent (${hash}), but uriBase() did not show ${url} on the read-back in time (it reads ${now === "" ? "empty" : now}); read it again before anything else`);
  o.log(`uriBase() reads back ${now}`);
  return "set";
}
