// Runtime configuration. Names are in.env.example; values come from the environment.
import { isIP } from "node:net";
import { parseChainFacts, type ChainFacts } from "./api/chainfacts.js";
import { LOGO_MAX_BYTES } from "./api/logos.js";
import { LOGO_FETCH_AT_ONCE, LOGO_FETCH_QUEUE_MAX } from "./api/mintlogos.js";
import { TOKEN_JSON_MISS_TTL_SECONDS } from "./api/requester.js";
import { registryAuthFromEnv, type RegistryAuth } from "./api/registry-auth.js";
import { isSolanaAddress } from "./api/solana.js";
import { LOGS_AT_ONCE } from "./routes/reader.js";

export interface Switches {
  /** Off: the app and backend stop offering outbound quotes. The bridge contracts stay callable directly. */
  outbound: boolean;
  /** Off: the worker stops claiming on Rome. Inbound transfers wait on chain until it is switched on. */
  inbound: boolean;
  /**
 * How a Solana wallet signs a Rome call: the two-signature way (an authorization message and the transaction, the SDK's proxy-composed
 * transaction) or the one-signature way (the transaction only, built in the page). Anything but "one-signature" is the first.
 */
  solanaCallPath: SolanaCallPath;
  /** Foreign tokens as SPL (AGGLAYER_FOREIGN_SPL_ENABLED): the worker no longer sets tokens up; the switch is reported so the state can be read live. */
  foreignSpl: boolean;
  /**
 * Receive (AGGLAYER_RECEIVE): on, a Solana receiver's claim on Rome is signed by the receiver, the claim and the move to the wallet in one
 * v1 transaction (or two approvals), and the API builds those steps. Off: today's flow, nothing in the API changes.
 */
  receive: boolean;
  /** The flat bridge fee is on (AGGLAYER_FEE_LAMPORTS above 0). The amount is in each quote and step, not here. */
  fee: boolean;
  /**
 * Token details (AGGLAYER_TOKEN_DETAILS): on, the API also reads a mint's own logo, marks the tokens on Rome's verified list, says how each
 * unverified token came, refuses a name that copies a listed token's, and lists each token's address on every EVM chain. Off: every answer is what it was.
 */
  tokenDetails: boolean;
  /**
 * Solgate sends the name and the finish of a setup (SETUP_BY_SOLGATE), for a setup begun by either wallet kind: the person signs `begin` only. Off (the default): the API's steps carry no `by` mark and
 * the worker names and finishes nothing. On: the API marks the name and the finish `by: "solgate"` and the worker's finisher runs for every setup. The one switch for it: WORKER_FINISH_SOLANA_SETUPS is gone and is ignored.
 */
  setupBySolgate: boolean;
  /**
 * Solana setup relay (AGGLAYER_SOLANA_SETUP_RELAY, 2026-11-14; default off): on, a Solana-only user completes an open setup alone: the worker's hot key sends `finish` (never `verifyOrigin`) for a setup
 * begun by a Solana wallet (`beginFromSolana`), paid from the setup fee in SOL the user paid, and only while that fee covers the finish's cost; the API marks the finish `by: "solgate"` for a Solana wallet (the verify is always Solgate's and does not turn the relay off), so the page signs nothing for it. The name stays the wallet's.
 * Independent of SETUP_BY_SOLGATE, which keeps its meaning (with it on, the worker finishes every setup and this switch changes nothing). Off (the default): a Solana wallet's answer for a setup that needs the finish has no steps and the reason `evm_wallet`.
 */
  solanaSetupRelay: boolean;
  /**
 * Book mode (AGGLAYER_ASSET_BOOK): on, the API reads Rome's asset book, named by the registry's AggLayer record, and lists and sends only a token the book records "copied out" as the one Rome token of
 * its mint; Add a token adds the book's `record` step; the worker finishes before it names. Off (the default): every answer is what it was, and no book is read. It needs no v1 factory: Rubicon has none.
 */
  assetBook: boolean;
  /**
 * Open listing (AGGLAYER_OPEN_LISTING, default off): with it off, every path admits a token only if it is in the registry's `verifiedTokens` and recorded in the book. On drops the verified condition and nothing else:
 * the book still decides, a legacy wrapper is still refused, and claims of deposits already made are never filtered. Only in book mode.
 */
  openListing: boolean;
  /**
 * Token-2022 out (AGGLAYER_TOKEN2022_OUT, default off): with it off
 * a Token-2022 mint is not carried (not listed, not quoted or sent in or out, and Add a token refuses it), and classic mints are as they are. On, Token-2022 mints are carried, a mint's facts carry the fee card, and the steps of a send, a Move,
 * a Receive and a claim home are checked at the ends, the wrapper's escrow included, for the account-level states (frozen, memo required, CPI guard). The freeze card is sent in book mode for any mint with a freeze authority, switch or not.
 * The memo check runs before it goes on, and the cutover turns it on once that check has passed. Only in book mode.
 */
  token2022Out: boolean;
  /**
 * AggLayer messages (AGGLAYER_MESSAGES, default off): on, the API records and tracks a message deposit (a bridgeMessage leaf), alone or in the same transaction as a token, in both directions, and serves the claim step of a message
 * (simulated first; a message sent with a token waits for the token's claim). The worker claims a message only with `messageAutoClaim` on. Off (the default): a message is refused as it always was ("Only token transfers are recorded") and every answer is what it was.
 */
  messages: boolean;
  /**
 * Message auto-claim (AGGLAYER_MESSAGE_AUTOCLAIM, default off): on, and with `messages` on, the worker claims a message into the Rome chain for a receiver the owner listed (`messageAutoClaim.receivers`), sending the claim from that
 * receiver's own claim key, which its owner funds with Rome gas: Rome pays nothing and never claims for a stranger. Off (the default): the worker never claims a message, as it always was.
 */
  messageAutoClaim: boolean;
  /**
 * Solana-wallet messages (AGGLAYER_MESSAGES_SOLANA_WALLET, default off; backend/README.md): on, with `messages` on, the Messages page offers a Solana wallet the message send out of Rome and the message claim into Rome.
 * It goes on a network after the first real message test (the network names Ethereum first, `messagesNetworks`), as a separate step, and stays on only if one real Solana-wallet send and one claim pass there (mainnet wallets may rewrite or refuse the transaction); rollback is to unset it. The API only publishes it and builds the same steps either way; the page decides.
 * Off (the default): the page offers messages to EVM wallets only.
 */
  messagesSolanaWallet: boolean;
  /**
 * The Messages page redesign (AGGLAYER_MESSAGES_SCREENS, default off): on, with `messages` on, the page draws the Send, Sent and Look up tabs, the chain pickers and the plain-text message field, and the Claim tab lists the
 * messages the wallet sent. The API only publishes it (the page decides); the routes it adds answer only with it on. Off (the default): the Messages page, its form and the Claim tab are exactly as they were.
 */
  messagesScreens: boolean;
  /**
 * Claim details (AGGLAYER_CLAIM_DETAILS, default off): on, the API answers the details the redesign adds (the claim hash, the decimals of a Rome-wrapper row) and the worker's recorder
 * keeps the other leaves of a deposit with a leaf to a network the app does not carry. Off (the default): every answer and every row is what it was.
 */
  claimDetails: boolean;
  /**
 * Agent access (AGGLAYER_AGENT_ACCESS, default off): on, the API serves its own description, GET /v1/openapi.json and GET /v1/openapi.yaml (OpenAPI 3.1: every public route, the step kinds, every error code with what to do) and GET /v1/llms.txt (a short guide for programs; the same text at GET /llms.txt),
 * whether or not the messages switch is on. Nothing else changes: with it off these routes (GET /v1/openapi.json, /v1/openapi.yaml, /v1/llms.txt, /llms.txt) are not registered (each answers 404) and every other answer is what it was. Later agent features ride on this switch.
 */
  agentAccess: boolean;
  /**
 * Bridge links (AGGLAYER_BRIDGE_LINKS, default off): on, the Bridge tab fills its form from a link's `from`, `to`, `token`, `amount` and `to_address`, once, at load. The API only publishes it (the page reads it)
 * and builds every answer the same either way; a link sends nothing.
 */
  bridgeLinks: boolean;
  /**
 * Auto-claim of deposits (AGGLAYER_AUTOCLAIM_DEPOSITS, default off): on, and with the In switch on and the claim worker's key file present, the worker claims an Ethereum -> Rome token deposit to an EVM wallet from the hot key
 * as soon as it is claimable, when the guards pass (`autoClaimDeposits` below); a deposit it does not take waits at ready_to_claim for its person, exactly as before. Receive stays as it is. Off (the default): the worker claims nothing new.
 */
  autoClaimDeposits: boolean;
  /**
 * Solana wallet guards (AGGLAYER_SOLANA_WALLET_GUARDS, default off): on, the page accepts a Solana wallet's returned v1 transaction when its changes are on the
 * known-safe list (Lighthouse assertions appended, addresses reordered, a higher compute-unit limit or priority fee) and broadcasts the wallet's signed bytes, and our own transactions carry a
 * 1-lamport priority fee. Off (the default): the wallet must return our message byte for byte, as it always had to. Decided by the page; the API only publishes it.
 */
  solanaWalletGuards: boolean;
  /**
 * Solana wallet fixes (AGGLAYER_SOLANA_WALLET_FIXES, default off): on (and with the guards on), the page asks a Solana wallet again with a fresh blockhash only
 * after the first transaction was looked up and never seen, and closes the wallet's wrapped-SOL account in the move that the action's own wrap emptied (never one that held the person's own
 * wrapped SOL). Off (the default): one ask and one send, the account stays as it was. Decided by the page; the API only publishes it.
 */
  solanaWalletFixes: boolean;
  /**
 * Solana fold (AGGLAYER_SOLANA_FOLD, default off): on, and only on the one-signature call path, the page puts the steps of a send that one Solana
 * transaction can carry into that transaction: the wallet's top-up ahead of the send, the one-time grants of a mint together, a Move's token account ahead of its transfer. A fold that is
 * refused before the wallet is asked (the proxy does not list the accounts, it does not fit) is signed step by step as it always was. Off (the default): every step is its own prompt, as it always was.
 * Decided by the page; the API only publishes it, and the steps it lists are the same either way.
 */
  solanaFold: boolean;
  /**
 * Claim guards (AGGLAYER_CLAIM_GUARDS, default off): on, a token whose book route is not open is refused at the quote and its claim route gives no step (409 `token_stopped`, with the book's reason and url),
 * and a Solana-born token is listed only when the wrapper factory's wrapper kind is the cached one. A stop binds only where the bridge maps the origin to an SplAdapter. Off (the default): every answer is what it was.
 */
  claimGuards: boolean;
  /**
 * Token-account repair (AGGLAYER_ATA_REPAIR, default off): on, before a claim to a Rome recipient is offered and before an out-leg quote is built, the token account the claim or the send needs is checked, and one that someone blocked by sending it lamports
 * is made with the real Associated Token Account program by the repair that is injected. This repository builds none, so with the switch on and none injected nothing is repaired. Off (the default): nothing is read or sent.
 */
  ataRepair: boolean;
  /**
 * Factory v6 client (AGGLAYER_FACTORY_V6, default off): on, the setup answer carries the SPL decimals the app picks (`splDecimals`, inside `meta`) and the adapter's Metaplex metadata account with its bump, and, for a token whose origin values the
 * factory has not yet verified, a `verify` step marked `by: "solgate"`: the origin attester (the worker's own key, AGGLAYER_ORIGIN_ATTESTER_KEY_PATH, the factory's `originAttester`) reads the origin token's name, symbol and decimals on its own chain and sends `verifyOrigin`, and a
 * non-owner's `begin` must carry exactly those values; the page's `begin` and `beginFromSolana` send the SPL decimals and its `metadata` the account and bump; the worker sends `metadata` in that form. An inbound amount that is not a multiple of the token's scale is refused.
 * Off (the default): the calls are the earlier factory's and nothing is read or sent for them.
 */
  factoryV6: boolean;
  /**
 * Tokens page (AGGLAYER_TOKENS_PAGE, default off): on, the app has a Tokens tab (?tab=tokens) that lists the tokens Solgate carries, with search, the route each one crosses, its address on each chain and a Bridge button.
 * The API only publishes it and lists the same tokens either way; the page decides. Off (the default): no tab, and ?tab=tokens opens the Bridge.
 */
  tokensPage: boolean;
  /**
 * Picker layout (AGGLAYER_PICKER_LAYOUT, default off): on, the token picker is a card bounded to the window (its head, side tiles and search stay put and the token list is the one part that scrolls). The API only publishes it; the page decides. Off (the default): the picker as it was.
 */
  pickerLayout: boolean;
  /**
 * Arrived actions (AGGLAYER_ARRIVED_ACTIONS, default off): on, GET /v1/transfers/:id of a transfer that has arrived at an EVM wallet says where the token is there (`arrival`: chain id, address, symbol, decimals, read from the destination chain's bridge), and the Arrived card
 * offers Add to wallet (for the connected wallet or another announced one), Copy address and the explorer links. Off (the default): no `arrival` on the record, and the card as it was.
 */
  arrivedActions: boolean;
  /**
 * Activity filters (AGGLAYER_ACTIVITY_FILTERS, default off): on, GET /v1/transfers takes `from`, `to` and `token` (a bounded read over the wallet's newest rows, never a new index) and the page draws the filter bar on Activity.
 * Off (the default): a filter parameter is a 400, so a client never mistakes an unfiltered list for a filtered one, and the list is what it was.
 */
  activityFilters: boolean;
  /**
 * List paging (AGGLAYER_LIST_PAGING, default off): on, the Tokens page and the token picker draw their lists a page at a time with "Show more", the picker's balance reads are bounded, and My tokens pages past its first ten.
 * The API only publishes it; the page decides. Off (the default): the lists as they were.
 */
  listPaging: boolean;
  /**
 * Reports (AGGLAYER_REPORTS, default off): the app draws a Report button on the errors that offer it, when the API takes POST /v1/reports. The service behind that route is not in this repository,
 * so the API publishes `reports: false` and answers 404 on the route.
 */
  reports: boolean;
}

export type SolanaCallPath = "two-signature" | "one-signature";

/**
 * One AggLayer chain the app can send to or receive from, besides Rome (which the registry describes): the deployment config's part of it, from AGGLAYER_CHAINS_JSON, one entry per
 * network id (backend/README.md). The public facts (`ChainFacts`) may be left out: the registry's chain record gives them (api/chainrecords.ts merges the two).
 */
export interface ChainConfig extends ChainFacts {
  networkId: number;
  /**
 * The chain's switch. A chain that has a registry record is listed only when this is true. A chain the deployment config describes in full (no record), as Ethereum Sepolia is, is listed unless this is false.
 * Null: not named.
 */
  enabled: boolean | null;
  /** The old single time for both directions, kept for entries that still carry it (Ethereum Sepolia). `etaInSeconds` and `etaOutSeconds` say it per direction. Null until measured. */
  etaSeconds: number | null;
  /** The old claim flag. `claimOnChain` replaces it; where both are named, this wins. Null until checked. */
  autoClaim: boolean | null;
  /** The chain's own bridge service. Never published. Without one, only networks our AggKit serves (Ethereum and Rome) can be priced. */
  bridgeServiceUrl: string | null;
  /** A node of the chain, to read allowances and the bridge before a send. Never published. Without one, no steps are built for a send from this chain. */
  rpcUrl: string | null;
  /**
 * The gas a bridge send uses on this chain, measured once and set by the owner. A chain's own bridge service that predates AggKit's fee-estimate endpoints (before v0.12) answers 404 for a send's cost: the quote then prices the send as these units times the node's gas price.
 * Null: no node-priced figure, and the quote says the fee is not known.
 */
  bridgeGasUnits: number | null;
}

/** A receiver (a contract on the Rome chain) whose messages the worker claims, and the file holding its claim key (a 0x private key, mounted like CLAIM_WORKER_KEY_PATH). */
export interface AutoClaimReceiver {
  /** Lower case. */
  receiver: string;
  keyPath: string;
  /**
 * The senders (a network and the address that called bridgeMessage, address lower case) whose messages the worker claims for this receiver, from the key the owner funds. Absent: any sender, which holds only for a receiver that
 * reverts for an origin it does not know. A message from any other origin is left for its person.
 */
  origins?: { network: number; address: string }[];
}

/** What the hot key's deposit claims are held to (AGGLAYER_AUTOCLAIM_*). A bound left unset is not applied; the switch on needs them all (see loadConfig). */
export interface AutoClaimDepositSettings {
  /** The dust floor in dollars, a decimal string: a deposit worth less is left to its person. */
  minUsd: string | undefined;
  /** The price of a token in dollars per whole token, by its origin (network and lower-case address; ETH is the zero address on network 0). A price for the floor, never an allowlist. */
  prices: { network: number; address: string; usd: string }[];
  /** A token with no price row is claimed against `unpricedMinUnits` (true, the default) or left to its person (false). */
  unpriced: boolean;
  /** The least a token with no price row may be worth to be claimed, in whole token units, a decimal string. */
  unpricedMinUnits: string | undefined;
  /** The most sends of the hot key (a claim that reverted counts) in an hour, a day, and to one recipient in a day. */
  maxPerHour: number | undefined;
  maxPerDay: number | undefined;
  maxPerRecipientPerDay: number | undefined;
  /** The most gas one claim may use (its estimate), and the most Rome's gas price may be for a claim to be sent or signed, in wei. */
  maxGas: bigint | undefined;
  maxGasPrice: bigint | undefined;
}

export interface Config {
  port: number;
  switches: Switches;
  /** The message auto-claim's settings (AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS, AGGLAYER_MESSAGE_AUTOCLAIM_MAX_GAS, AGGLAYER_MESSAGE_IDLE_AFTER_HOURS). Read by the worker only. */
  messageAutoClaim: {
    receivers: AutoClaimReceiver[];
    /** The most gas one auto-claim may use (its estimate); set when the switch is on. */
    maxGas: bigint | undefined;
    /** A message waiting on a person for longer than this is looked at once an hour. */
    idleAfterHours: number;
  };
  /** AGGLAYER_CLAIM_HASH_WINDOW_SECONDS (read by the worker only, with claimDetails): how long a claimed row is held for its claim's hash to be indexed. 0 (the default) is one read and then the mark, as it always was. */
  claimHashWindowSeconds: number;
  /** The auto-claim of deposits' settings (AGGLAYER_AUTOCLAIM_*). Read by the worker, and the quote reads the floor and the prices. Every number is a deploy setting; with the switch on, the floor, the caps and the gas bounds must be set. */
  autoClaimDeposits: AutoClaimDepositSettings;
  /** Postgres (the writer login runs the migrations). Unset: the server starts without the data layer. */
  databaseUrl: string | undefined;
  redisUrl: string | undefined;
  /** Connections per process; unset: sized to the VM (db/pool.ts). */
  databasePoolMax: number | undefined;
  /** Our AggKit bridge service: the data source for Rome and Ethereum. */
  aggkit: { baseUrl: string | undefined; timeoutMs: number; retries: number };
  /** Registry data (chains, tokens): the registry repository, read at `ref` with `auth`. */
  registry: { ref: string; chainDir: string; auth: RegistryAuth; timeoutMs: number };
  /** The Rome chain this deployment serves (registry chain id) and its AggLayer network id. */
  romeChainId: number;
  romeNetworkId: number | undefined;
  /** Other AggLayer chains, from AGGLAYER_CHAINS_JSON. */
  chains: ChainConfig[];
  /**
 * Foreign tokens as SPL (not in `switches`, which the API publishes). The worker sets no token up;
 * on, the API lists, prices and routes such a token as SPL and the worker watches the factory's mint rent; off: both are what they always were. `factory` is the SplAdapterFactory on Rome; empty: off whatever the switch says.
 * `fromBlock` is the factory's deploy block (Rome block numbers are Solana slots): where the API's first read of its events starts, in windows of the proxy's 1,000,000-block cap. Unset: block 0.
 * `bridgeFromBlock` is Rome's bridge's deploy block: where the index of tokens on a Rome chain starts reading the bridge's NewWrappedToken events (a token's first claim can come before the factory exists, so the factory's block is not the start). Unset: block 0, a slow first scan.
 * `bridgeLogWindow` is the most blocks the Rome chain's proxy answers in one eth_getLogs that names an address: the index reads the bridge's events in windows of it. Unset: 1,000,000 (LOG_WINDOW). A proxy with a lower cap needs it set.
 */
  /** The API's own public address (AGGLAYER_PUBLIC_API_URL), https and no trailing slash: a token's JSON names its image by an address on it. Undefined: the JSON names no image. */
  publicApiUrl: string | undefined;
  foreignSpl: { enabled: boolean; factory: string | undefined; fromBlock?: number | undefined; bridgeFromBlock?: number | undefined; bridgeLogWindow?: number | undefined };
  /**
 * The Wormhole token bridge program on the Solana cluster this deployment settles on (a Solana address). A listed token whose mint authority is that program's
 * `mint_signer` account is Wormhole's wrapped copy, and the token list marks it (`wormhole: true`). Unset: no token is marked. The program differs per cluster, so it is a setting.
 */
  wormholeTokenBridge: string | undefined;
  /** Overrides for the node URLs the registry names (the registry's are public and rate limited). Never published. */
  rpc: { rome: string | undefined; solana: string | undefined };
  /**
 * The reverse proxy to trust for the client address (the transfer-record rate limit counts per address): its address or CIDR list. Handed to
 * Fastify as is; never "true" or a hop count, which would trust a client-written X-Forwarded-For. False when unset.
 */
  trustProxy: string | false;
  /** The flat bridge fee, in lamports of SOL, per fee-carrying transaction of a Solana wallet. 0 is OFF. The recipient is not a setting: it is in the registry's AggLayer record. */
  fee: { lamports: string };
  /**
 * The chain account of the Receive move's account list (AGGLAYER_RECEIVE_CHAIN_ACCOUNT): a Solana address, set when Receive is on and null while it is off. It is
 * the proxy's treasure account that the move lists (a treasure PDA of the program, writable; chosen by the proxy, not by the chain, so read it from an emulated list for each environment).
 */
  receiveChainAccount: string | null;
  /**
 * Jupiter's verified icon as a mint's logo (AGGLAYER_JUPITER_LOGOS, off unless "true"): on, the API also asks Jupiter's verified token list for a mint's icon before it reads the mint's own metadata,
 * and stores the image it names (never served from Jupiter itself). It is an outside read made by the API, so it is a switch of its own; the page is told nothing of it. Read whatever `switches.tokenDetails` says: a token's logo is part of its identity.
 */
  jupiterLogos: boolean;
  /**
 * What Solgate's finish of a Solana wallet's setup costs, for the check against the setup fee (api/setupfee.ts). `finishGas`: the gas of a Finish (AGGLAYER_SETUP_FINISH_GAS; unset: the measured 44.8 million of the real token on the Rome test chain).
 * `solUsd`: a SOL price in USD (AGGLAYER_SOL_USD_PRICE), used only when the Rome chain's own on-chain SOL/USD feed cannot be read; unset: no price then, and no verdict.
 */
  setupFee: { finishGas: bigint | undefined; solUsd: string | undefined };
  /** The most tries of `finish` the Solana setup relay makes for one setup before it gives up on it (AGGLAYER_SOLANA_SETUP_RELAY_MAX_ATTEMPTS; default 5): a deploy setting. */
  solanaSetupRelayMaxAttempts: number;
  /** The most tokens the list of tokens added through the page reads (AGGLAYER_MAX_ADDED_TOKENS; default 2000): a deploy setting. */
  maxAddedTokens: number;
  /**
 * The headroom divisor H of the SPL decimals the app picks for a token it sets up (AGGLAYER_SPL_HEADROOM_DIVISOR, default 10): the largest m at most min(decimals, 9) with the origin's total supply times 10^m at most u64 max / H.
 * Only read with the factory v6 client on.
 */
  splHeadroomDivisor: number;
  /** The largest image a requester may upload as a token's logo, in bytes (AGGLAYER_LOGO_MAX_BYTES, default 262144 = 256 KiB, the ceiling the database holds). A lower value is a tighter limit; the API refuses an image above it (400 `logo_too_large`) and the setup answer tells the page the number. */
  logoMaxBytes: number;
  /**
 * The network ids the Messages page's send form may offer besides the Rome chain (AGGLAYER_MESSAGES_NETWORKS, a comma list of whole numbers, default empty; backend/README.md).
 * The first real message test runs from the page, so a network names Ethereum first, as a separate step; a further chain is named when its own test has passed, and a chain stays named only if its test passes (rollback is to unset it). Empty: the form offers no other chain. Published by GET /v1/switches only when it is not empty.
 */
  messagesNetworks: number[];
  /** How many eth_getLogs one process (the API, the worker) has in flight at once (AGGLAYER_LOGS_AT_ONCE, default 2). Rome's proxy answers at most proxy_get_logs_max_concurrent (4 on the Rome test chain and on Rubicon) across all its clients and refuses the rest with -32005, so the API and the worker together stay at or below the smaller chain limit. */
  logsAtOnce: number;
  /**
 * The queue of outside logo reads (a mint's own logo, read from Jupiter and from the mint's metadata): `atOnce` (AGGLAYER_LOGO_FETCH_AT_ONCE, default 4) reads run together and `queueMax` (AGGLAYER_LOGO_FETCH_QUEUE_MAX, default 32)
 * wait; a read that finds the queue full is not made (no logo for now, and not kept as a miss, so a later list asks again). Deploy settings. POST /v1/tokens/added waits for its place like any read: behind a full queue its answer can take about (queueMax / atOnce + 1) x 8 s.
 */
  logoFetch: { atOnce: number; queueMax: number };
  /** How long "this address is no adapter" is kept for the token JSON (AGGLAYER_TOKEN_JSON_MISS_SECONDS, default 60; 0 keeps no miss, as before): a miss costs chain reads and the route is open to any origin. A deploy setting. */
  tokenJsonMissSeconds: number;
}

/** A setting the deploy must name: no default in code, so a missing one stops the service at start with this message. */
function required(env: Record<string, string | undefined>, name: string, what: string): string {
  const v = env[name]?.trim();
  if (!v) throw new Error(`${name} is required: ${what}`);
  return v;
}

function flag(value: string | undefined): boolean {
  return value === "true";
}

const PROXY_ALIASES = new Set(["loopback", "linklocal", "uniquelocal"]);

/** TRUST_PROXY: empty (none) or a comma list of proxy addresses and CIDRs. Anything else, "true" and a hop count included, is refused. */
function parseTrustProxy(value: string | undefined): string | false {
  const v = (value ?? "").trim();
  if (v === "") return false;
  const entries = v.split(",").map((e) => e.trim());
  for (const entry of entries) {
    const [addr = "", prefix, ...rest] = entry.split("/");
    const family = isIP(addr);
    const ok = PROXY_ALIASES.has(entry) || (family !== 0 && rest.length === 0 && (prefix === undefined || (/^\d{1,3}$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128))));
    if (!ok) throw new Error("TRUST_PROXY must be the proxy's address or CIDR list, never true or a hop count");
  }
  return entries.join(",");
}

/** AGGLAYER_MESSAGES_NETWORKS: blank is no network; otherwise whole network ids separated by commas, each once. Anything else refuses the start. */
function parseNetworkIds(value: string | undefined): number[] {
  const v = (value ?? "").trim();
  if (v === "") return [];
  const ids = v.split(",").map((e) => e.trim());
  if (ids.some((e) => !/^\d{1,9}$/.test(e))) throw new Error("AGGLAYER_MESSAGES_NETWORKS must be a comma list of whole network ids, such as 0,37");
  return [...new Set(ids.map(Number))];
}

function int(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number`);
  return n;
}

/** The most a System Program transfer can move: a u64. Arithmetic, not a business cap. */
const U64_MAX = 18446744073709551615n;

/**
 * AGGLAYER_FEE_LAMPORTS: empty or 0 is OFF; otherwise a whole number of lamports, carried as a plain decimal string (never a number, which loses lamports past 2^53, and never a bigint, which cannot be serialised), so every value a
 * System transfer can take (up to the u64 maximum) is accepted and answered exactly. "0" is OFF. The fee is a deploy setting, with no cap in code. Anything else stops the service at start.
 */
function parseFee(value: string | undefined): string {
  const v = (value ?? "").trim();
  if (v === "") return "0";
  if (!/^\d{1,20}$/.test(v)) throw new Error("AGGLAYER_FEE_LAMPORTS must be a whole number of lamports (0 is off)");
  const lamports = BigInt(v);
  // Arithmetic, not a business cap: the transfer's amount is a u64.
  if (lamports > U64_MAX) throw new Error("AGGLAYER_FEE_LAMPORTS must be a whole number of lamports (0 is off), at most 18446744073709551615 (a u64)");
  return lamports.toString();
}

/** AGGLAYER_RECEIVE_CHAIN_ACCOUNT: read only when Receive is on, and then required: a Solana address. A bad value with Receive off does not stop a deploy that does not use it. */
function parseChainAccount(receive: boolean, value: string | undefined): string | null {
  if (!receive) return null;
  const v = (value ?? "").trim();
  if (!isSolanaAddress(v)) throw new Error("AGGLAYER_RECEIVE_CHAIN_ACCOUNT must be a Solana address when AGGLAYER_RECEIVE is true (the chain account of the move's account list)");
  return v;
}

/** AGGLAYER_MAX_ADDED_TOKENS: empty (2000) or a whole number above zero. */
function parseMaxAddedTokens(value: string | undefined): number {
  const v = (value ?? "").trim();
  if (v === "") return 2000;
  const n = Number(v);
  if (!/^\d{1,9}$/.test(v) || n < 1) throw new Error("AGGLAYER_MAX_ADDED_TOKENS must be a whole number above 0");
  return n;
}

/** AGGLAYER_SETUP_FINISH_GAS: empty (the measured figure) or a whole number of gas units above zero. */
function parseFinishGas(value: string | undefined): bigint | undefined {
  const v = (value ?? "").trim();
  if (v === "") return undefined;
  if (!/^\d{1,15}$/.test(v) || BigInt(v) === 0n) throw new Error("AGGLAYER_SETUP_FINISH_GAS must be a whole number of gas units above 0");
  return BigInt(v);
}

/** AGGLAYER_SOL_USD_PRICE: empty (none) or a plain decimal above zero with at most eight places. */
function parseSolUsdSetting(value: string | undefined): string | undefined {
  const v = (value ?? "").trim();
  if (v === "") return undefined;
  if (!/^\d+(\.\d{1,8})?$/.test(v) || Number(v) === 0) throw new Error("AGGLAYER_SOL_USD_PRICE must be a plain decimal above 0, such as 93.4, with at most eight places");
  return v;
}

/** The largest logo a requester may upload: the default and the most the setting may say (LOGO_MAX_BYTES, what the logo tables hold). */
function logoMaxBytes(raw: string | undefined): number {
  const n = positive("AGGLAYER_LOGO_MAX_BYTES", raw, LOGO_MAX_BYTES);
  if (n > LOGO_MAX_BYTES) throw new Error(`AGGLAYER_LOGO_MAX_BYTES must be at most ${LOGO_MAX_BYTES}, what the database holds`);
  return n;
}

/** A whole number above zero, or the fallback when empty. */
function positive(name: string, raw: string | undefined, fallback: number): number {
  const n = int(name, raw, fallback);
  if (n < 1) throw new Error(`${name} must be a whole number above 0`);
  return n;
}

/** AGGLAYER_SPL_ADAPTER_FACTORY: empty (off) or a 0x address. */
function parseFactory(value: string | undefined): string | undefined {
  const v = (value ?? "").trim();
  if (v === "") return undefined;
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw new Error("AGGLAYER_SPL_ADAPTER_FACTORY must be a 0x address");
  return v.toLowerCase();
}

/** WORMHOLE_TOKEN_BRIDGE_PROGRAM: empty (no token is marked as a Wormhole copy) or a Solana program address. */
function wormholeTokenBridge(value: string | undefined): string | undefined {
  const v = (value ?? "").trim();
  if (v === "") return undefined;
  if (!isSolanaAddress(v)) throw new Error("WORMHOLE_TOKEN_BRIDGE_PROGRAM must be a Solana program address");
  return v;
}

/** AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS: empty (none) or a JSON list of {"receiver": 0x address, "keyPath": file path, "origins"?: [{"network": id, "address": 0x address}]}, no receiver twice. */
function parseAutoClaimReceivers(raw: string | undefined): AutoClaimReceiver[] {
  const v = (raw ?? "").trim();
  if (v === "") return [];
  const name = "AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS";
  let list: unknown;
  try {
    list = JSON.parse(v);
  } catch {
    throw new Error(`${name} is not valid JSON`);
  }
  if (!Array.isArray(list)) throw new Error(`${name} must be a list of {"receiver": "0x...", "keyPath": "..."}`);
  const seen = new Set<string>();
  return list.map((entry: unknown, i) => {
    const where = `${name}[${i}]`;
    const e = entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>) : undefined;
    if (!e) throw new Error(`${where} must be {"receiver": "0x...", "keyPath": "..."}`);
    const receiver = e["receiver"];
    if (typeof receiver !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(receiver)) throw new Error(`${where}.receiver must be a 0x address`);
    const keyPath = e["keyPath"];
    if (typeof keyPath !== "string" || keyPath.trim() === "") throw new Error(`${where}.keyPath must be the path of the file that holds the receiver's claim key`);
    const lower = receiver.toLowerCase();
    if (seen.has(lower)) throw new Error(`${where}.receiver is listed twice`);
    seen.add(lower);
    const listed = e["origins"];
    if (listed === undefined) return { receiver: lower, keyPath: keyPath.trim() };
    if (!Array.isArray(listed) || listed.length === 0) throw new Error(`${where}.origins must be a list of {"network": id, "address": "0x..."}, or left out`);
    const origins = listed.map((o: unknown, k) => {
      const origin = o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : undefined;
      const network = origin?.["network"];
      const address = origin?.["address"];
      if (typeof network !== "number" || !Number.isInteger(network) || network < 0 || network > 4_294_967_295) throw new Error(`${where}.origins[${k}].network must be a network id`);
      if (typeof address !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error(`${where}.origins[${k}].address must be a 0x address`);
      return { network, address: address.toLowerCase() };
    });
    return { receiver: lower, keyPath: keyPath.trim(), origins };
  });
}

/** AGGLAYER_MESSAGE_AUTOCLAIM_MAX_GAS: empty (unset) or a whole number of gas units above zero. */
function parseAutoClaimMaxGas(raw: string | undefined): bigint | undefined {
  const v = (raw ?? "").trim();
  if (v === "") return undefined;
  if (!/^\d{1,15}$/.test(v) || BigInt(v) === 0n) throw new Error("AGGLAYER_MESSAGE_AUTOCLAIM_MAX_GAS must be a whole number of gas units above 0");
  return BigInt(v);
}

/** AGGLAYER_MESSAGE_IDLE_AFTER_HOURS: empty (24) or a whole number of at least 1. */
function parseIdleAfterHours(raw: string | undefined): number {
  const v = (raw ?? "").trim();
  if (v === "") return 24;
  if (!/^\d{1,6}$/.test(v) || Number(v) < 1) throw new Error("AGGLAYER_MESSAGE_IDLE_AFTER_HOURS must be a whole number of at least 1");
  return Number(v);
}

/** AGGLAYER_CLAIM_HASH_WINDOW_SECONDS: empty (0) or a whole number of at least 0. */
function parseClaimHashWindow(raw: string | undefined): number {
  const v = (raw ?? "").trim();
  if (v === "") return 0;
  if (!/^\d{1,6}$/.test(v)) throw new Error("AGGLAYER_CLAIM_HASH_WINDOW_SECONDS must be a whole number of at least 0");
  return Number(v);
}

/** A plain decimal above zero with at most `places` places, or undefined when the setting is empty. */
function parseDecimal(name: string, raw: string | undefined, places: number): string | undefined {
  const v = (raw ?? "").trim();
  if (v === "") return undefined;
  if (!new RegExp(`^\\d{1,30}(\\.\\d{1,${places}})?$`).test(v) || /^0+(\.0+)?$/.test(v)) throw new Error(`${name} must be a plain decimal above 0, such as 2.00, with at most ${places} places`);
  return v;
}

/** A whole number above zero, or undefined when the setting is empty. */
function parseCount(name: string, raw: string | undefined, digits = 9): bigint | undefined {
  const v = (raw ?? "").trim();
  if (v === "") return undefined;
  if (!new RegExp(`^\\d{1,${digits}}$`).test(v) || BigInt(v) === 0n) throw new Error(`${name} must be a whole number above 0`);
  return BigInt(v);
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** AGGLAYER_AUTOCLAIM_PRICES: empty (none) or a JSON list of {"network": id, "address": 0x address ("0x0" for ETH), "usd": decimal dollars per whole token}, no token twice. */
function parseAutoClaimPrices(raw: string | undefined): AutoClaimDepositSettings["prices"] {
  const v = (raw ?? "").trim();
  if (v === "") return [];
  const name = "AGGLAYER_AUTOCLAIM_PRICES";
  let list: unknown;
  try {
    list = JSON.parse(v);
  } catch {
    throw new Error(`${name} is not valid JSON`);
  }
  if (!Array.isArray(list)) throw new Error(`${name} must be a list of {"network": 0, "address": "0x...", "usd": "1.00"}`);
  const seen = new Set<string>();
  return list.map((entry: unknown, i) => {
    const where = `${name}[${i}]`;
    const e = entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>) : undefined;
    if (!e) throw new Error(`${where} must be {"network": 0, "address": "0x...", "usd": "1.00"}`);
    const network = e["network"];
    if (typeof network !== "number" || !Number.isInteger(network) || network < 0 || network > 4_294_967_295) throw new Error(`${where}.network must be a network id`);
    const address = e["address"];
    if (typeof address !== "string" || !(address === "0x0" || /^0x[0-9a-fA-F]{40}$/.test(address))) throw new Error(`${where}.address must be a 0x address ("0x0" for ETH)`);
    const usd = typeof e["usd"] === "string" ? parseDecimal(`${where}.usd`, e["usd"], 18) : undefined;
    if (usd === undefined) throw new Error(`${where}.usd must be a decimal string above 0, dollars per whole token`);
    const lower = address === "0x0" ? ZERO_ADDRESS : address.toLowerCase();
    const key = `${network}:${lower}`;
    if (seen.has(key)) throw new Error(`${where} lists a token twice`);
    seen.add(key);
    return { network, address: lower, usd };
  });
}

/** AGGLAYER_AUTOCLAIM_UNPRICED: empty (true) or the exact words true or false. */
function parseUnpriced(raw: string | undefined): boolean {
  const v = (raw ?? "").trim();
  if (v === "" || v === "true") return true;
  if (v === "false") return false;
  throw new Error("AGGLAYER_AUTOCLAIM_UNPRICED must be true or false");
}

/** The auto-claim of deposits' settings. With the switch on, the floor, the caps and the gas bounds must all be set, as the message auto-claim's gas cap must be: nothing is sent on a number the code made up. */
function parseAutoClaimDeposits(env: Record<string, string | undefined>, on: boolean): AutoClaimDepositSettings {
  const count = (name: string): number | undefined => {
    const n = parseCount(name, env[name]);
    return n === undefined ? undefined : Number(n);
  };
  const s: AutoClaimDepositSettings = {
    minUsd: parseDecimal("AGGLAYER_AUTOCLAIM_MIN_USD", env["AGGLAYER_AUTOCLAIM_MIN_USD"], 18),
    prices: parseAutoClaimPrices(env["AGGLAYER_AUTOCLAIM_PRICES"]),
    unpriced: parseUnpriced(env["AGGLAYER_AUTOCLAIM_UNPRICED"]),
    unpricedMinUnits: parseDecimal("AGGLAYER_AUTOCLAIM_UNPRICED_MIN_UNITS", env["AGGLAYER_AUTOCLAIM_UNPRICED_MIN_UNITS"], 18),
    maxPerHour: count("AGGLAYER_AUTOCLAIM_MAX_PER_HOUR"),
    maxPerDay: count("AGGLAYER_AUTOCLAIM_MAX_PER_DAY"),
    maxPerRecipientPerDay: count("AGGLAYER_AUTOCLAIM_MAX_PER_RECIPIENT_PER_DAY"),
    maxGas: parseCount("AGGLAYER_AUTOCLAIM_MAX_GAS", env["AGGLAYER_AUTOCLAIM_MAX_GAS"], 15),
    maxGasPrice: parseCount("AGGLAYER_AUTOCLAIM_MAX_GAS_PRICE", env["AGGLAYER_AUTOCLAIM_MAX_GAS_PRICE"], 24),
  };
  if (on) {
    const need: [string, unknown][] = [
      ["AGGLAYER_AUTOCLAIM_MIN_USD", s.minUsd], ["AGGLAYER_AUTOCLAIM_MAX_PER_HOUR", s.maxPerHour], ["AGGLAYER_AUTOCLAIM_MAX_PER_DAY", s.maxPerDay], ["AGGLAYER_AUTOCLAIM_MAX_PER_RECIPIENT_PER_DAY", s.maxPerRecipientPerDay],
      ["AGGLAYER_AUTOCLAIM_MAX_GAS", s.maxGas], ["AGGLAYER_AUTOCLAIM_MAX_GAS_PRICE", s.maxGasPrice], ...(s.unpriced ? [["AGGLAYER_AUTOCLAIM_UNPRICED_MIN_UNITS", s.unpricedMinUnits] as [string, unknown]] : []),
    ];
    for (const [name, value] of need) if (value === undefined) throw new Error(`${name} is required when AGGLAYER_AUTOCLAIM_DEPOSITS is true`);
  }
  return s;
}

function parseChains(raw: string | undefined): ChainConfig[] {
  if (!raw) return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    throw new Error("AGGLAYER_CHAINS_JSON is not valid JSON");
  }
  if (!Array.isArray(list)) throw new Error("AGGLAYER_CHAINS_JSON must be a list of chains");
  const url = (v: unknown): boolean => v === undefined || (typeof v === "string" && /^https?:\/\/[^\s/]+/.test(v));
  return list.map((entry: Record<string, unknown>, i) => {
    const where = `AGGLAYER_CHAINS_JSON[${i}]`;
    if (!Number.isInteger(entry["networkId"]) || (entry["networkId"] as number) < 0) throw new Error(`${where}.networkId must be a whole number`);
    const bridgeService = entry["bridgeServiceUrl"];
    if (!url(bridgeService)) throw new Error(`${where}.bridgeServiceUrl must be an http(s) URL`);
    const eta = entry["etaSeconds"];
    if (eta !== undefined && !(Number.isInteger(eta) && (eta as number) > 0)) throw new Error(`${where}.etaSeconds must be a positive whole number`);
    const auto = entry["autoClaim"];
    if (auto !== undefined && typeof auto !== "boolean") throw new Error(`${where}.autoClaim must be true or false`);
    const enabled = entry["enabled"];
    if (enabled !== undefined && typeof enabled !== "boolean") throw new Error(`${where}.enabled must be true or false`);
    const rpc = entry["rpcUrl"];
    if (!url(rpc)) throw new Error(`${where}.rpcUrl must be an http(s) URL`);
    const gasUnits = entry["bridgeGasUnits"];
    if (gasUnits !== undefined && !(Number.isInteger(gasUnits) && (gasUnits as number) > 0)) throw new Error(`${where}.bridgeGasUnits must be a positive whole number`);
    return {
      ...parseChainFacts(entry, where),
      networkId: entry["networkId"] as number,
      enabled: (enabled as boolean | undefined) ?? null,
      rpcUrl: (rpc as string | undefined) ?? null,
      bridgeGasUnits: (gasUnits as number | undefined) ?? null,
      etaSeconds: (eta as number | undefined) ?? null,
      autoClaim: (auto as boolean | undefined) ?? null,
      bridgeServiceUrl: (bridgeService as string | undefined)?.replace(/\/+$/, "") ?? null,
    };
  });
}

/**
 * The bridge service that covers a network: ours (AGGKIT_BRIDGE_SERVICE_URL) for Ethereum and Rome, the chain's own for another (its the deployment config entry), none when the deployment config names none.
 * It is read here and nowhere else, and never published: /v1/chains carries no bridge-service URL.
 */
export function bridgeServiceUrlFor(config: Pick<Config, "aggkit" | "chains" | "romeNetworkId">, networkId: number): string | null {
  if (networkId === 0 || networkId === config.romeNetworkId) return config.aggkit.baseUrl ?? null;
  return config.chains.find((c) => c.networkId === networkId)?.bridgeServiceUrl ?? null;
}

/** The API's public address: an https address of a host with no path, query or credentials; empty is unset. Refused when it is anything else, so a wallet is never sent to a wrong image address. */
function parsePublicApiUrl(raw: string | undefined): string | undefined {
  const v = raw?.trim();
  if (!v) return undefined;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    throw new Error("AGGLAYER_PUBLIC_API_URL must be an https address such as https://api.example.com");
  }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || u.pathname !== "/") throw new Error("AGGLAYER_PUBLIC_API_URL must be an https address of a host with no path, query or credentials");
  return u.origin;
}

/** The foreign-token settings. A factory without its deploy block is refused: the API would scan the factory's events from block 0 (tens of thousands of eth_getLogs calls) on the first list. */
function foreignSpl(env: Record<string, string | undefined>, bookMode: boolean): Config["foreignSpl"] {
  const factory = parseFactory(env["AGGLAYER_SPL_ADAPTER_FACTORY"]);
  // Book mode starts with no v1 factory (Rubicon has none); v1 mode with the foreign switch on and no factory to read would read a factory that does not exist, so it does not start.
  if (!bookMode && flag(env["AGGLAYER_FOREIGN_SPL_ENABLED"]) && !factory) throw new Error("AGGLAYER_SPL_ADAPTER_FACTORY is required when AGGLAYER_FOREIGN_SPL_ENABLED is true and AGGLAYER_ASSET_BOOK is not (v1 mode reads the factory; set AGGLAYER_ASSET_BOOK for a chain that has none)");
  const block = env["AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK"]?.trim();
  if (factory && !block) throw new Error("AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK is required when AGGLAYER_SPL_ADAPTER_FACTORY is set (the factory's deploy block on Rome)");
  const bridgeBlock = env["AGGLAYER_ROME_BRIDGE_BLOCK"]?.trim();
  const logWindow = env["AGGLAYER_ROME_LOG_WINDOW"]?.trim();
  if (logWindow && int("AGGLAYER_ROME_LOG_WINDOW", logWindow, 1) < 1) throw new Error("AGGLAYER_ROME_LOG_WINDOW must be a whole number of at least 1");
  return { enabled: flag(env["AGGLAYER_FOREIGN_SPL_ENABLED"]), factory, fromBlock: block ? int("AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK", block, 0) : undefined, ...(bridgeBlock && { bridgeFromBlock: int("AGGLAYER_ROME_BRIDGE_BLOCK", bridgeBlock, 0) }), ...(logWindow && { bridgeLogWindow: int("AGGLAYER_ROME_LOG_WINDOW", logWindow, 1) }) };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  // The network is a deploy setting, never a default in code: the registry entry, its release and the chain id all come from the deploy.
  const romeChainId = int("ROME_CHAIN_ID", required(env, "ROME_CHAIN_ID", "the Rome chain this deployment serves (its registry chain id)"), 0);
  if (romeChainId === 0) throw new Error("ROME_CHAIN_ID must be a chain id above zero");
  const chainDir = required(env, "REGISTRY_CHAIN_DIR", "the registry entry of the Rome chain, as <chain id>-<slug> (the folder under chains/ and the file under apps/agglayer/)");
  // The registry repository at a ref, never a public copy: REGISTRY_BASE_URL (the old public CDN setting) is refused so a stale deploy is not mistaken for a read of the new one.
  if (env["REGISTRY_BASE_URL"]?.trim()) throw new Error("REGISTRY_BASE_URL is no longer read: the service reads the registry repository at REGISTRY_REF; remove it");
  const registryRef = required(env, "REGISTRY_REF", "the ref of the registry repository to read: a branch, a tag or a commit");
  if (!/^[A-Za-z0-9._-]+$/.test(registryRef)) throw new Error("REGISTRY_REF must be a branch, tag or commit name of the registry repository (letters, digits, dot, underscore, hyphen)");
  const registryAuth = registryAuthFromEnv(env);
  const fee = parseFee(env["AGGLAYER_FEE_LAMPORTS"]);
  // Receive stays ON while the claim worker key is unfunded: with it OFF the worker would be the one to claim into a Solana wallet, and it cannot send.
  const receive = flag(env["AGGLAYER_RECEIVE"]);
  const bookMode = flag(env["AGGLAYER_ASSET_BOOK"]);
  const openListing = flag(env["AGGLAYER_OPEN_LISTING"]);
  if (openListing && !bookMode) throw new Error("AGGLAYER_OPEN_LISTING needs AGGLAYER_ASSET_BOOK: it opens the book's list, and v1 mode has none");
  const token2022Out = flag(env["AGGLAYER_TOKEN2022_OUT"]);
  if (token2022Out && !bookMode) throw new Error("AGGLAYER_TOKEN2022_OUT needs AGGLAYER_ASSET_BOOK: its cards and checks read the book's classes, and v1 mode has none");
  const receiveChainAccount = parseChainAccount(receive, env["AGGLAYER_RECEIVE_CHAIN_ACCOUNT"]);
  const messageAutoClaim = { receivers: parseAutoClaimReceivers(env["AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS"]), maxGas: parseAutoClaimMaxGas(env["AGGLAYER_MESSAGE_AUTOCLAIM_MAX_GAS"]), idleAfterHours: parseIdleAfterHours(env["AGGLAYER_MESSAGE_IDLE_AFTER_HOURS"]) };
  const autoClaimOn = flag(env["AGGLAYER_MESSAGE_AUTOCLAIM"]);
  if (autoClaimOn && messageAutoClaim.receivers.length === 0) throw new Error("AGGLAYER_MESSAGE_AUTOCLAIM_RECEIVERS must list at least one receiver when AGGLAYER_MESSAGE_AUTOCLAIM is true");
  if (autoClaimOn && messageAutoClaim.maxGas === undefined) throw new Error("AGGLAYER_MESSAGE_AUTOCLAIM_MAX_GAS is required when AGGLAYER_MESSAGE_AUTOCLAIM is true (the most gas one claim may use)");
  const autoClaimDepositsOn = flag(env["AGGLAYER_AUTOCLAIM_DEPOSITS"]);
  const autoClaimDeposits = parseAutoClaimDeposits(env, autoClaimDepositsOn);
  return {
    port: Number(env["PORT"] ?? 8080),
    databaseUrl: env["DATABASE_URL"] || undefined,
    redisUrl: env["REDIS_URL"] || undefined,
    databasePoolMax: env["DATABASE_POOL_MAX"] ? Number(env["DATABASE_POOL_MAX"]) : undefined,
    aggkit: {
      baseUrl: env["AGGKIT_BRIDGE_SERVICE_URL"] || undefined,
      timeoutMs: int("AGGKIT_TIMEOUT_MS", env["AGGKIT_TIMEOUT_MS"], 1500),
      retries: int("AGGKIT_RETRIES", env["AGGKIT_RETRIES"], 1),
    },
    registry: {
      ref: registryRef,
      chainDir,
      auth: registryAuth,
      timeoutMs: int("REGISTRY_TIMEOUT_MS", env["REGISTRY_TIMEOUT_MS"], 2000),
    },
    romeChainId,
    romeNetworkId: env["AGGLAYER_ROME_NETWORK_ID"] ? int("AGGLAYER_ROME_NETWORK_ID", env["AGGLAYER_ROME_NETWORK_ID"], 0) : undefined,
    chains: parseChains(env["AGGLAYER_CHAINS_JSON"]),
    messageAutoClaim,
    claimHashWindowSeconds: parseClaimHashWindow(env["AGGLAYER_CLAIM_HASH_WINDOW_SECONDS"]),
    autoClaimDeposits,
    publicApiUrl: parsePublicApiUrl(env["AGGLAYER_PUBLIC_API_URL"]),
    foreignSpl: foreignSpl(env, bookMode),
    wormholeTokenBridge: wormholeTokenBridge(env["WORMHOLE_TOKEN_BRIDGE_PROGRAM"]),
    trustProxy: parseTrustProxy(env["TRUST_PROXY"]),
    fee: { lamports: fee },
    receiveChainAccount,
    jupiterLogos: flag(env["AGGLAYER_JUPITER_LOGOS"]),
    setupFee: { finishGas: parseFinishGas(env["AGGLAYER_SETUP_FINISH_GAS"]), solUsd: parseSolUsdSetting(env["AGGLAYER_SOL_USD_PRICE"]) },
    solanaSetupRelayMaxAttempts: positive("AGGLAYER_SOLANA_SETUP_RELAY_MAX_ATTEMPTS", env["AGGLAYER_SOLANA_SETUP_RELAY_MAX_ATTEMPTS"], 5),
    maxAddedTokens: parseMaxAddedTokens(env["AGGLAYER_MAX_ADDED_TOKENS"]),
    splHeadroomDivisor: positive("AGGLAYER_SPL_HEADROOM_DIVISOR", env["AGGLAYER_SPL_HEADROOM_DIVISOR"], 10),
    logoMaxBytes: logoMaxBytes(env["AGGLAYER_LOGO_MAX_BYTES"]),
    messagesNetworks: parseNetworkIds(env["AGGLAYER_MESSAGES_NETWORKS"]),
    logsAtOnce: positive("AGGLAYER_LOGS_AT_ONCE", env["AGGLAYER_LOGS_AT_ONCE"], LOGS_AT_ONCE),
    logoFetch: { atOnce: positive("AGGLAYER_LOGO_FETCH_AT_ONCE", env["AGGLAYER_LOGO_FETCH_AT_ONCE"], LOGO_FETCH_AT_ONCE), queueMax: positive("AGGLAYER_LOGO_FETCH_QUEUE_MAX", env["AGGLAYER_LOGO_FETCH_QUEUE_MAX"], LOGO_FETCH_QUEUE_MAX) },
    tokenJsonMissSeconds: int("AGGLAYER_TOKEN_JSON_MISS_SECONDS", env["AGGLAYER_TOKEN_JSON_MISS_SECONDS"], TOKEN_JSON_MISS_TTL_SECONDS),
    rpc: { rome: env["ROME_RPC_URL"] || undefined, solana: env["SOLANA_RPC_URL"] || undefined },
    // Every switch is off unless the environment says "true".
    switches: {
      outbound: flag(env["AGGLAYER_OUTBOUND_ENABLED"]),
      inbound: flag(env["AGGLAYER_INBOUND_ENABLED"]),
      solanaCallPath: env["AGGLAYER_SOLANA_CALL_PATH"] === "one-signature" ? "one-signature" : "two-signature",
      foreignSpl: flag(env["AGGLAYER_FOREIGN_SPL_ENABLED"]),
      receive,
      fee: fee !== "0",
      tokenDetails: flag(env["AGGLAYER_TOKEN_DETAILS"]),
      setupBySolgate: flag(env["SETUP_BY_SOLGATE"]),
      solanaSetupRelay: flag(env["AGGLAYER_SOLANA_SETUP_RELAY"]),
      assetBook: bookMode,
      openListing,
      token2022Out,
      messages: flag(env["AGGLAYER_MESSAGES"]),
      messageAutoClaim: autoClaimOn,
      messagesSolanaWallet: flag(env["AGGLAYER_MESSAGES_SOLANA_WALLET"]),
      messagesScreens: flag(env["AGGLAYER_MESSAGES_SCREENS"]),
      claimDetails: flag(env["AGGLAYER_CLAIM_DETAILS"]),
      agentAccess: flag(env["AGGLAYER_AGENT_ACCESS"]),
      bridgeLinks: flag(env["AGGLAYER_BRIDGE_LINKS"]),
      autoClaimDeposits: autoClaimDepositsOn,
      solanaWalletGuards: flag(env["AGGLAYER_SOLANA_WALLET_GUARDS"]),
      solanaWalletFixes: flag(env["AGGLAYER_SOLANA_WALLET_FIXES"]),
      solanaFold: flag(env["AGGLAYER_SOLANA_FOLD"]),
      claimGuards: flag(env["AGGLAYER_CLAIM_GUARDS"]),
      ataRepair: flag(env["AGGLAYER_ATA_REPAIR"]),
      factoryV6: flag(env["AGGLAYER_FACTORY_V6"]),
      tokensPage: flag(env["AGGLAYER_TOKENS_PAGE"]),
      pickerLayout: flag(env["AGGLAYER_PICKER_LAYOUT"]),
      arrivedActions: flag(env["AGGLAYER_ARRIVED_ACTIONS"]),
      activityFilters: flag(env["AGGLAYER_ACTIVITY_FILTERS"]),
      listPaging: flag(env["AGGLAYER_LIST_PAGING"]),
      reports: flag(env["AGGLAYER_REPORTS"]),
    },
  };
}
