# AggLayer messages through Solgate

## What it is

A contract (or wallet) on one AggLayer chain can send a message to a contract on another chain, Rome Rubicon and Ethereum included. The bridge carries the message. Solgate does not stand in the path. What Solgate adds, behind the switch `AGGLAYER_MESSAGES` (off unless set; on for Rubicon, with `AGGLAYER_MESSAGES_SOLANA_WALLET` on and `AGGLAYER_MESSAGE_AUTOCLAIM` off), is a record of each message, tracking through the same stages as a token transfer, and a ready-made claim step. The bridge contracts work the same whether the switch is on or off.

## Where the code is

| Path | What |
|---|---|
| `backend/src/api/messages.ts`, `messagesteps.ts` | The message routes: record, list, one message, its proof, the claim step, multi-claim, the send step |
| `backend/src/api/record.ts` | Records the deposits of a transaction (tokens and messages), up to 16 per transaction, from the bridge's own events |
| `backend/src/worker/index.ts`, `messageclaims.ts` | Follows a message to `ready_to_claim`; claims it only for a listed receiver, from that receiver's own key |
| `docs/openapi/messages.yaml` | The OpenAPI description of the messages routes. The API serves it at `GET /v1/messages/openapi.yaml`, and tests read it |
| `web/src/messages/` | The Messages tab: send, sent, look up, claim |
| `contracts/lib/agglayer-contracts` | Polygon's bridge: `bridgeMessage`, `bridgeMessageWETH`, `claimMessage` |

## How it works

**Sending.** A sender calls on the source bridge:

- `bridgeMessage(destinationNetwork, destinationAddress, forceUpdateGlobalExitRoot, metadata)`. On Rome it must carry no value: Rome's gas token is the placeholder, so a native value cannot move.
- `bridgeMessageWETH(destinationNetwork, destinationAddress, amountWETH, force, metadata)` to carry value out of Rome. The bridge calls the ETH adapter's `burn`, so the value is parked in the adapter's escrow in whole SPL units of nine places (a multiple of 10^9 wei). The API's steps include the two one-time grants that the adapter needs first (the Helper's `approve_spl`, then the wrapper's `approve`).

The leaf holds only `keccak256(metadata)`. The full bytes are in the `BridgeEvent` log of the send. The origin address that the receiver sees is the caller of the bridge. A Solana wallet that sends through Rome's Solana path appears as its derived Rome address ([solana-wallet-path](solana-wallet-path.md)).

**Tracking.** `POST /v1/messages` records the messages of a transaction by reading its receipt, and the worker's recorder finds a message that nobody recorded. A message goes through the same stages as a token transfer (`sent`, `certified`, `settled`, `ready_to_claim`, `claimed`). A message that is sent in the same transaction as a token waits for that token's claim (`claimAfter`).

**Claiming.** Anyone may claim a message. The claimer pays the destination gas, including the gas of the receiver's code. The bridge proves the leaf, marks it claimed, and calls the receiver:

`onMessageReceived(address originAddress, uint32 originNetwork, bytes data)`

`GET /v1/messages/:id/claim` returns the claim transaction (simulated first). `POST /v1/messages/claims` returns one Multicall3 transaction for several messages, or one step per message with the reason there is no batch. A claim into Rome is paid in Rome gas, and the receiving chain's claimer pays there.

**Auto-claim into Rome** (`AGGLAYER_MESSAGE_AUTOCLAIM`, off on Rubicon). For a receiver that the deployment lists (`AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS`, optionally with the origins to accept), the worker claims from that receiver's own claim key. The receiver's owner funds that key with Rome gas, so the key's balance is the prepayment. The worker never sends a `claimMessage` from its hot key (whose provider would allow one, [app](app.md)). A key that cannot cover a claim leaves the message at `ready_to_claim`, where the claim step still works. The key signs only `claimMessage` to the Rome bridge for that receiver, with value 0 and a gas cap.

## Roles and keys involved

- The sender: signs the send.
- Anyone: can claim.
- The receiver contract: decides what a message does. It must check that `msg.sender` is the bridge, that `originNetwork` and `originAddress` are the sender it trusts, and keep its own nonce if it must act exactly once.
- A receiver's claim key (auto-claim only): held by the receiver's owner.

## Invariants and what fails closed

- A revert in the receiver reverts the whole claim (`MessageFailed`). The leaf stays unclaimed, so it can be claimed again.
- While the bridge is paused, sends and claims revert. A message already sent is not lost.
- The bridge has no reentrancy guard for messages: a receiver may send a message back from inside its handler.
- A native USDC value cannot leave Rome with a message or without one.
- Every message claim on Rome first calls the ETH adapter's `mint` (a value of 0 does nothing). A value arrives as the adapter's token, never as native coin.
- The record routes read amounts and destinations from the receipt, not from the request. A transaction that carries a deposit to a network Solgate does not carry is skipped.
- Messages routes of a deployment where the switch is off answer 404, and a recorded transaction in a direction whose switch is off answers 403.

## What to look at first

1. `messageclaims.ts`: `assertMessageClaim` (what the receiver key signs) and the caps.
2. `messagesteps.ts`: the send steps, the WETH grants and the multi-claim.
3. `record.ts`: that the recorded row equals the event.
4. The receiver contract pattern in the section above, which is the receiver's responsibility.
