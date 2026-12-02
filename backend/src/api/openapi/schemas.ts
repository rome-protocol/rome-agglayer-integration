// The schemas of the description. Each lists the fields a caller reads; a field not listed may appear and is to be ignored.
import { STATUSES } from "../../transfers/types.js";
import { STEP_KINDS } from "../../routes/steps.js";
import { arr, bool, enumOf, int, nullable, obj, ref, str } from "./build.js";
import { ERROR_CODES } from "./errors.js";
import type { Json } from "./spec.js";

type Obj = { [k: string]: Json };

const S = (name: string): Obj => ref("schemas", name);
const addr = (description: string): Obj => str(description, { pattern: "^0x[0-9a-fA-F]{40}$" });
const units = (description: string): Obj => str(`${description} A whole number as text, in base units.`, { pattern: "^[0-9]+$" });
const solana = (description: string): Obj => str(`${description} A Solana address (base58).`);
const network = obj({ networkId: int("The AggLayer network id."), name: str() }, ["networkId", "name"]);

export function schemas(): Obj {
  return {
    Error: obj({
      error: S("ErrorCode"),
      message: str("Words for a person. The code is what a program reads."),
      reason: str("On some codes, a finer cause (see the code's meaning)."),
      id: str("A multi-claim refusal: the message it is about."),
      claimAfter: int("With `claim_token_first`: the deposit count of the token to claim first."),
      field: str("On a code that names one, the part that is not valid."),
    }, ["error", "message"], "Every error is a JSON object with a stable `error` code and a `message`. Other fields depend on the code and are described with it."),
    ErrorCode: { type: "string", description: "The code of an error answer, with what it means and what to do (`x-errors`). `x-errors.<code>.retry` is `never` (fix the request or stop), `later` (the same request may work after a wait) or `after` (do the named thing first, then ask again).", enum: Object.keys(ERROR_CODES), "x-errors": Object.fromEntries(Object.entries(ERROR_CODES).map(([c, i]) => [c, { status: i.status, meaning: i.meaning, action: i.action, retry: i.retry }])) },
    Status: enumOf(STATUSES, "Where a deposit is. `sent`: the transaction is recorded. `certified`: the origin chain's block is final, so its certificate goes to the AggLayer. `settled`: the certificate is on Ethereum. `ready_to_claim`: the claim can be made now. `claimed`: claimed on the destination. `received`: delivered, the record is closed (an EVM receiver right after the claim; a Solana wallet once the tokens are in its own token account). `in_rome_account` is no longer written."),
    Network: network,
    SkipIf: { description: "A read that proves a step is already done. Run it again just before signing: a quote is a 30 second snapshot. `evm-call`: call `to` with `data` on the network; the step is done when the answer, read as a number, is at least `atLeast`. `solana-account-exists`: the step is done when the account exists.", oneOf: [
      obj({ read: { const: "evm-call" }, networkId: int(), to: addr("The contract to call."), data: str("The call data, 0x hex."), atLeast: units("The answer must be at least this.") }, ["read", "networkId", "to", "data", "atLeast"]),
      obj({ read: { const: "solana-account-exists" }, account: solana("The account that must exist.") }, ["read", "account"]),
    ] },
    StepFee: obj({ lamports: units("SOL to add, in lamports."), recipient: solana("Who receives it.") }, ["lamports", "recipient"], "A flat bridge fee in SOL that a Solana wallet adds to this step's own transaction, as one System Program transfer to `recipient` after the step's calls (so a failed call takes no fee). Never on an EVM wallet's step."),
    Step: obj({
      id: str("Which step: `grant-token`, `grant-bridge`, `send`, `claim`, `claim-batch`, `fund-move`, `create-token-account`, `move-to-wallet`, `create-token`, `record-token`, `migrate-legacy`, `receive`. A step is named the same whoever signs it."),
      kind: enumOf(STEP_KINDS, "How the step is signed and sent. `evm-tx`: an EVM transaction from an EVM wallet on `networkId`: send `data` to `to` with `value` wei of the chain's coin. `rome-call-from-solana`: the same kind of call to a contract on the Rome chain, signed by a Solana wallet as one Solana v1 transaction (`to`, `data` and `value` are the call; `value` is always 0). `solana-instructions`: a plain Solana transaction; `to` and `data` are null and `params` says what to build (`params.op` is `fund-move` or `create-token-account`). `solana-receive`: a Solana wallet's claim on the Rome chain and the move of the tokens to its own account, as one Solana v1 transaction; `receive.parts` lists what goes in it."),
      chain: str("The chain's name, or `Solana`."),
      networkId: nullable(int("The AggLayer network id of the chain the step is for; null for a plain Solana transaction.")),
      to: nullable(addr("The contract the call goes to.")),
      data: nullable(str("The call data, 0x hex.")),
      value: units("The chain's coin to send with the call."),
      label: str("Plain words for the person signing."),
      oneTime: bool("The step is a one-time grant: it is not needed again once done."),
      skipIf: nullable(S("SkipIf")),
      relayOnRefusal: { const: false, description: "Always false: the wallet signs the call itself." },
      params: { type: "object", description: "`solana-instructions` only. For `fund-move`: `programId`, `chainId`, `mint`, `amount` (SPL units), `wallet`, `romeAddress`, `tokenProgram`, `wrapSol`. For `create-token-account`: `mint`, `wallet`, `tokenProgram`.", additionalProperties: { type: ["string", "number", "boolean"] } },
      receive: { type: "object", description: "`solana-receive` only: `parts` (the instruction groups of the one Solana v1 transaction, in order: `create-token-account`, or `rome-call` with `role` `claim` or `move`, `to`, `data`, `accounts`, `feeFields`) and `limits` (the size the transaction was fitted to)." },
      fee: S("StepFee"),
    }, ["id", "kind", "chain", "networkId", "to", "data", "value", "label", "oneTime", "skipIf"], "One transaction the caller signs and sends: Solgate builds the steps, and the caller signs and broadcasts them in order, each on its own chain, paying that chain's gas."),
    Steps: arr(S("Step"), "The steps, in order, with what is already done left out."),
    Chain: obj({
      networkId: int("The AggLayer network id."), name: str(), kind: enumOf(["rome", "ethereum", "agglayer"], "`rome`: a Rome chain. `ethereum`: Ethereum. `agglayer`: another AggLayer chain."), vm: str("`evm`."),
      nativeSymbol: str("The chain's coin."), nativeDecimals: int(), chainId: int("The EVM chain id."),
      etaSeconds: nullable(int()), etaInSeconds: nullable(int("Measured seconds for a transfer into the Rome chain from this chain; null until measured.")), etaOutSeconds: nullable(int("Measured seconds for a transfer out of the Rome chain to this chain; null until measured.")),
      autoClaim: nullable(bool("Whether the chain claims for the person; null when not known (the person claims).")), claimOnChain: nullable(str("`user`: the person sends the claim on this chain and pays its gas. Any other value: the chain sends it for the person. Null: not known; the person claims.")),
      explorerUrl: str(), publicRpcUrl: nullable(str("A public node of the chain, when it has one.")), romeEvmProgramId: str("A Rome chain's program on Solana."), logo: str("A path under the API that serves the logo."),
      solana: nullable(obj({ cluster: str(), explorerUrl: str() })), bridge: nullable(obj({ name: str(), by: str(), logo: str() })),
    }, ["networkId", "name", "kind", "nativeSymbol", "nativeDecimals"]),
    ChainsAnswer: obj({ chains: arr(S("Chain")), stale: bool("An earlier copy was served because a read failed.") }, ["chains", "stale"]),
    Token: obj({
      address: addr("The token on the Rome chain."), mint: solana("The token's SPL mint on Solana."), symbol: str(), name: str(), originName: str("The token's own name on its home chain, for a token born elsewhere."), originSymbol: str(),
      decimals: int("The decimals every amount of this token is in throughout this API (a quote's `amount`, `GET /v1/balances`, a transfer's `amount`): for a token born on another chain, its decimals on its home chain; for a token born on Solana, its mint's."), splDecimals: int("Only on a token born on another chain: the decimals the token at `address` has on the Rome chain itself, and its SPL mint on Solana. A balance read from the chain directly is in these places; multiply it by 10^(decimals - splDecimals) for this API's units, or read `GET /v1/balances`, which answers in `decimals`."), addedBy: str("`rome` for the registry's tokens."),
      adapter: addr("For a token born elsewhere: the token on the Rome chain that the bridge sends and claims, counted in `decimals`; balances are held at `address`."), originNetwork: int("For a token born elsewhere: its home network."), originToken: addr("For a token born elsewhere: its address there."),
      logo: str("A path under the API."), verified: bool(),
      evm: { type: "object", description: "The token's address on each EVM chain, by network id; null where the token is not carried.", additionalProperties: nullable(addr("")) },
    }, ["address", "mint", "symbol", "name", "decimals"]),
    TokensAnswer: obj({ tokens: arr(S("Token")) }, ["tokens"]),
    CostLine: obj({ gasUnits: int(), cost: units("The cost in the chain's gas coin."), symbol: nullable(str()) }, ["gasUnits", "cost", "symbol"]),
    Quote: obj({
      direction: enumOf(["out", "in"], "`out`: from the Rome chain to another chain. `in`: from another chain into the Rome chain."), amount: units("What was asked, in the token's own base units."),
      token: obj({ address: str(), symbol: nullable(str()), decimals: nullable(int()), originNetwork: int(), originToken: str() }, ["address", "originNetwork", "originToken"]),
      source: network, destination: network,
      sourceGas: { description: "What the sender pays on the source chain to send; null when it could not be priced (`unavailable.sourceGas` says why).", oneOf: [{ allOf: [S("CostLine"), obj({ mechanism: str() })] }, { type: "null" }] },
      claimCost: { description: "What claiming costs on the destination chain; null when it could not be priced.", oneOf: [{ allOf: [S("CostLine"), obj({ applicable: str() })] }, { type: "null" }] },
      unavailable: obj({ sourceGas: str(), claimCost: str(), steps: str() }, [], "Why a line above is null."),
      why: enumOf(["unknown_token", "stopped", "bridge_unknown", "no_node", "no_recipient"], "Why `steps` is null, as a code. Absent when they are not null."),
      steps: nullable({ ...S("Steps"), description: "The exact steps to sign, in order. Null until the request names a wallet (`account` or `solanaWallet`) and a `recipient`, or when `unavailable.steps` says why not." }),
      stop: { type: "object", description: "A token account state that stops the steps: `code` (`account_frozen`, `memo_required`, `cpi_guard_on`), `where` (`wallet`, `rome`, `escrow`: the bridge's own token account on Rome), and `issuer` for a frozen account." },
      etaSeconds: nullable(int("Measured transfer time for this direction; null until measured.")),
      stale: bool("An earlier quote, token list or chain config was served because a read failed."),
      receives: obj({ symbol: str(), name: str(), mint: str(), address: str() }, [], "Into the Rome chain, a token born elsewhere and set up as SPL: what the receiver gets."),
      arrives: { type: "object", description: "A token set up with fewer places on Solana: the exact amount that arrives (in the origin's units) and what stays with the bridge. A send is refused unless it is a whole number of Solana units." },
      fee: nullable(obj({ lamports: units("SOL, in lamports."), recipient: solana("Who receives it."), symbol: { const: "SOL" } }, ["lamports", "recipient", "symbol"], "The flat bridge fee a Solana wallet adds to its own transaction. Null while the fee is off, and for an EVM wallet's send or claim.")),
      autoClaim: { const: true, description: "Solgate means to claim this deposit for the receiver, so normally no claim is needed. If it does not, the transfer reaches `ready_to_claim` and the receiver claims it. Only when true." },
    }, ["direction", "amount", "token", "source", "destination", "sourceGas", "claimCost", "unavailable", "steps", "etaSeconds", "stale", "fee"], "A snapshot of what a transfer costs and the steps to make it. It is kept 30 seconds and carries no expiry time: read `skipIf` again before signing."),
    Stage: obj({ status: S("Status"), txHash: nullable(str()), at: str("An ISO time.", { format: "date-time" }), explorerUrl: nullable(str()) }, ["status", "txHash", "at", "explorerUrl"]),
    Transfer: obj({
      id: str("The record's id.", { format: "uuid" }), direction: enumOf(["out", "in"]), source: network, destination: network,
      token: nullable(obj({ originNetwork: int(), address: str(), symbol: nullable(str()), decimals: nullable(int()) }, ["originNetwork", "address"], "Absent for a message.")),
      amount: units("For a token, its amount in the origin's units; for a message, the coin it carries."),
      recipient: str("The receiver's address on the destination."), status: S("Status"),
      needsAttention: bool("Something needs a look. Poll again; the record says what is next."), toSolanaWallet: bool("The receiver is a Solana wallet: after the claim the tokens still have to leave its Rome account."), fromSolanaWallet: bool(),
      stages: arr(S("Stage")), bridge: nullable(obj({ name: str(), by: str() })), createdAt: str("An ISO time.", { format: "date-time" }), updatedAt: str("An ISO time.", { format: "date-time" }),
      receives: obj({ symbol: str() }, [], "The token as the chain it lands on calls it, when that differs."), stopped: { type: "object", description: "The token has been stopped: no claim is offered. `reason` and `url` say why." },
      autoClaim: { const: true, description: "Solgate means to claim this deposit. If it does not, the record moves to `ready_to_claim`, this field is dropped, and the receiver claims it." }, recording: { const: true, description: "The claim is on the chain and the record has not caught up yet." },
      message: { type: "object", description: "Present on a message row only: `origin` (network, name, address of the caller), `dataHash`, and `claimAfter`." },
      arrival: { description: "On one transfer that arrived at an EVM wallet: where the token is on that chain (`chainId`, `address`, `symbol`, `decimals`), or null.", type: ["object", "null"] },
    }, ["id", "direction", "source", "destination", "amount", "recipient", "status", "needsAttention", "toSolanaWallet", "fromSolanaWallet", "stages", "createdAt", "updatedAt"], "One deposit, with its stages. A transfer moves forward only, and Solgate's worker is what moves it."),
    TransferAnswer: obj({ transfer: S("Transfer") }, ["transfer"]),
    TransferRecordAnswer: obj({ transfer: S("Transfer"), transfers: arr(S("Transfer"), "Only when the transaction carries a message too: every row it made, the token first.") }, ["transfer"]),
    TransferList: obj({ items: arr(S("Transfer")), next: nullable(str("The cursor of the next page; null on the last.")), transfers: arr(S("Transfer"), "The same rows as `items`, kept for older clients.") }, ["items", "next"]),
    TransferClaim: obj({
      transfer: S("Transfer"), steps: S("Steps"),
      fallback: arr(S("Step"), "A Solana wallet's claim as one approval for each call, for a wallet whose one-signature preparation fails."),
      state: enumOf(["claimed", "complete", "recording"], "Why there is nothing to sign, when `steps` is empty: `claimed` (already claimed on the destination), `complete` (nothing left to do), `recording` (the claim is on the chain and the record has not caught up yet)."),
      message: str("The same in words."),
    }, ["transfer", "steps"]),
    BalanceEntry: obj({
      networkId: nullable(int("Null for Solana.")), chain: str(), holder: enumOf(["evm", "solana", "solana-rome"], "Whose balance: the EVM address, the Solana wallet's own token account, or the Solana wallet's Rome address."), address: str(), symbol: str(),
      amount: nullable(units("The balance, in the token's `decimals` of `GET /v1/tokens`, on the Rome chain and Solana too.")), asOf: str("An ISO time.", { format: "date-time" }), error: { const: "unavailable", description: "The chain's node did not answer; `amount` is null." },
    }, ["networkId", "chain", "holder", "address", "symbol", "amount", "asOf"]),
    BalancesAnswer: obj({ token: obj({ symbol: str(), decimals: int() }), balances: arr(S("BalanceEntry")) }, ["token", "balances"]),
    RouteAnswer: obj({ kind: enumOf(["wrapper-create", "move-to-wallet", "update"]), steps: S("Steps"), wrapper: str("`wrapper-create`: the token that will exist.") }, ["kind", "steps"]),
    Switches: { type: "object", description: "Which features this Solgate has on. Every switch is a boolean unless noted. A route that sits behind a switch answers 404 while it is off.", additionalProperties: true, properties: {
      outbound: bool("Sending out of the Rome chain."), inbound: bool("Sending into the Rome chain."), solanaCallPath: enumOf(["one-signature", "two-signature"], "How a Solana wallet's Rome call is signed."),
      fee: bool("A flat SOL bridge fee rides in a Solana wallet's send."), receive: bool("A Solana wallet's one-transaction claim."), messages: bool("Messages."), messagesSolanaWallet: bool("The Solgate page offers a Solana wallet a message send out of the Rome chain and a message claim into it. The API builds the same steps either way."), agentAccess: bool("The description of the API (`/v1/openapi.json`, `/v1/openapi.yaml`, `/v1/llms.txt`)."), bridgeLinks: bool("The Solgate page fills its Bridge form from a link (`from`, `to`, `token`, `amount`, `to_address`). Only the page reads it; the API answers the same either way."),
      messagesNetworks: arr(int(), "The networks the Solgate page's message form offers, besides the Rome chain: those where a real message test has passed. Only when set."), theme: str(), screens: str(),
    } },
    Ready: obj({ ok: bool() }, ["ok"]),
    OriginAnswer: obj({ network: int(), address: str(), born: obj({ network: int(), token: str() }, ["network", "token"], "Where the token was born, asked of that chain's bridge.") }, ["network", "address", "born"]),
    TokenInfo: obj({ network: int(), address: str(), name: str(), symbol: str(), decimals: int() }, ["network", "address", "name", "symbol", "decimals"]),
    MintFacts: { type: "object", description: "What Solana says of a mint, and where it stands on the list: `mint`, `status` (for example `listed`), `reason`, `wrapper`, `token` (the list entry, when listed), `decimals`, `supply`, `tokenProgram` (`token` or `token-2022`), `mintAuthority`, `freezeAuthority`, `extensions`, `name`, `symbol`, `metadataSource`, `cards`, and `add` (the setup steps, when the token is not added yet).", properties: { mint: str(), status: str(), reason: nullable(str()), wrapper: nullable(str()), decimals: int(), tokenProgram: str() } },
    SetupSteps: { type: "object", description: "What a Rome token's setup is and what its requester signs: `open` (false when the feature is off), `state` (`new`, `eligible`, `pending`, `set_up`, `owner_only`, `not_eligible`), `reason`, `wallet`, `factory`, `steps` (each with `id`: `begin`, `metadata`, `verify`, `finish`; costs `romeGasUsdc` (an EVM wallet's Rome gas in USDC, left out until priced; \"0\" for a Solana wallet and for a step Solgate sends), `sol` (a Solana wallet's own step, in lamports, left out until priced) and `fee`; and `by: \"solgate\"` for a step Solgate sends), `costsAre` (how the costs are priced), `romeNetwork`, `romeToken`, `origin`, `meta`.", properties: { open: bool(), state: str(), reason: str(), steps: arr({ type: "object" }), costsAre: str() } },
    RomeTokenPage: obj({ romeNetworkId: int(), tokens: arr({ type: "object" }, "Each: `romeNetworkId`, `originNetwork`, `originToken`, `address`, `name`, `symbol`, `decimals`, `state`."), next: nullable(str("The cursor of the next page.")), ready: bool(), indexedTo: nullable(int()), updatedAt: str(), stale: bool() }, ["romeNetworkId", "tokens", "next"]),
    RomeCopies: obj({ originNetwork: int(), originToken: str(), copies: arr(obj({ romeNetworkId: int(), address: str(), state: str() }), "The token's copy on each Rome chain."), stale: bool() }, ["originNetwork", "originToken", "copies"]),
  };
}
