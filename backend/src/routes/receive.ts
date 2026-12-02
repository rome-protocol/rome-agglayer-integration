// Receive: the steps of a Solana wallet that claims its own deposit on Rome and takes the tokens to its wallet. The claim, the move and the
// flat fee are ONE Solana v1 transaction the wallet signs once; the wallet's first token account rides in the same transaction. The shapes and limits are what was measured on
// a Rome test chain: the worst case measured, a fresh wallet with a new adapter token, is 4,056 of 4,096 bytes, 34 of 64 accounts and 915,550 of 1,350,000 CU.
import { MAX_V1_ACCOUNTS, MAX_V1_WIRE_BYTES, balanceKeyPda, deriveAuthorityPda, ownerInfoPda, pubkeyToBytes32, syntheticAddress, treasureWallet } from "@rome-protocol/sdk";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { encodeFunctionData, type Hex } from "viem";
import { HELPER_ADDRESS, helperAbi } from "./abis.js";
import { moveToWalletSteps, romeCall, tokenAccountOf, type FeeFields, type ReceivePart, type Step, type StepAccount, type StepFee, type Where } from "./steps.js";

/** The measured worst case: the wire size, the account count and the claim's call data (metadata of 224 bytes: a name and a symbol of at most 32 characters each). */
export const RECEIVE_WORST_WIRE_BYTES = 4056;
export const RECEIVE_WORST_ACCOUNTS = 34;
export const RECEIVE_WORST_CLAIM_BYTES = 2596;

/** The fee fields the move is composed with (Rome accepted them, and the 40 bytes of headroom of the worst case depend on them; a real call's fields cost 6 bytes more). */
export const PLACEHOLDER_FEE_FIELDS: FeeFields = { maxFeePerGas: "1", maxPriorityFeePerGas: "0", gasLimit: "1500000" };

/**
 * An upper bound for the wire size of the one-transaction Receive: the measured worst case, plus every byte the claim is longer than the one measured there. The claim carries the
 * token's metadata (a name and a symbol), and each 32-byte word over the worst case adds 32 bytes. A smaller claim is bounded by the worst case, never below it.
 */
export function wireBytesBound(claim: Hex): number {
  const claimBytes = (claim.length - 2) / 2;
  return RECEIVE_WORST_WIRE_BYTES + Math.max(0, claimBytes - RECEIVE_WORST_CLAIM_BYTES);
}

export interface ReceiveInput {
  rome: Where;
  /** Rome's bridge: the claim's target. */
  bridge: Hex;
  /** The claim's calldata (claimAsset), from the bridge service's proof. */
  claim: Hex;
  mint: string;
  symbol: string;
  /** What the move takes out of the wallet's Rome account, in SPL units. */
  amount: bigint;
  /** The Solana wallet, its mint's token program, and whether it already has a token account for the mint. */
  wallet: string;
  tokenProgram: string;
  accountExists: boolean;
  /** Rome's EVM program id and the chain's id: the wallet's Rome account and the move's other program accounts are derived from them. */
  programId: string;
  chainId: number;
  /** The one account of the move's list that is neither derived from the program nor the wallet's or the token's (AGGLAYER_RECEIVE_CHAIN_ACCOUNT in config.ts). */
  chainAccount: string;
  /** The flat fee. Null: none. */
  fee: StepFee | null;
}

export interface ReceivePlanSteps {
  /** What the wallet signs: one step with the whole Receive, or, when the claim is too big for one transaction, two approvals. */
  steps: Step[];
  /** When the one-signature preparation fails: each call in its own approval on either call path, with no fee (the two-signature path carries none in v1). */
  fallback: Step[];
}

/**
 * The move's complete account list with its flags: the 11 accounts of a measured landing (the list the proxy gives for a wallet that holds the token), then the chain's treasure, last,
 * as the proxy lists it. The proxy cannot give it before the claim has landed (for a wallet with no balance of the token it lists 7 or 10 of the 11, and no error), and a wallet's first
 * Receive is exactly that case. Per wallet: the wallet (the signer), its Rome account and the balance account of that account. Per token: the mint, the Rome account's token account and
 * the wallet's token account, with the mint's token program. The rest is the chain's: the System Program, the program's OwnerInfo, the proxy's treasure account (AGGLAYER_RECEIVE_CHAIN_ACCOUNT) and, last, treasure index 0. The 11 are sorted by key, as the proxy sorts.
 */
export function moveAccounts(i: Pick<ReceiveInput, "mint" | "tokenProgram" | "wallet" | "programId" | "chainId" | "chainAccount">): StepAccount[] {
  const mint = new PublicKey(i.mint);
  const program = new PublicKey(i.tokenProgram);
  const synthetic = syntheticAddress(i.wallet);
  const romeAccount = deriveAuthorityPda(synthetic, i.programId);
  const meta = (key: PublicKey, isWritable: boolean, isSigner = false) => ({ key, account: { pubkey: key.toBase58(), isSigner, isWritable } });
  const sorted = [
    meta(SystemProgram.programId, false), meta(program, false), meta(romeAccount, false), meta(balanceKeyPda(i.programId, i.chainId, synthetic), true), meta(ownerInfoPda(i.programId), false),
    meta(new PublicKey(i.chainAccount), true), meta(new PublicKey(i.wallet), true, true), meta(mint, false),
    meta(getAssociatedTokenAddressSync(mint, romeAccount, true, program), true), meta(new PublicKey(tokenAccountOf(i.wallet, i.mint, i.tokenProgram)), true),
  ].sort((a, b) => Buffer.compare(a.key.toBuffer(), b.key.toBuffer()));
  return [...sorted, meta(treasureWallet(i.programId, i.chainId, 0), true)].map((m) => m.account);
}

export function receiveSteps(i: ReceiveInput): ReceivePlanSteps {
  const claimStep = romeCall("claim", i.rome, i.bridge, i.claim, `Claim ${i.symbol}`);
  // Each call in its own approval: what the page signs when the one-signature way fails, and the second approval's base.
  const fallback = [claimStep, ...moveToWalletSteps({ rome: i.rome, mint: i.mint, symbol: i.symbol, amount: i.amount, wallet: i.wallet, accountExists: i.accountExists, tokenProgram: i.tokenProgram })];

  const account: ReceivePart[] = i.accountExists ? [] : [{ op: "create-token-account", mint: i.mint, wallet: i.wallet, tokenProgram: i.tokenProgram }];
  const claim: ReceivePart = { op: "rome-call", role: "claim", to: i.bridge, data: i.claim, value: "0", accounts: "emulate", feeFields: "proxy" };
  const move: ReceivePart = {
    op: "rome-call", role: "move", to: HELPER_ADDRESS, value: "0", accounts: moveAccounts(i), feeFields: PLACEHOLDER_FEE_FIELDS,
    data: encodeFunctionData({ abi: helperAbi, functionName: "transfer_spl_to_signer", args: [i.amount, pubkeyToBytes32(i.mint)] }),
  };
  const limits = { maxWireBytes: MAX_V1_WIRE_BYTES, maxAccounts: MAX_V1_ACCOUNTS, wireBytesAtMost: wireBytesBound(i.claim), accountsAtMost: RECEIVE_WORST_ACCOUNTS };
  const receive = (parts: ReceivePart[], withLimits: boolean): Step => ({
    id: "receive", kind: "solana-receive", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: `Claim ${i.symbol} on Solana`, oneTime: false, skipIf: null,
    receive: { parts, ...(withLimits && { limits }) }, ...(i.fee && { fee: i.fee }),
  });

  // The claim is too big for one transaction: the claim alone, then the token account, the move and the fee.
  if (limits.wireBytesAtMost > MAX_V1_WIRE_BYTES || limits.accountsAtMost > MAX_V1_ACCOUNTS) return { steps: [claimStep, receive([...account, move], false)], fallback };
  return { steps: [receive([...account, claim, move], true)], fallback };
}
