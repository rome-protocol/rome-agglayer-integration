import { encodeFunctionData, parseAbi, type Hex } from "viem";

// AggLayer messages on Rome, from a developer's side. Two small parts: the calldata of a send, and Solgate's /v1/messages API (record, list, read one message, its claim step).
// Nothing here signs or sends: the caller's own wallet or client does that. `fetch` is passed in so a test (or a server with its own agent) can stand in for the network.

/** The two send functions of the bridge. `bridgeMessage` is payable and may carry the chain's coin only where that coin is ETH (never on Rome); `bridgeMessageWETH` carries the bridge's WETH, which is how a Rome contract sends value. */
export const bridgeMessageAbi = parseAbi([
  "function bridgeMessage(uint32 destinationNetwork, address destinationAddress, bool forceUpdateGlobalExitRoot, bytes metadata) payable",
  "function bridgeMessageWETH(uint32 destinationNetwork, address destinationAddress, uint256 amountWETH, bool forceUpdateGlobalExitRoot, bytes metadata)",
]);

export interface SendMessage {
  /** The AggLayer network id of the chain the message goes to (`networkId` in `GET /v1/chains`). */
  destinationNetwork: number;
  /** The contract whose `onMessageReceived` runs there. */
  destinationAddress: Hex;
  /** What the receiver is handed as `data`. Only its hash is in the bridge's leaf; the bytes are in the BridgeEvent log. */
  data: Hex;
  /** Publish the global exit root in the same transaction. Off unless you know you need it. */
  forceUpdateGlobalExitRoot?: boolean;
}

/** A message to address 0: nothing sent there reaches anyone, so no send is built for it. */
function refuseZeroDestination(m: SendMessage): void {
  if (/^0x0{40}$/i.test(m.destinationAddress)) throw new Error("destinationAddress is the zero address: nothing sent there reaches anyone, so no calldata is built");
}

/** The calldata of `bridgeMessage`, to send to the bridge of the chain the message leaves. Send it with value 0 on Rome. Refuses a zero destination. */
export function encodeBridgeMessage(m: SendMessage): Hex {
  refuseZeroDestination(m);
  return encodeFunctionData({ abi: bridgeMessageAbi, functionName: "bridgeMessage", args: [m.destinationNetwork, m.destinationAddress, m.forceUpdateGlobalExitRoot ?? false, m.data] });
}

/** The calldata of `bridgeMessageWETH`: the message carries `amountWETH` of the bridge's WETH, parked by the adapter on the send. The caller must hold the WETH. Refuses a zero destination. */
export function encodeBridgeMessageWETH(m: SendMessage & { amountWETH: bigint }): Hex {
  refuseZeroDestination(m);
  return encodeFunctionData({ abi: bridgeMessageAbi, functionName: "bridgeMessageWETH", args: [m.destinationNetwork, m.destinationAddress, m.amountWETH, m.forceUpdateGlobalExitRoot ?? false, m.data] });
}

type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** A message as `/v1/messages` answers it (the fields this page needs; the API sends more: `stages`, `data`, `needsAttention`,...). */
export interface Message {
  id: string;
  status: "sent" | "certified" | "settled" | "ready_to_claim" | "claimed" | "in_rome_account" | "received";
  source: { networkId: number; name: string };
  destination: { networkId: number; name: string };
  /** The origin the receiver sees: the network and the address that called `bridgeMessage` (for a Solana wallet, its Rome address). */
  sender: { networkId: number; address: string; solanaWallet: boolean };
  /** The contract on the destination whose `onMessageReceived` runs. */
  receiver: string;
  /** The coin value the message carries, in wei, as text; often "0". */
  value: string;
  dataHash: string;
  /** The deposit count of the token sent in the same transaction to the same network, which is claimed first; null when none. */
  claimAfter: number | null;
  sourceTxHash: string;
  claimTxHash: string | null;
}

/** One step of a claim: an EVM transaction for the person to send. */
export interface ClaimStep {
  id: string;
  kind: string;
  chain: string;
  networkId: number | null;
  to: string | null;
  data: string | null;
  value: string;
  label: string;
}

/** The API's refusal: an HTTP status, its `code` (for example `not_claimable`, `claim_token_first`, `message_would_fail`, `bridge_paused`, `proof_not_ready`), its plain `message`, and any other fields it sent (`id`, `claimAfter`, the revert `data`). With the messages switch off the routes do not exist: a 404 whose code is the server's own "Not Found". */
export class SolgateError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

async function call(f: Fetch, url: string, init?: Parameters<Fetch>[1]): Promise<unknown> {
  const res = await f(url, init);
  const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string } & Record<string, unknown>;
  if (!res.ok) {
    const { error, message, ...extra } = body;
    throw new SolgateError(res.status, typeof error === "string" ? error : "error", typeof message === "string" ? message : `HTTP ${res.status}`, extra);
  }
  return body;
}

/** Tell the API about a send you have mined, so it tracks the message. `networkId` is the network the transaction was sent on. Answers the message rows of that transaction (the same transaction again answers the same rows). */
export async function recordMessage(f: Fetch, api: string, networkId: number, txHash: Hex): Promise<Message[]> {
  return ((await call(f, `${api}/v1/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ networkId, txHash }) })) as { messages: Message[] }).messages;
}

/**
 * The messages of a sender, a receiver or a wallet, newest first (one page; `next` is the cursor of the following one, null on the last). The three mean different things:
 * `sender` is the address that called `bridgeMessage` on the source network and finds a message in both directions;
 * `receiver` is the contract the message goes to; `wallet` finds the rows a wallet acts on (a send out of Rome) or that are addressed to it (a message into Rome), so it does not find a message sent into Rome by its sender.
 */
export async function listMessages(f: Fetch, api: string, filter: { sender: string } | { receiver: string } | { wallet: string }): Promise<{ items: Message[]; next: string | null }> {
  return (await call(f, `${api}/v1/messages?${new URLSearchParams(filter).toString()}`)) as { items: Message[]; next: string | null };
}

/** One message by id: its `status` says where it is (`ready_to_claim` is when someone may claim it). */
export async function fetchMessage(f: Fetch, api: string, id: string): Promise<Message> {
  return (await call(f, `${api}/v1/messages/${id}`)) as Message;
}

/** The claim step of a message: `steps` holds one EVM transaction to send on the destination chain, or none when the message is already claimed (`message` says so). The API has simulated it, so a claim the receiver would reject is a `SolgateError` `message_would_fail`, and nothing is handed out. */
export async function fetchMessageClaim(f: Fetch, api: string, id: string): Promise<{ steps: ClaimStep[]; message?: string }> {
  return (await call(f, `${api}/v1/messages/${id}/claim`)) as { steps: ClaimStep[]; message?: string };
}
