// Every error code the API can answer, with the status it comes with, what it means and what a caller does next. The OpenAPI description serves this table
// (components.schemas.ErrorCode, with `x-errors`), and backend/test/openapi.test.ts holds it to the code: a code the source can answer and this table lacks fails the test.
// The words are for an integrator or an agent: plain, no internal names.

/** `never`: fix the request (or stop); the same request will not work. `later`: the same request may work after a wait. `after`: do the named thing first, then ask again. */
export type Retry = "never" | "later" | "after";

export interface ErrorInfo {
  /** The HTTP statuses the code comes with. */
  status: number[];
  meaning: string;
  /** What to do. */
  action: string;
  retry: Retry;
}

const e = (status: number | number[], meaning: string, action: string, retry: Retry): ErrorInfo => ({ status: ([] as number[]).concat(status), meaning, action, retry });

/** The requests that carry a bad value of one field: fix the field named in the message. */
const field = (what: string): ErrorInfo => e(400, what, "Fix the value and send the request again. The message names the field.", "never");

export const ERROR_CODES: Record<string, ErrorInfo> = {
  // Any route
  rate_limited: e(429, "Too many requests from this address.", "Wait a minute, then ask again. Back off for longer on each repeat. A burst that reaches the edge is answered 429 or 503 before the API sees it, and that body may not be JSON.", "later"),
  upstream_unavailable: e(503, "Something Solgate reads (a chain node, a bridge service, the registry) did not answer, and nothing earlier was kept to serve.", "Ask again in a few seconds, with a growing wait.", "later"),
  bad_request: field("A parameter or a body field is missing or malformed."),

  // Wallets, addresses, networks, tokens
  bad_wallet: field("A wallet address is missing, malformed, of the wrong kind for the route, or both `account` and `solanaWallet` were given."),
  bad_address: field("`address` is not a 0x token address."),
  bad_network: field("A network is not usable: `network`, `originNetwork` or `romeNetwork` is not a network id of the kind the route needs, or a message's `from` and `to` are the same network, neither is the Rome chain, or one is not a network Solgate carries."),
  bad_origin_network: field("`originNetwork` is not an AggLayer network id."),
  bad_origin_token: field("`originToken` is not a 0x token address."),
  bad_source: field("`source` is not a network id, or it is the Rome chain where another chain is needed."),
  bad_destination: field("`destination` is not a network id, or it is the Rome chain where another chain is needed."),
  bad_direction: field("`direction` is not `out` or `in`."),
  bad_amount: e(400, "`amount` is not a whole number of base units above zero, is too large for the chain, or is not a multiple of the smallest step the token moves in. The answer's `reason` says which (`zero`, `too_large`, `too_small`, `step`); for `step` it also carries `unit`, `rounded` and `decimals`; for `too_small`, `min`.", "Send an amount in base units that is a whole multiple of `unit` when `reason` is `step`, and at least `min` when it is `too_small`.", "never"),
  bad_recipient: field("`recipient` is the zero address: nothing sent there reaches anyone, so nothing is built."),
  bad_receiver: field("`receiver` is the zero address: nothing sent there reaches anyone, so nothing is built."),
  bad_kind: field("`kind` is not one of the route kinds the route lists."),
  bad_mint: e(400, "The mint was not found on Solana.", "Check the mint address.", "never"),
  invalid_mint: field("`mint` is not a Solana mint address."),
  bad_token: field("A token address is not usable: `token` of a quote is not a 0x address, `romeToken` is not the token's address on the Rome chain, or `originToken` is not the token's address on its home chain (the chain's own coin is not set up here)."),
  bad_adapter: field("`adapter` is not the token's address on the Rome chain."),
  bad_from: field("`from` is not the requester's address."),
  bad_after: field("`after` is not a position (a whole number)."),
  bad_cursor: field("`cursor` is not one this list gave."),
  bad_limit: field("`limit` is not a whole number in the range the route allows."),
  bad_query: field("The search text is longer than the route allows."),
  bad_state: field("`state` is not one of the states the route lists."),
  bad_tx: field("`txHash` is not a transaction hash, or the transaction carries no deposit of the kind the route records."),
  network_required: field("`network` must name a Rome chain's network id."),
  unknown_chain: e(400, "The chain is not one Solgate serves.", "Read `GET /v1/chains` for the networks it serves.", "never"),
  unknown_token: e(400, "The token is not on Solgate's list.", "Read `GET /v1/tokens` for the tokens it carries.", "never"),
  token_not_supported: e([400, 409], "The token cannot be sent. The answer's `reason` says why (for example a Token-2022 mint, a transfer hook, a mint that cannot be transferred, or a token a bridge of its own carries).", "Do not send this token. There is nothing to retry.", "never"),
  token_not_carried: e(409, "The token is not carried on this route or chain. The answer names the `chain`.", "Pick a route the token is carried on (`GET /v1/tokens`, field `evm`).", "never"),
  token_not_set_up: e(409, "The token has no Solana-side setup yet, so a claim of it cannot be built. A deposit of it waits safely in the bridge.", "Ask again later; a token that stays unset-up needs its setup finished first.", "later"),
  token_stopped: e(409, "The token has been stopped by its list entry; no claim or quote is offered for it.", "Nothing to retry. The answer's `reason` and `url` say why when they are known.", "never"),
  usdc_not_supported: e(400, "USDC is carried by Circle's own bridge, not by Solgate.", "Use Circle's bridge for USDC.", "never"),
  legacy_exit_only: e(409, "An earlier form of the token: it can only go back to the chain it came from.", "Send it to its origin chain, or use the current token.", "never"),
  chain_not_set_up: e(400, "The chain's bridge is not known to Solgate yet.", "Pick another chain, or ask again later.", "later"),
  no_wrapper: e(409, "The token has not been added on the Rome chain yet.", "Finish adding the token first, then ask again.", "after"),
  not_recorded: e(409, "The token is added on the Rome chain but not yet recorded on the list.", "Finish the listing step first, then ask again.", "after"),
  listing_closed: e(403, "Adding tokens is not open to this token.", "Nothing to retry.", "never"),
  no_name: e(400, "The mint has no name, so it cannot be added.", "Nothing to retry for this mint.", "never"),
  external_pointer: e(400, "The mint's name sits in another account, so it cannot be added.", "Nothing to retry for this mint.", "never"),
  bad_name: e(400, "The token's name is not valid.", "Nothing to retry for this mint.", "never"),
  bad_symbol: e(400, "The token's symbol is not valid.", "Nothing to retry for this mint.", "never"),
  grandfathered: e(400, "The mint already has a token from an earlier factory.", "Use the existing token (`GET /v1/tokens`).", "never"),
  name_taken: e(409, "The name or symbol is too close to one a listed token has.", "Choose another name or symbol.", "never"),
  no_token: e(404, "There is no token at that address.", "Check the address.", "never"),
  not_a_token: e(404, "There is no token at that address on that chain.", "Check the address and the network.", "never"),
  no_logo: e(404, "There is no logo for that asset or token.", "Nothing to retry.", "never"),
  logo_removed: e(403, "The logo was removed.", "Nothing to retry.", "never"),
  logo_exists: e(409, "The token has a logo already.", "Nothing to retry.", "never"),
  logo_too_large: e(400, "The image is larger than the route takes.", "Send a smaller image.", "never"),
  bad_image: e(400, "The image is not a PNG, JPEG, WebP or GIF, or is too large in pixels.", "Send a different image.", "never"),
  bad_signature: e(401, "The signature is not a good one for this image and token.", "Sign again with the requester's wallet.", "never"),
  expired: e(400, "The signature has expired.", "Sign again.", "never"),
  bad_expiry: e(400, "The signature expires further ahead than ten minutes.", "Sign again with an earlier expiry.", "never"),
  nonce_used: e(409, "That signature was used already.", "Sign again with a new nonce.", "never"),
  not_the_requester: e(403, "Only the wallet that began the setup can give it a logo.", "Sign with that wallet.", "never"),
  not_current: e(409, "That setup is no longer the token's: it was cancelled or replaced.", "Read the token's setup again.", "after"),
  unknown_setup: e(404, "No setup of that token is known yet.", "Ask again in a few minutes.", "later"),
  metadata_unreadable: e(409, "The mint's name could not be read just now.", "Ask again shortly.", "later"),
  solana_account_not_listed: e(409, "A Solana account the step needs is not in the list the call carries.", "Build the steps again, then sign.", "after"),
  invalid_receiver: e(400, "The token refuses the receiver address.", "Send to a different address.", "never"),
  origin_not_verified: e(409, "The token's origin is not verified yet.", "Ask again after the origin is verified.", "later"),
  name_unavailable: e(409, "The token's name could not be read from its source.", "Ask again shortly.", "later"),
  owner_only: e(403, "The call is for the factory's owner.", "Nothing to retry.", "never"),
  uri_base_empty: e(409, "The factory has no token address base set.", "Nothing to retry until it is set.", "later"),
  retired_form: e(409, "That form of the token is retired.", "Use the current token.", "never"),
  name_not_allowed: e(409, "The token's name or symbol is not allowed.", "Choose another.", "never"),

  // Switches
  outbound_disabled: e(403, "Sending out of the Rome chain is switched off here.", "Read `GET /v1/switches` (`outbound`). Nothing to retry until it is on.", "never"),
  inbound_disabled: e(403, "Sending into the Rome chain is switched off here.", "Read `GET /v1/switches` (`inbound`). Nothing to retry until it is on.", "never"),
  messages_disabled: e(403, "Messages are switched off here.", "Read `GET /v1/switches` (`messages`).", "never"),
  bridge_paused: e(409, "The chain's bridge is paused.", "Wait and ask again; nothing is built while it is paused.", "later"),

  // Transfers, claims
  tx_not_found: e(404, "The transaction is not mined yet, or is not on that network.", "Wait for the transaction to be mined, then record it again.", "later"),
  not_found: e(404, "No record has that id, or the route does not exist here.", "Check the id.", "never"),
  not_claimable: e(409, "The deposit cannot be claimed with this call now. The answer's `reason` says why when there is one: `not_ready` or `nothing_required` (not ready to claim yet), `not_loaded` (the destination chain is not available just now), `complete` (the transfer is already complete).", "For `complete`, stop: nothing is left to do. Otherwise poll the record until its status is `ready_to_claim`, then ask for the claim again; if it reaches `claimed` or `received` first, nothing is left to do.", "later"),
  already_claimed: e(409, "The deposit is claimed already.", "Nothing to do.", "never"),
  claim_token_first: e(409, "A token sent in the same transaction must be claimed first. The answer's `claimAfter` is its deposit count.", "Claim the token, then claim this message.", "after"),
  proof_not_ready: e(409, "The proof is not ready yet.", "Ask again in a few seconds, with a growing wait.", "later"),
  receiver_has_no_code: e(409, "The receiver address holds no code on the destination, so nothing would run.", "Send the message to a contract.", "never"),
  message_would_fail: e(409, "The claim would fail on the destination, so nothing was built. The answer's `reason` says why (`receiver_rejects`, `receiver_call_failed`, `would_fail`, `refused`, `too_large`). `receiver_call_failed`: the receiver's call failed after the claim paid its value on a Rome chain, by its own revert or by Rome's one-track rule (a legacy-track call after the payout's mint).", "Do not sign. For `receiver_call_failed`, the receiver's developer keeps a receiver that takes value on the cached track, or sends the value as a separate token. For `receiver_rejects`, read the receiver's behavior. For `would_fail`, try again later.", "never"),
  send_would_fail: e(409, "The send would fail, so nothing was built.", "Do not sign. Change the call, or try again later.", "never"),
  not_available: e(409, "Sends from that chain are not available right now.", "Ask again shortly.", "later"),
  not_in_account: e(409, "There are no tokens ready to move to the wallet.", "Nothing to do, or claim first.", "never"),
  account_frozen: e(409, "A token account the step moves tokens through is frozen by the token's issuer. The answer's `account` says which and `issuer` names the issuer when known.", "Do not sign. Ask the issuer to thaw the account.", "never"),
  memo_required: e(409, "A token account needs a memo on each incoming transfer, which a transfer made here cannot carry.", "Nothing to retry.", "never"),
  cpi_guard_on: e(409, "A token account has its CPI guard on, which blocks the move.", "Turn the guard off in the wallet, then ask again.", "after"),
  evm_wallet_needed: e(400, "The route needs an EVM wallet.", "Give a 0x wallet.", "never"),
  value_needs_evm_wallet: e(400, "A message that carries value is sent from an EVM wallet.", "Give a 0x wallet, or send with no value.", "never"),
  value_not_supported: e(400, "A message from that chain cannot carry value (its coin is not ETH).", "Send with no value.", "never"),
  value_not_whole_units: e(400, "Out of the Rome chain, value goes in whole multiples of 1,000,000,000 wei.", "Round the value to a whole multiple.", "never"),
  message_too_large_for_solana_wallet: e(400, "The message data is too large for a Solana wallet to send or claim in one transaction.", "Use an EVM wallet.", "never"),

  // Account preparation
  account_repair_busy: e(429, "A token account of the wallet is being prepared.", "Ask again in a few minutes.", "later"),
  account_repair_failed: e(503, "The wallet's token account could not be prepared just now.", "Ask again shortly.", "later"),
};
