import { syntheticAddress } from "@rome-protocol/sdk";
import { keccak256, type Hex } from "viem";
import type { AggkitReads } from "../aggkit/client.js";
import type { Cache } from "../db/cache.js";
import type { Switches } from "../config.js";
import type { Step } from "../routes/steps.js";
import { decodeCursor, decodeSince, type MessageFilters, type TransferStore } from "../transfers/store.js";
import { STATUSES, type Transfer, type TransferStatus } from "../transfers/types.js";
import { encodeClaim, claimProof, type ClaimArgs } from "../worker/proof.js";
import type { ChainService } from "./chains.js";
import type { CodeFacts } from "./codefacts.js";
import { CLAIM_DATA_TTL_SECONDS, type ClaimCost, type ClaimService } from "./claim.js";
import { ApiError, viaUpstream } from "./errors.js";
import { MAX_MESSAGE_BYTES, type MessageSteps, type ClaimsAnswer, type SendAnswer } from "./messagesteps.js";
import { clientKey, createRateLimiter } from "./ratelimit.js";
import { recordDeposit, type RecordDeps } from "./record.js";
import { isSolanaAddress } from "./solana.js";
import { CREATE_LIMIT, LIST_DEFAULT_LIMIT, LIST_MAX_LIMIT, READ_LIMIT, type PublicStage, type PublicTransfer } from "./transfers.js";

const TX_HASH = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const WHOLE = /^\d+$/;
const MAX_U32 = 4_294_967_295;
/** A message's data never changes once the leaf is in the bridge's tree, so a copy is kept for a month. */
export const MESSAGE_DATA_TTL_SECONDS = 30 * 24 * 60 * 60;
/** How long a miss (not indexed yet, a hash that does not match, the service down) is remembered before the bridge service is asked again. */
export const MESSAGE_DATA_MISS_SECONDS = 30;
/** The most data of a message that is kept in Redis and shown inline in a list: what the send builder takes (MAX_MESSAGE_BYTES). A message sent straight to the bridge can carry more; its list entry says so (`dataTooLarge`), and `GET /v1/messages/:id` gives the data. */
export const MESSAGE_DATA_INLINE_MAX_BYTES = MAX_MESSAGE_BYTES;
/** How many messages of a list are read from the bridge service at once. */
export const MESSAGE_DATA_READS_AT_ONCE = 8;
/** Kept in Redis in place of data above the cap: the read is not repeated for every list, and the data is never stored. */
const TOO_LARGE = "too-large";

/** A message as the API reads it. */
export interface MessageView {
  id: string;
  status: TransferStatus;
  needsAttention: boolean;
  source: { networkId: number; name: string };
  destination: { networkId: number; name: string };
  /** The origin the receiver sees: the network and the address that called bridgeMessage. `solanaWallet`: it is a Solana wallet's Rome address. */
  sender: { networkId: number; address: string; solanaWallet: boolean };
  /** The receiver's address on the destination: a contract whose `onMessageReceived` runs. */
  receiver: string;
  /** The coin the message carries, in wei (often "0"). */
  value: string;
  /** keccak256 of the data: the leaf holds only the hash. */
  dataHash: string;
  /** The data, as 0x hex, read from the source network's bridge service and kept; null until the service has indexed the leaf. In a list, null too when it is larger than 8192 bytes (`dataTooLarge`): `GET /v1/messages/:id` gives it. */
  data: string | null;
  /** True in a list when the data is larger than 8192 bytes and is left out; always false from `GET /v1/messages/:id`. */
  dataTooLarge: boolean;
  /** The deposit count of the token sent in the same transaction to the same network, which is claimed first; null when there is none. */
  claimAfter: number | null;
  sourceTxHash: string;
  claimTxHash: string | null;
  stages: PublicStage[];
  createdAt: string;
  updatedAt: string;
}

export interface MessageProof {
  /** The bridge to claim on: the destination network's. */
  bridge: Hex;
  /** The L1 info tree index the proof is for. */
  l1InfoTreeIndex: number;
  /** The arguments of the bridge's claimMessage, under the names of its ABI. */
  proof: ClaimArgs;
  /** The call itself: claimMessage with these arguments. */
  calldata: Hex;
}

export interface MessageDeps {
  store: Pick<TransferStore, "get" | "messagePage" | "messageFeed">;
  /** What recording a deposit reads and writes (api/record.ts): the same as POST /v1/transfers and the worker's recorder. */
  record: RecordDeps;
  /** The one presentation of rows the lists use (chains named, a claim the chain already holds shown as claimed). */
  present(rows: Transfer[]): Promise<PublicTransfer[]>;
  cache: Cache;
  chains: Pick<ChainService, "get">;
  romeNetworkId: number;
  switches: Pick<Switches, "messages" | "inbound" | "outbound">;
  /** The bridge service that covers a network: ours for Rome and Ethereum, the chain's own for another. */
  readsFor(networkId: number): AggkitReads | undefined;
  bridgeAddress(networkId: number): Promise<Hex | null>;
  claim: ClaimService;
  steps: MessageSteps;
  /** GET /v1/messages/code (messagesScreens): what an address's code says. Left out, the route is not registered. */
  codeFacts?: (q: Record<string, unknown>) => Promise<CodeFacts>;
  rateLimit?: { max: number; windowMs: number; now?: () => number };
}

const badRequest = (message: string) => new ApiError(400, "bad_request", message);

/** An address as the filters take it: a 0x address, or a Solana public key (its Rome address is what the rows hold). */
function romeAddress(name: string, value: string): string {
  if (ADDRESS.test(value)) return value.toLowerCase();
  if (isSolanaAddress(value)) return syntheticAddress(value).toLowerCase();
  throw new ApiError(400, "bad_wallet", `${name} must be a 0x address or a Solana address.`);
}

/** A query parameter given twice reaches the handler as an array, which no filter reads: each is refused here, as 400, before any of them is used. */
function once(q: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(q)) if (value !== undefined && typeof value !== "string") throw badRequest(`${name} must be given once.`);
}

function networkId(name: string, value: string): number {
  if (!WHOLE.test(value) || Number(value) > MAX_U32) throw badRequest(`${name} must be a network id.`);
  return Number(value);
}

export function createMessageService(deps: MessageDeps) {
  const create = createRateLimiter(deps.rateLimit ?? CREATE_LIMIT);
  const claimLimit = createRateLimiter(deps.rateLimit ?? CREATE_LIMIT);
  const read = createRateLimiter(deps.rateLimit ?? READ_LIMIT);

  /** The leaf's metadata from the source network's bridge service, when it hashes to the row's data hash; null when the service has not indexed it, cannot be asked, or gives another. */
  async function leafData(t: Transfer): Promise<string | null> {
    try {
      const leaf = await deps.readsFor(t.originNetwork)?.bridge({ networkId: t.originNetwork, depositCount: t.depositCount });
      return leaf && leaf.leafType === 1 && !(t.dataHash && keccak256(leaf.metadata as Hex) !== t.dataHash) ? leaf.metadata : null;
    } catch {
      return null;
    }
  }

  /**
 * The message's data: read from the source network's bridge service, the leaf's own metadata, and kept as immutable. A copy that does not hash to the leaf's data hash is never shown.
 * Null while the service has not indexed it (or cannot be asked); that miss is remembered for MESSAGE_DATA_MISS_SECONDS, so an unindexed row costs one read a window across all readers, however often it is listed.
 * Data above MESSAGE_DATA_INLINE_MAX_BYTES is never kept in Redis: a list leaves it out (`tooLarge`), and only the one message's own read (`full`) fetches it, every time.
 */
  async function dataOf(t: Transfer, full: boolean): Promise<{ data: string | null; tooLarge: boolean }> {
    const key = `message-data:${t.originNetwork}:${t.depositCount}`;
    const missKey = `message-data-miss:${t.originNetwork}:${t.depositCount}`;
    let kept: string | null;
    try {
      kept = await deps.cache.getOrLoad<string>(key, MESSAGE_DATA_TTL_SECONDS, async () => {
        // A getOrLoad whose load gives null only reads; one whose load gives a value writes it for the window.
        if (await deps.cache.getOrLoad<boolean>(missKey, MESSAGE_DATA_MISS_SECONDS, async () => null)) return null;
        const found = await leafData(t);
        if (found === null) await deps.cache.getOrLoad<boolean>(missKey, MESSAGE_DATA_MISS_SECONDS, async () => true);
        return found !== null && (found.length - 2) / 2 > MESSAGE_DATA_INLINE_MAX_BYTES ? TOO_LARGE : found;
      });
    } catch {
      return { data: null, tooLarge: false };
    }
    if (kept !== TOO_LARGE) return { data: kept, tooLarge: false };
    return full ? { data: await leafData(t), tooLarge: false } : { data: null, tooLarge: true };
  }

  /** The data of each row, MESSAGE_DATA_READS_AT_ONCE reads at a time: a cold list of 50 does not make 50 reads of the bridge service together. */
  async function datasOf(rows: Transfer[], full: boolean): Promise<{ data: string | null; tooLarge: boolean }[]> {
    const out: { data: string | null; tooLarge: boolean }[] = [];
    for (let i = 0; i < rows.length; i += MESSAGE_DATA_READS_AT_ONCE) out.push(...(await Promise.all(rows.slice(i, i + MESSAGE_DATA_READS_AT_ONCE).map((t) => dataOf(t, full)))));
    return out;
  }

  async function views(rows: Transfer[], full = false): Promise<MessageView[]> {
    if (rows.length === 0) return [];
    const [shown, data] = await Promise.all([viaUpstream(deps.present(rows)), datasOf(rows, full)]);
    return rows.map((t, i) => {
      const p = shown[i] as PublicTransfer;
      return {
        id: t.id, status: p.status, needsAttention: t.needsAttention, source: p.source, destination: p.destination,
        sender: { networkId: t.tokenOriginNetwork, address: t.tokenAddress, solanaWallet: t.fromSolanaWallet },
        receiver: t.recipientAddress, value: t.amount, dataHash: t.dataHash ?? "", data: data[i]?.data ?? null, dataTooLarge: data[i]?.tooLarge ?? false, claimAfter: typeof t.claimAfter === "number" ? t.claimAfter : null,
        sourceTxHash: t.sourceTxHash, claimTxHash: t.claimTxHash, stages: p.stages, createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
      };
    });
  }

  async function messageRow(id: string): Promise<Transfer> {
    const t = await viaUpstream(deps.store.get(id));
    if (!t || t.leafType !== 1) throw new ApiError(404, "not_found", "No message has that id.");
    return t;
  }

  return {
    /** Whether this client may record or build another send now. */
    allow: (ip: string): boolean => create(clientKey(ip)),
    /** Whether this client may read another message or list now (its own count). */
    allowRead: (ip: string): boolean => read(clientKey(ip)),
    /** Whether this client may ask for another claim now (its own count). */
    allowClaim: (ip: string): boolean => claimLimit(clientKey(ip)),

    /** Records a sent transaction (up to MAX_LEAVES leaves, any mix of tokens and messages) and answers its message rows. The same path as POST /v1/transfers and the worker's recorder. */
    async create(body: unknown): Promise<{ created: boolean; messages: MessageView[] }> {
      const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
      const { networkId: network, txHash, solanaWallet } = b;
      if (typeof network !== "number" || !Number.isInteger(network) || network < 0) throw badRequest("networkId must be a whole number.");
      if (typeof txHash !== "string" || !TX_HASH.test(txHash)) throw badRequest("txHash must be 0x and 64 hex digits.");
      if (solanaWallet !== undefined && !(typeof solanaWallet === "string" && isSolanaAddress(solanaWallet))) throw new ApiError(400, "bad_wallet", "solanaWallet must be a Solana address.");
      // Recording follows the direction's switch, like POST /v1/transfers: off, no node is read and nothing is written.
      if (network === deps.romeNetworkId && !deps.switches.outbound) throw new ApiError(403, "outbound_disabled", "Sending out is switched off.");
      if (network !== deps.romeNetworkId && !deps.switches.inbound) throw new ApiError(403, "inbound_disabled", "Sending in is switched off.");
      const rows = await recordDeposit(deps.record, { networkId: network, txHash, posted: true, ...(solanaWallet !== undefined && { solana: solanaWallet }) });
      const messages = rows.filter((r) => r.transfer.leafType === 1);
      if (messages.length === 0) throw new ApiError(400, "bad_tx", "That transaction carries no message.");
      return { created: messages.some((r) => r.created), messages: await views(messages.map((r) => r.transfer)) };
    },

    /**
 * Message rows by an anchor (wallet, sender or receiver; newest first, a page at a time) or the feed (`since`: the rows updated after a cursor or a time, oldest first, for a relayer that polls). Both answer `items` and `next`;
 * the list's `next` is null on its last page, the feed's is always a cursor to poll with.
 */
    async list(q: Record<string, string | undefined>): Promise<{ items: MessageView[]; next: string | null }> {
      once(q);
      const { wallet, sender, receiver, from, to, status, limit, cursor, since } = q;
      const n = limit === undefined ? LIST_DEFAULT_LIMIT : /^\d+$/.test(limit) ? Number(limit) : 0;
      if (n < 1 || n > LIST_MAX_LIMIT) throw badRequest(`limit must be from 1 to ${LIST_MAX_LIMIT}.`);
      const filters: MessageFilters = {};
      // `claimable` offers only what still needs a claim: a row whose claim the chain already records is shown as claimed, and is left out (as the transfers list does).
      const onlyOpen = (items: MessageView[]): MessageView[] => (status === "claimable" ? items.filter((m) => m.status !== "claimed") : items);
      if (from !== undefined) filters.from = networkId("from", from);
      if (to !== undefined) filters.to = networkId("to", to);
      if (status !== undefined) {
        if (status === "claimable") filters.status = "ready_to_claim";
        else if ((STATUSES as readonly string[]).includes(status)) filters.status = status as TransferStatus;
        else throw badRequest(`status must be one of ${STATUSES.join(", ")}, or claimable.`);
      }
      const senderAt = sender === undefined ? undefined : romeAddress("sender", sender);
      const receiverAt = receiver === undefined ? undefined : romeAddress("receiver", receiver);
      if (since !== undefined) {
        if (wallet !== undefined || cursor !== undefined) throw badRequest("since is a feed of its own: leave out wallet and cursor.");
        try {
          decodeSince(since);
        } catch {
          throw badRequest("since is not a cursor this feed gave, nor an ISO time.");
        }
        const page = await viaUpstream(deps.store.messageFeed({ ...filters, since, ...(senderAt && { sender: senderAt }), ...(receiverAt && { receiver: receiverAt }), limit: n }));
        return { items: onlyOpen(await views(page.items)), next: page.next };
      }
      if (cursor !== undefined) {
        try {
          decodeCursor(cursor);
        } catch {
          throw badRequest("cursor is not one this list gave.");
        }
      }
      const walletAt = wallet === undefined ? undefined : romeAddress("wallet", wallet);
      if (walletAt && (senderAt || receiverAt)) throw badRequest("Give wallet, or sender and receiver, not both.");
      const anchor = walletAt ? { wallet: walletAt } : senderAt ? { sender: senderAt, ...(receiverAt && { receiver: receiverAt }) } : receiverAt ? { receiver: receiverAt } : undefined;
      if (!anchor) throw badRequest("Give wallet, sender, receiver or since.");
      const page = await viaUpstream(deps.store.messagePage({ ...anchor, ...filters, limit: n, cursor: cursor ?? null }));
      return { items: onlyOpen(await views(page.items)), next: page.nextCursor };
    },

    async get(id: string): Promise<MessageView> {
      return (await views([await messageRow(id)], true))[0] as MessageView;
    },

    /** The proof of a message's claim, raw, under the names of the bridge's claimMessage. Kept like the claim step's own copy. */
    async proof(id: string): Promise<MessageProof> {
      const t = await messageRow(id);
      const bridge = await viaUpstream(deps.bridgeAddress(t.destinationNetwork));
      if (!bridge) throw new ApiError(409, "not_claimable", "Claims on that network are not available right now. Try again shortly.");
      const fields = await viaUpstream(deps.cache.getOrLoad(`claim-proof:${t.originNetwork}:${t.depositCount}:${t.destinationNetwork}`, CLAIM_DATA_TTL_SECONDS, async () => (await claimProof((networkId) => {
        const reads = deps.readsFor(networkId);
        if (!reads) throw new Error(`no bridge service for network ${networkId}`);
        return reads;
      }, t)) ?? null));
      if (!fields) throw new ApiError(409, "proof_not_ready", "The proof for this message is not ready yet. Try again shortly.");
      return { bridge, l1InfoTreeIndex: fields.l1InfoTreeIndex, proof: fields.proof, calldata: encodeClaim(fields) };
    },

    /** The claim step of one message, with its cost. A Solana wallet may send it on Rome (anyone may claim). */
    async claim(id: string, solanaWallet?: string): Promise<{ steps: Step[]; cost?: ClaimCost; message?: string }> {
      once({ solanaWallet });
      const t = await messageRow(id);
      const { steps, cost, message } = await deps.claim.steps(t, solanaWallet, { cost: true });
      return { steps, ...(cost && { cost }), ...(message && { message }) };
    },

    /** Whether an address holds code on a network and whether it carries the message handler (the Look up card). Present only with messagesScreens on. */
    ...(deps.codeFacts && { code: deps.codeFacts }),

    claims: (body: unknown): Promise<ClaimsAnswer> => deps.steps.claims(body),
    send: (body: unknown): Promise<SendAnswer> => deps.steps.send(body),
  };
}

export type MessageService = ReturnType<typeof createMessageService>;
