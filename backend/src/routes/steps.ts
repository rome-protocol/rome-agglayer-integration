import { pubkeyToBytes32 } from "@rome-protocol/sdk";
import { NATIVE_MINT, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { encodeFunctionData, maxUint256, parseAbi, zeroAddress, type Hex } from "viem";
import { HELPER_ADDRESS, MAX_U64, assetBookAbi, bridgeAbi, erc20Abi, factoryAbi, helperAbi } from "./abis.js";

/** What the client signs. A Solana wallet's steps are all one v1 transaction each, atomic: never a relay, never a Rome gas step. */
export const STEP_KINDS = ["evm-tx", "rome-call-from-solana", "solana-instructions", "solana-receive"] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/**
 * The flat bridge fee: SOL the Solana wallet adds to this step's own v1 transaction as one System Program transfer to `recipient`, after the
 * step's calls, so a failed call takes no fee. Only on the one-signature path: the two-signature path cannot carry it, and the page leaves it out there (v1). Never on an
 * EVM wallet's step. `lamports` is a decimal string.
 */
export interface StepFee {
  lamports: string;
  recipient: string;
}

/** The fee fields a Rome call is composed with when the proxy cannot size it: it was measured that Rome takes these for the move of a Receive. */
export interface FeeFields {
  maxFeePerGas: string;
  maxPriorityFeePerGas: string;
  gasLimit: string;
}

/** One account of an instruction, as the page puts it in the transaction: the key and its two flags. */
export interface StepAccount {
  pubkey: string;
  isSigner: boolean;
  isWritable: boolean;
}

/** One instruction group of a Receive transaction, in order. The Rome calls take stacked nonces, the first at the wallet's next nonce, and each lists only its own accounts. */
export type ReceivePart =
  | { op: "create-token-account"; mint: string; wallet: string; tokenProgram: string }
  | {
      op: "rome-call";
      role: "claim" | "move";
      to: Hex;
      data: Hex;
      value: "0";
      /** "emulate": the proxy's rome_emulateCallAccounts. A list: the call's complete account list with its flags, built here because the proxy cannot list the move before the claim has landed (it gives a part of the list); the page uses it as it is. */
      accounts: "emulate" | StepAccount[];
      /** "proxy": sized as one call is. Or fixed fields. */
      feeFields: "proxy" | FeeFields;
    };

/** A Receive transaction: what the page composes into ONE v1 transaction, and the limits it was fitted to. */
export interface ReceivePlan {
  parts: ReceivePart[];
  /** On the one-transaction Receive. The second approval of a split Receive (the token account, the move and the fee) is small and carries none. */
  limits?: {
    maxWireBytes: number;
    maxAccounts: number;
    /** An upper bound for the wire size, worked out from the claim's size and the worst case measured; it is not measured for this transfer. */
    wireBytesAtMost: number;
    accountsAtMost: number;
  };
}

/** The read that proves a step is already done, so the client can check again before it signs a 30-second-old quote. */
export type SkipIf =
  | { read: "evm-call"; networkId: number; to: Hex; data: Hex; atLeast: string }
  | { read: "solana-account-exists"; account: string };

export interface Step {
  id: string;
  kind: StepKind;
  /** The chain's name and AggLayer network id; null for a plain Solana transaction. */
  chain: string;
  networkId: number | null;
  /** evm-tx and rome-call-from-solana: the call. solana-instructions: null, and `params` says what to build. */
  to: Hex | null;
  data: Hex | null;
  /** Wei of the chain's gas token, a decimal string. */
  value: string;
  /** Plain words for the person signing. No Rome mechanics. */
  label: string;
  oneTime: boolean;
  skipIf: SkipIf | null;
  /** rome-call-from-solana: always false, the call is signed by the wallet itself (submitRomeTxV1). */
  relayOnRefusal?: false;
  params?: Record<string, string | number | boolean>;
  /** solana-receive: the instructions of the one v1 transaction. */
  receive?: ReceivePlan;
  /** A flat SOL fee in this step's transaction (see StepFee). Absent when there is no fee, so the steps are then what they always were. */
  fee?: StepFee;
}

export interface Where {
  networkId: number;
  name: string;
}

/** A Solana wallet's side of a route: its Rome address and what is already set up. */
export interface SolanaSide {
  programId: string;
  /** The Rome chain id the fund move is built for. */
  chainId: number;
  /** What the Rome address already holds of the token. */
  held: bigint;
  /** The Solana token program that owns the mint (base58): the classic one or Token-2022. */
  tokenProgram: string;
}

/** A wallet's token account for a mint, under the mint's own token program (the SDK's deriveAta assumes the classic one). */
export function tokenAccountOf(owner: string, mint: string, tokenProgram: string): string {
  return getAssociatedTokenAddressSync(new PublicKey(mint), new PublicKey(owner), true, new PublicKey(tokenProgram)).toBase58();
}

/** The mint's token program as the Helper reports it (bytes32), in base58. */
export function programOf(bytes32: Hex): string {
  return new PublicKey(Buffer.from(bytes32.slice(2), "hex")).toBase58();
}

const NATIVE_MINT_ID = NATIVE_MINT.toBase58();

const evmRead = (networkId: number, to: Hex, data: Hex, atLeast: bigint): SkipIf => ({ read: "evm-call", networkId, to, data, atLeast: atLeast.toString() });

const evmTx = (id: string, w: Where, to: Hex, data: Hex, label: string, o: { value?: bigint; oneTime?: boolean; skipIf?: SkipIf } = {}): Step => ({
  id, kind: "evm-tx", chain: w.name, networkId: w.networkId, to, data, value: String(o.value ?? 0n), label, oneTime: o.oneTime ?? false, skipIf: o.skipIf ?? null,
});

/** A Rome call the Solana wallet signs: one atomic v1 transaction. */
export const romeCall = (id: string, w: Where, to: Hex, data: Hex, label: string, o: { oneTime?: boolean; skipIf?: SkipIf } = {}): Step => ({
  ...evmTx(id, w, to, data, label, o), kind: "rome-call-from-solana", relayOnRefusal: false,
});

const solanaTx = (id: string, label: string, params: Step["params"], skipIf: SkipIf | null, oneTime: boolean): Step => ({
  id, kind: "solana-instructions", chain: "Solana", networkId: null, to: null, data: null, value: "0", label, oneTime, skipIf, ...(params && { params }),
});

export interface OutInput {
  rome: Where;
  wrapper: Hex;
  /** The SPL mint (base58) and the token's symbol, for the labels. */
  mint: string;
  symbol: string;
  bridge: Hex;
  destinationNetwork: number;
  recipient: Hex;
  amount: bigint;
  /** The Rome address that sends: the EVM wallet's own, or the one derived from the Solana wallet. */
  owner: Hex;
  /** Present for a Solana wallet. */
  solana: (SolanaSide & { wallet: string }) | null;
  /** allowance_of(owner, wrapper, mint) on the Helper, and wrapper.allowance(owner, bridge); for a foreign token, wrapper.allowance(owner, adapter). Both in SPL units. */
  splAllowance: bigint;
  bridgeAllowance: bigint;
  /**
 * A token born on another chain and set up as SPL: the bridge maps it to the adapter, which pulls the SPL from the wrapper on a send, so the wrapper is
 * approved for the adapter and `bridgeAsset` names the adapter. `scale` is origin units per SPL unit: `amount` is in origin units, the wrapper's
 * balance, the fund move and the grants are in SPL units.
 */
  adapter?: Hex;
  scale?: bigint;
  /** The flat bridge fee: carried by the send step of a Solana wallet only. */
  fee?: StepFee | null;
}

/** OUT from Rome: grants only if short, then bridgeAsset. A Solana wallet first gets its token moved in, as needed. No account step: the fund move makes what the send needs (probe p1-skip-pda). */
export function outSteps(i: OutInput): Step[] {
  const { rome, owner } = i;
  const spender = i.adapter ?? i.bridge;
  // The grants and the fund move count SPL units; bridgeAsset counts the origin's.
  const amount = i.amount / (i.scale ?? 1n);
  const call = i.solana ? romeCall : evmTx;
  const steps: Step[] = [];
  if (i.solana && i.solana.held < amount) {
    steps.push(solanaTx("fund-move", `Move ${i.symbol} to your Rome account`, {
      op: "fund-move", programId: i.solana.programId, chainId: i.solana.chainId, mint: i.mint, amount: amount.toString(), wallet: i.solana.wallet, romeAddress: owner, tokenProgram: i.solana.tokenProgram, wrapSol: i.mint === NATIVE_MINT_ID,
    }, evmRead(rome.networkId, i.wrapper, encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [owner] }), amount), false));
  }
  const mint32 = pubkeyToBytes32(i.mint);
  if (i.splAllowance < amount) {
    steps.push(call("grant-token", rome, HELPER_ADDRESS, encodeFunctionData({ abi: helperAbi, functionName: "approve_spl", args: [i.wrapper, MAX_U64, mint32] }), `Allow your ${i.symbol} to be sent`, {
      oneTime: true, skipIf: evmRead(rome.networkId, HELPER_ADDRESS, encodeFunctionData({ abi: helperAbi, functionName: "allowance_of", args: [owner, i.wrapper, mint32] }), amount),
    }));
  }
  if (i.bridgeAllowance < amount) {
    steps.push(call("grant-bridge", rome, i.wrapper, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, maxUint256] }), `Allow the bridge to use your ${i.symbol}`, {
      oneTime: true, skipIf: evmRead(rome.networkId, i.wrapper, encodeFunctionData({ abi: erc20Abi, functionName: "allowance", args: [owner, spender] }), amount),
    }));
  }
  // The leaf rides the certificate on Rome, so the global exit root is not forced.
  const send = call("send", rome, i.bridge, encodeFunctionData({ abi: bridgeAbi, functionName: "bridgeAsset", args: [i.destinationNetwork, i.recipient, i.amount, i.adapter ?? i.wrapper, false, "0x"] }), `Send ${i.symbol}`);
  // The fee is a SOL transfer, which only a Solana signer can carry in its transaction; an EVM wallet pays Rome gas, as on any EVM chain.
  steps.push(i.solana && i.fee ? { ...send, fee: i.fee } : send);
  return steps;
}

export interface InInput {
  source: Where;
  bridge: Hex;
  romeNetworkId: number;
  /** The token on the source chain; the zero address is the chain's own coin, sent as value. */
  token: Hex;
  /** Null when the token is not one we know by name. */
  symbol: string | null;
  amount: bigint;
  sender: Hex;
  /** The recipient's address on Rome. */
  recipient: Hex;
  /** token.allowance(sender, bridge) on the source chain; unused for the coin and for a token the bridge burns. */
  allowance: bigint;
  /** The token is the source bridge's own wrapped token (a token coming back): the bridge burns it, so nothing is approved. */
  burns: boolean;
}

/** IN from an AggLayer chain: approve if short (never for the coin or a token the bridge burns), then bridgeAsset on the source chain, aimed at Rome. */
export function inSteps(i: InInput): Step[] {
  const coin = i.token === zeroAddress;
  const steps: Step[] = [];
  if (!coin && !i.burns && i.allowance < i.amount) {
    steps.push(evmTx("grant-bridge", i.source, i.token, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [i.bridge, maxUint256] }), `Allow the bridge to use your ${i.symbol ?? "tokens"}`, {
      oneTime: true, skipIf: evmRead(i.source.networkId, i.token, encodeFunctionData({ abi: erc20Abi, functionName: "allowance", args: [i.sender, i.bridge] }), i.amount),
    }));
  }
  // From Ethereum the global exit root is forced so the leaf reaches Rome; another AggLayer chain's certificate carries it.
  const force = i.source.networkId === 0;
  steps.push(evmTx("send", i.source, i.bridge, encodeFunctionData({ abi: bridgeAbi, functionName: "bridgeAsset", args: [i.romeNetworkId, i.recipient, i.amount, i.token, force, "0x"] }), `Send${i.symbol ? ` ${i.symbol}` : ""}`, { value: coin ? i.amount : 0n }));
  return steps;
}

export interface WrapperCreateInput {
  rome: Where;
  /** The E1 wrapper factory (the registry's live version: a legacy one has status deprecated). Only its metadata path is called: it reads the mint's own name and symbol, and nothing in a request names one. */
  factory: Hex;
  mint: string;
  /** A Solana wallet signs the call itself, as one atomic v1 transaction: nothing is set up first. */
  fromSolana: boolean;
  /** The symbol the mint declares, for the label. */
  symbol: string | null;
  /** Book mode: the asset book. Its `record` is the step after the add, so the mint is listed (an add that the wrapper factory already did needs only this step). */
  book?: Hex;
  /** The wrapper factory already holds the mint's wrapper: no add, only the book's record. */
  skipAdd?: boolean;
}

/** WRAPPER CREATE, once per mint: before the first send of a mint the list does not carry. The wrapper factory's `add_spl_token_with_metadata`, then (book mode) the book's `record`. One step each, for every wallet. */
export function wrapperCreateSteps(i: WrapperCreateInput): Step[] {
  const mint32 = pubkeyToBytes32(i.mint);
  const make = i.fromSolana ? romeCall : evmTx;
  const steps: Step[] = [];
  if (!i.skipAdd) {
    const data = encodeFunctionData({ abi: factoryAbi, functionName: "add_spl_token_with_metadata", args: [mint32] });
    const skipIf = evmRead(i.rome.networkId, i.factory, encodeFunctionData({ abi: factoryAbi, functionName: "token_by_mint", args: [mint32] }), 1n);
    steps.push(make("create-token", i.rome, i.factory, data, `Add ${i.symbol ?? "this token"} to the bridge`, { oneTime: true, skipIf }));
  }
  if (i.book) {
    const data = encodeFunctionData({ abi: assetBookAbi, functionName: "record", args: [mint32] });
    const skipIf = evmRead(i.rome.networkId, i.book, encodeFunctionData({ abi: assetBookAbi, functionName: "copiedOut", args: [mint32] }), 1n);
    steps.push(make("record-token", i.rome, i.book, data, `List ${i.symbol ?? "this token"} on the bridge`, { oneTime: true, skipIf }));
  }
  return steps;
}

/** MOVE TO WALLET, after a claim: the wallet's own token account if missing, then transfer_spl_to_signer. Atomic route only. */
export function moveToWalletSteps(i: { rome: Where; mint: string; symbol: string; amount: bigint; wallet: string; accountExists: boolean; tokenProgram: string }): Step[] {
  const steps: Step[] = [];
  if (!i.accountExists) {
    steps.push(solanaTx("create-token-account", `Get your wallet ready to hold ${i.symbol}`, { op: "create-token-account", mint: i.mint, wallet: i.wallet, tokenProgram: i.tokenProgram }, { read: "solana-account-exists", account: tokenAccountOf(i.wallet, i.mint, i.tokenProgram) }, true));
  }
  steps.push(romeCall("move-to-wallet", i.rome, HELPER_ADDRESS, encodeFunctionData({ abi: helperAbi, functionName: "transfer_spl_to_signer", args: [i.amount, pubkeyToBytes32(i.mint)] }), `Move ${i.symbol} to your wallet`));
  return steps;
}

/** MIGRATE, for a token claimed before it was set up: the bridge's default ERC-20 at the Rome address becomes the SPL token through the adapter. One call; a Solana wallet signs it as an atomic v1 transaction. */
export function migrateStep(i: { rome: Where; bridge: Hex; legacy: Hex; amount: bigint; symbol: string; solana: boolean; skipWhen?: { wrapper: Hex; owner: Hex; atLeast: bigint } }): Step {
  const data = encodeFunctionData({ abi: bridgeAbi, functionName: "migrateLegacyToken", args: [i.legacy, i.amount, "0x"] });
  // Resumed after the migrate landed: the wrapper already holds what the move needs, so the person does not sign it again.
  const skipIf = i.skipWhen && evmRead(i.rome.networkId, i.skipWhen.wrapper, encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [i.skipWhen.owner] }), i.skipWhen.atLeast);
  return (i.solana ? romeCall : evmTx)("migrate-legacy", i.rome, i.bridge, data, `Update your ${i.symbol}`, skipIf ? { skipIf } : {});
}

/** CLAIM on the destination chain, for a transfer to a chain that does not claim for the person: the person's own transaction, who pays its gas there. */
export function claimStep(destination: Where, bridge: Hex, data: Hex): Step {
  return evmTx("claim", destination, bridge, data, `Claim on ${destination.name}`);
}

/** Multicall3's batch call. The claims go in as they are, none allowed to fail: one that reverts takes the whole batch with it, so nothing is half done. */
const multicallAbi = parseAbi(["function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)"]);

/** The calldata of Multicall3's aggregate3 for these calls to one target each, none allowed to fail. */
export function multicallData(calls: { target: Hex; data: Hex }[]): Hex {
  return encodeFunctionData({ abi: multicallAbi, functionName: "aggregate3", args: [calls.map((c) => ({ target: c.target, allowFailure: false, callData: c.data }))] });
}

/** CLAIM of several messages in ONE transaction on a chain that has Multicall3: the person's own transaction, who pays its gas there. */
export function batchClaimStep(destination: Where, multicall: Hex, data: Hex, count: number): Step {
  return evmTx("claim-batch", destination, multicall, data, `Claim ${count} messages on ${destination.name}`);
}

/** The bridge's two message calls (signatures only). `bridgeMessage` is payable: it carries the chain's coin where that coin is ETH (never on Rome). `bridgeMessageWETH` carries the bridge's WETH, the way a Rome account sends value. */
const messageBridgeAbi = parseAbi([
  "function bridgeMessage(uint32 destinationNetwork, address destinationAddress, bool forceUpdateGlobalExitRoot, bytes metadata) payable",
  "function bridgeMessageWETH(uint32 destinationNetwork, address destinationAddress, uint256 amountWETH, bool forceUpdateGlobalExitRoot, bytes metadata)",
]);

export interface MessageSendInput {
  source: Where;
  bridge: Hex;
  destinationNetwork: number;
  receiver: Hex;
  data: Hex;
  /** Wei. Out of Rome it is carried as WETH (the call itself carries no value); into Rome, from an ETH-gas chain, as the call's value. */
  value: bigint;
  force: boolean;
  /** A Solana wallet signs a call on Rome (the source is Rome): the same call, as one atomic v1 transaction. */
  solana: boolean;
  /**
 * Out of Rome with value: the WETH adapter and its wrapper (SPL units of 1e9 wei), the wrapper's mint, what the sender has allowed the adapter on the wrapper, and what the sender has granted
 * the wrapper on the mint (the Helper's allowance_of). A short allowance gets its grant first, the SPL grant before the wrapper's.
 */
  weth?: { wrapper: Hex; adapter: Hex; owner: Hex; allowance: bigint; mint32: Hex; splAllowance: bigint };
}

/** SEND a message: the bridge's call on the source chain, after the grant a value out of Rome needs when the allowance is short. The label names where it goes. */
export function messageSendSteps(i: MessageSendInput, destinationName: string): Step[] {
  const call = i.solana ? romeCall : evmTx;
  const steps: Step[] = [];
  if (i.weth) {
    const units = i.value / 1_000_000_000n;
    // The adapter parks by pulling the SPL through the wrapper (its `burn`), which can move the wallet's SPL only after the wallet's one-time grant on the Helper.
    if (i.weth.splAllowance < units) {
      steps.push(call("grant-token", i.source, HELPER_ADDRESS, encodeFunctionData({ abi: helperAbi, functionName: "approve_spl", args: [i.weth.wrapper, MAX_U64, i.weth.mint32] }), "Allow your ETH to be sent", {
        oneTime: true, skipIf: evmRead(i.source.networkId, HELPER_ADDRESS, encodeFunctionData({ abi: helperAbi, functionName: "allowance_of", args: [i.weth.owner, i.weth.wrapper, i.weth.mint32] }), units),
      }));
    }
    if (i.weth.allowance < units) {
      steps.push(call("grant-bridge", i.source, i.weth.wrapper, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [i.weth.adapter, maxUint256] }), "Allow the bridge to send your ETH", {
        oneTime: true, skipIf: evmRead(i.source.networkId, i.weth.wrapper, encodeFunctionData({ abi: erc20Abi, functionName: "allowance", args: [i.weth.owner, i.weth.adapter] }), units),
      }));
    }
    steps.push(call("send", i.source, i.bridge, encodeFunctionData({ abi: messageBridgeAbi, functionName: "bridgeMessageWETH", args: [i.destinationNetwork, i.receiver, i.value, i.force, i.data] }), `Send a message to ${destinationName}`));
    return steps;
  }
  const data = encodeFunctionData({ abi: messageBridgeAbi, functionName: "bridgeMessage", args: [i.destinationNetwork, i.receiver, i.force, i.data] });
  // Only an EVM wallet's step carries value (into Rome); out of Rome the call carries none.
  steps.push(i.solana ? romeCall("send", i.source, i.bridge, data, `Send a message to ${destinationName}`) : evmTx("send", i.source, i.bridge, data, `Send a message to ${destinationName}`, { value: i.value }));
  return steps;
}
