import type { Config } from "../config.js";
import type { Cache } from "../db/cache.js";
import type { ClaimOnChain } from "./chainfacts.js";
import { autoClaimOf, loadChainRecords, mergeChains, type MergedChain } from "./chainrecords.js";
import { viaUpstream } from "./errors.js";
import { logoOf } from "./logos.js";
import { AGGLAYER_RECORD_KIND, readAgglayerRecord, readRomeChain, type RegistrySource } from "./registry.js";

/** How long a browser may keep the chain config: it moves only with a deploy. */
export const CHAINS_TTL_SECONDS = 600;

/** The bridge a path to a chain uses, as the page's Route row names it. */
export interface BridgeView {
  name: string;
  by: string | null;
  /** Where the bridge's mark is served (/v1/logos/agglayer), when the registry's asset of that name has a logo. Absent otherwise: the page then writes the bridge's first letter. */
  logo?: string;
}

/** The registry asset that holds the AggLayer route mark (assets/agglayer.json). */
export const AGGLAYER_ASSET_REF = "agglayer";

/**
 * The bridge's name for each kind of registry app record (apps/<kind>/<chain>.json). The record this backend reads for its paths is the `agglayer` one,
 * and that kind means AggLayer, by Polygon. A path over another bridge (CCTP, say) gets its name from its own record kind, added here when it is built.
 * The page writes whatever the API says in the chain's `bridge`.
 */
export const BRIDGE_BY_RECORD_KIND: Readonly<Record<string, BridgeView>> = { [AGGLAYER_RECORD_KIND]: { name: "AggLayer", by: "Polygon" } };

/** The bridge the paths built from a registry record of this kind use. */
export function bridgeOfRecordKind(kind: string): BridgeView {
  const bridge = BRIDGE_BY_RECORD_KIND[kind];
  if (!bridge) throw new Error(`no bridge is named for registry records of kind ${kind}`);
  return bridge;
}

/** Every path this backend builds is read from the `agglayer` record, so every chain but Rome carries its bridge. */
export const AGGLAYER_BRIDGE: BridgeView = bridgeOfRecordKind(AGGLAYER_RECORD_KIND);

export interface ChainView {
  networkId: number;
  name: string;
  kind: "rome" | "ethereum" | "agglayer";
  /** The kind of chain; only "evm" is built. */
  vm: "evm";
  /** The chain's own coin, as the registry's record (or the deployment config) writes it. Which token the coin is, is read from the chain's bridge (api/coins.ts). */
  nativeSymbol: string | null;
  nativeDecimals: number | null;
  /** The old single time for both directions; kept while the page still reads it. `etaInSeconds` and `etaOutSeconds` say it per direction. */
  etaSeconds: number | null;
  /** Measured time into Rome from this chain, and out of Rome to it, in seconds. Null until measured (an old single `etaSeconds` stands for both). */
  etaInSeconds: number | null;
  etaOutSeconds: number | null;
  autoClaim: boolean | null;
  /** Who claims a send that arrives here: the person or the chain's operator. Null when not known. */
  claimOnChain: ClaimOnChain | null;
  /** The chain's block explorer. Null when not set. */
  explorerUrl: string | null;
  /** The chain id an EVM wallet uses for it: Rome's, Ethereum's (the registry's l1ChainId) and each other chain's own (its record). Null when the chain's facts name none. */
  chainId: number | null;
  /** A public https node a wallet may be given for the chain; a Rome chain's is its proxy, the registry's chain.json rpcUrl. Null when the chain's facts name none. The keyed node (ROME_RPC_URL, a chain's rpcUrl) and the bridge-service URL are never published. */
  publicRpcUrl: string | null;
  /** Rome only: the chain's Rome EVM program on Solana (the registry's chain.json romeEvmProgramId), which a Solana wallet's calls are signed for. Absent on every other chain. */
  romeEvmProgramId?: string | null;
  /** Where the chain's logo is served (/v1/logos/<ref>), when its registry asset has one. Absent otherwise: the page then writes the chain's first letter. */
  logo?: string;
  /** Rome only: the Solana cluster it settles on and that cluster's explorer base, both from the registry. Null on every other chain. */
  solana: { cluster: string; explorerUrl: string } | null;
  /** The bridge a path to this chain uses. Null for Rome, the home side every path starts or ends on. */
  bridge: BridgeView | null;
}

/** Ethereum (network 0) when the settings do not name it: the L1, which every chain settles on. */
const ETHEREUM_DEFAULT: Omit<MergedChain, "listed"> = {
  networkId: 0, enabled: null, etaSeconds: null, autoClaim: null, bridgeServiceUrl: null, rpcUrl: null, bridgeGasUnits: null,
  name: "Ethereum", vm: null, evmChainId: null, nativeSymbol: "ETH", nativeDecimals: null, bridge: null, explorerUrl: null, publicRpcUrl: null, logo: null, etaInSeconds: null, etaOutSeconds: null, claimOnChain: null,
};

const omitServiceUrl = (c: ChainView): ChainView => {
  const copy: Record<string, unknown> = { ...c };
  delete copy["bridgeServiceUrl"];
  return copy as unknown as ChainView;
};

export function createChainService(deps: { config: Config; registry: RegistrySource; cache: Cache; log?: (event: string, fields?: Record<string, unknown>) => void }) {
  const { config } = deps;
  const romeNetworkId = config.romeNetworkId as number;

  /** Rome from the registry, then Ethereum (network 0), then the other chains: the deployment config's part of each merged with the registry's record, those whose switch is ON. */
  async function load(): Promise<ChainView[]> {
    // The AggLayer record names the L1's chain id. A record that cannot be read or is wrong fails the load, as a failed chain read does, so the
    // background refresh keeps the last good list (with Ethereum's chain id) rather than replacing it with one that lacks it.
    const [rome, agglayer] = await Promise.all([deps.registry.chain(), deps.registry.agglayer()]);
    const l1ChainId = readAgglayerRecord(agglayer).l1ChainId;
    const records = await loadChainRecords(deps.registry, l1ChainId, config.chains.map((c) => c.networkId), romeNetworkId, deps.log);
    const logo = await logoOf(deps.registry, AGGLAYER_ASSET_REF);
    const bridge: BridgeView = logo ? { ...AGGLAYER_BRIDGE, logo } : AGGLAYER_BRIDGE;
    const romeFacts = readRomeChain(rome, config.romeChainId);
    const merged = mergeChains(config.chains, records, romeNetworkId);
    for (const c of merged) if (!c.listed && c.name === null && c.enabled !== false) deps.log?.("chain not listed", { networkId: c.networkId, why: "it has no name, from the deployment settings or the registry" });
    const listed: MergedChain[] = merged.filter((c) => c.listed);
    if (!listed.some((c) => c.networkId === 0)) listed.unshift({ ...ETHEREUM_DEFAULT, listed: true });
    const ordered = [...listed.filter((c) => c.networkId === 0), ...listed.filter((c) => c.networkId !== 0)];
    const chains = await Promise.all(ordered.map(async (c): Promise<ChainView> => {
      const own = c.networkId === 0 ? undefined : await logoOf(deps.registry, c.logo ?? undefined);
      return {
        networkId: c.networkId, name: c.name as string, kind: c.networkId === 0 ? "ethereum" : "agglayer", vm: "evm",
        nativeSymbol: c.nativeSymbol, nativeDecimals: c.nativeDecimals ?? (c.networkId === 0 ? 18 : null),
        etaSeconds: c.etaSeconds, etaInSeconds: c.etaInSeconds ?? c.etaSeconds, etaOutSeconds: c.etaOutSeconds ?? c.etaSeconds,
        autoClaim: autoClaimOf(c), claimOnChain: c.claimOnChain, explorerUrl: c.explorerUrl,
        chainId: c.networkId === 0 ? l1ChainId : c.evmChainId, publicRpcUrl: c.publicRpcUrl, ...(own && { logo: own }), solana: null, bridge,
      };
    }));
    return [
      {
        networkId: romeNetworkId, name: rome.name ?? "Rome", kind: "rome", vm: "evm", nativeSymbol: rome.nativeCurrency?.symbol ?? null, nativeDecimals: rome.nativeCurrency?.decimals ?? null,
        etaSeconds: null, etaInSeconds: null, etaOutSeconds: null, autoClaim: null, claimOnChain: null, explorerUrl: rome.explorerUrl?.replace(/\/+$/, "") ?? null,
        chainId: romeFacts.chainId, publicRpcUrl: rome.rpcUrl?.startsWith("https://") ? rome.rpcUrl : null, romeEvmProgramId: rome.romeEvmProgramId || null, solana: romeFacts.solana, bridge: null,
      },
      ...chains,
    ];
  }

  const key = `chains:${config.romeChainId}`;
  // Requests read the copy the background refresh keeps in Redis; only a cold start waits on the registry.
  const list = async (): Promise<{ chains: ChainView[]; stale: boolean }> => {
    const { value, stale } = await viaUpstream(deps.cache.copy(key, load));
    // A copy kept by an earlier version may still carry the chain's bridge-service URL: it stays server-side, so it is never passed on.
    return { chains: value.map((c) => (Object.hasOwn(c, "bridgeServiceUrl") ? omitServiceUrl(c) : c)), stale };
  };

  return {
    list,
    /** Reloads the chain config from the registry into Redis. Called by the background refresh, never by a request. */
    async refresh(): Promise<void> {
      await deps.cache.refresh(key, load);
    },
    async get(networkId: number): Promise<{ chain: ChainView | null; stale: boolean }> {
      const { chains, stale } = await list();
      return { chain: chains.find((c) => c.networkId === networkId) ?? null, stale };
    },
  };
}

export type ChainService = ReturnType<typeof createChainService>;
