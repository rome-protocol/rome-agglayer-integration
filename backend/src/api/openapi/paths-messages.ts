// The messages routes (/v1/messages): cross-chain messages over the AggLayer bridge. They answer only while the `messages` switch is on.
import { arr, bool, enumOf, fail, int, json, nullable, obj, ok, op, param, ref, str } from "./build.js";
import type { Json } from "./spec.js";

type Obj = { [k: string]: Json };
const S = (name: string): Obj => ref("schemas", name);
const id = param("id", "path", { type: "string", format: "uuid" }, "The message's id.");
const address = (description: string): Obj => str(description, { pattern: "^0x[0-9a-fA-F]{40}$" });

export function messagePaths(): Obj {
  return {
    "/v1/messages": {
      post: op({
        id: "recordMessages", tag: "Messages", summary: "Record the messages of a sent transaction", switch: "messages",
        description: "Reads the transaction's receipt from the source network and records its bridge deposits: up to 16 leaves per transaction, any mix of tokens and messages, each to a network Solgate carries. A message's `claimAfter` is the nearest token before it in the transaction that goes to the same network; otherwise null.\nThe answer holds the message rows only (the token rows are recorded too and are in `/v1/transfers`). The same transaction posted again answers 200 with `created: false`.\nRecording follows the direction's switch: a transaction out of the Rome chain while sending out is switched off is 403 `outbound_disabled`, and into it 403 `inbound_disabled`.",
        body: { schema: obj({ networkId: int("The network the transaction was sent on.", { minimum: 0 }), txHash: str("The mined transaction.", { pattern: "^0x[0-9a-fA-F]{64}$" }), solanaWallet: str("A Solana public key. A hint that the sender is that wallet; it counts only when the wallet's Rome address is the receipt's sender.") }, ["networkId", "txHash"]) },
        responses: { ...ok("Recorded.", S("MessageRecordAnswer"), "201"), "200": { description: "Already recorded.", content: json(S("MessageRecordAnswer")) }, ...fail(400, 403, 404, 429, 503) },
      }),
      get: op({
        id: "listMessages", tag: "Messages", summary: "List messages, or follow them (feed)", switch: "messages",
        description: "Message rows only. Give one of `wallet`, `sender`, `receiver` or `since`; with none, 400 `bad_request`. An address is a 0x address or a Solana public key.\n\n**List** (newest first): `wallet` (the rows the wallet acts on and the rows addressed to it), or `sender` (the origin address; `receiver` may narrow it), or `receiver`. `from`, `to` and `status` narrow any of them. `cursor` is the `next` of the page before; `next` is null on the last page.\n\n**Feed** (oldest first, for a program that polls): `since` is the `next` of an earlier feed answer, or an ISO time. It returns the rows updated after it and needs no address. A row shows again only when it changes (its status, its flag, a claim), and a change appears once it is five seconds old. A program that keeps its own record of a row ignores a repeat with nothing new. An ISO time with an offset must be URL-encoded (`%2B`): a raw `+` reads as a space and gives 400. A query parameter given twice is 400.",
        parameters: [param("wallet", "query", "string", "The rows the wallet acts on and those addressed to it.", false), param("sender", "query", "string", "The origin address of the message (the caller of bridgeMessage).", false), param("receiver", "query", "string", "The receiver address.", false), param("from", "query", { type: "integer", minimum: 0 }, "The source network id.", false), param("to", "query", { type: "integer", minimum: 0 }, "The destination network id.", false), param("status", "query", enumOf(["sent", "certified", "settled", "ready_to_claim", "claimed", "in_rome_account", "received", "claimable"]), "`claimable` is `ready_to_claim`; a row whose claim the chain already records is shown as `claimed` and is left out of it.", false), param("limit", "query", { type: "integer", minimum: 1, maximum: 50, default: 20 }, "Page size.", false), param("cursor", "query", "string", "The `next` of the page before. Not with `since`.", false), param("since", "query", "string", "Feed mode: the `next` of a feed answer, or an ISO time.", false)],
        responses: { ...ok("A page or a feed answer.", S("MessagePage")), ...fail(400, 404, 429, 503) },
      }),
    },
    "/v1/messages/code": { get: op({
      id: "getCodeFacts", tag: "Messages", summary: "What the code at an address says", switch: "messagesScreens",
      description: "Whether an address holds code on a network, and whether that code carries the selector of the message handler, `onMessageReceived(address,uint32,bytes)` (`0x1806b5f2`). It reads the code from the network's node. An answer is kept for five minutes per network and address. A fact about the bytes only: a contract behind a proxy may not show a handler, and a selector in the code is no proof that the handler works. `hasCode` and `hasHandler` are both null when Solgate has no node for the network or the read failed.\nThe route needs the `messagesScreens` switch on top of `messages`; with it off the path is read as a message id.",
      parameters: [param("network", "query", { type: "integer", minimum: 0 }, "The AggLayer network id.", true), param("address", "query", { type: "string", pattern: "^0x[0-9a-fA-F]{40}$" }, "The address to look at.", true)],
      responses: { ...ok("What the code says.", S("CodeFacts")), ...fail(400, 404, 429) },
    }) },
    "/v1/messages/{id}": { get: op({ id: "getMessage", tag: "Messages", summary: "One message", switch: "messages", description: "404 `not_found` for an unknown id, and for the id of a token row (it is a transfer, not a message).", parameters: [id], responses: { ...ok("The message.", S("Message")), ...fail(404, 429, 503) } }) },
    "/v1/messages/{id}/proof": { get: op({
      id: "getMessageProof", tag: "Messages", summary: "The raw proof of a message's claim", switch: "messages",
      description: "What the destination bridge's `claimMessage` takes, under the names of its arguments, and the calldata built from them (the same as the claim step's `data`). Kept five minutes. 409 `proof_not_ready` until the source network's bridge service can prove the deposit; 409 `not_claimable` when the destination's bridge is not known.",
      parameters: [id], responses: { ...ok("The proof.", S("Proof")), ...fail(404, 409, 429, 503) },
    }) },
    "/v1/messages/{id}/claim": { get: op({
      id: "getMessageClaim", tag: "Messages", summary: "The step that claims a message, with its cost", switch: "messages",
      description: "Every check runs in order before a step is handed out: the message is ready (409 `not_claimable`), not claimed already (answers 200 with no steps and says so in `message`; the multi-claim route answers 409 `already_claimed` instead), the bridge is not paused (409 `bridge_paused`), the token sent in the same transaction is claimed first (409 `claim_token_first`, with `claimAfter`), the receiver holds code (409 `receiver_has_no_code`), the proof is ready (409 `proof_not_ready`), and the claim simulated on the destination would pass (409 `message_would_fail`, with the node's words and a `reason`: `receiver_rejects`, `receiver_call_failed` (the receiver's call failed after the claim paid its value on a Rome chain), `would_fail`, `refused` or `too_large`).\n`cost` is the estimate of the claim at the chain's gas price now; `usdc` only on the Rome chain, whose coin is taken as one dollar. On the Rome chain it is an upper bound.\nWith `solanaWallet` and a destination that is the Rome chain, the step is `rome-call-from-solana`: the same call, signed by that Solana wallet. Anyone may claim, so the wallet need not be the receiver. For any other destination, 400 `evm_wallet_needed`. A claim too large to ride in one v1 transaction is 400 `message_too_large_for_solana_wallet` (an EVM wallet takes it).\nThe API builds this step whether or not `messagesSolanaWallet` is on; the Solgate page offers a Solana wallet its message steps only while that switch is on.",
      parameters: [id, param("solanaWallet", "query", "string", "A Solana wallet that signs the claim.", false)], responses: { ...ok("The claim.", S("MessageClaimAnswer")), ...fail(400, 404, 409, 429, 503) },
    }) },
    "/v1/messages/claims": { post: op({
      id: "claimMessages", tag: "Messages", summary: "Claim up to 10 messages together", switch: "messages",
      description: "All the messages must go to one network (else 400). Each is checked exactly as in the claim of one message; any refusal is 409 with the message's `id` named, and no step is handed out (an already claimed message is 409 `already_claimed`).\nIf the destination is not the Rome chain and has Multicall3, the answer is ONE `evm-tx`: `aggregate3` with `allowFailure` false and the claims in order, simulated and estimated as a whole, with `cost`; `batched` is true. Otherwise (the Rome chain, where one claim takes more than half of what one atomic transaction carries; a chain with no Multicall3; or a single message) the answer is one step per message, in the same order, with `batched` false and the `reason`; `cost` is their sum.\nA Solana wallet is allowed only for a Rome destination (400 `evm_wallet_needed` otherwise). When the batch reverts as a whole, each message is tried alone and the 409 `message_would_fail` names the one that fails (`id`).\nThe API builds this step whether or not `messagesSolanaWallet` is on; the Solgate page offers a Solana wallet its message steps only while that switch is on.",
      body: { schema: obj({ ids: { type: "array", minItems: 1, maxItems: 10, uniqueItems: true, items: { type: "string", format: "uuid" } }, solanaWallet: str() }, ["ids"]) },
      responses: { ...ok("The claims.", S("MessageClaimsAnswer")), ...fail(400, 404, 409, 429, 503) },
    }) },
    "/v1/messages/send": { post: op({
      id: "sendMessage", tag: "Messages", summary: "Build the transaction that sends a message", switch: "messages",
      description: "One end must be the Rome chain, both must be networks Solgate carries, and they must differ. An EVM wallet gets an `evm-tx` to the source chain's bridge. A Solana wallet is allowed only when `from` is the Rome chain, and gets a `rome-call-from-solana` step; a Solana wallet into the Rome chain is 400 `evm_wallet_needed`.\n\nValue: out of the Rome chain only as the bridge's WETH, in whole multiples of 1,000,000,000 wei (400 `value_not_whole_units`); two one-time grants come first when they are short (`grant-token`, then `grant-bridge`). A Solana wallet cannot carry value (400 `value_needs_evm_wallet`). Into the Rome chain, from a chain whose coin is ETH, value is the call's own value; from a chain whose coin is not ETH, 400 `value_not_supported`.\nA direction whose switch is off is 403 `outbound_disabled` or `inbound_disabled`. A paused source bridge is 409 `bridge_paused`. When Solgate has a node for the source chain, the call is simulated from the wallet's address and estimated; a failure is 409 `send_would_fail` with the node's words. While a grant is still to be signed the send is not simulated.\nA receiver that is the zero address is 400 `bad_receiver`. `origin` is the address the receiver will see as the sender. A receiver with no code on the destination is a warning, never a refusal. Record the sent transaction afterwards with `POST /v1/messages`.\nThe API builds this step whether or not `messagesSolanaWallet` is on; the Solgate page offers a Solana wallet its message steps only while that switch is on.",
      body: { schema: obj({ from: int("The source network id.", { minimum: 0 }), to: int("The destination network id.", { minimum: 0 }), receiver: address("The contract on the destination whose onMessageReceived runs."), data: str("The message, as 0x hex, at most 8192 bytes.", { pattern: "^0x([0-9a-fA-F]{2})*$" }), value: str("Wei, as text.", { pattern: "^[0-9]+$", default: "0" }), forceUpdateGlobalExitRoot: { type: "boolean", default: true }, wallet: str("A 0x address, or a Solana public key.") }, ["from", "to", "receiver", "data", "wallet"]) },
      responses: { ...ok("The steps.", S("SendAnswer")), ...fail(400, 403, 409, 429, 503) },
    }) },
  };
}

export function messageSchemas(): Obj {
  const cost = obj({ networkId: int(), gas: str("The estimate, in gas units."), gasPrice: str("The chain's gas price now, in its base units."), fee: str("gas times gasPrice, in the chain's base units."), usdc: str("The fee in dollars, only on the Rome chain (its coin is taken as one dollar).") }, ["networkId", "gas", "gasPrice", "fee"]);
  const message = obj({
    id: str("", { format: "uuid" }), status: S("Status"), needsAttention: bool(), source: S("Network"), destination: S("Network"),
    sender: obj({ networkId: int(), address: str(), solanaWallet: bool("The address is a Solana wallet's Rome address.") }, ["networkId", "address", "solanaWallet"], "The origin the receiver sees."),
    receiver: str("The contract on the destination whose onMessageReceived runs."), value: str("The coin the message carries, in wei."), dataHash: str("keccak256 of the data (the leaf holds only the hash)."),
    data: nullable(str("The data as 0x hex, null until the source network's bridge service has indexed it. In a list, also null when the data is larger than 8192 bytes (`dataTooLarge`): `GET /v1/messages/{id}` gives it.")), dataTooLarge: bool("True in a list when the data is larger than 8192 bytes and is left out."),
    claimAfter: nullable(int("The deposit count of the token sent in the same transaction to the same network, which is claimed first.")), sourceTxHash: str(), claimTxHash: nullable(str()),
    stages: arr(S("Stage")), createdAt: str("", { format: "date-time" }), updatedAt: str("", { format: "date-time" }),
  }, ["id", "status", "needsAttention", "source", "destination", "sender", "receiver", "value", "dataHash", "data", "dataTooLarge", "claimAfter", "sourceTxHash", "claimTxHash", "stages", "createdAt", "updatedAt"]);
  return {
    CodeFacts: obj({ hasCode: nullable(bool("Whether the address holds code on the network.")), hasHandler: nullable(bool("Whether that code carries the selector of onMessageReceived(address,uint32,bytes).")) }, ["hasCode", "hasHandler"]),
    Message: message,
    MessageRecordAnswer: obj({ created: bool(), messages: arr(S("Message")) }, ["created", "messages"]),
    MessagePage: obj({ items: arr(S("Message")), next: nullable(str("List: the cursor of the next page, null on the last. Feed: always a cursor to poll with.")) }, ["items", "next"]),
    Proof: obj({
      bridge: str("The destination network's bridge."), l1InfoTreeIndex: int(), calldata: str("claimMessage with these arguments."),
      proof: obj({ smtProofLocalExitRoot: arr(str(), "32 hashes."), smtProofRollupExitRoot: arr(str(), "32 hashes."), globalIndex: str("A decimal string."), mainnetExitRoot: str(), rollupExitRoot: str(), originNetwork: int(), originAddress: str(), destinationNetwork: int(), destinationAddress: str(), amount: str("A decimal string."), metadata: str() }, [], "The arguments of the bridge's claimMessage, under the names of its ABI."),
    }, ["bridge", "l1InfoTreeIndex", "proof", "calldata"]),
    Cost: cost,
    MessageClaimAnswer: obj({ steps: S("Steps"), cost: S("Cost"), message: str("Why there is nothing to sign, when there is nothing.") }, ["steps"]),
    MessageClaimsAnswer: obj({ steps: S("Steps"), batched: bool(), reason: str("Why there is no batch, when there is none."), cost: S("Cost") }, ["steps", "batched"]),
    SendAnswer: obj({ steps: S("Steps"), origin: str("The address the destination will see as the sender."), cost: S("Cost"), warnings: arr(enumOf(["receiver_has_no_code"])) }, ["steps", "origin"]),
  };
}
