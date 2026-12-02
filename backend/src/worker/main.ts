// Entry point for `pnpm --filter @solgate/backend worker`. Starts the claim worker and returns: the process entry
// imports this and keeps the process up. Without a key file or the AggKit settings it logs why it is off.
import { createServer } from "node:http";
import { privateKeyToAccount } from "viem/accounts";
import { AbiDecodingZeroDataError, zeroAddress, type Abi, type Hex } from "viem";
import { createBook, readBookRecord } from "../api/book.js";
import { parseVerifiedList } from "../api/verified.js";
import { createRegistrySource, readAgglayerRecord, readRomeChain, type RegistryAgglayer } from "../api/registry.js";
import { apiConfigured } from "../api/services.js";
import { createAggkitClient, type AggkitReads } from "../aggkit/client.js";
import { loadChainRecords } from "../api/chainrecords.js";
import { loadConfig } from "../config.js";
import { createSetupFeeWatchFor } from "../api/setupfee.js";
import { createCache } from "../db/cache.js";
import { relayGaveUpMarks } from "../db/relaygaveup.js";
import { createPool, createRedis } from "../db/pool.js";
import { attestAsksOver } from "../db/attestasks.js";
import { createScanPositions } from "../db/scanpositions.js";
import { createChainService } from "../api/chains.js";
import { recordDeposit } from "../api/record.js";
import { CallReverted, createReceiptReads, createRouteReads, readContract, setLogsAtOnce } from "../routes/reader.js";
import { scrub } from "../text.js";
import { createTransferStore } from "../transfers/store.js";
import { workerAdapterAbi, workerFactoryAbi } from "./abis.js";
import { createDestination, createMessageClaimReads, romeTokenOfOrigin } from "./chain.js";
import { workerChains } from "./chains.js";
import { createAttesterKey, createOriginAttester } from "./attester.js";
import { createAutoClaim } from "./autoclaim.js";
import { createGuards } from "../api/guards.js";
import { erc20Abi } from "../routes/abis.js";
import { createHotKey } from "./claimer.js";
import { autoClaimKeys, loadWorkerEnv, readHotKey, romeRpc } from "./env.js";
import { createWorker, DEFAULT_OPTIONS } from "./index.js";
import { createMessageClaims, createReceiverClaimer } from "./messageclaims.js";
import { createSetupFinisher, finisherPosition, RESERVE_WEI } from "./finisher.js";
import { createDepositRecorder } from "./recorder.js";
import { createRentWatch, solanaMetadataRent, solanaMintRent } from "./rent.js";
import { factoryServesBridge, watchedFactory } from "./factory.js";

const log = (event: string, fields: Record<string, unknown> = {}) => console.log(JSON.stringify({ level: "info", time: Date.now(), event, ...fields }));
const config = loadConfig();
setLogsAtOnce(config.logsAtOnce);
const env = loadWorkerEnv();
const off = (why: string) => log("claim worker off", { why });

if (!config.databaseUrl || !config.redisUrl) off("DATABASE_URL and REDIS_URL are required");
else if (!apiConfigured(config)) off("AGGKIT_BRIDGE_SERVICE_URL and AGGLAYER_ROME_NETWORK_ID are required");
else if (!env.keyPath) off("CLAIM_WORKER_KEY_PATH is not set");
else await start(config.databaseUrl, config.redisUrl, env.keyPath);

async function start(databaseUrl: string, redisUrl: string, keyPath: string): Promise<void> {
  const romeNetworkId = config.romeNetworkId as number;
  const registry = createRegistrySource(config.registry);
  // The registry's facts (Rome's bridge and node, Ethereum's bridge) are read when first needed, and again after a failure.
  let facts: Promise<{ agglayer: RegistryAgglayer; romeRpc: string }> | undefined;
  const load = () =>
    (facts ??= Promise.all([registry.agglayer(), registry.chain()])
      .then(([agglayer, chain]) => {
        // The entry the deploy names must say which sections are Rome's and the L1's, and be the chain this deployment serves.
        readAgglayerRecord(agglayer);
        readRomeChain(chain, config.romeChainId);
        const url = config.rpc.rome ?? chain.rpcUrl;
        if (!url) throw new Error("the registry chain record has no node URL");
        return { agglayer, romeRpc: url };
      })
      .catch((e: unknown) => {
        facts = undefined;
        throw e;
      }));
  // The chains' own facts: the deployment config's part with the registry's record under it, read when the worker starts (a record added later comes with the registry ref a deploy moves).
  const chains = workerChains(config, await loadChainRecords(registry, readAgglayerRecord((await load()).agglayer).l1ChainId, config.chains.map((c) => c.networkId), romeNetworkId, log));
  const bridgeFor = async (networkId: number): Promise<Hex> => {
    const configured = chains.bridge(networkId);
    const { agglayer } = await load();
    const { rome: side, l1 } = readAgglayerRecord(agglayer);
    const address = configured ?? (networkId === romeNetworkId ? side.bridge?.proxy : networkId === 0 ? l1.bridge : undefined);
    if (!address) throw new Error(`no bridge address for network ${networkId}`);
    return address.toLowerCase() as Hex;
  };
  const ours = createAggkitClient({ baseUrl: config.aggkit.baseUrl as string, timeoutMs: config.aggkit.timeoutMs, retries: config.aggkit.retries });
  const theirs = new Map<string, AggkitReads>();
  const readsFor = (networkId: number): AggkitReads | undefined => {
    const url = chains.bridgeServiceUrl(networkId);
    if (!url) return undefined;
    if (url === config.aggkit.baseUrl) return ours;
    if (!theirs.has(url)) theirs.set(url, createAggkitClient({ baseUrl: url, timeoutMs: config.aggkit.timeoutMs, retries: config.aggkit.retries }));
    return theirs.get(url);
  };

  const pool = createPool(databaseUrl);
  const cache = createCache(createRedis(redisUrl), "agglayer:", (e) => log("redis error", { reason: e instanceof Error ? e.message : "error" }));
  const store = createTransferStore(pool, cache);
  const reads = createRouteReads({
    rpcFor: async (id) => (id === romeNetworkId ? (await load()).romeRpc : (config.chains.find((c) => c.networkId === id)?.rpcUrl ?? null)),
    solanaRpc: () => Promise.reject(new Error("the worker reads no Solana node")),
  });
  const rome = await load();
  const romeBridge = await bridgeFor(romeNetworkId);
  const read = <T>(networkId: number, to: Hex, abi: Abi, functionName: string, args: readonly unknown[]) => readContract<T>(reads, networkId, { to, abi, functionName, args });
  // The worker begins no token's setup. Its hot key signs claims, and, with SETUP_BY_SOLGATE on (the one switch for this), the factory's `metadata` and `finish` for a setup begun by either
  // wallet kind. It reads the factory for the mint rent check below.
  // A factory of another bridge (left in the settings) is not watched, and logged.
  // A failed read of the factory throws out of start (awaited above): the process exits non-zero, the container restarts and tries again.
  let factory = watchedFactory(config.foreignSpl);
  if (factory && !(await factoryServesBridge({ read, romeNetworkId, bridge: romeBridge, factory, log }))) factory = undefined;
  const relaying = config.switches.solanaSetupRelay && !config.switches.setupBySolgate;
  const finishing = factory !== undefined && (config.switches.setupBySolgate || relaying);
  const hotKeyFile = readHotKey(keyPath);
  const hotKey = createHotKey({
    account: privateKeyToAccount(hotKeyFile), bridge: romeBridge, ...(finishing && { factory: factory as Hex }), ...(config.switches.setupBySolgate && { name: true }), ...(config.switches.factoryV6 && { v6: true }),
    rpc: romeRpc(rome.romeRpc),
    // The gas bounds of the auto-claim of deposits hold for every claim this key signs (unset: none).
    ...(config.autoClaimDeposits.maxGas !== undefined && { maxGas: config.autoClaimDeposits.maxGas }), ...(config.autoClaimDeposits.maxGasPrice !== undefined && { maxGasPrice: config.autoClaimDeposits.maxGasPrice }),
  });
  // Solgate names and finishes setups (worker/finisher.ts), from this key; its switch is SETUP_BY_SOLGATE, off unless set.
  // Book mode (AGGLAYER_ASSET_BOOK): the finish goes before the name (factory v2 names only a mapped adapter), and a setup is finished only for an origin the book's list admits.
  const book = config.switches.assetBook
    ? createBook({ read, romeNetworkId, bridge: async () => romeBridge, record: async () => readBookRecord((await load()).agglayer), verified: async () => parseVerifiedList((await load()).agglayer.verifiedTokens), openListing: config.switches.openListing, ...(factory && { factory: factory as Hex }), log })
    : undefined;
  // Is the setup fee in SOL still enough for that finish? A log warning, and a gauge here (the API's /readyz shows the same check).
  const feeWatch = factory ? createSetupFeeWatchFor(config, registry, log) : undefined;
  // The Solana setup relay (AGGLAYER_SOLANA_SETUP_RELAY, with SETUP_BY_SOLGATE off): Solana-begun setups only, finish only, and only while the fee covers the cost (the watch above is its gate; no watch, no relay).
  const relay = relaying && feeWatch ? { covers: (paid: bigint, finishGas: bigint) => feeWatch.covers(paid, finishGas), maxAttempts: config.solanaSetupRelayMaxAttempts, gaveUp: relayGaveUpMarks(cache, romeNetworkId) } : undefined;
  const finisher = finishing && (!relaying || relay) ? createSetupFinisher({ read, reads, romeNetworkId, factory: factory as Hex, fromBlock: config.foreignSpl.fromBlock ?? 0, hotKey, position: finisherPosition(cache, romeNetworkId, factory as Hex), ...(config.switches.factoryV6 && { v6: true }), ...(book && { bookMode: true, admit: (n: number, t: Hex) => book.admitsOrigin(n, t) }), ...(relay && { relay }), log }) : undefined;
  // The origin attester (factory v8, AGGLAYER_ORIGIN_ATTESTER_KEY_PATH): with the factory v6 client on, in book mode, and a key file, it gives the factory the origin chain's name, symbol and decimals for a token a requester asks for. No key file: no attester.
  const attester = factory && book && config.switches.factoryV6 && env.attesterKeyPath
    ? createOriginAttester({
        read, romeNetworkId, factory, key: createAttesterKey({ account: privateKeyToAccount(readHotKey(env.attesterKeyPath, "origin attester")), factory, rpc: romeRpc(rome.romeRpc) }), asks: attestAsksOver(cache, romeNetworkId),
        headroomDivisor: BigInt(config.splHeadroomDivisor), admit: (n: number, t: Hex) => book.admitsOrigin(n, t), log,
      })
    : undefined;
  if (env.attesterKeyPath && !attester) log("origin attester off", { why: "it needs a factory, the asset book and AGGLAYER_FACTORY_V6" });
  if (factory && !finisher) log("setup finisher off", { why: "neither SETUP_BY_SOLGATE nor AGGLAYER_SOLANA_SETUP_RELAY is true" });
  const solanaUrl = config.rpc.solana;
  // Once an hour: are the factory's mint and metadata rent still Solana's rent-exempt minimum? Only from the SOLANA_RPC_URL node, never the registry's public one.
  const rentWatch =
    factory && solanaUrl
      ? createRentWatch({
          solanaRent: () => solanaMintRent(solanaUrl), factoryRent: async () => BigInt(await read<bigint>(romeNetworkId, factory as Hex, workerFactoryAbi, "mintRentLamports", [])),
          solanaMetadataRent: () => solanaMetadataRent(solanaUrl, env.metadataCreateFee), factoryMetadataRent: async () => BigInt(await read<bigint>(romeNetworkId, factory as Hex, workerFactoryAbi, "metadataRentLamports", [])), log,
        })
      : undefined;
  if (factory && !rentWatch) log("mint rent check off", { why: "SOLANA_RPC_URL is not set" });
  // The deposit recorder: a send the page never recorded still gets its row (same record path as POST /v1/transfers). It follows the in and out switches, so with both off it reads nothing. WORKER_RECORD_DEPOSITS_MS=0 turns it off.
  const rpcFor = async (id: number): Promise<string | null> => (id === romeNetworkId ? (await load()).romeRpc : (config.chains.find((c) => c.networkId === id)?.rpcUrl ?? null));
  const bridgeOrNull = (id: number): Promise<Hex | null> => bridgeFor(id).catch(() => null);
  const recordDeps = { store, receipts: createReceiptReads({ rpcFor }), bridgeAddress: bridgeOrNull, chains: createChainService({ config, registry, cache, log }), romeNetworkId, switches: config.switches };
  const recorder = env.recordEveryMs > 0
    ? createDepositRecorder({
        store, reads, romeNetworkId, networks: () => [romeNetworkId, ...config.chains.filter((c) => c.enabled !== false).map((c) => c.networkId)], bridgeOf: bridgeOrNull,
        enabled: (id) => (id === romeNetworkId ? config.switches.outbound : config.switches.inbound), messages: () => config.switches.messages, positions: createScanPositions(pool), lookbackBlocks: env.recordLookbackBlocks, marginBlocks: env.recordMarginBlocks, window: env.recordWindowBlocks, log,
        record: async (networkId, txHash) => void (await recordDeposit(recordDeps, { networkId, txHash })),
      })
    : undefined;
  // The message auto-claim (AGGLAYER_MESSAGE_AUTOCLAIM, worker/messageclaims.ts): each listed receiver has its own claim key, funded by its owner. An unreadable key, or one that equals the hot key or another receiver's, stops the start.
  // It acts only with AGGLAYER_MESSAGES on. Off: no key file is read and the worker claims no message.
  const destination = createDestination({ reads, romeNetworkId, bridgeFor });
  let messageClaims: ReturnType<typeof createMessageClaims> | undefined;
  if (config.switches.messageAutoClaim && !config.switches.messages) log("message auto-claim off", { why: "it acts only with AGGLAYER_MESSAGES on" });
  const receiverKeys = autoClaimKeys(config.switches, config.messageAutoClaim.receivers, hotKeyFile);
  if (receiverKeys) {
    const rpc = romeRpc(rome.romeRpc);
    const maxGas = config.messageAutoClaim.maxGas as bigint;
    messageClaims = createMessageClaims({
      receivers: new Map(receiverKeys.map(({ receiver, key }) => [receiver, createReceiverClaimer({ account: privateKeyToAccount(key), bridge: romeBridge, receiver, rpc, maxGas })])),
      origins: new Map(config.messageAutoClaim.receivers.flatMap((r) => (r.origins ? [[r.receiver, r.origins] as const] : []))),
      reads: createMessageClaimReads({ reads, rpc, romeNetworkId, bridgeFor }), isClaimed: (q) => destination.isClaimed({ networkId: romeNetworkId, ...q }), romeBridge,
      maxGas, maxFailedSends: DEFAULT_OPTIONS.maxAttempts, markAttention: (id, reason) => store.markAttention(id, reason), log,
    });
  }
  // The auto-claim of deposits (AGGLAYER_AUTOCLAIM_DEPOSITS): its caps hold for every claim the hot key sends, its eligibility acts only with the switch on. The book's stop is read live like the API's claim guard, and a read that fails leaves the row to its person.
  const guards = book
    ? createGuards({
        romeNetworkId, cache, book,
        mapsToAdapter: async (originNetwork, originToken) => {
          const asset = await romeTokenOfOrigin(read, romeNetworkId, romeBridge, originNetwork, originToken);
          if (asset === zeroAddress) return false;
          try {
            await read<Hex>(romeNetworkId, asset, workerAdapterAbi, "wrapper", []);
            return true;
          } catch (e) {
            if (e instanceof CallReverted || e instanceof AbiDecodingZeroDataError) return false;
            throw e;
          }
        },
      })
    : undefined;
  const autoClaim = createAutoClaim({
    settings: config.autoClaimDeposits, enabled: () => config.switches.autoClaimDeposits, romeNetworkId, sends: (since, recipient) => store.workerSends(since, recipient),
    firstClaimIsSenders: async (t) => (await destination.needsSendersFirstClaim?.(t)) === true,
    ...(guards && { stopped: async (t) => (await guards.originStop(t.tokenOriginNetwork, t.tokenAddress)) !== null }),
    // The deposit's amount is in the origin token's own units: ETH is 18 places, any other token says its own.
    decimals: async (t) => (t.tokenOriginNetwork === 0 && t.tokenAddress.toLowerCase() === zeroAddress ? 18 : Number(await read<number>(t.tokenOriginNetwork, t.tokenAddress as Hex, erc20Abi, "decimals", []))),
    key: hotKey, reserveWei: finishing ? RESERVE_WEI : 0n, log,
  });
  const worker = createWorker({
    store, romeNetworkId, romeBridge, inboundEnabled: () => config.switches.inbound, receiveEnabled: () => config.switches.receive, claimDetails: () => config.switches.claimDetails,
    autoClaim: chains.autoClaim, readsFor,
    destination, claimer: hotKey, depositClaims: autoClaim, log, ...(messageClaims && { messageClaims }), options: { messageIdleAfterMs: config.messageAutoClaim.idleAfterHours * 3_600_000, claimHashWindowMs: config.claimHashWindowSeconds * 1000 },
    ...((rentWatch || finisher || attester || feeWatch || recorder) && { extraMetrics: () => (rentWatch?.metrics() ?? "") + (finisher?.metrics() ?? "") + (attester?.metrics() ?? "") + (feeWatch?.metrics() ?? "") + (recorder?.metrics() ?? "") }),
  });
  if (env.metricsPort > 0) {
    createServer((req, res) => (req.url === "/metrics" ? res.writeHead(200, { "content-type": "text/plain; version=0.0.4" }).end(worker.metrics()) : res.writeHead(404).end()))
      .on("error", (e: Error) => log("metrics server failed", { reason: scrub(e) }))
      .listen(env.metricsPort, env.metricsHost);
  }
  const stop = new AbortController();
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.once(sig, () => stop.abort());
  log("claim worker on", { inbound: config.switches.inbound, receive: config.switches.receive, setupBySolgate: config.switches.setupBySolgate, solanaSetupRelay: relaying, finishing, claimer: hotKey.address, autoClaimDeposits: config.switches.autoClaimDeposits, messageAutoClaim: messageClaims ? config.messageAutoClaim.receivers.length : 0 });
  void worker.run(stop.signal, env.tickEveryMs);
  if (rentWatch) void rentWatch.run(stop.signal);
  if (finisher) void finisher.run(stop.signal);
  if (attester) void attester.run(stop.signal);
  if (feeWatch) void feeWatch.run(stop.signal);
  if (recorder) void recorder.run(stop.signal, env.recordEveryMs);
  else log("deposit recorder off", { why: "WORKER_RECORD_DEPOSITS_MS is 0" });
}
