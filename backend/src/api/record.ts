import { syntheticAddress } from "@rome-protocol/sdk";
import { decodeEventLog, getEventSelector, keccak256, parseAbiItem, type Hex } from "viem";
import { NoNode, type ReceiptReads } from "../routes/reader.js";
import type { TransferStore } from "../transfers/store.js";
import type { Transfer } from "../transfers/types.js";
import type { Switches } from "../config.js";
import type { ChainService } from "./chains.js";
import { ApiError, UpstreamError, viaUpstream } from "./errors.js";
import { AGGLAYER_RECORD_KIND } from "./registry.js";

// The bridge's deposit event, signature only (the AGPL contracts are never copied).
export const BRIDGE_EVENT = parseAbiItem(
  "event BridgeEvent(uint8 leafType, uint32 originNetwork, address originAddress, uint32 destinationNetwork, address destinationAddress, uint256 amount, bytes metadata, uint32 depositCount)",
);
export const BRIDGE_EVENT_TOPIC = getEventSelector(BRIDGE_EVENT);
const ASSET_LEAF = 0;
const MESSAGE_LEAF = 1;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const bad = (message: string) => new ApiError(400, "bad_tx", message);

/** The most deposits (tokens and messages together) of one transaction that are recorded, with AGGLAYER_MESSAGES on. */
export const MAX_LEAVES = 16;

/** The most the block-time read may add to recording a deposit. */
const SENT_TIME_READ_MS = 1500;

/**
 * When the deposit was made: its block's time, so a row recorded late (the worker's recorder finding it after a pause) still has "sent" before the stages the chain's own times give. Best effort: a node that does
 * not say, a failed read, or a time in the future leaves it to the time of recording.
 */
async function sentTime(reads: ReceiptReads, networkId: number, blockNumber: string | undefined): Promise<Date | undefined> {
  if (!blockNumber || !reads.blockTime) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const slow = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), SENT_TIME_READ_MS); });
    const at = await Promise.race([reads.blockTime(networkId, blockNumber), slow]);
    return at && at.getTime() <= Date.now() ? at : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** What recording a deposit reads and writes: the one path POST /v1/transfers and the worker's deposit recorder (worker/recorder.ts) both take, so a row is the same whoever made it. */
export interface RecordDeps {
  store: Pick<TransferStore, "insert" | "markSolanaWallet" | "markFromSolanaWallet" | "markPosted">;
  receipts: ReceiptReads;
  /** A chain's bridge contract (the registry's or the config's); null when unknown. */
  bridgeAddress(networkId: number): Promise<Hex | null>;
  chains: Pick<ChainService, "get">;
  romeNetworkId: number;
  switches: Pick<Switches, "messages"> & Partial<Pick<Switches, "claimDetails">>;
}

/**
 * Records a deposit from its transaction: everything but the label comes from the receipt's BridgeEvent(s) from the source chain's bridge. `solana` is only a hint for the row (a Solana receiver or sender); it never changes an amount
 * or a destination. Idempotent: a deposit already recorded is returned with `created: false`. The caller has checked the direction's switch. Throws ApiError (400 bad_tx: not a deposit we record; 404: not mined yet) or UpstreamError.
 */
export async function recordDeposit(deps: RecordDeps, input: { networkId: number; txHash: string; solana?: string; /** With AGGLAYER_MESSAGES on, POST /v1/transfers keeps the shapes it has always taken (one token, one message, or the two); everyone else takes up to MAX_LEAVES leaves, in any mix. */ legacy?: boolean; /** The deposit came through POST /v1/transfers or the messages API (the page or an API caller), not the worker's recorder: the row is marked posted, which the auto-claim of deposits needs (it leaves a row only the recorder saw to its person). */ posted?: boolean }): Promise<{ transfer: Transfer; created: boolean }[]> {
  const { romeNetworkId } = deps;
  const { networkId, txHash, solana } = input;
  const posted = input.posted === true;
  const direction = networkId === romeNetworkId ? "out" : "in";
  const source = (await viaUpstream(deps.chains.get(networkId))).chain;
  const bridge = source && (await viaUpstream(deps.bridgeAddress(networkId)));
  if (!source || !bridge) throw bad("That network is not one we take deposits from.");
  let receipt;
  try {
    receipt = await deps.receipts.receipt(networkId, txHash);
  } catch (e) {
    if (e instanceof NoNode) throw bad("That network is not one we take deposits from.");
    throw new UpstreamError(e);
  }
  if (!receipt) throw new ApiError(404, "tx_not_found", "That transaction is not mined yet. Try again shortly.");
  if (receipt.transactionHash?.toLowerCase() !== txHash.toLowerCase()) throw bad("The node answered for another transaction.");
  if (BigInt(receipt.status ?? 0) !== 1n) throw bad("That transaction failed on the chain.");
  const events = receipt.logs.filter((l) => l.address.toLowerCase() === bridge.toLowerCase() && l.topics[0] === BRIDGE_EVENT_TOPIC);
  // The token is recorded whatever the switch says: the chain holds it, and the worker claims it. AGGLAYER_MESSAGES gates only the message: off, one token deposit, or a token with its message (the message is left out); a message alone is refused.
  // On, for POST /v1/transfers: one token, or one message, or one token and one message (bridgeAndCall's shape: the token is claimed first). On, for everything else (the messages API, the worker's recorder): up to MAX_LEAVES leaves, any mix of tokens and messages,
  // each to a network we carry; a message waits for the nearest token before it in the transaction that goes to the same network.
  const withMessages = deps.switches.messages;
  const many = withMessages && !input.legacy;
  if (events.length < 1 || events.length > (many ? MAX_LEAVES : 2)) {
    if (many) throw bad(events.length < 1 ? `That transaction made no deposit into ${source.name}'s bridge.` : `That transaction made more than ${MAX_LEAVES} deposits into ${source.name}'s bridge.`);
    throw bad(withMessages ? `That transaction is not one deposit, or one token and one message, into ${source.name}'s bridge.` : `That transaction is not one deposit into ${source.name}'s bridge.`);
  }
  const decoded = events.map((log) => {
    try {
      return decodeEventLog({ abi: [BRIDGE_EVENT], data: log.data as Hex, topics: log.topics as [Hex, ...Hex[]] }).args;
    } catch {
      throw bad("The bridge event could not be read.");
    }
  });
  if (!withMessages) {
    if (decoded.length === 2 && !(decoded.some((l) => l.leafType === ASSET_LEAF) && decoded.some((l) => l.leafType === MESSAGE_LEAF))) throw bad(`That transaction is not one deposit into ${source.name}'s bridge.`);
    if (!decoded.some((l) => l.leafType === ASSET_LEAF)) throw bad("Only token transfers are recorded.");
  }
  const leaves = withMessages ? decoded : decoded.filter((l) => l.leafType === ASSET_LEAF);
  if (withMessages) {
    if (leaves.some((l) => l.leafType !== ASSET_LEAF && l.leafType !== MESSAGE_LEAF)) throw bad("Only token and message deposits are recorded.");
    if (!many && leaves.length === 2 && (leaves.filter((l) => l.leafType === ASSET_LEAF).length !== 1)) throw bad("A transaction of two deposits is recorded only as one token and one message.");
    if (!many && leaves.length === 2 && leaves[0]?.destinationNetwork !== leaves[1]?.destinationNetwork) throw bad("The token and the message of one transaction must go to the same network.");
  }
  const sentAt = await sentTime(deps.receipts, networkId, receipt.blockNumber);
  // The token first, so the message can name it; with many leaves, in deposit order, so each message names the token before it.
  const ordered = [...leaves].sort(many ? (x, y) => x.depositCount - y.depositCount : (x, y) => x.leafType - y.leafType);
  const rows: { transfer: Transfer; created: boolean }[] = [];
  let assetDeposit: number | null = null;
  const assetTo = new Map<number, number>();
  // Every leaf's destination is checked before any row is written, so a transaction with one leaf we refuse leaves nothing half recorded. The worker's recorder (not posted) takes an inbound transaction's leaves to Rome and skips the ones to other networks, so a token
  // to Rome keeps its row when a leaf to any other network, listed or not, rides in the same transaction (as it does with the switch off); the origin and unknown-network refusal then covers outbound leaves and the leaves to Rome; a posted deposit (POST /v1/transfers, POST /v1/messages) is refused whole, and a transaction with no leaf to Rome is refused either way.
  const skipForeign = direction === "in" && !posted;
  // The outbound mirror (AGGLAYER_CLAIM_DETAILS): the worker's recorder takes an outbound transaction's leaves to the networks the chain list carries and skips a leaf to one it does not carry, so a token to a carried network keeps its row when a message to an uncarried one rides along; the transaction is refused only when no leaf is kept, a leaf to the origin network is still refused whole, and a posted deposit is refused whole. With either switch off, any leaf to an uncarried network refuses the transaction.
  const skipUncarried = direction === "out" && !posted && withMessages && deps.switches.claimDetails === true;
  const kept: typeof ordered = [];
  for (const e of ordered) {
    if (direction === "in" && e.destinationNetwork !== romeNetworkId) {
      if (!skipForeign) throw bad("That deposit is not to a network we carry transfers to.");
      continue;
    }
    const destination = (await viaUpstream(deps.chains.get(e.destinationNetwork))).chain;
    if (e.destinationNetwork === networkId) throw bad("That deposit is not to a network we carry transfers to.");
    if (!destination) {
      if (skipUncarried) continue;
      throw bad("That deposit is not to a network we carry transfers to.");
    }
    kept.push(e);
  }
  if (kept.length === 0) throw bad("That deposit is not to a network we carry transfers to.");
  for (const e of kept) {
    const isMessage = e.leafType === MESSAGE_LEAF;
    // The leaf's origin (a token's origin network and address; a message's origin network and the caller of bridgeMessage), under the names the row keeps them by.
    const { originNetwork: tokenOriginNetwork, originAddress: tokenAddress } = e;
    const receiver = e.destinationAddress.toLowerCase();
    // An inbound transfer belongs to its receiver; an outbound one to the account that sent it (its Rome address, also for a Solana wallet).
    const userAddress = direction === "in" ? receiver : receipt.from?.toLowerCase();
    if (!userAddress || !ADDRESS.test(userAddress)) throw bad("The receipt has no sender.");
    // The hint counts only when it is the receiver the event names. A message's receiver is a contract, never a Solana wallet's Rome address.
    const solanaReceiver = !isMessage && direction === "in" && solana !== undefined && syntheticAddress(solana).toLowerCase() === receiver;
    // An outbound transfer is from a Solana wallet only when that wallet's Rome address is the receipt's sender: the client's word alone counts for nothing.
    const solanaSender = direction === "out" && solana !== undefined && syntheticAddress(solana).toLowerCase() === userAddress;
    // A message keeps the leaf's origin (the network and the caller of bridgeMessage) where a token keeps its origin, its value as the amount, and the hash of its data.
    const inserted = await viaUpstream(deps.store.insert({
      direction, originNetwork: networkId, destinationNetwork: e.destinationNetwork, depositCount: e.depositCount, userAddress, recipientAddress: receiver,
      tokenOriginNetwork, tokenAddress, amount: e.amount.toString(), sourceTxHash: receipt.transactionHash,
      toSolanaWallet: solanaReceiver, fromSolanaWallet: solanaSender, bridgeKind: AGGLAYER_RECORD_KIND, ...(sentAt && { sentAt }), ...(posted && { posted }),
      ...(isMessage && { leafType: 1 as const, dataHash: keccak256(e.metadata), claimAfter: many ? (assetTo.get(e.destinationNetwork) ?? null) : assetDeposit }),
    }));
    if (!isMessage) {
      assetDeposit = e.depositCount;
      assetTo.set(e.destinationNetwork, e.depositCount);
    }
    // Whoever posts first may have left the hint out: it is a keccak preimage of the receiver, so the later post may still set it, until the claim.
    if (!inserted.created && solanaReceiver && !inserted.transfer.toSolanaWallet) inserted.transfer = (await viaUpstream(deps.store.markSolanaWallet(inserted.transfer.id))) ?? inserted.transfer;
    // Any post of the deposit marks the row posted, whatever the hint says: the recorder may have made it first, and the page's post may come after.
    if (!inserted.created && posted && inserted.transfer.posted !== true) inserted.transfer = (await viaUpstream(deps.store.markPosted(inserted.transfer.id))) ?? inserted.transfer;
    // The sender's hint likewise: the worker's recorder may have made the row first (it cannot know the wallet kind), and a later post from the Solana wallet sets it. It counts only when the wallet's Rome address is the receipt's sender, as for a new row; display only, so at any status.
    if (!inserted.created && solanaSender && !inserted.transfer.fromSolanaWallet) inserted.transfer = (await viaUpstream(deps.store.markFromSolanaWallet(inserted.transfer.id))) ?? inserted.transfer;
    rows.push(inserted);
  }

  return rows;
}
