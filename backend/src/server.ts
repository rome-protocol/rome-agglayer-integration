import { buildApp, closeOnSignals } from "./app.js";
import { startRefresher, REFRESH_EVERY_MS } from "./api/refresh.js";
import { createAddedTokenStore } from "./api/added.js";
import { createFallbackStore } from "./api/fallbacks.js";
import { createRomeTokenStore } from "./api/rometokens.js";
import { createMintLogoStore } from "./api/mintlogos.js";
import { createRequesterLogoStore } from "./api/requester.js";
import { checkRegistryEntry, createRegistrySource } from "./api/registry.js";
import { createSetupFeeWatchFor } from "./api/setupfee.js";
import { apiConfigured, createApiServices } from "./api/services.js";
import { loadConfig } from "./config.js";
import { setLogsAtOnce } from "./routes/reader.js";
import { createCache } from "./db/cache.js";
import { checkHealth } from "./db/health.js";
import { createPool, createRedis } from "./db/pool.js";
import { createTransferStore } from "./transfers/store.js";

const config = loadConfig();
setLogsAtOnce(config.logsAtOnce);
// The data layer is optional until the API slices use it; /readyz appears when both URLs are set.
const data =
  config.databaseUrl && config.redisUrl
    ? { pool: createPool(config.databaseUrl, config.databasePoolMax ? { max: config.databasePoolMax } : {}), redis: createRedis(config.redisUrl) }
    : undefined;
// The token list, chain config and quotes need Redis for their TTLs and the AggKit URL and Rome network id to answer.
const cache = data && createCache(data.redis, "agglayer:", (e) => console.error("redis:", e instanceof Error ? e.message : e));
// The Solana setup relay's view of the fee check below (set once the watch exists): covered, short, or not known.
let relayCovered = (): boolean | null => null;
const api = data && cache && apiConfigured(config) ? createApiServices(config, { cache, store: createTransferStore(data.pool, cache), added: createAddedTokenStore(data.pool, config.maxAddedTokens), mintLogoStore: createMintLogoStore(data.pool), requesterLogoStore: createRequesterLogoStore(data.pool), fallbackStore: createFallbackStore(data.pool), romeTokenStore: createRomeTokenStore(data.pool), relayCovered: (): boolean | null => relayCovered() }) : undefined;
// The registry entry the deploy names must exist and carry what the page needs: a deploy mistake stops the service here, with the reason.
if (api) await checkRegistryEntry(createRegistrySource(config.registry), config.romeChainId, (reason) => console.warn(`registry not checked at start (${reason}); the refresh tries again`), { feeRequired: config.fee.lamports !== "0" });
// Is the setup fee in SOL still enough for Solgate to finish a Solana wallet's setup? Read off the request path every ten minutes; /readyz shows the last answer.
const setupFee = api ? createSetupFeeWatchFor(config, createRegistrySource(config.registry), (event, fields) => console.log(JSON.stringify({ level: "info", time: Date.now(), event, ...fields }))) : undefined;
const app = buildApp(config, { ...(data && { health: () => checkHealth(data) }), ...(api && { api }), ...(setupFee && { setupFee: () => setupFee.details() }) });
if (setupFee) relayCovered = () => setupFee.feeCovers();
if (setupFee) void setupFee.run(new AbortController().signal);
// The registry is read here, off the request path; requests only read the copy in Redis.
if (api) startRefresher(() => api.refresh(), REFRESH_EVERY_MS, (e) => app.log.error({ err: e }, "registry refresh failed"));
// Book mode: a refresh that can be triggered at once (after a record, a role move or a registry release), without waiting for the timer: send SIGUSR2 to the API process. It is no endpoint, so nothing outside can ask for it.
if (api && config.switches.assetBook) process.on("SIGUSR2", () => void api.refresh().then(() => app.log.info("asset book refreshed on SIGUSR2"), (e) => app.log.error({ err: e }, "refresh on SIGUSR2 failed")));
if (!api) app.log.warn("API routes are off: set REDIS_URL, AGGKIT_BRIDGE_SERVICE_URL and AGGLAYER_ROME_NETWORK_ID");
closeOnSignals(app);
await app.listen({ port: config.port, host: "0.0.0.0" });
