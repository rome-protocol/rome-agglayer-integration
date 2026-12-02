import { createAggkitClient, type AggkitClient, type AggkitReads } from "../aggkit/client.js";
import { bridgeServiceUrlFor, type Config } from "../config.js";
import type { Cache } from "../db/cache.js";
import { attestAsksOver } from "../db/attestasks.js";
import { createEarlierBegun } from "../routes/begun.js";
import { createRouteService, type RouteService } from "../routes/index.js";
import { createRouteReads, createSolanaReads, type SolanaReads } from "../routes/reader.js";
import { createBalanceReads, createReceiptReads, type BalanceReads, type ReceiptReads, type RouteReads } from "../routes/reader.js";
import type { AddedTokenStore } from "./added.js";
import { createAddTokenService, type AddTokenService } from "./addtoken.js";
import type { TransferStore } from "../transfers/store.js";
import { createBalanceService, type BalanceService } from "./balances.js";
import { createLogoService, logoPath, type LogoService } from "./logos.js";
import { jupiterIcon } from "./jupiter.js";
import { createMintLogos, type MintLogoStore, type MintLogos } from "./mintlogos.js";
import { createRequester, type Requester, type RequesterLogoStore } from "./requester.js";
import { createSetupSteps, type SetupStepsService } from "./setupsteps.js";
import { createSafeFetch } from "./safefetch.js";
import { createPresentation, type Presentation } from "./presentation.js";
import { createFallbackService, type FallbackService, type FallbackStore } from "./fallbacks.js";
import { createOriginService, type OriginService } from "./origin.js";
import { createTokenInfoService, type TokenInfoService } from "./tokeninfo.js";
import { createRomeTokenIndex, type RomeTokenIndex } from "../routes/romeindex.js";
import { createRomeTokens, type RomeTokenStore, type RomeTokensService } from "./rometokens.js";
import { createBridgePause } from "./bridgepause.js";
import { createChainService, type ChainService } from "./chains.js";
import { createQuoteService, type QuoteService } from "./quote.js";
import { createBook, readBookRecord, type BookRecord, type BookService } from "./book.js";
import { createRegistrySource, type RegistrySource } from "./registry.js";
import { parseVerifiedList, type VerifiedEntry } from "./verified.js";
import { foreignFactoryOf, LOG_WINDOW } from "../routes/foreign.js";
import { bridgeAbi, splFactoryAbi } from "../routes/abis.js";
import { CallReverted, retried } from "../routes/reader.js";
import { zeroAddress, type Hex } from "viem";
import { romeTokenOfOrigin } from "../worker/chain.js";
import { assertNameFree } from "./namecheck.js";
import { createTokenService, type ForeignLoadOptions, type TokenEntry, type TokenService } from "./tokens.js";
import { createWormholeOrigins, createWormholeProgram } from "./wormhole.js";
import { createRefusals, type Refusals } from "./refusals.js";
import { assetBookAbi } from "../routes/abis.js";
import type { AutoClaimRule } from "./autoclaimrule.js";
import { createTransferService, type TransferDeps, type TransferService } from "./transfers.js";
import { createClaimService } from "./claim.js";
import { createCodeFacts } from "./codefacts.js";
import { createMessageService, type MessageService } from "./messages.js";
import { createMessageSteps } from "./messagesteps.js";
import { createGuards } from "./guards.js";
import type { AtaRepair, AtaRepairCounts } from "../routes/atarepair.js";

export interface ApiServices {
  tokens: TokenService;
  chains: ChainService;
  quotes: QuoteService;
  /** Transfer records (POST /v1/transfers, reads by id and wallet). Present when the data layer is. */
  transfers?: TransferService;
  /** The messages API (/v1/messages): present only with AGGLAYER_MESSAGES on and the data layer. Off, no route of it is registered. */
  messages?: MessageService;
  /** The token's balance on every chain, for the addresses given (GET /v1/balances). Read-only, so no switch gates it. */
  balances: BalanceService;
  /** The facts of a pasted mint, and the record of a token added through the page (needs the data layer for the record). */
  addToken: AddTokenService;
  /** Where a token pasted from an AggLayer chain was born, asked of that chain's bridge (GET /v1/tokens/origin). */
  origin: OriginService;
  /** The name, symbol and decimals of a token pasted from an AggLayer chain, read through the backend's node for that chain (GET /v1/tokens/info). */
  tokenInfo: TokenInfoService;
  /** The logos of the registry's assets (GET /v1/logos/<ref>), read from the registry and its CDN, kept like the other registry data. */
  logos: LogoService;
  /** With the data layer, whatever the token details switch says (a logo is part of a token's identity): a mint's own logo, read when the mint is added or listed and served at /v1/logos/mint/<mint>. */
  mintLogos?: MintLogos;
  /** Token details on: the token list with the verified mark, how each token came, its logo and its EVM links. */
  presentation?: Presentation;
  /** Token details off: the token list with each token's logo and nothing else of the details. */
  logoPresentation?: Presentation;
  /** With the factory, whatever the token details switch says: the token JSON the factory's uri points at and the requester's logo; the signed upload of a logo needs token details on. */
  requester?: Requester;
  /** The requester's setup steps and costs: with the foreign-in app half on and a factory set. */
  setupSteps?: SetupStepsService;
  /** The tokens on a Rome chain without a Solana path (GET /v1/rome/tokens): with the foreign-in app half on, a factory set and the data layer. */
  romeTokens?: RomeTokensService;
  /** The background job that finds and confirms them; the refresh runs it. */
  romeTokenIndexes?: RomeTokenIndex[];
  /** The count of Receives that needed two approvals (POST /v1/receive/fallback). Present with Receive on (AGGLAYER_RECEIVE) and the data layer. */
  fallbacks?: FallbackService;
  /** Wrapper create and move to wallet; the steps of a quote come from the same builders. */
  routes: RouteService;
  /** AGGLAYER_ATA_REPAIR on: how many blocked token accounts were found, repaired, failed and held back since the process started (/readyz shows them). */
  ataRepairCounts?: () => AtaRepairCounts;
  /** Reloads the registry data (token list, chain config, route facts) into Redis. Requests only read it; the server calls this on a timer (api/refresh.ts). */
  refresh(): Promise<void>;
}

/** Whether the settings the API reads from the outside are present. */
export function apiConfigured(config: Config): boolean {
  return Boolean(config.aggkit.baseUrl && config.romeNetworkId !== undefined);
}

/** How long the auto-claim rule keeps a token's mapping answer (true or false). */
const AUTOCLAIM_MAPPED_TTL_SECONDS = 60;

export function createApiServices(
  config: Config,
  deps: { cache: Cache; registry?: RegistrySource; aggkitFor?: (url: string) => AggkitClient; readsFor?: (networkId: number) => AggkitReads | undefined; reads?: RouteReads; store?: TransferStore; receipts?: ReceiptReads; transferLimit?: TransferDeps["rateLimit"]; balanceReads?: BalanceReads; balanceLimit?: TransferDeps["rateLimit"]; solanaReads?: SolanaReads; added?: AddedTokenStore; addTokenLimit?: TransferDeps["rateLimit"]; /** Reads a logo from its CDN (the global fetch by default). */ logoFetch?: typeof fetch; /** Where a mint's own logo is kept. */ mintLogoStore?: MintLogoStore; /** Reads a mint's uri and image from anyone's address (a fetch held to public addresses by default). */ mintLogoFetch?: typeof fetch; logoLimit?: TransferDeps["rateLimit"]; /** Where a requester's logo and its used-up nonces are kept. */ requesterLogoStore?: RequesterLogoStore; /** The clock (ms) a requester signature's expiry is read against. */ now?: () => number; /** Where the count of two-approval Receives is kept (the page reports each one). */ fallbackStore?: FallbackStore; fallbackLimit?: TransferDeps["rateLimit"]; /** Where the index of tokens on a Rome chain without a Solana path is kept, and the limit on its pages that carry a cursor. */ romeTokenStore?: RomeTokenStore; romeTokensLimit?: TransferDeps["rateLimit"]; /** The limit on GET /v1/quote per client (api/quote.ts QUOTE_LIMIT by default). */ quoteLimit?: TransferDeps["rateLimit"]; /** The token-account repair (routes/atarepair.ts); a test gives its own. This repository builds none: it is used only when one is given, so with AGGLAYER_ATA_REPAIR on and none given nothing is repaired. */ ataRepair?: AtaRepair; /** The Solana setup relay's fee check (AGGLAYER_SOLANA_SETUP_RELAY): whether the setup fee in SOL covers the finish now (true, false, or null when not known). */ relayCovered?: () => boolean | null; log?: (event: string, fields?: Record<string, unknown>) => void; /** The wait before the first new try of a read the node failed for a moment (default READ_RETRY_MS), and before a failed refresh of the foreign list is tried again (default FOREIGN_RETRY_MS): tests set them short. */ readRetryMs?: number; foreignRetryMs?: number },
): ApiServices {
  if (!config.aggkit.baseUrl) throw new Error("AGGKIT_BRIDGE_SERVICE_URL is required for the API");
  if (config.romeNetworkId === undefined) throw new Error("AGGLAYER_ROME_NETWORK_ID is required for the API");
  const romeNetworkId = config.romeNetworkId;
  const registry = deps.registry ?? createRegistrySource(config.registry);
  // One client per bridge-service URL, made on first use.
  const clients = new Map<string, AggkitClient & AggkitReads>();
  const clientFor = (url: string) => {
    let c = clients.get(url);
    if (!c) clients.set(url, (c = createAggkitClient({ baseUrl: url, timeoutMs: config.aggkit.timeoutMs, retries: config.aggkit.retries })));
    return c;
  };
  const aggkitFor = deps.aggkitFor ?? clientFor;
  // The bridge service that covers a network, like the worker's: ours for Rome and Ethereum, the chain's own for another.
  const readsFor =
    deps.readsFor ??
    ((networkId: number): AggkitReads | undefined => {
      const url = bridgeServiceUrlFor(config, networkId);
      return url ? clientFor(url) : undefined;
    });
  const log = deps.log ?? ((event: string, fields: Record<string, unknown> = {}) => console.error(JSON.stringify({ level: "error", time: Date.now(), event, ...fields })));
  // A warning (level 40 in the logs): something is short, nothing is down. The error line above is for what failed.
  const warn = deps.log ?? ((event: string, fields: Record<string, unknown> = {}) => console.warn(JSON.stringify({ level: "warn", time: Date.now(), event, ...fields })));
  const chains = createChainService({ config, registry, cache: deps.cache, log });
  // A mint's facts come from the SOLANA_RPC_URL node only: never the registry's Solana URL, which can be a public RPC.
  const solanaReads = createSolanaReads({
    solanaRpc: async () => {
      if (!config.rpc.solana) throw new Error("no Solana node");
      return config.rpc.solana;
    },
  });
  // Foreign tokens as SPL: the token list also carries what our factory has set up (the route service reads it). The factory address alone decides: with none set, no such list is read;
  // with one set, the switch does not matter (it gates only the worker's setups), so a token set up before a switch-off keeps its listing, balances, Move and Update.
  const factory = foreignFactoryOf(config.foreignSpl);
  const late: { refusals?: Refusals; routes?: RouteService; verifiedLogos?: () => Promise<Set<string>>; foreignTokens?: (opts?: ForeignLoadOptions) => Promise<TokenEntry[]>; catchUpReady?: () => Promise<boolean> } = {};
  // Wormhole's wrapped mints are minted by the token bridge's mint_signer account, a PDA of its program. The program differs per cluster: the setting wins, else the registry's.
  const wormholeProgram = createWormholeProgram({ override: config.wormholeTokenBridge, registry, cluster: async () => (await chains.get(romeNetworkId)).chain?.solana?.cluster, cache: deps.cache, romeChainId: config.romeChainId, log });
  const wormhole = { authority: wormholeProgram.authority, solana: deps.solanaReads ?? solanaReads };
  // Book mode: a mint's Wormhole origin is read from the token bridge's wrapped meta, not only from the mint authority. A copy whose origin chain this deployment serves is one AggLayer reaches, and is not carried out.
  const wormholeOrigins = config.switches.assetBook
    ? createWormholeOrigins({ program: wormholeProgram.program, authority: wormholeProgram.authority, solana: wormhole.solana, reaches: async (evmChainId) => (await chains.list()).chains.some((c) => c.kind !== "rome" && c.chainId === evmChainId) })
    : undefined;
  // Book mode (AGGLAYER_ASSET_BOOK): the book is named by the registry's AggLayer record, whose copy (with the verified list) is kept in Redis like the other registry reads and reloaded by the refresh. The book's own reads are
  // made by the token lists' refresh (api/tokens.ts, the foreign list below) and kept with them. Reads and the bridge come from the route service, made after.
  const bookData = { key: `book-record:${config.romeChainId}`, load: async (): Promise<{ record: BookRecord; verified: VerifiedEntry[] }> => { const r = await registry.agglayer(); return { record: readBookRecord(r), verified: parseVerifiedList(r.verifiedTokens) }; } };
  const bookCopy = async () => (await deps.cache.copy(bookData.key, bookData.load)).value;
  const book: BookService | undefined = config.switches.assetBook
    ? createBook({ read: (n, to, abi, fn, args) => (late.routes as RouteService).read(n, to, abi, fn, args), romeNetworkId, bridge: () => (late.routes as RouteService).romeBridge(), record: async () => (await bookCopy()).record, verified: async () => (await bookCopy()).verified, openListing: config.switches.openListing, ...(config.switches.claimGuards && { markStopped: true }), ...(deps.readRetryMs !== undefined && { retryMs: deps.readRetryMs }), ...(factory && { factory }), refusals: { urlOf: (mint32) => (late.refusals as Refusals).urlOf(mint32), issuerRoute: (mint32) => (late.refusals as Refusals).issuerRoute(mint32) }, log })
    : undefined;
  // Book mode with AGGLAYER_TOKEN2022_OUT off: Solgate does not carry a Token-2022 mint (the switch is the gate of Token-2022 out), so none is listed.
  // AGGLAYER_CLAIM_GUARDS: a Solana-born token is listed only when the wrapper factory's wrapper kind is the cached one (read through the route service, made after).
  const tokens = createTokenService({ registry, cache: deps.cache, romeChainId: config.romeChainId, wormhole, warn, live: { factory: () => (late.routes as RouteService).liveFactory(), wrapperAt: (mint: string, factory: string) => (late.routes as RouteService).wrapperAt(mint, factory) }, ...(config.switches.claimGuards && { wrapperKind: (mint: string) => (late.routes as RouteService).wrapperKind(mint) }), ...(deps.foreignRetryMs !== undefined && { foreignRetryMs: deps.foreignRetryMs }), ...(wormholeOrigins && { origins: wormholeOrigins }), ...(book && { book }), ...(book && !config.switches.token2022Out && { withoutToken2022: { solana: wormhole.solana } }), ...(deps.added && { added: deps.added }), ...(factory && { foreign: (opts) => (late.foreignTokens as (opts?: ForeignLoadOptions) => Promise<TokenEntry[]>)(opts), foreignReady: () => (late.catchUpReady as () => Promise<boolean>)() }) });
  // The logos the API serves are the ones it lists: a token's logo (from the token list) and the bridge's (from the chain list). Both are read from the cached copies.
  const logos = createLogoService({
    registry, cache: deps.cache, ...(deps.logoFetch && { fetch: deps.logoFetch }), ...(deps.logoLimit && { rateLimit: deps.logoLimit }), log,
    listed: async (ref) => {
      const path = logoPath(ref);
      const [{ tokens: list }, { chains: all }] = await Promise.all([tokens.list(), chains.list()]);
      return list.some((t) => t.logo === path) || all.some((c) => c.bridge?.logo === path || c.logo === path) || Boolean(await late.verifiedLogos?.().then((l) => l.has(path)));
    },
  });
  // AGGLAYER_ATA_REPAIR: a blocked token account is made by the real Associated Token Account program, by the repair that is injected. This repository builds none, so with the switch on and none injected `ataRepair` is undefined, nothing is repaired and no error is raised.
  const ataRepair = config.switches.ataRepair ? deps.ataRepair : undefined;
  const routes = createRouteService({ config, registry, cache: deps.cache, chains, tokens, warn, ...(ataRepair && { ataRepair }), ...(deps.readRetryMs !== undefined && { retryMs: deps.readRetryMs }), solana: deps.solanaReads ?? solanaReads, ...(book && { book }), ...(wormholeOrigins && { wormholeOrigins }), ...(deps.reads && { reads: deps.reads }) });
  late.routes = routes;
  // AGGLAYER_CLAIM_GUARDS: the book's route of an origin token, read live (api/guards.ts), where the bridge maps the origin to an SplAdapter.
  const guards = config.switches.claimGuards
    ? createGuards({ romeNetworkId, cache: deps.cache, ...(book && { book }), mapsToAdapter: routes.mapsToAdapter })
    : undefined;
  // Book mode: the links of the book's refusals, read from its events by the refresh (api/refusals.ts).
  const refusals = book
    ? createRefusals({
      cache: deps.cache, key: `book-refusals:${config.romeChainId}`, reads: () => routes.reads, romeNetworkId, log,
      book: async () => { const r = (await bookCopy()).record; return { book: r.book, fromBlock: r.bookBlock ?? null }; },
      routeUrl: async (key) => (await routes.read<{ url: string }>(romeNetworkId, (await bookCopy()).record.book, assetBookAbi, "routeOf", [key])).url,
    })
    : undefined;
  if (refusals) late.refusals = refusals;
  if (routes.foreignTokens && routes.foreignCatchUpReady && factory) {
    const load = routes.foreignTokens;
    late.catchUpReady = routes.foreignCatchUpReady;
    // The factory must hold the role of Rome's own bridge: a factory of another chain's bridge (a factory of another bridge) maps tokens that this bridge does not know,
    // so nothing of it is listed or routed. Read on every foreign refresh (one call); a failed read fails the refresh and the last list stands. The mismatch is logged once per change.
    let reported: string | null = null;
    late.foreignTokens = async (opts) => {
      const [bridge, romeBridge] = await Promise.all([retried(() => routes.read<Hex>(config.romeNetworkId as number, factory, splFactoryAbi, "bridge", []), { waitMs: deps.readRetryMs }), routes.romeBridge()]);
      if (bridge.toLowerCase() !== romeBridge.toLowerCase()) {
        if (reported !== bridge.toLowerCase()) log("foreign factory bridge mismatch", { factory, factoryBridge: bridge.toLowerCase(), romeBridge: romeBridge.toLowerCase() });
        reported = bridge.toLowerCase();
        return [];
      }
      reported = null;
      // Book mode: only the adapters the book carries as the canonical form of their origin (route open; verified unless the listing is open), then the legacy rows, which the token list keeps apart.
      if (!book) return load(opts);
      // The registry's earlier factory versions (v1) made adapters the book never recorded as canonical: their adapters are read too, each factory from its own deploy block, and come out legacy (exit only) when the bridge still maps their origin to them.
      const earlierOf = routes.foreignTokensOf;
      const earlier = earlierOf ? (await Promise.all((await bookCopy()).record.legacyFactories.filter((x) => x.address !== factory.toLowerCase()).map((x) => earlierOf({ factory: x.address, fromBlock: x.deployBlock }, opts)))).flat() : [];
      const { carried, legacy } = await book.partitionForeign(await load(opts), earlier);
      return [...carried, ...legacy];
    };
  }
  // One cached read per chain of whether its bridge is paused, for the quote and the claim route.
  const bridgePause = createBridgePause({ cache: deps.cache, bridgeAddress: routes.bridgeAddress, read: routes.read });
  const origin = createOriginService({ chains, coins: routes.coins, bridgeAddress: routes.bridgeAddress, read: routes.read, cache: deps.cache, romeNetworkId: config.romeNetworkId });
  const tokenInfo = createTokenInfoService({ chains, read: routes.read, cache: deps.cache, romeNetworkId: config.romeNetworkId, ...(book && { notes: { book, origin, ...(routes.reads.storageAt && { storageAt: routes.reads.storageAt.bind(routes.reads) }) } }) });
  // AGGLAYER_AUTOCLAIM_DEPOSITS: the one rule the quote's send card and a transfer row's autoClaim both ask (api/autoclaimrule.ts).
  // The mapping answer is kept a minute (the quote and every poll of a row share it): a poll costs no Rome call. An unmapped token is kept too, so a first claim shows within a minute of it landing; the bridge never un-maps a token.
  // The book's stop is read as the worker reads it: whenever a book is set up, whatever AGGLAYER_CLAIM_GUARDS says.
  const stopGuards = guards ?? (config.switches.autoClaimDeposits && book ? createGuards({ romeNetworkId, cache: deps.cache, book, mapsToAdapter: routes.mapsToAdapter }) : undefined);
  const autoClaim: AutoClaimRule | undefined = config.switches.autoClaimDeposits
    ? {
      settings: config.autoClaimDeposits,
      mapped: async (n: number, t: string) => (await deps.cache.getOrLoad<boolean>(`autoclaim-mapped:${config.romeChainId}:${n}:${t.toLowerCase()}`, AUTOCLAIM_MAPPED_TTL_SECONDS, async () => (await romeTokenOfOrigin(routes.read, romeNetworkId, await routes.romeBridge(), n, t)) !== zeroAddress)) === true,
      ...(stopGuards && { stopped: async (n: number, t: string) => (await stopGuards.originStop(n, t)) !== null }),
    }
    : undefined;
  const quotes = createQuoteService({
    origin, foreign: Boolean(factory), switches: config.switches, romeNetworkId: config.romeNetworkId, ...(book && { book: true }), ...(guards && { guards }),
    ...(autoClaim && { autoClaim }), ...(deps.quoteLimit && { rateLimit: deps.quoteLimit }), bridgeServiceUrlFor: (id) => bridgeServiceUrlFor(config, id), aggkitFor,
    nodeSourceGas: async (id) => {
      const units = config.chains.find((c) => c.networkId === id)?.bridgeGasUnits;
      if (!units || !routes.reads.gasPrice) return null;
      return { gasUnits: units, cost: (BigInt(units) * (await routes.reads.gasPrice(id))).toString() };
    },
    ...(routes.reads.estimateGas && routes.reads.gasPrice && { rome: { estimateGas: (call: { to: string; data: Hex; from: string; value?: Hex }) => routes.reads.estimateGas!(romeNetworkId, call), gasPrice: () => routes.reads.gasPrice!(romeNetworkId) } }),
    chains, tokens, routes, cache: deps.cache, paused: bridgePause.isPaused,
  });
  const balances = createBalanceService({
    chains, tokens, routes, cache: deps.cache, romeChainId: config.romeChainId, romeNetworkId: config.romeNetworkId, foreign: Boolean(factory),
    reads: deps.balanceReads ?? createBalanceReads({
        rpcFor: routes.rpcFor,
        // Only the SOLANA_RPC_URL node: never the registry's Solana URL, which can be a public RPC.
        solanaRpc: async () => {
          if (!config.rpc.solana) throw new Error("no Solana node");
          return config.rpc.solana;
        },
      }), ...(deps.balanceLimit && { rateLimit: deps.balanceLimit }),
  });
  const claimDeps: TransferDeps["claim"] = { ...(ataRepair && { ensureClaimAccount: routes.ensureClaimAccount }), cache: deps.cache, readsFor, read: routes.read, route: routes.route, paused: bridgePause.isPaused, ...(config.switches.token2022Out && { releaseStop: routes.releaseStop }), ...(config.switches.receive && { receive: routes.receive }), ...(config.switches.messages && { messages: { simulate: async (networkId: number, call: { to: Hex; data: Hex }) => { await routes.reads.evmCall(networkId, call); }, ...(routes.reads.estimateGas && { estimate: (networkId: number, call: { to: Hex; data: Hex; from: Hex }) => routes.reads.estimateGas!(networkId, call) }), ...(routes.reads.hasCode && { hasCode: (networkId: number, address: Hex) => routes.reads.hasCode!(networkId, address) }), ...(routes.reads.gasPrice && { gasPrice: (networkId: number) => routes.reads.gasPrice!(networkId) }) } }) };
  const transferDeps: TransferDeps | undefined = deps.store
    ? {
        store: deps.store, receipts: deps.receipts ?? createReceiptReads({ rpcFor: routes.rpcFor }), bridgeAddress: routes.bridgeAddress, chains, coins: routes.coins, tokens, names: tokenInfo,
        romeNetworkId: config.romeNetworkId, switches: config.switches, ...(guards && { guards }), ...(autoClaim && { autoClaim }), claim: claimDeps, ...(deps.transferLimit && { rateLimit: deps.transferLimit }),
      }
    : undefined;
  const transfers = transferDeps ? createTransferService(transferDeps) : undefined;
  // The messages API (AGGLAYER_MESSAGES): its own claim service (the cost and a Solana wallet's step are asked of it alone), the send and multi-claim builders, and the one presentation of rows the transfers lists use.
  const messageClaim = config.switches.messages ? createClaimService({ romeNetworkId, chains, bridgeAddress: routes.bridgeAddress, ...claimDeps, ...(guards && { guards }) }) : undefined;
  const messages = deps.store && transferDeps && transfers && messageClaim
    ? createMessageService({
        store: deps.store,
        record: { store: deps.store, receipts: transferDeps.receipts, bridgeAddress: routes.bridgeAddress, chains, romeNetworkId, switches: config.switches },
        present: transfers.presentRows, cache: deps.cache, chains, romeNetworkId, switches: config.switches, readsFor, bridgeAddress: routes.bridgeAddress,
        claim: messageClaim,
        ...(config.switches.messagesScreens && { codeFacts: createCodeFacts({ cache: deps.cache, codeOf: routes.reads.codeOf?.bind(routes.reads) as ((networkId: number, address: Hex) => Promise<string>) | undefined }) }),
        steps: createMessageSteps({ romeNetworkId, chains, bridgeAddress: routes.bridgeAddress, read: routes.read, reads: routes.reads, paused: bridgePause.isPaused, store: deps.store, claim: messageClaim, switches: config.switches }),
        ...(deps.transferLimit && { rateLimit: deps.transferLimit }),
      })
    : undefined;
  // One fetch held to public addresses for every outside read of a logo: Jupiter's search (behind its own switch) and the image it names, and the mint's own metadata.
  const mintLogoFetch = deps.mintLogoFetch ?? createSafeFetch();
  const mintLogos = deps.mintLogoStore
    ? createMintLogos({ store: deps.mintLogoStore, uriOf: routes.mints.uriOf, fetch: mintLogoFetch, ...(config.jupiterLogos && { jupiter: (mint: string, signal: AbortSignal) => jupiterIcon(mint, mintLogoFetch, signal) }), cache: deps.cache, romeChainId: config.romeChainId, queue: config.logoFetch, log })
    : undefined;
  const presentationDeps = { registry, tokens, chains, cache: deps.cache, romeChainId: config.romeChainId, romeNetworkId, bridgeAddress: routes.bridgeAddress, read: routes.read, coins: routes.coins, requesterLogos: deps.requesterLogoStore, begun: routes.begun };
  const presentation = config.switches.tokenDetails ? createPresentation({ ...presentationDeps, mintLogos }) : undefined;
  // A token's logo and its JSON are part of its identity (the factory's uri names the JSON), so both are served with token details off too: the lists carry each token's logo (the registry's, the verified entry's, the mint's own, the requester's) and the requester reads the registry record and the Begun copy, through a presentation that adds no other detail.
  const logoPresentation = presentation ? undefined : createPresentation({ ...presentationDeps, mintLogos, logosOnly: true });
  const requesterPresentation = presentation ?? logoPresentation;
  if (requesterPresentation) late.verifiedLogos = requesterPresentation.verifiedLogos;
  const requester = requesterPresentation && routes.begun && factory
    ? createRequester({ factory, logoMaxBytes: config.logoMaxBytes, romeChainId: config.romeChainId, romeNetworkId, publicUrl: config.publicApiUrl, store: deps.requesterLogoStore, begun: routes.begun, presentation: requesterPresentation, cache: deps.cache, logoType: async (ref) => (await logos.get(ref))?.type, chainName: async (n) => (await chains.list()).chains.find((c) => c.networkId === n)?.name, read: routes.read, ...(book && { legacyFactories: async () => (await bookCopy()).record.legacyFactories.map((x) => x.address) }), ...(deps.now && { now: deps.now }), missSeconds: config.tokenJsonMissSeconds })
    : undefined;
  // The Begun events of the registry's earlier factory versions (book mode lists them): the wallet's finished setups through a factory that has moved on.
  const earlierBegun = book && routes.begunOf
    ? createEarlierBegun({ factories: async () => (await bookCopy()).record.legacyFactories.filter((x) => x.address !== (factory as string).toLowerCase()), open: routes.begunOf })
    : undefined;
  const setupSteps = config.switches.foreignSpl && factory ? createSetupSteps({ factory, paging: config.switches.listPaging, logoUpload: Boolean(presentation && requester?.canUpload), ...(earlierBegun && { earlier: earlierBegun }), logoMaxBytes: config.logoMaxBytes, romeChainId: config.romeChainId, romeNetworkId, cache: deps.cache, read: routes.read, romeBridge: routes.romeBridge, bySolgate: config.switches.setupBySolgate, ...(config.switches.solanaSetupRelay && deps.relayCovered && { relay: { covered: deps.relayCovered } }), ...(routes.begun && { begun: routes.begun }), ...(book && config.switches.factoryV6 && { v6: { headroomDivisor: BigInt(config.splHeadroomDivisor), asks: attestAsksOver(deps.cache, romeNetworkId) } }), ...(book && { book: true, route: { routeOf: (n: number, t: string) => book.routeOf(n, t), admits: (n: number, t: string) => book.admitsOrigin(n, t), canonicalOf: (n: number, t: string) => book.canonicalOf(n, t) } }), ...(routes.gas && { gas: routes.gas }) }) : undefined;
  // The index of tokens on a Rome chain without a Solana path: the bridge's events read in the background (the node reader here is the one a route uses), the page read from Postgres. Off with the switch, with no factory or with no data layer.
  const romeTokenStore = config.switches.foreignSpl && factory ? deps.romeTokenStore : undefined;
  const romeTokenReads = deps.reads ?? createRouteReads({ rpcFor: routes.rpcFor, solanaRpc: async () => { throw new Error("the index reads Rome's logs only"); } });
  // The Rome chains this deployment lists tokens for: the one its config names today. A further Rome chain is one more entry here (its network id, bridge, factory, bridge deploy block and log window); the index, the store and the API are all per chain.
  const romeTokenChains = factory ? [{ networkId: romeNetworkId, bridge: routes.romeBridge, factory, fromBlock: config.foreignSpl.bridgeFromBlock ?? 0, logWindow: config.foreignSpl.bridgeLogWindow ?? LOG_WINDOW }] : [];
  const romeTokenIndexes = romeTokenStore
    ? romeTokenChains.map((c) => createRomeTokenIndex({ store: romeTokenStore, reads: romeTokenReads, read: routes.read, romeNetworkId: c.networkId, bridge: c.bridge, factory: c.factory, ...(book && { book: true }), fromBlock: c.fromBlock, logWindow: c.logWindow, log }))
    : [];
  const romeTokens = romeTokenStore && romeTokenChains.length
    ? createRomeTokens({
      store: romeTokenStore, cache: deps.cache, ...(deps.romeTokensLimit && { rateLimit: deps.romeTokensLimit }),
      // The bridge's own mapping of a token's origin, for a copy the index has not read yet: one read for each Rome chain a request asks about.
      mapped: async (networkId, originNetwork, originToken) => {
        const chain = romeTokenChains.find((c) => c.networkId === networkId);
        if (!chain) return zeroAddress;
        return routes.read<Hex>(networkId, await chain.bridge(), bridgeAbi, "getTokenWrappedAddress", [originNetwork, originToken]).catch((e: unknown) => (e instanceof CallReverted ? zeroAddress : Promise.reject(e)));
      },
      // The one book this API holds is the configured Rome chain's: another chain's copy keeps the index's word.
      ...(book && { bridgeable: async (networkId: number, originNetwork: number, originToken: string) => networkId === romeNetworkId && (await book.canonicalOf(originNetwork, originToken)) !== zeroAddress }),
      chains: romeTokenChains.map((c) => ({ networkId: c.networkId, scope: async () => `${(await c.bridge()).toLowerCase()}:${c.factory.toLowerCase()}` })),
    })
    : undefined;
  const addToken = createAddTokenService({ ...(book && { book }), ...(requesterPresentation && { present: requesterPresentation.present }), ...(presentation && { assertNameFree: (g: { name: string; symbol: string }) => assertNameFree(tokens, g) }), ...(mintLogos && { ingestLogo: mintLogos.ingest }), mints: routes.mints, wrapperOf: routes.wrapperOf, wrapperInfo: routes.wrapperInfo, tokens, ...(deps.added && { store: deps.added }), cache: deps.cache, ...(deps.addTokenLimit && { rateLimit: deps.addTokenLimit }) });
  const fallbacks = config.switches.receive && deps.fallbackStore ? createFallbackService({ store: deps.fallbackStore, ...(deps.now && { now: deps.now }), ...(deps.fallbackLimit && { rateLimit: deps.fallbackLimit }) }) : undefined;
  const refresh = async (): Promise<void> => {
    // The route facts first: the foreign-token list reads Rome through the node they name.
    const facts = await Promise.allSettled([routes.refresh(), wormholeProgram.refresh(), ...(book ? [deps.cache.refresh(bookData.key, bookData.load)] : [])]);
    // The links of the book's refusals come after the book's record (they start at its deploy block), and never fail the refresh: a row without its link is still the row.
    if (refusals) await refusals.refresh();
    const done = [...facts, ...(await Promise.allSettled([tokens.refresh(), chains.refresh()]))];
    // The EVM links read the lists just refreshed.
    if (presentation) done.push(...(await Promise.allSettled([presentation.refresh()])));
    else if (requesterPresentation) done.push(...(await Promise.allSettled([requesterPresentation.refreshRequesterFacts()])));
    // The index of tokens on a Rome chain reads logs in the background and can take several runs the first time: last, so a slow first scan never holds back the others.
    if (romeTokenIndexes.length) done.push(...(await Promise.allSettled(romeTokenIndexes.map((i) => i.refresh()))));
    if (earlierBegun) done.push(...(await Promise.allSettled([earlierBegun.refresh()])));
    const failed = done.filter((d): d is PromiseRejectedResult => d.status === "rejected");
    if (failed.length) throw new AggregateError(failed.map((f) => f.reason), "registry refresh failed");
  };
  return { tokens, chains, logos, quotes, balances, routes, addToken, origin, tokenInfo, ...(mintLogos && { mintLogos }), ...(presentation && { presentation }), ...(logoPresentation && { logoPresentation }), ...(requester && { requester }), ...(setupSteps && { setupSteps }), ...(romeTokens && { romeTokens }), ...(romeTokenIndexes.length && { romeTokenIndexes }), ...(transfers && { transfers }), ...(messages && { messages }), ...(fallbacks && { fallbacks }), ...(ataRepair && { ataRepairCounts: ataRepair.counts }), refresh };
}
