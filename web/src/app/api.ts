import { config } from "./config";
import { ApiFailure, bodyOf, readApiBody, retryAfterOf } from "../errors/classes";
import type { SolanaNetwork } from "./network";
import { readServed, type ThemeServed } from "./themeSwitch";

// The shapes the API answers with (backend/src/api). Copied, not imported: the web app has no code link to the backend.
/** `addedBy`: "rome" for Rome's own tokens, "user" for one someone added through the Add a token tab. Absent: Rome's. */
export interface TokenEntry {
  address: string; mint: string; symbol: string; name: string; decimals: number; addedBy?: "rome" | "user";
  /**
 * Only on a token born on another chain and set up as SPL (the API's foreign-token switch on): where it was born (the AggLayer network id and the token's
 * address there). `decimals` is then the origin's, and every amount the API carries for the token is in the origin's units. Absent on every other token.
 */
  originNetwork?: number; originToken?: string; adapter?: string; splDecimals?: number;
  /**
 * Only on a token born on another chain and set up as SPL: the origin token's own name and symbol on chain ("DAI" · DAI; ETH: "Ether" · ETH). `name` and `symbol` above are the held wrapper's
 * ("Dai Stablecoin (Rome)" · DAI; an earlier factory's form reads "roDAI"), which Rome and Solana show; these two are what the origin's chain and any other EVM chain show. The symbols are the same on every side for a token the current factory set up. Absent: the token has one set of strings.
 */
  originName?: string; originSymbol?: string;
  /** Only when true: the mint is Wormhole's wrapped copy of a token (the API read its mint authority), so the new screens tag the row. Absent on every other token. */
  wormhole?: boolean;
  /** Where the token's logo is served (the API's /v1/logos/<asset>), when the registry has one for it. Absent: the page shows the token's letters. */
  logo?: string;
  /** Token details on only (the switches' tokenDetails): the token is on Rome's verified list; how an unverified one came ("Added by a user", "Set up by a user"); and its address on each AggLayer chain by network id, null for "not there yet". */
  verified?: boolean; provenance?: "Added by a user" | "Set up by a user"; evm?: Record<string, string | null>;
  /** Book mode: a token a factory set up whose origin the book now routes by its issuer (the API lists it apart, in `legacy`). It is never listed: it shows only for a wallet that holds it, labelled Legacy, and goes out only to the chain it came from, to a Solana wallet, and by Update. */
  legacy?: boolean;
}
/** A token born on another chain: the API says so with the network it was born on. */
export const isForeign = (t: Pick<TokenEntry, "originNetwork">): boolean => t.originNetwork !== undefined;
export interface ChainView {
  networkId: number;
  name: string;
  kind: "rome" | "ethereum" | "agglayer";
  /** The chain's own coin, as the API gives it (read from the chain's bridge, or the chain's facts). Null when nobody wrote it: the page then assumes nothing. */
  nativeSymbol: string | null;
  nativeDecimals?: number | null;
  /** The old single time for both directions; the per-direction times below say it for each. */
  etaSeconds: number | null;
  /** Measured seconds into Rome from this chain and out of Rome to it. Null until measured. */
  etaInSeconds?: number | null;
  etaOutSeconds?: number | null;
  autoClaim: boolean | null;
  /** The chain id an EVM wallet uses for the chain: Rome's, Ethereum's, and each other chain's own (from its registry record). Null when the facts name none. */
  chainId?: number | null;
  /** A public https node a wallet may be given for the chain, when its facts name one. A Rome chain's is its proxy: the page reads, signs and adds the network against the chain's own. */
  publicRpcUrl?: string | null;
  /** Rome only: the chain's Rome EVM program on Solana (the registry's romeEvmProgramId), which a Solana wallet's calls are signed for. */
  romeEvmProgramId?: string | null;
  /** Where the chain's own logo is served (/v1/logos/<ref>), when the registry has one for it. Absent: the page writes the chain's first letter. */
  logo?: string;
  /** Rome only: the Solana cluster it settles on and the explorer for it (from the registry). */
  solana?: SolanaNetwork | null;
  /** The chain's block explorer, when the API lists one. */
  explorerUrl?: string | null;
  /** The bridge a path to this chain uses, as the Route row names it (null on Rome). Absent from an API that does not send it: the row is then left out. */
  bridge?: { name: string; by?: string | null; /** Where the bridge's mark (the AggLayer route mark) is served, when the registry has one. */ logo?: string | null } | null;
}
/** One step the wallet signs, as the quote lists it (backend/src/routes/steps.ts). The ones already done are left out by the API. */
export interface StepView {
  id: string;
  kind: "evm-tx" | "rome-call-from-solana" | "solana-instructions" | "solana-receive";
  chain: string;
  networkId: number | null;
  to: string | null;
  data: string | null;
  value: string;
  label: string;
  oneTime: boolean;
  skipIf: Record<string, unknown> | null;
  /** solana-instructions: what to build, since there is no call data. */
  params?: Record<string, string | number | boolean>;
  relayOnRefusal?: false;
  /** The flat bridge fee (lamports of SOL, a decimal string) the wallet adds to this step's own transaction as one transfer to `recipient`. Absent with the fee off. */
  fee?: { lamports: string; recipient: string };
  /** solana-receive: what goes into the one v1 transaction, in order, and the limits the API fitted it to. */
  receive?: { parts: ReceivePart[]; limits?: { maxWireBytes: number; maxAccounts: number; wireBytesAtMost: number; accountsAtMost: number } };
}
/** One instruction group of a Receive transaction (backend/src/routes/steps.ts ReceivePart). */
export type ReceivePart =
  | { op: "create-token-account"; mint: string; wallet: string; tokenProgram: string }
  | { op: "rome-call"; role: "claim" | "move"; to: `0x${string}`; data: `0x${string}`; value: "0"; accounts: "emulate" | { pubkey: string; isSigner: boolean; isWritable: boolean }[]; feeFields: "proxy" | { maxFeePerGas: string; maxPriorityFeePerGas: string; gasLimit: string } };
/** GET /v1/quote (backend/src/api/quote.ts). */
export interface QuoteView {
  direction: "out" | "in";
  /** Base units of the token, a decimal string. */
  amount: string;
  token: { address: string; symbol: string | null; decimals: number | null; originNetwork: number; originToken: string };
  source: { networkId: number; name: string };
  destination: { networkId: number; name: string };
  /** What the sending chain charges for the send, in wei of its gas token (a decimal string). Null when it is not known. */
  sourceGas: { gasUnits: number; cost: string; symbol: string | null; mechanism: string } | null;
  /** What claiming costs on the destination chain, in wei of its gas token (a decimal string); null when it is not known (`unavailable.claimCost` says why). */
  claimCost: { gasUnits: number; cost: string; symbol: string | null; applicable?: string } | null;
  unavailable: { sourceGas?: string; claimCost?: string; steps?: string };
  /** Why `steps` is null, as a code the page words (the API's `why`). */
  why?: "unknown_token" | "stopped" | "bridge_unknown" | "no_node" | "no_recipient";
  /** Null until the request names a wallet and a recipient, or when `unavailable.steps` says why not. */
  steps: StepView[] | null;
  /** The account-state check (the Token-2022 switch): what stops the steps (a frozen account, a memo, the CPI guard) and where, with the issuer to link for a frozen account. Absent when nothing does. */
  stop?: { code: "account_frozen" | "memo_required" | "cpi_guard_on"; where: "wallet" | "rome" | "escrow"; issuer?: string };
  /** Our own measured transfer time. Null until measured. */
  etaSeconds: number | null;
  stale: boolean;
  /** An inbound token born elsewhere and set up as SPL (the API's foreign-token switch on): the token the receiver gets on Rome. */
  receives?: { symbol: string; name: string; mint: string; address: string };
  /** A token set up from another chain, with fewer places on Solana: the exact amount that arrives and what stays with the bridge, both in the origin's units. Absent for every other token. */
  arrives?: { amount: string; remainder: string };
  /** The flat bridge fee for a Solana wallet's send (a string amount of lamports). Null while the fee is off, for an EVM wallet and for a send in from another chain; absent from an API that does not send it. */
  fee?: { lamports: string; recipient: string; symbol: string } | null;
  /** The worker will claim this deposit (AGGLAYER_AUTOCLAIM_DEPOSITS: from Ethereum, a mapped token, over the floor, to an EVM wallet), so the card shows no claim. Only when true. */
  autoClaim?: true;
}
/** A transfer as the API tells it (GET /v1/transfers/:id, and what POST /v1/transfers answers). Only what the page reads is listed. */
export type TransferStatus = "sent" | "in_rome_account" | "certified" | "settled" | "ready_to_claim" | "claimed" | "received";
export interface TransferView {
  id: string;
  status: TransferStatus;
  needsAttention?: boolean;
  direction?: "out" | "in";
  source?: { networkId: number; name: string };
  destination?: { networkId: number; name: string };
  /** The symbol and decimals are null when the API does not know the token. `originNetwork` and `address` say where the token was born and its address there. */
  token?: { symbol: string | null; decimals: number | null; originNetwork?: number; address?: string; listedKey?: string; legacy?: true };
  // `token.listedKey`: with the Activity filters on, the key of the bridgeable token this row's token is under any of its keys (an earlier wrapper, its Rome copy); `token.legacy`: an earlier wrapper no listed token replaces. The Token menu is built from them.
  /** Base units, a decimal string. */
  amount?: string;
  /** An inbound deposit of a token set up from another chain with fewer places on Solana: what arrives (whole Solana units) and what stays with the bridge, both in the origin's units. Absent for every other transfer and from an API that does not send it. */
  arrives?: { amount: string; remainder: string };
  /** The token as the chain it lands on calls it, for a token with two sets of strings: the wrapper's on a deposit ("DAI", or "roDAI" for an earlier factory's form), "DAI" on a send out of Rome. `token.symbol` is the amount as the chain it was sent from calls it ("DAI" for a deposit). Absent for a token with one set. */
  receives?: { symbol: string };
  recipient?: string;
  /** A message row (AggLayer messages): where it came from and the hash of its data. A message has no `token`; `amount` is the value it carries. Absent on a token. */
  message?: { origin: { networkId: number; name: string; address: string }; dataHash: string; claimAfter?: number };
  /** AGGLAYER_CLAIM_GUARDS: the book has stopped this token, so no claim is offered; the book's reason and its link (http or https, or null). Only on a deposit into Rome that still waits to be claimed. */
  stopped?: { reason: string; url: string | null };
  /** AGGLAYER_AUTOCLAIM_DEPOSITS: the worker will claim this deposit (ETH over the floor, from Ethereum to an EVM wallet on Rome), so there is no claim countdown. Set by the API per transfer, only before Ready to claim and only when true; any other transfer keeps its countdown. */
  autoClaim?: true;
  /** A Solana wallet's deposit whose Receive is on the chain while the worker's record catches up (up to a minute): no Receive and no Move is offered, and it is read again until it shows where the tokens are. */
  recording?: true;
  /** The receiver is a Solana wallet: the tokens stay to be moved after `claimed`. The backend adds this to the public record; until then it is absent. */
  toSolanaWallet?: boolean;
  /** The sender is a Solana wallet (a transfer out sent from the Solana tab). Not on the public record yet: absent until the backend adds it, and the page then leaves the tab as it is. */
  fromSolanaWallet?: boolean;
  createdAt?: string;
  updatedAt?: string;
  /** The bridge this transfer went over, from the transfer's own record, so a past transfer keeps its bridge's name after another bridge is added. Absent from an API that does not send it: the new screens then read the chain list's bridge for the AggLayer end. */
  bridge?: { name: string } | null;
  /** AGGLAYER_ARRIVED_ACTIONS, on the read of one transfer that has arrived at an EVM wallet: where the token is on that chain (the wallet's chain id, the address, the symbol and decimals the chain says). Null: there is no token to list there. Absent: switch off, not asked, or not arrived. */
  arrival?: { chainId: number; address: string; symbol: string; decimals: number } | null;
  /** Each stage that has happened, oldest first: its status, transaction hash and time, and a link to it in the chain's explorer (backend PublicStage). */
  stages?: { status: TransferStatus; txHash: string | null; at: string; explorerUrl: string | null }[];
}
/** One holder's balance of the token on one chain (GET /v1/balances, backend/src/api/balances.ts). */
export interface BalanceEntry {
  /** The AggLayer network id; null for Solana. */
  networkId: number | null;
  chain: string;
  holder: "evm" | "solana" | "solana-rome";
  address: string;
  /** The token as this chain calls it: Rome and Solana say the held wrapper's, any EVM chain the origin's. The page names a token by the side it draws (newscreens/model.ts symbolOn); this is the API's own word for the same. */
  symbol?: string;
  /** Base units; null when that chain's node did not answer. */
  amount: string | null;
  asOf: string;
  error?: "unavailable";
}
/** GET /v1/route?kind=update (backend/src/routes/index.ts): what an EVM wallet signs to turn a token's earlier form into the one set up since. Empty: nothing to update. */
export interface RouteView { kind: string; steps: StepView[] }
export interface BalancesView { token: { symbol: string; decimals: number }; balances: BalanceEntry[] }
/**
 * `foreignSpl`: the deployment sets up a token born on another chain as SPL when its first deposit arrives (the backend's foreign-token switch). Only when true;
 * an answer without it, or with false, is a deployment that does not (the new screens then offer no pasted-token flow, which promises that setup).
 */
export interface Switches { outbound: boolean; inbound: boolean; foreignSpl?: true;
  /** Receive: the receiver of a transfer to a Solana wallet claims it (AGGLAYER_RECEIVE). Only when true. */
  receive?: true;
  /** The flat bridge fee is on (AGGLAYER_FEE_LAMPORTS above 0); the amount is in each quote and step. Only when true. */
  fee?: true;
  /** Token details: mint logos, the verified mark, the About panel and the explorer links (AGGLAYER_TOKEN_DETAILS). Only when true. */
  tokenDetails?: true;
  /** The Messages page is on (AGGLAYER_MESSAGES): the messages sent from a wallet or a contract, with Claim. Only when true. */
  messages?: true;
  /** The Messages page offers a Solana wallet the message send out of Rome and the message claim into Rome (AGGLAYER_MESSAGES_SOLANA_WALLET, with `messages`). Only when true. */
  messagesSolanaWallet?: true;
  /** The Messages page redesign is on (AGGLAYER_MESSAGES_SCREENS, with `messages`): the Send, Sent and Look up tabs, the chain pickers, the plain-text message field, and the messages the wallet sent in the Claim tab. Only when true. */
  messagesScreens?: true;
  /** The API's claim details are on (AGGLAYER_CLAIM_DETAILS). The page reads the API's answers, not this switch; it is published so the state can be read. Only when true. */
  claimDetails?: true;
  /** The network ids the Messages page's send form may offer besides the Rome chain (AGGLAYER_MESSAGES_NETWORKS): the chains that have passed a message test. Absent: the form offers no other chain. */
  messagesNetworks?: number[];
  /** The Tokens tab is on (AGGLAYER_TOKENS_PAGE): the token list with search, routes, addresses and a Bridge button. Only when true. */
  tokensPage?: true;
  /** The token picker is a card bounded to the window, its list the one scrolling part (AGGLAYER_PICKER_LAYOUT). Only when true. */
  pickerLayout?: true;
  /** The Activity filters are on (AGGLAYER_ACTIVITY_FILTERS): the bar above Activity, and the API takes from, to and token. Only when true. */
  activityFilters?: true;
  /** The long lists are paged (AGGLAYER_LIST_PAGING): Show more on the Tokens page, the picker and My tokens, and the picker's balance reads are capped. Only when true. */
  listPaging?: true;
  /** The Arrived card offers the token's actions (AGGLAYER_ARRIVED_ACTIONS): Add to wallet for the connected or another wallet, Copy address, the explorer links. Only when true. */
  arrivedActions?: true;
  /** The worker claims an Ethereum deposit to an EVM wallet on Rome by itself (AGGLAYER_AUTOCLAIM_DEPOSITS). The page reads the per-transfer `autoClaim` on each row, not this switch. Only when true. */
  autoClaimDeposits?: true;
  /** The API describes itself for programs (AGGLAYER_AGENT_ACCESS): the footer links For builders. Only when true. */
  agentAccess?: true;
  /** The Bridge tab fills its form from a link's from, to, token, amount and to_address (AGGLAYER_BRIDGE_LINKS). Only when true. */
  bridgeLinks?: true;
  /** Book mode: Solgate carries the tokens its list holds (AGGLAYER_ASSET_BOOK). Only when true. */
  assetBook?: true;
  /** Open listing: a token the list does not hold can still be carried (AGGLAYER_OPEN_LISTING). Only when true. */
  openListing?: true;
  /** Token setup can run: Solgate sets a token up (SETUP_BY_SOLGATE) or relays the setup (AGGLAYER_SOLANA_SETUP_RELAY). Only when true. */
  setup?: true;
  /** The Report button is on (AGGLAYER_REPORTS): the errors that offer Report draw it, and the report goes to POST /v1/reports. Only when true. */
  reports?: true;
  /** The Token-2022 cards and the account-level checks are on (AGGLAYER_TOKEN2022_OUT, book mode). Only when true. */
  token2022Out?: true;
  /** How a Solana wallet signs a Rome call: "one-signature" when the API says so exactly; left out, it is the two-signature way (the API's solanaCallPath). */
  solanaCallPath?: "one-signature";
  /** The Rome app look (AGGLAYER_THEME): "on" for everyone, or the SHA-256 hashes of the wallets it is on for. Left out when off. */
  theme?: Exclude<ThemeServed, "off"> }

type Fetch = typeof fetch;

/** The API answered, but not with a 2xx. */
export class HttpError extends ApiFailure {
  constructor(path: string, status: number, code: string | null = null, fields: Record<string, unknown> = {}, retryAfter?: number) {
    super(status, code, `${path} answered ${status}`, fields, retryAfter);
  }
}

async function getJson(path: string, f: Fetch, init?: RequestInit): Promise<unknown> {
  const res = await f(`${config.apiBase}${path}`, init);
  if (!res.ok) {
    const said = readApiBody(await bodyOf(res));
    throw new HttpError(path, res.status, said.code, said.fields, retryAfterOf(res));
  }
  return res.json();
}

const STATUS_NAMES: readonly string[] = ["sent", "certified", "settled", "ready_to_claim", "claimed", "in_rome_account", "received"];
const isTransferView = (t: unknown): t is TransferView => {
  const r = t as { id?: unknown; status?: unknown } | null;
  return typeof r?.id === "string" && typeof r.status === "string" && STATUS_NAMES.includes(r.status);
};

/** One transfer by id (GET /v1/transfers/:id). A 404 is an HttpError with status 404. */
export async function loadTransfer(id: string, f: Fetch = fetch): Promise<TransferView> {
  const body = (await getJson(`/v1/transfers/${encodeURIComponent(id)}`, f, { cache: "no-store" })) as { transfer?: unknown };
  if (!isTransferView(body.transfer)) throw new Error("The transfer answer is not a transfer.");
  return body.transfer;
}

/** One page of a wallet's transfers: the rows, and the cursor for the page after it (null: that was the last page). */
export interface TransferPage { items: TransferView[]; next: string | null }

/** The Activity filters as GET /v1/transfers takes them (activityFilters on): a chain is a network id or "solana", a token (`asset`, sent as ?token=) is "<origin network>:<address>". Each may be absent. */
export interface ListFilters { from?: string | undefined; to?: string | undefined; asset?: string | undefined }
/** The filter's keys and the query parameter each one is in the address and in the request (the token filter is `asset` here and the query parameter "token" there). */
export const FILTER_QUERY = { from: "from", to: "to", asset: "token" } as const;
const filterQuery = (f: ListFilters | undefined): string => (f ? (Object.keys(FILTER_QUERY) as (keyof ListFilters)[]).map((k) => (f[k] ? `&${FILTER_QUERY[k]}=${encodeURIComponent(f[k])}` : "")).join("") : "");

/**
 * One page of a wallet's transfers, newest first (GET /v1/transfers?wallet=). The wallet is a 0x address or a Solana address. `claimable`: only those that wait for the person, however old.
 * `cursor`: the `next` of the page before. The answer's `next` is a string or null; an answer with none is read as the last page, and the rows may come as `transfers` or `items`.
 */
export async function loadWalletPage(wallet: string, limit = 20, f: Fetch = fetch, status?: "claimable", cursor?: string, filter?: ListFilters): Promise<TransferPage> {
  const q = `wallet=${encodeURIComponent(wallet)}&limit=${limit}${status ? `&status=${status}` : ""}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}${filterQuery(filter)}`;
  const body = (await getJson(`/v1/transfers?${q}`, f, { cache: "no-store" })) as { transfers?: unknown; items?: unknown; next?: unknown };
  const rows = Array.isArray(body.transfers) ? body.transfers : body.items;
  if (!Array.isArray(rows)) throw new Error("The transfers answer is not a list.");
  return { items: rows.filter(isTransferView), next: typeof body.next === "string" && body.next !== "" ? body.next : null };
}

/** One wallet's first page of transfers (see loadWalletPage). */
export async function loadWalletTransfers(wallet: string, limit = 20, f: Fetch = fetch, status?: "claimable"): Promise<TransferView[]> {
  return (await loadWalletPage(wallet, limit, f, status)).items;
}

// Token list and chain config: one request per session. The API marks them cacheable for as long as it caches them
// (5 and 10 minutes), so the browser's HTTP cache serves a reload and we pass no cache override.
let tokens: Promise<TokenEntry[]> | null = null;
let chains: Promise<ChainView[]> | null = null;

function once<T>(slot: Promise<T> | null, set: (p: Promise<T> | null) => void, load: () => Promise<T>): Promise<T> {
  if (slot) return slot;
  const p = load().catch((err: unknown) => {
    set(null); // a failure is not remembered: the next ask tries again
    throw err;
  });
  set(p);
  return p;
}

/** A legacy row the API sends (book mode): an object with a symbol and a mint, flagged legacy whatever it says. Anything else in the list is dropped. */
const legacyRows = (rows: unknown): TokenEntry[] =>
  Array.isArray(rows) ? rows.filter((t): t is TokenEntry => typeof (t as TokenEntry | null)?.symbol === "string" && typeof (t as TokenEntry).mint === "string" && typeof (t as TokenEntry).address === "string").map((t) => ({ ...t, legacy: true })) : [];

const keepTokens = (p: Promise<TokenEntry[]> | null): void => {
  tokens = p;
};

export const loadTokens = (f: Fetch = fetch): Promise<TokenEntry[]> =>
  once(tokens, keepTokens, async () => {
    const body = (await getJson("/v1/tokens", f)) as Record<"tokens", TokenEntry[]> & { legacy?: unknown };
    // Book mode lists legacy rows apart: they follow the listed tokens, flagged, and the screens show them only for a wallet that holds one.
    return [...body.tokens, ...legacyRows(body.legacy)];
  });

/** A token that was just added shows in the list at once, without waiting for the browser's copy of the list to expire. */
export function rememberToken(t: TokenEntry): void {
  const list = tokens;
  if (list) tokens = list.then((l) => (l.some((x) => x.mint === t.mint) ? l : [...l, t]));
}

export const loadChains = (f: Fetch = fetch): Promise<ChainView[]> =>
  once(chains, (p) => (chains = p), async () => ((await getJson("/v1/chains", f)) as { chains: ChainView[] }).chains);

/** The token's balance on every chain, for the wallets given (GET /v1/balances). `token` is the Rome-side address as /v1/tokens lists it. Read fresh: it is a snapshot. */
export async function loadBalances(token: string, wallets: { evm: string | null; solana: string | null }, f: Fetch = fetch): Promise<BalancesView> {
  const q = new URLSearchParams({ token });
  if (wallets.evm) q.set("evm", wallets.evm);
  if (wallets.solana) q.set("solana", wallets.solana);
  const body = (await getJson(`/v1/balances?${q.toString()}`, f, { cache: "no-store" })) as Partial<BalancesView>;
  if (!Array.isArray(body.balances) || typeof body.token?.decimals !== "number") throw new Error("The balances answer is not a list of balances.");
  return { token: body.token, balances: body.balances };
}

/** Where a token on a chain was born (GET /v1/tokens/origin): the network and the token's address there. The chain itself and the address when the chain's bridge has not wrapped it. */
export interface TokenOrigin { network: number; token: string }

/** Where the token at `address` on the AggLayer chain `network` was born, asked of that chain's bridge. Read fresh: it follows what the bridge has wrapped. */
export async function loadTokenOrigin(network: number, address: string, f: Fetch = fetch): Promise<TokenOrigin> {
  const q = new URLSearchParams({ network: String(network), address });
  const body = (await getJson(`/v1/tokens/origin?${q.toString()}`, f, { cache: "no-store" })) as { born?: Partial<TokenOrigin> };
  if (typeof body.born?.network !== "number" || typeof body.born.token !== "string") throw new Error("The origin answer is not a network and a token.");
  return { network: body.born.network, token: body.born.token };
}

/** The steps that update one token for an EVM wallet (GET /v1/route?kind=update). Read fresh: the API holds its answer for 30 s, and a click must not sign a step that already went through. */
export async function loadUpdateSteps(account: string, token: string, f: Fetch = fetch): Promise<StepView[]> {
  const q = new URLSearchParams({ kind: "update", account, token });
  const body = (await getJson(`/v1/route?${q.toString()}`, f, { cache: "no-store" })) as Partial<RouteView>;
  if (!Array.isArray(body.steps)) throw new Error("The update answer has no steps.");
  return body.steps;
}

/** The theme part of the switches answer: only when it is on or a list of wallet hashes. */
function themeOf(value: unknown): { theme?: Exclude<ThemeServed, "off"> } {
  const served = readServed(value);
  return served === "off" ? {} : { theme: served };
}

/** Whether bridging is open. Read fresh: a switch can flip at any time, so it is never cached. */
export async function loadSwitches(f: Fetch = fetch): Promise<Switches> {
  const body = (await getJson("/v1/switches", f, { cache: "no-store" })) as Partial<Switches>;
  if (typeof body.outbound !== "boolean" || typeof body.inbound !== "boolean") throw new Error("The switches answer is not two yes/no values.");
  const open: Switches = { outbound: body.outbound, inbound: body.inbound, ...themeOf(body.theme) };
  // The yes/no switches count only when the answer says true.
  for (const name of ["foreignSpl", "receive", "fee", "tokenDetails", "tokensPage", "messages", "messagesSolanaWallet", "messagesScreens", "claimDetails", "pickerLayout", "arrivedActions", "activityFilters", "listPaging", "token2022Out", "reports", "assetBook", "openListing", "autoClaimDeposits", "agentAccess", "bridgeLinks"] as const) if (body[name] === true) open[name] = true;
  const raw = body as Record<string, unknown>;
  // The send form's networks: whole ids only; a list with none left counts as not set.
  const networks = Array.isArray(raw["messagesNetworks"]) ? raw["messagesNetworks"].filter((n): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0) : [];
  if (networks.length > 0) open.messagesNetworks = [...new Set(networks)];
  if (raw["setupBySolgate"] === true || raw["solanaSetupRelay"] === true) open.setup = true;
  if (body.solanaCallPath === "one-signature") open.solanaCallPath = "one-signature";
  return open;
}

export function resetApiCache(): void {
  tokens = null;
  chains = null;
}
