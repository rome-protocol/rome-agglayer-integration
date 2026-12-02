// The L1 side of the gas token. For our chain type the L1 aggchain's gasTokenAddress is metadata
// only, but it must agree with the L2 bridge. The L1 bridge reports the token's metadata as
// abi.encode(name, symbol, decimals), and the L2 bridge must be initialised with those exact bytes.
// Reads only: nothing here sends a transaction.
import { parseAbi, type Address, type Chain, type Hex, type PublicClient, type Transport } from "viem";
import type { DeployConfig } from "./config.ts";

type Pub = PublicClient<Transport, Chain | undefined>;

const ZERO: Address = "0x0000000000000000000000000000000000000000";

const l1BridgeAbi = parseAbi([
  "function getTokenMetadata(address token) view returns (bytes)",
  "function wrappedTokenToTokenInfo(address wrapped) view returns (uint32 originNetwork, address originTokenAddress)",
]);
const aggchainAbi = parseAbi(["function gasTokenAddress() view returns (address)", "function gasTokenNetwork() view returns (uint32)"]);
const erc20Abi = parseAbi(["function totalSupply() view returns (uint256)", "function decimals() view returns (uint8)"]);
const l2BridgeAbi = parseAbi([
  "function gasTokenAddress() view returns (address)",
  "function gasTokenNetwork() view returns (uint32)",
  "function gasTokenMetadata() view returns (bytes)",
]);

export interface GasTokenView {
  address: Address;
  network: number;
  metadata: Hex;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

// L1 against L2: every field must agree, and metadata byte for byte.
export function diffGasToken(l1: GasTokenView, l2: GasTokenView): string[] {
  const out: string[] = [];
  if (!same(l1.address, l2.address)) out.push(`gas token address: L1 ${l1.address}, L2 ${l2.address}`);
  if (l1.network !== l2.network) out.push(`gas token network: L1 ${l1.network}, L2 ${l2.network}`);
  if (!same(l1.metadata, l2.metadata)) out.push(`gas token metadata: L1 bridge reports ${l1.metadata}, L2 holds ${l2.metadata}`);
  return out;
}

// What a read of L1 returns for the configured gas token.
export interface L1Facts {
  hasCode: boolean;
  bridgeMetadata: Hex | undefined;
  wrapped: { network: number; address: Address } | undefined;
  totalSupply: bigint | undefined;
  decimals: number | undefined;
  aggchain: { address: Address; network: number };
}

// Checks the facts against the config before any gas is spent. `rome` adds the placeholder rules:
// no supply, 18 decimals.
export function checkL1GasToken(f: L1Facts, want: GasTokenView, rome: boolean): string[] {
  const errs: string[] = [];
  if (!f.hasCode) {
    errs.push(`the gas token ${want.address} has no code on L1`);
  } else {
    if (f.bridgeMetadata === undefined) {
      errs.push("the L1 bridge cannot report metadata for the gas token");
    } else if (!same(f.bridgeMetadata, want.metadata)) {
      errs.push(`gas token metadata must be byte-equal to what the L1 bridge reports: L1 bridge ${f.bridgeMetadata}, config ${want.metadata}`);
    }
    // A wrapper of another token would have a different identity than (network 0, this address).
    if (f.wrapped && (f.wrapped.network !== 0 || !same(f.wrapped.address, ZERO))) {
      errs.push(`the gas token is a wrapped token on L1 (origin network ${f.wrapped.network}, ${f.wrapped.address}); declare the placeholder itself`);
    }
    if (rome) {
      if (f.totalSupply !== 0n) errs.push(`the L1 gas token must have a total supply of 0 (got ${String(f.totalSupply)})`);
      if (f.decimals !== 18) errs.push(`the L1 gas token must have 18 decimals (got ${String(f.decimals)})`);
    }
  }
  if (!same(f.aggchain.address, want.address)) {
    errs.push(`the L1 aggchain declares gas token ${f.aggchain.address}, the config has ${want.address}`);
  }
  if (f.aggchain.network !== want.network) {
    errs.push(`the L1 aggchain declares gas token network ${f.aggchain.network}, the config has ${want.network}`);
  }
  return errs;
}

async function maybe<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch {
    return undefined;
  }
}

export async function readL1Facts(l1: Pub, ref: NonNullable<DeployConfig["l1"]>, token: Address): Promise<L1Facts> {
  const code = await l1.getCode({ address: token });
  const hasCode = code !== undefined && code !== "0x";
  const bridge = (functionName: "getTokenMetadata" | "wrappedTokenToTokenInfo") => ({
    address: ref.bridge, abi: l1BridgeAbi, functionName, args: [token],
  }) as never;
  const info = hasCode ? ((await maybe(l1.readContract(bridge("wrappedTokenToTokenInfo")))) as readonly [number, Address] | undefined) : undefined;
  return {
    hasCode,
    bridgeMetadata: hasCode ? ((await maybe(l1.readContract(bridge("getTokenMetadata")))) as Hex | undefined) : undefined,
    wrapped: info ? { network: Number(info[0]), address: info[1] } : undefined,
    totalSupply: hasCode ? await maybe(l1.readContract({ address: token, abi: erc20Abi, functionName: "totalSupply" })) : undefined,
    decimals: hasCode ? await maybe(l1.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }).then(Number)) : undefined,
    aggchain: {
      address: await l1.readContract({ address: ref.aggchain, abi: aggchainAbi, functionName: "gasTokenAddress" }),
      network: Number(await l1.readContract({ address: ref.aggchain, abi: aggchainAbi, functionName: "gasTokenNetwork" })),
    },
  };
}

// Before deploy: throws if L1 does not match the config.
export async function assertL1GasToken(l1: Pub, cfg: DeployConfig, rome: boolean): Promise<void> {
  if (!cfg.l1) return;
  const facts = await readL1Facts(l1, cfg.l1, cfg.gasToken.address);
  const errs = checkL1GasToken(facts, cfg.gasToken, rome);
  if (errs.length > 0) throw new Error(`the L1 gas token does not match the config:\n- ${errs.join("\n- ")}`);
}

// After deploy: read the L1 and L2 gas token address, network and metadata back and compare them.
export async function readbackGasToken(l1: Pub, l2: Pub, cfg: DeployConfig, l2Bridge: Address): Promise<void> {
  if (!cfg.l1) return;
  const l2v: GasTokenView = {
    address: await l2.readContract({ address: l2Bridge, abi: l2BridgeAbi, functionName: "gasTokenAddress" }),
    network: Number(await l2.readContract({ address: l2Bridge, abi: l2BridgeAbi, functionName: "gasTokenNetwork" })),
    metadata: await l2.readContract({ address: l2Bridge, abi: l2BridgeAbi, functionName: "gasTokenMetadata" }),
  };
  const l1v: GasTokenView = {
    address: await l1.readContract({ address: cfg.l1.aggchain, abi: aggchainAbi, functionName: "gasTokenAddress" }),
    network: Number(await l1.readContract({ address: cfg.l1.aggchain, abi: aggchainAbi, functionName: "gasTokenNetwork" })),
    metadata: await l1.readContract({ address: cfg.l1.bridge, abi: l1BridgeAbi, functionName: "getTokenMetadata", args: [l2v.address] }),
  };
  const diff = diffGasToken(l1v, l2v);
  if (diff.length > 0) throw new Error(`the L1 and L2 gas token differ:\n- ${diff.join("\n- ")}`);
}
