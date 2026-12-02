// Everything the Solana lane does on chain, through rome-sdk-ts. Every transaction is a v1 transaction (the SDK's
// submitRomeTxV1 and submitSolanaInstructionsV1): no legacy, no v0, no lookup table. Loaded only after a Solana wallet
// connects, because it pulls in web3.js and the SDK.
import { Connection, PublicKey, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { AccountLayout, NATIVE_MINT, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createCloseAccountInstruction, createSyncNativeInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  buildFundLeg, submitRomeTxV1,
  submitSolanaInstructionsV1, syntheticAddress, type LaneSigner,
} from "@rome-protocol/sdk";
import { loadChains } from "../app/api";
import { chosenRomeId, romeChainOf, romeNodeOf } from "../app/rome";
import { networkOf, walletChainOf } from "../app/network";
import { activeSolanaWallet } from "./solana";
import { hookedSigner, walletLaneSigner, type WalletSigner } from "./signer";
import { readWalletSwitches } from "./guards";
import { maybeLanded, OneSignatureUnavailable, RowError } from "./errors";
import type { StepHooks } from "./hooks";
import { SOLANA_READ_MS, boundedFetch } from "./bounded";

export interface LaneCtx {
  connection: Connection;
  signer: LaneSigner & Partial<Pick<WalletSigner, "signWire">>;
  /** Rome's EVM program on Solana. */
  programId: string;
  chainId: number;
  proxyUrl: string;
  fetchImpl?: typeof fetch;
  /** The wallet-guards switch was on when this context was built (guards.ts): the wallet's known-safe rewrites are accepted and our transactions carry a 1-lamport priority fee. */
  walletGuards?: boolean;
  /** The wallet-fixes switch was on (with the guards on too) when this context was built: a transaction whose blockhash died is asked again only when it was never seen, the wSOL account the action's own wrap emptied is closed, and a wallet that refuses a request within 15 s is asked once more with the identical bytes (signer.ts). */
  walletFixes?: boolean;
}

/** A connection to our own Solana endpoint where every read ends: one that never answers is given up after a bound (the SDK's blockhash, send and status reads go through it too). */
export function solanaConnection(url: string, f: typeof fetch = (input, init) => fetch(input, init)): Connection {
  return new Connection(url, { commitment: "confirmed", fetch: boundedFetch(f, SOLANA_READ_MS) as never });
}

/**
 * The connected wallet, with a connection to our own Solana endpoint through this site's forwarder. With `hooks`, the wallet's signer tells the page before
 * each request it makes of the wallet and when the transaction is signed (the page's "Confirm in your wallet").
 */
export async function buildLaneCtx(hooks?: StepHooks): Promise<LaneCtx> {
  const current = activeSolanaWallet();
  if (!current) throw new RowError("A21");
  // The chain id, the cluster, the proxy and the program the wallet signs for come from the chosen Rome chain's own entry in the API's chain list (the registry), the same list the page already loaded.
  // The switch is read in parallel with the chain list (it never throws, and a read that does not answer in time is off). The chain list is read once and kept, so after the first
  // context the switch read, one request to /v1/switches each time, is the only network wait of this function; a read-only caller waits for it too.
  const switches = readWalletSwitches();
  const chains = await loadChains();
  const { romeChainId, solana } = networkOf(chains, chosenRomeId());
  const node = romeNodeOf(romeChainOf(chains, chosenRomeId()));
  if (romeChainId === null || solana === null || node === null) throw new RowError("E13");
  const { guards: walletGuards, fixes } = await switches;
  // The fixes ride on the guards' send path (our own signed-wire send), so they apply only with the guards on.
  const walletFixes = walletGuards && fixes;
  return {
    connection: solanaConnection(`${window.location.origin}/rpc/solana`),
    signer: ((signer) => (hooks ? hookedSigner(signer, hooks) : signer))(walletLaneSigner(current.wallet, current.address, walletChainOf(solana.cluster), { guards: walletGuards, ...(walletFixes ? { fixes: true, ...(hooks ? { onReask: () => hooks.walletAsked(false, true) } : {}) } : {}) })),
    ...(walletGuards ? { walletGuards } : {}),
    ...(walletFixes ? { walletFixes } : {}),
    programId: node.programId,
    chainId: romeChainId,
    proxyUrl: node.proxyUrl,
  };
}

/** What the SDK needs for a call through the proxy; its reads of the proxy are bounded, so a proxy that does not answer ends the step with an error. */
const deps = (c: LaneCtx) => ({ connection: c.connection, proxyUrl: c.proxyUrl, programId: c.programId, chainId: c.chainId, signer: c.signer, fetchImpl: boundedFetch(c.fetchImpl ?? fetch) });

/** A token account's balance; an account that does not exist yet holds nothing. */
async function balanceOf(c: LaneCtx, account: PublicKey): Promise<bigint> {
  try {
    return BigInt((await c.connection.getTokenAccountBalance(account)).value.amount);
  } catch (e) {
    if (/could not find account|invalid param|not found/i.test(e instanceof Error ? e.message : "")) return 0n;
    throw e;
  }
}

const programOfMint = new Map<string, PublicKey>();

/** The token program that owns a mint: the classic one or Token-2022. Asked once per mint; a mint not found is taken as classic and not remembered. */
async function tokenProgramOf(c: LaneCtx, mint: PublicKey): Promise<PublicKey> {
  if (mint.equals(NATIVE_MINT)) return TOKEN_PROGRAM_ID;
  const key = mint.toBase58();
  const known = programOfMint.get(key);
  if (known) return known;
  const owner = (await c.connection.getAccountInfo(mint))?.owner;
  if (!owner) return TOKEN_PROGRAM_ID;
  programOfMint.set(key, owner);
  return owner;
}

/** What the connected wallet holds of a token, found under the mint's own token program. */
export async function readWalletBalance(c: LaneCtx, mint: string): Promise<bigint> {
  const m = new PublicKey(mint);
  return balanceOf(c, getAssociatedTokenAddressSync(m, c.signer.payer, true, await tokenProgramOf(c, m)));
}

/** What a wallet keeps back from its own SOL when the SOL is counted as spendable: fees, and the rent of any token account the steps make. */
export const SOL_FEE_RESERVE = 10_000_000n;

/**
 * The wallet's own SOL that a send of wrapped SOL can use: the send wraps what the token account is short of, so the wallet's SOL
 * counts, less a small reserve. Added to the wallet's wrapped-SOL token account (the API's figure for the Solana wallet).
 */
export async function readOwnSol(c: LaneCtx): Promise<bigint> {
  const lamports = BigInt(await c.connection.getBalance(c.signer.payer));
  return lamports > SOL_FEE_RESERVE ? lamports - SOL_FEE_RESERVE : 0n;
}

/** What the wallet holds in SOL, as it holds it (lamports): what the Add a token card compares with the cost of a setup. */
export async function readSolBalance(c: LaneCtx): Promise<bigint> {
  return BigInt(await c.connection.getBalance(c.signer.payer));
}

/** Whether a Solana account exists: what a step's skipIf read asks. */
export async function accountExists(c: LaneCtx, account: string): Promise<boolean> {
  return (await c.connection.getAccountInfo(new PublicKey(account))) !== null;
}

/** With a hash but no receipt yet, any step may well have landed, so it is not called a failure: the bridge send (`send`) is said as on its way, any other step says where to look. */
function mustSucceed(result: { hash?: string; receipt: { status?: string } | null }, what: string, send = false): void {
  if (!result.receipt && result.hash) throw maybeLanded(result.hash, send);
  if (result.receipt?.status !== "0x1") throw new RowError("A15", {}, result.hash ? `${result.hash} · receipt status ${String(result.receipt?.status ?? "none")}` : null);
}

/** SOL the wallet must wrap into its own wrapped-SOL token account so that `amount` is there: nothing when it already holds that much. */
function wrapSolInstructions(wallet: PublicKey, ata: PublicKey, lamports: bigint): TransactionInstruction[] {
  return [
    createAssociatedTokenAccountIdempotentInstruction(wallet, ata, wallet, NATIVE_MINT),
    SystemProgram.transfer({ fromPubkey: wallet, toPubkey: ata, lamports }),
    createSyncNativeInstruction(ata),
  ];
}

/**
 * Whether the wallet's wrapped-SOL account can be closed after the move: it is absent, or it holds nothing and no lamports beyond its rent that a sync would count. The close is
 * decided only from reads made before the send. (SPL Token also closes a native account that still holds a balance and pays all of it to the destination, here the wallet, so wrapped SOL that
 * arrives during the approval window would be unwrapped to the wallet, not lost.) An account that cannot be read or decoded is not closed.
 */
async function wsolAccountIsClean(c: LaneCtx, ata: PublicKey): Promise<boolean> {
  try {
    const info = await c.connection.getAccountInfo(ata);
    if (info === null) return true;
    const data = new Uint8Array(info.data);
    if (data.length < AccountLayout.span) return false;
    const account = AccountLayout.decode(data.subarray(0, AccountLayout.span));
    if (account.amount !== 0n || !account.isNativeOption) return false;
    return BigInt(info.lamports) === account.isNative;
  } catch {
    return false;
  }
}

/** The fund-in's instructions, and the close of the wallet's wrapped-SOL account when `planClose` and the action's own wrap is what fills it (nothing held before, a wrap made, the account clean). */
async function fundInPlan(c: LaneCtx, t: { mint: string; amount: bigint; tokenProgram?: string; wrapSol?: boolean }, planClose: boolean): Promise<{ instructions: TransactionInstruction[]; close: TransactionInstruction[] }> {
  if (t.amount <= 0n) throw new RowError("A45a");
  const wallet = c.signer.payer;
  const mint = new PublicKey(t.mint);
  const wrap: TransactionInstruction[] = [];
  const close: TransactionInstruction[] = [];
  if (t.wrapSol) {
    const held = await readWalletBalance(c, t.mint);
    const short = t.amount - held;
    const ata = getAssociatedTokenAddressSync(NATIVE_MINT, wallet);
    if (short > 0n) wrap.push(...wrapSolInstructions(wallet, ata, short));
    if (planClose && held === 0n && short > 0n && await wsolAccountIsClean(c, ata)) close.push(createCloseAccountInstruction(ata, wallet, wallet));
  }
  const instructions = buildFundLeg({
    programId: c.programId, chainId: c.chainId, mint, amount: t.amount,
    wallet, synthetic: syntheticAddress(wallet), ...(t.tokenProgram ? { tokenProgram: new PublicKey(t.tokenProgram) } : {}),
  });
  return { instructions: [...wrap, ...instructions], close };
}

/**
 * The instructions that move `amount` of a token from the wallet into the Rome account (the fund-in): for wrapped SOL (`wrapSol`) the wallet first wraps what its
 * token account is short of, then the ATA create and ActivateAta. Read only: nothing is sent. Sent alone by runSolanaStep (which also closes the emptied wrapped-SOL account, with the wallet-fixes switch on), or ahead of a call in its own transaction (fold.ts).
 * Never closes anything: the close belongs to a fund move sent alone (runSolanaStep), since a folded top-up is followed by the call that spends the wrapped SOL.
 */
export async function fundInInstructions(c: LaneCtx, t: { mint: string; amount: bigint; tokenProgram?: string; wrapSol?: boolean }): Promise<TransactionInstruction[]> {
  return (await fundInPlan(c, t, false)).instructions;
}

/** Plain instructions as one v1 transaction: the SDK's send, or with the wallet guards on our own (oneSignature.ts, loaded only then). */
async function submitInstructions(c: LaneCtx, instructions: TransactionInstruction[], sdkSend: () => Promise<unknown>): Promise<void> {
  if (!c.walletGuards) { await sdkSend(); return; }
  await (await import("./oneSignature")).submitInstructions(c, instructions);
}

/** What the SDK throws after the wallet signed, when Solana does not confirm the transaction in time or the submit's own answer is lost. */
const SOLANA_UNCONFIRMED = /^Solana transaction \S+ (not confirmed within|may not have been sent)/;

/** How a Solana wallet signs a Rome call: an authorization message and the transaction, or the transaction only (the API's solanaCallPath switch). */
export type SolanaCallPath = "two-signature" | "one-signature";

/**
 * A Rome call the Solana wallet signs: one atomic v1 transaction, never relayed (the call is refused instead if it does not fit). Gives back its EVM hash.
 * On the one-signature path the call is built first (`before` has run, accounts, fees, nonce and blockhash are found). The two-signature way is taken instead
 * for exactly one case, unless the wallet guards are on: the one-signature way cannot make this call (the proxy refuses to find its accounts, or the call lists more than one transaction
 * holds), which is found before anything is signed. Any other failure, in the build or after the wallet is asked, is that phase's own error and is shown as
 * it is: nothing falls back to the other path.
 */
export async function sendRomeCall(c: LaneCtx, call: { to: string; data: string; value: string }, o: { send?: boolean; path?: SolanaCallPath; before?: () => Promise<void>; fee?: { lamports: string; recipient: string } } = {}): Promise<string> {
  if (o.path === "one-signature") {
    const one = await import("./oneSignature");
    let built: Awaited<ReturnType<typeof one.prepareOneSignature>> | null = null;
    try {
      built = await one.prepareOneSignature(c, call, o.before, o.fee);
    } catch (e) {
      if (!(e instanceof OneSignatureUnavailable)) throw e;
      // The two-signature way fails on mainnet wallets after a blind signMessage: with the wallet guards on it is never offered.
      if (c.walletGuards) {
        console.warn("This call cannot be made with one signature.", e);
        throw new RowError("A45b");
      }
      console.warn("This call cannot be made with one signature; using the two-signature way.", e);
    }
    if (built) return one.sendOneSignature(c, built, { send: o.send === true });
  }
  let result: Awaited<ReturnType<typeof submitRomeTxV1>>;
  try {
    result = await submitRomeTxV1(deps(c), { to: call.to as `0x${string}`, data: call.data as `0x${string}`, value: BigInt(call.value), relayOnRefusal: false });
  } catch (e) {
    // The wallet has signed and the wire has gone out when Solana then fails to confirm it: the send may well have landed.
    if (e instanceof Error && SOLANA_UNCONFIRMED.test(e.message)) throw maybeLanded(null, o.send === true, { chain: "Solana" });
    throw e;
  }
  mustSucceed(result, "This step", o.send === true);
  return result.hash;
}

/** What the visitor chose, which a plain Solana step is held to: the token's mint, and the quote's amount in base units. */
export interface StepLimits { mint: string | null; amount: string }

export const TOKEN_PROGRAMS = [TOKEN_PROGRAM_ID.toBase58(), TOKEN_2022_PROGRAM_ID.toBase58()];

/**
 * The instructions of a step that is plain Solana instructions, built here (SOL is wrapped when the token is wrapped SOL, whatever the quote's wrapSol says) from what the quote says to build.
 * The quote cannot point it at another program, chain, wallet, token program or token, or at more than the amount chosen. Nothing is sent: runSolanaStep sends them alone, and with the Solana fold
 * on they ride ahead of a Rome call (fold.ts).
 */
async function solanaStepPlan(c: LaneCtx, params: Record<string, string | number | boolean>, limits: StepLimits, planClose: boolean): Promise<{ instructions: TransactionInstruction[]; close: TransactionInstruction[] }> {
  const wallet = c.signer.payer.toBase58();
  if (params["wallet"] !== wallet) throw new RowError("A32", { short: `${wallet.slice(0, 4)}…${wallet.slice(-4)}` });
  const op = params["op"];
  if (op !== "fund-move" && op !== "create-token-account") throw new RowError("A46");
  if (!TOKEN_PROGRAMS.includes(String(params["tokenProgram"]))) throw new RowError("A46");
  if (op === "fund-move") {
    if (params["programId"] !== c.programId || Number(params["chainId"]) !== c.chainId) throw new RowError("A45c");
    const amount = BigInt(String(params["amount"]));
    if (limits.mint === null || params["mint"] !== limits.mint || amount > BigInt(limits.amount)) throw new RowError("A45c");
    return fundInPlan(c, { mint: String(params["mint"]), amount, tokenProgram: String(params["tokenProgram"]), wrapSol: params["mint"] === NATIVE_MINT.toBase58() }, planClose);
  }
  const mint = new PublicKey(String(params["mint"]));
  const program = new PublicKey(String(params["tokenProgram"]));
  const ata = getAssociatedTokenAddressSync(mint, c.signer.payer, true, program);
  return { instructions: [createAssociatedTokenAccountIdempotentInstruction(c.signer.payer, ata, c.signer.payer, mint, program)], close: [] };
}

/** The instructions of a step that is plain Solana instructions, for the fold: never with the close of the wrapped-SOL account, since the folded call spends that wrapped SOL. */
export async function solanaStepInstructions(c: LaneCtx, params: Record<string, string | number | boolean>, limits: StepLimits): Promise<TransactionInstruction[]> {
  return (await solanaStepPlan(c, params, limits, false)).instructions;
}

/**
 * A step that is plain Solana instructions, sent on its own. A fund move of wrapped SOL, with the wallet-fixes switch on, also closes the wallet's wrapped-SOL account in the same transaction
 * (its rent back to the wallet) when the action's own wrap is what filled it: only an account that held none of the person's own wrapped SOL before the action (nothing held, nothing else in it),
 * so the move leaves it empty. An account that held the person's own wrapped SOL is never closed. Nothing is unwrapped: the move takes only what was wrapped for it.
 */
export async function runSolanaStep(c: LaneCtx, params: Record<string, string | number | boolean>, limits: StepLimits): Promise<void> {
  const plan = await solanaStepPlan(c, params, limits, c.walletFixes === true);
  const all = [...plan.instructions, ...plan.close];
  await submitInstructions(c, all, () => submitSolanaInstructionsV1(all, { connection: c.connection, signer: c.signer, ...(c.fetchImpl ? { fetchImpl: c.fetchImpl } : {}) }));
}
