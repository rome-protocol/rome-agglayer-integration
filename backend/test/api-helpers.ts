import { PublicKey } from "@solana/web3.js";
import type { Redis } from "ioredis";
import type { AggkitClient, AggkitReads } from "../src/aggkit/client.js";
import type { RegistrySource } from "../src/api/registry.js";
import { buildApp } from "../src/app.js";
import { createApiServices } from "../src/api/services.js";
import type { Cache } from "../src/db/cache.js";
import { createCache } from "../src/db/cache.js";
import type { Config } from "../src/config.js";
import { testConfig } from "./net-env.js";
import type { BalanceReads, ReceiptReads, RouteReads, SolanaReads } from "../src/routes/reader.js";
import type { AddedTokenStore } from "../src/api/added.js";
import type { RequesterLogoStore } from "../src/api/requester.js";
import type { MintLogoStore } from "../src/api/mintlogos.js";
import type { FallbackStore } from "../src/api/fallbacks.js";
import type { RomeTokenStore } from "../src/api/rometokens.js";
import type { TransferStore } from "../src/transfers/store.js";
import type { AtaRepair } from "../src/routes/atarepair.js";

/** An in-memory stand-in for the three Redis calls the cache uses. It records every TTL and honours EX against a clock that `advance` moves. */
export function fakeRedis() {
  const data = new Map<string, string>();
  const ttls = new Map<string, number>();
  const expiresAt = new Map<string, number>();
  let now = 0;
  const live = (k: string): boolean => {
    const at = expiresAt.get(k);
    if (at !== undefined && at <= now) {
      data.delete(k);
      expiresAt.delete(k);
    }
    return data.has(k);
  };
  const redis = {
    get: async (k: string) => (live(k) ? data.get(k)! : null),
    set: async (k: string, v: string, _ex?: string, ttl?: number) => {
      data.set(k, v);
      if (ttl !== undefined) {
        ttls.set(k, ttl);
        expiresAt.set(k, now + ttl);
      }
      return "OK";
    },
    del: async (k: string) => (data.delete(k) ? 1 : 0),
  } as unknown as Pick<Redis, "get" | "set" | "del">;
  return {
    redis, data, ttls, flush: () => data.clear(),
    /** Moves the clock forward: keys whose TTL has run out disappear. */
    advance(seconds: number) {
      now += seconds;
      for (const k of [...data.keys()]) live(k);
    },
  };
}

export const WSOL = "So11111111111111111111111111111111111111112";
/** The switches answer with every optional switch off. The keys are built here, so a test names them once. */
export const OFF_SWITCHES = { solanaCallPath: "two-signature", ...Object.fromEntries(["foreignSpl", "receive", "fee", "tokenDetails", "setupBySolgate", "solanaSetupRelay", "assetBook", "openListing", "token2022Out", "messages", "messageAutoClaim", "messagesSolanaWallet", "messagesScreens", "claimDetails", "agentAccess", "bridgeLinks", "autoClaimDeposits", "solanaWalletGuards", "solanaWalletFixes", "solanaFold", "claimGuards", "ataRepair", "factoryV6", "tokensPage", "pickerLayout", "activityFilters", "listPaging", "arrivedActions", "reports"].map((k) => [k, false])) };
export const DEVNET_USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
export const MAINNET_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const WSOL_WRAPPER = "0x00000000000000000000000000000000000000a1";
export const WETH_WRAPPER = "0x00000000000000000000000000000000000000a2";

/** The shape of the registry's tokens.json (kinds: gas, spl_wrapper, erc20). */
export const LEGACY_WSOL = "0x00000000000000000000000000000000000000a6";
export const LEGACY_WETH = "0x00000000000000000000000000000000000000a7";
/**
 * The registry's rows: SOL and ETH are the wrapper factory's roSOL "Wrapped SOL (Rome)" and roETH "Ether (Rome)", with `assetRef` "sol" and "eth" ; Rome's earlier wSOL wrapper and
 * the Wormhole ETH wrapper are `legacy {replacedBy}` rows with their own `assetRef`, which Solgate never lists. (The constants keep their old names: WSOL_WRAPPER is SOL's token, now roSOL, and WETH_WRAPPER is ETH's.)
 */
/** R(ETH): the SPL mint of Rome's own bridge for ETH 9 decimals. Never Wormhole's ETH mint (6F5Y...), which only the legacy wETH row carries. Derived at run time: the hooks refuse a base58 address in a committed file. */
export const RETH_MINT = new PublicKey(new Uint8Array(32).fill(5)).toBase58();
export const REGISTRY_TOKENS = [
  { address: "0x00000000000000000000000000000000000000a0", mintId: DEVNET_USDC, symbol: "USDC", name: "Rome Hadrian", decimals: 18, kind: "gas" },
  { address: "0x00000000000000000000000000000000000000a3", mintId: DEVNET_USDC, symbol: "wUSDC", name: "Rome USDC", decimals: 6, kind: "spl_wrapper" },
  { address: WETH_WRAPPER, mintId: RETH_MINT, symbol: "roETH", name: "Ether (Rome)", decimals: 9, kind: "spl_wrapper", assetRef: "eth" },
  { address: WSOL_WRAPPER, mintId: WSOL, symbol: "roSOL", name: "Wrapped SOL (Rome)", decimals: 9, kind: "spl_wrapper", assetRef: "sol" },
  { address: LEGACY_WETH, mintId: "6F5YWWrUMNpee8C6BDUc6DmRvYRMDDTgJHwKhbXuifWs", symbol: "wETH", name: "Rome ETH", decimals: 8, kind: "spl_wrapper", assetRef: "weth", underlying: { chain: "solana-devnet", asset: "ETH" }, legacy: { replacedBy: WETH_WRAPPER, note: "ETH (Wormhole)" } },
  { address: LEGACY_WSOL, mintId: WSOL, symbol: "wSOL", name: "Rome SOL", decimals: 9, kind: "spl_wrapper", assetRef: "wsol", underlying: { chain: "solana-devnet", asset: "SOL" }, legacy: { replacedBy: WSOL_WRAPPER, note: "Rome's earlier wrapper of SOL" } },
  { address: "0x00000000000000000000000000000000000000a4", symbol: "ARCV", name: "Mineral Vault I", decimals: 6, kind: "erc20" },
];

export const REGISTRY_CHAIN = {
  chainId: 200010, name: "Rome Hadrian", network: "devnet", status: "live", nativeCurrency: { name: "Rome Hadrian", symbol: "USDC", decimals: 18 },
  rpcUrl: "https://rome-node.example", romeEvmProgramId: "RPTWwELXAY4KC9ZPHhaxp7Sq1hHtU3HNEgLbSegCcWf", solana: { cluster: "devnet", explorerUrl: "https://explorer.solana.com", rpc: "https://solana-node.example" },
};
export const ROME_BRIDGE = "0x00000000000000000000000000000000000000b1";
export const ETH_BRIDGE = "0x00000000000000000000000000000000000000b2";
export const FACTORY = "0x00000000000000000000000000000000000000f1";
/** The shape of the registry's contracts.json and of apps/agglayer/<chain>.json (fake addresses). */
export const REGISTRY_CONTRACTS = [{ name: "ERC20SPLFactory", versions: [{ address: "0x00000000000000000000000000000000000000f0", version: "8.0.0", status: "deprecated" }, { address: FACTORY, version: "9.0.0", status: "live" }] }];
/** The fee recipient the registry record names (a Solana address, derived here so no address literal sits in a test). */
export const FEE_RECIPIENT = new PublicKey(new Uint8Array(32).fill(9)).toBase58();
/** The chain account of the Receive move's list (a Solana address, derived here so no address literal sits in a test), and the environment that turns Receive on with it. */
export const CHAIN_ACCOUNT = new PublicKey(new Uint8Array(32).fill(7)).toBase58();
export const RECEIVE_ENV = { AGGLAYER_RECEIVE: "true", AGGLAYER_RECEIVE_CHAIN_ACCOUNT: CHAIN_ACCOUNT };
export const REGISTRY_AGGLAYER = { chainSlug: "hadrian", l1Slug: "sepolia", l1ChainId: 11155111, networkId: 7, hadrian: { bridge: { proxy: ROME_BRIDGE } }, sepolia: { bridge: ETH_BRIDGE } };

/** Book mode (AGGLAYER_ASSET_BOOK): the registry's AggLayer record names the book, MintReader and factory v2 by its field names. */
export const BOOK = "0x00000000000000000000000000000000000000b0";
export const MINT_READER = "0x00000000000000000000000000000000000000b9";
export const BOOK_ENV = { AGGLAYER_ASSET_BOOK: "true" };
export const bookRecord = (over: Record<string, unknown> = {}) => ({
  ...REGISTRY_AGGLAYER,
  hadrian: { bridge: { proxy: ROME_BRIDGE }, assetBook: { address: BOOK, deployBlock: 100, grandfatherHash: `0x${"11".repeat(32)}` }, mintReader: MINT_READER, splAdapterFactory: { address: FACTORY, deployBlock: 100 } },
  ...over,
});
/** A registry over these token rows (the registry's tokens.json) and, optionally, this AggLayer record. */
export const registryOf = (rows: unknown[], agglayer?: unknown) => fakeRegistry({ ["tokens"]: rows, ...(agglayer !== undefined && { agglayer }) } as never);
export interface Spy<T> { calls: number; value: T }

/** A registry source over fixed data that counts its calls and can be made to fail. */
export function fakeRegistry(over: { /** apps/agglayer/chains/<l1ChainId>/<networkId>.json by "<l1ChainId>/<networkId>"; a missing one is a 404 (null). Defaults to X Layer testnet's and Katana Bokuto's. */ chainRecords?: Record<string, unknown>; tokens?: unknown[]; chain?: unknown; contracts?: unknown[]; agglayer?: unknown; /** solana/programs/<cluster>.json by file name; null or a missing file: the registry answers 404 (null). */ programs?: Record<string, unknown>; /** assets/<ref>.json by ref; a missing one: 404 (null). */ assets?: Record<string, unknown>; /** Files by path from the registry root (logos stored in the registry); a missing one: 404 (null). */ files?: Record<string, Uint8Array>; /** chains/<dir>/oracle.json; unset: the registry answers 404 (null). */ oracle?: unknown } = {}) {
  const state = { chainRecordCalls: [] as string[], tokenCalls: 0, chainCalls: 0, contractCalls: 0, agglayerCalls: 0, programsCalls: [] as string[], assetCalls: [] as string[], fileCalls: [] as string[], fail: false, failAgglayer: false, delayMs: 0 };
  const pause = () => (state.delayMs ? new Promise((r) => setTimeout(r, state.delayMs)) : Promise.resolve());
  const source: RegistrySource = {
    async tokens() {
      state.tokenCalls += 1;
      await pause();
      if (state.fail) throw new Error("registry down");
      return (over.tokens ?? REGISTRY_TOKENS) as never;
    },
    async chain() {
      state.chainCalls += 1;
      await pause();
      if (state.fail) throw new Error("registry down");
      return (over.chain ?? REGISTRY_CHAIN) as never;
    },
    async contracts() {
      state.contractCalls += 1;
      if (state.fail) throw new Error("registry down");
      return (over.contracts ?? REGISTRY_CONTRACTS) as never;
    },
    async agglayer() {
      state.agglayerCalls += 1;
      if (state.fail || state.failAgglayer) throw new Error("registry down");
      return (over.agglayer ?? REGISTRY_AGGLAYER) as never;
    },
    async chainRecord(l1ChainId, networkId) {
      state.chainRecordCalls.push(`${l1ChainId}/${networkId}`);
      if (state.fail) throw new Error("registry down");
      return (over.chainRecords ?? REGISTRY_CHAIN_RECORDS)[`${l1ChainId}/${networkId}`] ?? null;
    },
    async oracle() {
      if (state.fail) throw new Error("registry down");
      return (over.oracle ?? null) as never;
    },
    async solanaPrograms(file) {
      state.programsCalls.push(file);
      if (state.fail) throw new Error("registry down");
      return (over.programs?.[file] ?? null) as never;
    },
    async asset(ref) {
      state.assetCalls.push(ref);
      if (state.fail) throw new Error("registry down");
      return (over.assets?.[ref] ?? null) as never;
    },
    async file(path) {
      state.fileCalls.push(path);
      if (state.fail) throw new Error("registry down");
      return over.files?.[path] ?? null;
    },
  };
  return { source, state };
}

/** A fake bridge-service client: counts calls per URL and method, optionally slow or failing. */
export function fakeAggkit(opts: { delayMs?: number } = {}) {
  // `fail` is a network failure on both lines; claimError and bridgeError make one line fail the way AggKit does (an answer with a status).
  const state = { calls: 0, claim: [] as unknown[], bridge: [] as unknown[], fail: false, claimError: null as Error | null, bridgeError: null as Error | null, urls: [] as string[] };
  const pause = () => (opts.delayMs ? new Promise((r) => setTimeout(r, opts.delayMs)) : Promise.resolve());
  const clientFor = (url: string): AggkitClient => ({
    async claimFeeEstimate(q) {
      state.calls += 1;
      state.claim.push(q);
      state.urls.push(url);
      await pause();
      if (state.fail) throw new Error("aggkit down");
      if (state.claimError) throw state.claimError;
      return { applicable: "repeat_claim", estimate: { gasUnits: 110_000, cost: "1870000000000000", sampleCount: 37, source: "class" }, gasPrice: "17000000000", computedAt: 1_760_000_000 };
    },
    async bridgeFeeEstimate(q) {
      state.calls += 1;
      state.bridge.push(q);
      state.urls.push(url);
      await pause();
      if (state.fail) throw new Error("aggkit down");
      if (state.bridgeError) throw state.bridgeError;
      return { mechanism: "erc20_lock", estimate: { gasUnits: 250_000, cost: "4250000000000000", sampleCount: 12, source: "mechanism" }, gasPrice: "17000000000", computedAt: 1_760_000_000 };
    },
  });
  return { clientFor, state };
}

export const OTHER_BRIDGE = "0x00000000000000000000000000000000000000b3";
export const AGGKIT_URL = "http://aggkit.example:5577";
export const OTHER_CHAIN_URL = "https://bridge.other-chain.example";

export function apiConfig(env: Record<string, string> = {}): Config {
  return testConfig({
    AGGKIT_BRIDGE_SERVICE_URL: AGGKIT_URL,
    ROME_CHAIN_ID: "200010",
    AGGLAYER_ROME_NETWORK_ID: "7",
    AGGLAYER_CHAINS_JSON: JSON.stringify([
      { networkId: 0, name: "Ethereum Sepolia", nativeSymbol: "ETH", etaSeconds: 1200, rpcUrl: "https://sepolia-node.example" },
      { networkId: 9, name: "Other Chain", nativeSymbol: "OC", nativeDecimals: 18, bridgeServiceUrl: OTHER_CHAIN_URL, autoClaim: true, etaSeconds: 900, rpcUrl: "https://other-node.example", bridge: OTHER_BRIDGE },
      { networkId: 11, name: "No Service Chain", nativeSymbol: "NS" },
    ]),
    AGGLAYER_OUTBOUND_ENABLED: "true",
    AGGLAYER_INBOUND_ENABLED: "true",
    ...env,
  });
}

/** The whole API over fakes: the app, the fakes it talks to, and the Redis stand-in. */
export function makeApi(opts: { relayCovered?: () => boolean | null; env?: Record<string, string>; registry?: ReturnType<typeof fakeRegistry>; aggkit?: ReturnType<typeof fakeAggkit>; readsFor?: (networkId: number) => AggkitReads | undefined; cache?: Cache; redis?: ReturnType<typeof fakeRedis>; reads?: RouteReads; store?: TransferStore; receipts?: ReceiptReads; transferLimit?: { max: number; windowMs: number; now?: () => number }; balanceReads?: BalanceReads; balanceLimit?: { max: number; windowMs: number; now?: () => number }; quoteLimit?: { max: number; windowMs: number; now?: () => number }; solanaReads?: SolanaReads; added?: AddedTokenStore; addTokenLimit?: { max: number; windowMs: number; now?: () => number }; /** Load the route facts through the background refresh before the first request, as the server does. */ warmRoutes?: boolean; logoFetch?: typeof fetch; /** where a mint's own logo is kept, and the fetch that reads it from anyone's address. */ mintLogoStore?: MintLogoStore; mintLogoFetch?: typeof fetch; logoLimit?: { max: number; windowMs: number; now?: () => number }; /** where a requester's logo and its used-up nonces are kept, and the clock the signatures are checked against. */ requesterLogoStore?: RequesterLogoStore; now?: () => number; /** Where the two-approval fallback count is kept, and its limit. */ fallbackStore?: FallbackStore; fallbackLimit?: { max: number; windowMs: number; now?: () => number }; /** Where the index of tokens on a Rome chain without a Solana path is kept. */ romeTokenStore?: RomeTokenStore; romeTokensLimit?: { max: number; windowMs: number; now?: () => number }; log?: (event: string, fields?: Record<string, unknown>) => void; readRetryMs?: number; foreignRetryMs?: number; /** AGGLAYER_ATA_REPAIR: the repair a test gives (with the switch on). */ ataRepair?: AtaRepair } = {}) {
  const config = apiConfig(opts.env);
  const redis = opts.redis ?? fakeRedis();
  const registry = opts.registry ?? fakeRegistry();
  const aggkit = opts.aggkit ?? fakeAggkit();
  const cache = opts.cache ?? createCache(redis.redis);
  const api = createApiServices(config, { cache, registry: registry.source, ...(opts.readRetryMs !== undefined && { readRetryMs: opts.readRetryMs }), ...(opts.foreignRetryMs !== undefined && { foreignRetryMs: opts.foreignRetryMs }), aggkitFor: aggkit.clientFor, ...(opts.readsFor && { readsFor: opts.readsFor }), ...(opts.reads && { reads: opts.reads }), ...(opts.store && { store: opts.store }), ...(opts.receipts && { receipts: opts.receipts }), ...(opts.transferLimit && { transferLimit: opts.transferLimit }), ...(opts.balanceReads && { balanceReads: opts.balanceReads }), ...(opts.balanceLimit && { balanceLimit: opts.balanceLimit }), ...(opts.quoteLimit && { quoteLimit: opts.quoteLimit }), ...(opts.solanaReads && { solanaReads: opts.solanaReads }), ...(opts.added && { added: opts.added }), ...(opts.addTokenLimit && { addTokenLimit: opts.addTokenLimit }), ...(opts.logoFetch && { logoFetch: opts.logoFetch }), ...(opts.mintLogoStore && { mintLogoStore: opts.mintLogoStore }), ...(opts.mintLogoFetch && { mintLogoFetch: opts.mintLogoFetch }), ...(opts.logoLimit && { logoLimit: opts.logoLimit }), ...(opts.requesterLogoStore && { requesterLogoStore: opts.requesterLogoStore }), ...(opts.now && { now: opts.now }), ...(opts.fallbackStore && { fallbackStore: opts.fallbackStore }), ...(opts.fallbackLimit && { fallbackLimit: opts.fallbackLimit }), ...(opts.romeTokenStore && { romeTokenStore: opts.romeTokenStore }), ...(opts.romeTokensLimit && { romeTokensLimit: opts.romeTokensLimit }), ...(opts.log && { log: opts.log }), ...(opts.ataRepair && { ataRepair: opts.ataRepair }), ...(opts.relayCovered && { relayCovered: opts.relayCovered }) });
  const app = buildApp(config, { api });
  // Responses are checked field by field in the tests, so the body is loosely typed.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Body = any;
  let ready: Promise<unknown> | null = null;
  const get = async (url: string): Promise<{ status: number; body: Body }> => {
    ready ??= opts.warmRoutes ? api.routes.refresh().catch(() => undefined) : Promise.resolve();
    await ready;
    const res = await app.inject({ method: "GET", url });
    return { status: res.statusCode, body: res.json() };
  };
  /** A GET whose answer is not JSON (an image): the raw response. */
  const raw = async (url: string) => {
    ready ??= opts.warmRoutes ? api.routes.refresh().catch(() => undefined) : Promise.resolve();
    await ready;
    return app.inject({ method: "GET", url });
  };
  const post = async (url: string, payload: unknown): Promise<{ status: number; body: Body }> => {
    ready ??= opts.warmRoutes ? api.routes.refresh().catch(() => undefined) : Promise.resolve();
    await ready;
    const res = await app.inject({ method: "POST", url, payload: payload as object });
    return { status: res.statusCode, body: res.json() };
  };
  return { app, api, config, redis, registry, aggkit, get, raw, post };
}

/** A chain the registry describes (its public facts) and the deployment config names (its keyed node, its bridge service and its switch): the shape of a chain record. */
export const XL_BRIDGE = "0x00000000000000000000000000000000000000d2";
export const XL_WETH = "0x00000000000000000000000000000000000000d4";
export const XL_SERVICE = "https://bridge.xlayer.example";
export const XL_NODE = "https://keyed-node.xlayer.example/secret-key";
export const BOKUTO_BRIDGE = "0x00000000000000000000000000000000000000d5";
export const XLAYER_RECORD = {
  l1ChainId: 11155111, networkId: 39, name: "X Layer testnet", vm: "evm", evmChainId: 1952, nativeSymbol: "OKB", nativeDecimals: 18, bridge: XL_BRIDGE, explorerUrl: "https://xlayer-explorer.example",
  publicRpcUrl: "https://public-rpc.xlayer.example", logo: "xlayer", etaInSeconds: null, etaOutSeconds: null, claimOnChain: "user",
};
export const BOKUTO_RECORD = { l1ChainId: 11155111, networkId: 37, name: "Bokuto", vm: "evm", evmChainId: 737373, nativeSymbol: "ETH", nativeDecimals: 18, bridge: BOKUTO_BRIDGE, publicRpcUrl: "https://rpc-bokuto.example", claimOnChain: "user" };
export const XLAYER_ENV = { networkId: 39, enabled: true, rpcUrl: XL_NODE, bridgeServiceUrl: XL_SERVICE };
export const BOKUTO_ENV = { networkId: 37, enabled: true, rpcUrl: "https://keyed-node.bokuto.example/k", bridgeServiceUrl: "https://bridge.bokuto.example" };
/** The registry's chain records, one file each (apps/agglayer/chains/<l1ChainId>/<networkId>.json), and the settings with Ethereum Sepolia as it always was plus the deployment config's part of each chain. */
export const REGISTRY_CHAIN_RECORDS: Record<string, unknown> = { "11155111/39": XLAYER_RECORD, "11155111/37": BOKUTO_RECORD };
export const multiChainEnv = (...parts: unknown[]): Record<string, string> => ({
  AGGLAYER_CHAINS_JSON: JSON.stringify([{ networkId: 0, name: "Ethereum Sepolia", nativeSymbol: "ETH", etaSeconds: 1200, rpcUrl: "https://sepolia-node.example" }, ...parts]),
});
