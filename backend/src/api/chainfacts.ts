// The public facts of one AggLayer chain. They are written in the registry's AggLayer record, one per chain, and a deployment config entry
// may name any of them too (an override, and how Ethereum Sepolia is still described). The same checks run on both, so a wrong value is refused the same way.

/** Who claims a send that arrives on the chain: the person (`user`) or the chain's own operator (`operator`). Replaces the old `autoClaim` flag. */
export type ClaimOnChain = "user" | "operator";

export interface ChainFacts {
  name: string | null;
  /** The kind of chain. Only "evm" is built. */
  vm: "evm" | null;
  /** The chain id an EVM wallet uses for it. */
  evmChainId: number | null;
  /** The chain's own coin. The bridge's gas token decides what the coin is; these say how to write it. */
  nativeSymbol: string | null;
  nativeDecimals: number | null;
  /** The chain's bridge contract, lower-case. */
  bridge: string | null;
  explorerUrl: string | null;
  /** A public https node a wallet may be given (wallet_addEthereumChain). Never the keyed node the reads use. */
  publicRpcUrl: string | null;
  /** The registry asset that holds the chain's logo (assets/<logo>.json). */
  logo: string | null;
  /** Measured times, in seconds, null until measured: into Rome from the chain, and out of Rome to the chain. */
  etaInSeconds: number | null;
  etaOutSeconds: number | null;
  claimOnChain: ClaimOnChain | null;
}

export const NO_FACTS: ChainFacts = {
  name: null, vm: null, evmChainId: null, nativeSymbol: null, nativeDecimals: null, bridge: null, explorerUrl: null, publicRpcUrl: null, logo: null, etaInSeconds: null, etaOutSeconds: null, claimOnChain: null,
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const absent = (v: unknown): boolean => v === undefined || v === null;
const httpUrl = (v: unknown): v is string => typeof v === "string" && /^https?:\/\/[^\s/]+/.test(v);
const httpsUrl = (v: unknown): v is string => typeof v === "string" && /^https:\/\/[^\s/]+/.test(v);

/** Reads the public facts of an entry; a field left out or null is null. A value that is there and wrong throws, naming the field. `where` is the entry's name for the message. */
export function parseChainFacts(entry: Record<string, unknown>, where: string): ChainFacts {
  if (!isObject(entry)) throw new Error(`${where} must be an object`);
  const f: ChainFacts = { ...NO_FACTS };
  const bad = (field: string, what: string): never => {
    throw new Error(`${where}.${field} must be ${what}`);
  };
  const { name, vm, evmChainId, nativeSymbol, nativeDecimals, bridge, explorerUrl, publicRpcUrl, logo, etaInSeconds, etaOutSeconds, claimOnChain } = entry;
  if (!absent(name)) f.name = typeof name === "string" && name !== "" ? name : bad("name", "a name");
  if (!absent(vm)) f.vm = vm === "evm" ? "evm" : bad("vm", '"evm" (no other kind of chain is built yet)');
  if (!absent(evmChainId)) f.evmChainId = typeof evmChainId === "number" && Number.isSafeInteger(evmChainId) && evmChainId > 0 ? evmChainId : bad("evmChainId", "a chain id above zero");
  if (!absent(nativeSymbol)) f.nativeSymbol = typeof nativeSymbol === "string" && nativeSymbol !== "" ? nativeSymbol : bad("nativeSymbol", "a symbol");
  if (!absent(nativeDecimals)) f.nativeDecimals = typeof nativeDecimals === "number" && Number.isInteger(nativeDecimals) && nativeDecimals >= 0 && nativeDecimals <= 36 ? nativeDecimals : bad("nativeDecimals", "a whole number from 0 to 36");
  if (!absent(bridge)) f.bridge = typeof bridge === "string" && /^0x[0-9a-fA-F]{40}$/.test(bridge) ? bridge.toLowerCase() : bad("bridge", "a 0x address");
  if (!absent(explorerUrl)) f.explorerUrl = httpUrl(explorerUrl) ? explorerUrl.replace(/\/+$/, "") : bad("explorerUrl", "an http(s) URL");
  if (!absent(publicRpcUrl)) f.publicRpcUrl = httpsUrl(publicRpcUrl) ? publicRpcUrl : bad("publicRpcUrl", "an https URL");
  if (!absent(logo)) f.logo = typeof logo === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(logo) ? logo : bad("logo", "the name of a registry asset (lower-case letters, digits, _ and -)");
  if (!absent(etaInSeconds)) f.etaInSeconds = typeof etaInSeconds === "number" && Number.isInteger(etaInSeconds) && etaInSeconds > 0 ? etaInSeconds : bad("etaInSeconds", "a positive whole number");
  if (!absent(etaOutSeconds)) f.etaOutSeconds = typeof etaOutSeconds === "number" && Number.isInteger(etaOutSeconds) && etaOutSeconds > 0 ? etaOutSeconds : bad("etaOutSeconds", "a positive whole number");
  if (!absent(claimOnChain)) f.claimOnChain = claimOnChain === "user" || claimOnChain === "operator" ? claimOnChain : bad("claimOnChain", '"user" or "operator"');
  return f;
}
