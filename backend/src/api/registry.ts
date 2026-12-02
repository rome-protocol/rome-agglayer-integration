import { USER_AGENT } from "../aggkit/client.js";
import { RegistryAuthError, type RegistryAuth } from "./registry-auth.js";
import { isSolanaAddress } from "./solana.js";

// Registry data (the registry repository): the chain's description and its token catalog.
// Read from GitHub's raw files at the ref the deploy names (REGISTRY_REF, "main" on the testnet), with a bearer token (registry-auth.ts).
// Only the fields we use are typed, and every one is checked where it is used.

/** Where the internal registry's files are served. The ref and the path follow it. */
export const REGISTRY_RAW_BASE = "https://raw.githubusercontent.com/rome-protocol/registry";

/** The kind of app record the registry holds under apps/<kind>/<chain>.json for our bridge. The Route row's bridge name is keyed by it (api/chains.ts). */
export const AGGLAYER_RECORD_KIND = "agglayer";

export interface RegistryToken {
  address?: string;
  mintId?: string;
  symbol?: string;
  name?: string;
  decimals?: number;
  /** "gas", "spl_wrapper" or "erc20". */
  kind?: string;
  /** The asset this token is a form of: the key of assets/<assetRef>.json, which carries the logo. */
  assetRef?: string;
  /** The wrapper factory that made the token. The book, not this field, decides what Solgate lists. */
  factoryAddress?: string;
  /** The Solana asset this wrapper is a form of (a Solana-born asset such as the Wormhole wETH or Rome's wrapper of SOL). Absent on a wrapper Rome minted for an asset born elsewhere (ETH, DAI). */
  underlying?: { chain?: string; asset?: string };
  /** Present on a legacy row: Rome's earlier wrapper of a mint, kept where it is and replaced by `replacedBy`. Solgate never lists or bridges one. */
  legacy?: { replacedBy?: string; note?: string };
}

/** assets/<ref>.json: only the logo is read. An absolute https URL, or a path relative to the registry root ("assets/msol.svg") for a logo the registry stores itself. */
export interface RegistryAsset {
  logoURI?: string;
}

export interface RegistryChain {
  chainId?: number;
  name?: string;
  nativeCurrency?: { symbol?: string; decimals?: number };
  rpcUrl?: string;
  explorerUrl?: string;
  romeEvmProgramId?: string;
  /** `cluster` is the Solana cluster the chain settles on ("devnet", "mainnet-beta"); `explorerUrl` is the explorer's base, when the entry names one. */
  solana?: { rpc?: string; cluster?: string; explorerUrl?: string };
}

/** contracts.json: each contract with its versions; the one with status "live" is current. */
export interface RegistryContract {
  name?: string;
  versions?: { address?: string; version?: string; status?: string; /** A version a newer one replaces: status "deprecated" with `replacedBy`; it stays callable, and no new wrapper is made through it. */ replacedBy?: string }[];
}

/** apps/agglayer/<chain>.json: our own AggLayer's addresses. */
export interface RegistryAgglayer {
  networkId?: number;
  /** Names the key that holds the Rome side: that object has `bridge.proxy`. */
  chainSlug?: string;
  /** Names the key that holds the L1 side (Ethereum): that object has `bridge`. */
  l1Slug?: string;
  /** The L1's chain id, the one an EVM wallet must be on to send from it. */
  l1ChainId?: number;
  /** The Solana address that receives the flat bridge fee: a Rome-owned wallet, read only when AGGLAYER_FEE_LAMPORTS is above 0. */
  feeRecipient?: unknown;
  /** The verified list: see api/verified.ts for the shape of an entry. Its entries' logos are read whatever the token details switch says; the verified mark only with it on. */
  verifiedTokens?: unknown;
  /** The requester logos Rome has removed: see api/requester.ts for the shape of an entry. Read whatever the token details switch says. */
  removedLogos?: unknown;
  [side: string]: unknown;
}

/** solana/programs/<cluster>.json: the Solana programs of a cluster, by name. This service reads `wormholeTokenBridge`. */
export interface RegistrySolanaPrograms {
  wormholeTokenBridge?: unknown;
  [program: string]: unknown;
}

/** The file under solana/programs/ for the Solana cluster a chain record names (`solana.cluster`): the registry calls "mainnet-beta" `mainnet`. Null for a cluster it has no file for. */
export function solanaProgramsFileOf(cluster: string): string | null {
  if (cluster === "mainnet-beta") return "mainnet";
  return cluster === "devnet" || cluster === "testnet" || cluster === "mainnet" ? cluster : null;
}

/** The registry data is there but a field this service needs is missing or wrong: a deploy or registry mistake, never retried. */
export class RegistryRecordError extends Error {}

/** The registry answered with a status other than 2xx. */
export class RegistryHttpError extends Error {
  constructor(file: string, readonly status: number) {
    super(`registry answered ${status} for ${file}`);
  }
}

export interface AgglayerRecord {
  romeKey: string;
  l1Key: string;
  l1ChainId: number;
  rome: { bridge?: { proxy?: string } };
  l1: { bridge?: string };
  /** The fee's recipient (a Solana address); null when the fee is off, so the field is not read. */
  feeRecipient: string | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The two sides of the AggLayer record, found by the names the record itself gives (chainSlug, l1Slug) and the L1 chain id. Nothing is assumed: a record without them is refused. */
export function readAgglayerRecord(record: RegistryAgglayer, opts: { feeRequired?: boolean } = {}): AgglayerRecord {
  const slug = (field: "chainSlug" | "l1Slug", what: string): string => {
    const v = record[field];
    if (typeof v !== "string" || v === "") throw new RegistryRecordError(`the registry AggLayer record has no ${field} (the key of the ${what} section)`);
    return v;
  };
  const romeKey = slug("chainSlug", "Rome-side");
  const l1Key = slug("l1Slug", "L1-side");
  const l1ChainId = record.l1ChainId;
  if (typeof l1ChainId !== "number" || !Number.isInteger(l1ChainId) || l1ChainId <= 0) throw new RegistryRecordError("the registry AggLayer record has no l1ChainId (the L1's chain id)");
  if (romeKey === l1Key) throw new RegistryRecordError(`the registry AggLayer record names one section, "${romeKey}", for both chainSlug and l1Slug`);
  const rome = record[romeKey];
  if (!isObject(rome)) throw new RegistryRecordError(`the registry AggLayer record has no "${romeKey}" section (its chainSlug)`);
  const l1 = record[l1Key];
  if (!isObject(l1)) throw new RegistryRecordError(`the registry AggLayer record has no "${l1Key}" section (its l1Slug)`);
  // The fee recipient is read only when a fee is charged: a record with a bad value there must not stop a deploy that charges nothing.
  let feeRecipient: string | null = null;
  if (opts.feeRequired) {
    const fee = record.feeRecipient;
    if (fee === undefined || fee === null) throw new RegistryRecordError("the registry AggLayer record has no feeRecipient (a Solana address): AGGLAYER_FEE_LAMPORTS is above 0");
    if (typeof fee !== "string" || !isSolanaAddress(fee)) throw new RegistryRecordError("the registry AggLayer record's feeRecipient is not a Solana address");
    feeRecipient = fee;
  }
  return { romeKey, l1Key, l1ChainId, rome: rome as AgglayerRecord["rome"], l1: l1 as AgglayerRecord["l1"], feeRecipient };
}

/** What the page needs of the Rome chain record: its chain id and the Solana cluster it settles on, with the explorer for it. */
export interface RomeChainFacts {
  chainId: number;
  solana: { cluster: string; explorerUrl: string };
}

/** Solana's public explorer: the base when the chain record names none (it is the same for every cluster; the cluster is a query). */
export const SOLANA_EXPLORER = "https://explorer.solana.com";

export function readRomeChain(chain: RegistryChain, expectedChainId: number): RomeChainFacts {
  if (typeof chain.chainId !== "number" || !Number.isInteger(chain.chainId)) throw new RegistryRecordError("the registry chain record has no chainId");
  if (chain.chainId !== expectedChainId) throw new RegistryRecordError(`the registry chain record is chain ${chain.chainId}, but ROME_CHAIN_ID is ${expectedChainId}`);
  const cluster = chain.solana?.cluster;
  if (typeof cluster !== "string" || cluster === "") throw new RegistryRecordError("the registry chain record has no solana.cluster");
  const explorer = chain.solana?.explorerUrl;
  return { chainId: chain.chainId, solana: { cluster, explorerUrl: (typeof explorer === "string" && explorer !== "" ? explorer : SOLANA_EXPLORER).replace(/\/+$/, "") } };
}

/** chains/<dir>/oracle.json: the Rome chain's on-chain price feeds by pair. Only the SOL/USD feed's address is read (api/setupfee.ts). */
export interface RegistryOracle {
  feeds?: Record<string, { address?: string; status?: string }>;
}

export interface RegistrySource {
  tokens(): Promise<RegistryToken[]>;
  chain(): Promise<RegistryChain>;
  contracts(): Promise<RegistryContract[]>;
  agglayer(): Promise<RegistryAgglayer>;
  /** apps/agglayer/chains/<l1ChainId>/<networkId>.json: one AggLayer chain's public facts, or null when the registry has no record for it (404). */
  chainRecord(l1ChainId: number, networkId: number): Promise<unknown | null>;
  /** chains/<dir>/oracle.json, or null when the chain has none (404). */
  oracle(): Promise<RegistryOracle | null>;
  /** The Solana programs of a cluster (the file name from `solanaProgramsFileOf`), or null when the registry has no such file (404). */
  solanaPrograms(file: string): Promise<RegistrySolanaPrograms | null>;
  /** assets/<ref>.json, or null when the registry has no such asset (404). */
  asset(ref: string): Promise<RegistryAsset | null>;
  /** A file of the registry by its path from the registry root (a logo stored there), as raw bytes; null when the registry has no such file (404). */
  file(path: string): Promise<Uint8Array | null>;
}

/** A path inside the registry, from its root: segments of letters, digits, dot, underscore and hyphen, none of them dots only. Anything else is refused, so a registry entry cannot make this service read outside the repo. */
export const isRegistryPath = (path: string): boolean => /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(path) && path.split("/").every((s) => !/^\.+$/.test(s));

/** The key of an asset (assets/<ref>.json, a token's assetRef): lower-case letters, digits, hyphen and underscore. */
export const isAssetRef = (ref: string): boolean => /^[a-z0-9][a-z0-9_-]{0,63}$/.test(ref);

export function createRegistrySource(opts: { ref: string; chainDir: string; auth: RegistryAuth; timeoutMs?: number; fetch?: typeof fetch; userAgent?: string }): RegistrySource {
  const doFetch = opts.fetch ?? fetch;
  /** One read of a registry file with the bearer token; the answer is the response (any status but the one renewed). */
  async function fetchFile(path: string, renew = true): Promise<Response> {
    // raw.githubusercontent.com answers 404 (never 401) to a token that is bad, revoked or ended. An App token the registry refuses (404, or 401 to be safe)
    // is renewed once and the read tried again: a token can end between the check and the read. A personal token has nothing to renew, so its 404 is final.
    // Only the reads that prove the token (the lists and records every load needs) renew. An asset or a logo file the registry lacks is an ordinary 404: tokens.json was read with the same
    // token a moment ago, so renewing here would mint a new installation token (and drop the one other reads use) for every asset the registry does not have.
    for (let attempt = 0; ; attempt++) {
      const res = await doFetch(`${REGISTRY_RAW_BASE}/${opts.ref}/${path}`, {
        headers: { accept: "application/json", "user-agent": opts.userAgent ?? USER_AGENT, authorization: `Bearer ${await opts.auth.token()}` },
        signal: AbortSignal.timeout(opts.timeoutMs ?? 2000),
      });
      if ((res.status === 404 || res.status === 401) && attempt === 0 && renew && opts.auth.renewable) {
        opts.auth.invalidate();
        continue;
      }
      return res;
    }
  }
  async function get(file: string, dir = `chains/${opts.chainDir}`, absent?: () => unknown, renew = true): Promise<unknown> {
    const res = await fetchFile(`${dir}/${file}`, renew);
    if (res.status === 404 && absent) return absent();
    if (!res.ok) throw new RegistryHttpError(file, res.status);
    return res.json();
  }
  return {
    async tokens() {
      const body = await get("tokens.json");
      if (!Array.isArray(body)) throw new Error("registry tokens.json is not a list");
      return body as RegistryToken[];
    },
    async chain() {
      const body = await get("chain.json");
      if (!body || typeof body !== "object") throw new Error("registry chain.json is not an object");
      return body as RegistryChain;
    },
    async contracts() {
      const body = await get("contracts.json");
      if (!Array.isArray(body)) throw new Error("registry contracts.json is not a list");
      return body as RegistryContract[];
    },
    async agglayer() {
      const body = await get(`${opts.chainDir}.json`, `apps/${AGGLAYER_RECORD_KIND}`);
      if (!body || typeof body !== "object") throw new Error("registry agglayer record is not an object");
      return body as RegistryAgglayer;
    },
    async chainRecord(l1ChainId, networkId) {
      // No record is an answer (the chain stays hidden), not an outage; the token was proved by the AggLayer record read beside it, so a 404 here never renews it.
      return get(`${networkId}.json`, `apps/${AGGLAYER_RECORD_KIND}/chains/${l1ChainId}`, () => null, false);
    },
    async oracle() {
      // A chain with no oracle record is an answer (no feed), not an outage; chain.json was read with the same token, so a 404 here never renews it.
      const body = await get("oracle.json", `chains/${opts.chainDir}`, () => null, false);
      if (body === null) return null;
      if (typeof body !== "object" || Array.isArray(body)) throw new Error("registry oracle.json is not an object");
      return body as RegistryOracle;
    },
    async solanaPrograms(file) {
      // A file the registry does not have is an answer (no marks), not an outage; a 404 for a bad token cannot reach here, since chain.json is read with the same token.
      const body = await get(`${file}.json`, "solana/programs", () => null);
      if (body === null) return null;
      if (typeof body !== "object" || Array.isArray(body)) throw new Error("registry solana programs file is not an object");
      return body as RegistrySolanaPrograms;
    },
    async asset(ref) {
      if (!isAssetRef(ref)) return null;
      const body = await get(`${ref}.json`, "assets", () => null, false);
      if (body === null) return null;
      if (typeof body !== "object" || Array.isArray(body)) throw new Error(`registry asset ${ref} is not an object`);
      return body as RegistryAsset;
    },
    async file(path) {
      if (!isRegistryPath(path)) return null;
      const res = await fetchFile(path, false);
      if (res.status === 404) return null;
      if (!res.ok) throw new RegistryHttpError(path, res.status);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}

/**
 * At start: the registry entry the deploy names must exist and carry what this service needs. A missing entry (404) or a record without a
 * required field stops the service with the reason. A registry (or GitHub's token service) that does not answer is not a reason to stop: the background refresh tries again.
 */
export async function checkRegistryEntry(registry: RegistrySource, romeChainId: number, onSkipped: (reason: string) => void = () => {}, opts: { feeRequired?: boolean } = {}): Promise<void> {
  try {
    const [chain, record] = await Promise.all([registry.chain(), registry.agglayer()]);
    readRomeChain(chain, romeChainId);
    readAgglayerRecord(record, opts);
  } catch (e) {
    if (e instanceof RegistryRecordError || e instanceof RegistryAuthError) throw e;
    if (e instanceof RegistryHttpError && e.status === 404) throw new Error(`${e.message}: REGISTRY_REF or REGISTRY_CHAIN_DIR names an entry the registry does not have (GitHub also answers 404 to a token that cannot read the registry repository)`, { cause: e });
    if (e instanceof RegistryHttpError && (e.status === 401 || e.status === 403)) throw new Error(`${e.message}: the registry refused the token; check the REGISTRY_GITHUB_APP_* or REGISTRY_AUTH_TOKEN setting`, { cause: e });
    onSkipped(e instanceof Error ? e.message : "registry unreachable");
  }
}
