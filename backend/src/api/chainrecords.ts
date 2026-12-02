import type { ChainConfig } from "../config.js";
import { parseChainFacts, type ChainFacts } from "./chainfacts.js";
import type { RegistrySource } from "./registry.js";

// One record per chain. The public facts are in the registry, one file per chain: apps/agglayer/chains/<l1ChainId>/<networkId>.json (a network id is
// only unique inside one AggLayer). The secrets and the switch are the deployment config's part (AGGLAYER_CHAINS_JSON, backend/README.md). They are merged by network id. `enabled` is never in a registry
// record: a chain is shown only when the deployment config names it and its switch is ON, so adding a record to the registry shows nothing.

/** A registry record: the facts a chain needs to be reached, which a record must name. */
export interface ChainRecord extends ChainFacts {
  networkId: number;
  name: string;
  evmChainId: number;
  bridge: string;
}

type Log = (event: string, fields?: Record<string, unknown>) => void;

/**
 * Checks chain records read from the registry. A record that is wrong is dropped and logged, never thrown: one chain's mistake must not take Ethereum and Rome down with it.
 * A record that names its network twice or lacks the name, the chain id or the bridge is dropped too.
 */
export function readChainRecords(raw: unknown[], log: Log = () => undefined): ChainRecord[] {
  const out: ChainRecord[] = [];
  raw.forEach((item: unknown, i) => {
    const drop = (why: string, networkId?: unknown) => log("chain record dropped", { index: i, networkId: typeof networkId === "number" ? networkId : null, why });
    if (typeof item !== "object" || item === null || Array.isArray(item)) return drop("it is not an object");
    const entry = item as Record<string, unknown>;
    const id = entry["networkId"];
    if (typeof id !== "number" || !Number.isInteger(id) || id < 0) return drop("networkId must be a whole number", id);
    let facts: ChainFacts;
    try {
      facts = parseChainFacts(entry, `chains[${i}]`);
    } catch (e) {
      return drop(e instanceof Error ? e.message : "wrong", id);
    }
    if (!facts.name) return drop("it has no name", id);
    if (facts.evmChainId === null) return drop("it has no evmChainId", id);
    if (!facts.bridge) return drop("it has no bridge", id);
    if (out.some((r) => r.networkId === id)) return drop("the network is named twice", id);
    out.push({ ...facts, networkId: id, name: facts.name, evmChainId: facts.evmChainId, bridge: facts.bridge, vm: facts.vm ?? "evm" });
  });
  return out;
}

/**
 * The records of the chains the deployment config names, one registry file each. Ethereum (network 0) and Rome have none read: Ethereum Sepolia is described in full by the deployment config, as it always was.
 * A chain with no file has no record and stays hidden. A file whose network or settlement chain is not its path's is dropped and logged. A read that fails (not a 404) fails the load,
 * so the background refresh keeps the last good list. Nothing is read when the deployment config names no other chain.
 */
export async function loadChainRecords(registry: Pick<RegistrySource, "chainRecord">, l1ChainId: number, networkIds: number[], romeNetworkId: number | undefined, log: Log = () => undefined): Promise<ChainRecord[]> {
  const ids = [...new Set(networkIds)].filter((id) => id !== 0 && id !== romeNetworkId);
  const files = await Promise.all(ids.map(async (id) => ({ id, body: await registry.chainRecord(l1ChainId, id) })));
  const matching = files.filter(({ id, body }) => {
    if (body === null) return false;
    const b = (typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
    if (b["networkId"] === id && (b["l1ChainId"] === undefined || b["l1ChainId"] === l1ChainId)) return true;
    log("chain record dropped", { networkId: id, why: "the file names another network or settlement chain than its path" });
    return false;
  });
  return readChainRecords(matching.map((f) => f.body), log);
}

/** A chain of the deployment config's part with the registry's facts filled in, and whether the app lists it. */
export type MergedChain = ChainConfig & { listed: boolean };

const FACT_KEYS = ["name", "vm", "evmChainId", "nativeSymbol", "nativeDecimals", "bridge", "explorerUrl", "publicRpcUrl", "logo", "etaInSeconds", "etaOutSeconds", "claimOnChain"] as const;

/**
 * The deployment's part of each chain with the registry's record under it, by network id. A fact the deployment config names wins; the rest comes from the record. Rome itself is never here (the registry's chain record describes it).
 * Listed: a chain with a registry record needs its switch ON (`enabled: true`); a chain the deployment config describes in full, with no record (Ethereum Sepolia, as it always was), is listed unless its switch is `false`.
 * A chain with no name from either side is never listed. A record with no deployment config part is not in the answer at all: it is hidden.
 */
export function mergeChains(env: ChainConfig[], records: ChainRecord[], romeNetworkId: number | undefined): MergedChain[] {
  return env
    .filter((c) => c.networkId !== romeNetworkId)
    .map((c): MergedChain => {
      const rec = records.find((r) => r.networkId === c.networkId);
      const facts: Partial<Record<(typeof FACT_KEYS)[number], unknown>> = {};
      for (const k of FACT_KEYS) facts[k] = c[k] ?? rec?.[k] ?? null;
      const name = (facts.name as string | null) ?? null;
      const listed = name !== null && (rec ? c.enabled === true : c.enabled !== false);
      return { ...c, ...(facts as Pick<ChainConfig, (typeof FACT_KEYS)[number]>), listed };
    });
}

/** Whether the chain claims for the user: the old flag where the deployment config sets it, else what the record says (`operator` claims, `user` does not), else unknown (null; the person claims). */
export function autoClaimOf(c: Pick<ChainConfig, "autoClaim" | "claimOnChain">): boolean | null {
  if (c.autoClaim !== null) return c.autoClaim;
  return c.claimOnChain === "operator" ? true : c.claimOnChain === "user" ? false : null;
}
