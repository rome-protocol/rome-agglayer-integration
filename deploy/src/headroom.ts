// The u64 headroom of an ERC-20 adapter: an SPL balance is a u64, so the origin token's whole supply, scaled to the SPL decimals, must fit well under u64::MAX. The threshold is
// u64::MAX divided by the HEADROOM_DIVISOR setting (no default), and the check is behind the HEADROOM_CHECK switch of the env file (default off).
import { createPublicClient, http, parseAbi, type Address } from "viem";
import { USER_AGENT } from "./foreign.ts";

export const U64_MAX = 2n ** 64n - 1n;

export interface Headroom {
  /** The origin supply in SPL base units (rounded up). */
  splSupply: bigint;
  /** u64::MAX divided by the divisor: a supply at or above it has too little headroom. */
  threshold: bigint;
  ok: boolean;
  /** How many times the supply fits in u64::MAX (rounded down). */
  multiple: bigint;
}

export function computeHeadroom(totalSupply: bigint, originDecimals: number, splDecimals: number, divisor: bigint): Headroom {
  if (divisor <= 0n) throw new Error("the headroom divisor must be positive");
  const num = totalSupply * 10n ** BigInt(splDecimals);
  const den = 10n ** BigInt(originDecimals);
  const splSupply = (num + den - 1n) / den;
  const threshold = U64_MAX / divisor;
  return { splSupply, threshold, ok: splSupply < threshold, multiple: splSupply === 0n ? U64_MAX : U64_MAX / splSupply };
}

export type SupplyReader = (network: number, asset: Address) => Promise<bigint>;

/** Reads `totalSupply` of the origin token on its own network, as the project (User-Agent). */
export function originSupplyReader(urls: Record<number, string>): SupplyReader {
  return async (network, asset) => {
    const url = urls[network];
    if (!url) throw new Error(`no origin RPC for network ${network}: set ORIGIN_RPC_URL_${network} in the env file`);
    const client = createPublicClient({ transport: http(url, { fetchOptions: { headers: { "user-agent": USER_AGENT } } }) });
    return (await client.readContract({ address: asset, abi: parseAbi(["function totalSupply() view returns (uint256)"]), functionName: "totalSupply" })) as bigint;
  };
}

/** Prints the headroom of a token and refuses a supply at or above the threshold unless `accept` (--accept-headroom) is given. A supply that cannot be read stops the run. */
export async function checkHeadroom(
  read: SupplyReader, spec: { originNetwork: number; originToken: Address; originDecimals: number; splDecimals: number }, label: string, divisor: bigint, accept: boolean, log: (l: string) => void,
): Promise<Headroom> {
  const supply = await read(spec.originNetwork, spec.originToken);
  const h = computeHeadroom(supply, spec.originDecimals, spec.splDecimals, divisor);
  log(`u64 headroom of ${label}: origin totalSupply ${supply} (${spec.originDecimals} decimals) is ${h.splSupply} at ${spec.splDecimals} SPL decimals; u64::MAX / ${divisor} = ${h.threshold}; u64::MAX holds the supply ${h.multiple} times`);
  if (h.ok) {
    log("headroom: ok");
    return h;
  }
  if (!accept) throw new Error(`${label}: the supply scaled to ${spec.splDecimals} SPL decimals (${h.splSupply}) is at or above u64::MAX / ${divisor} (${h.threshold}): a balance could overflow the SPL u64. Nothing is sent; add --accept-headroom only if this is accepted`);
  log("headroom: BELOW the threshold, accepted with --accept-headroom");
  return h;
}

export interface OriginMetadata {
  decimals: number;
  name: string;
  symbol: string;
}

export type MetadataReader = (network: number, asset: Address) => Promise<OriginMetadata>;

const metadataAbi = parseAbi(["function decimals() view returns (uint8)", "function name() view returns (string)", "function symbol() view returns (string)"]);

/** Reads `decimals`, `name` and `symbol` of the origin token on its own network, as the project (User-Agent). */
export function originMetadataReader(urls: Record<number, string>): MetadataReader {
  return async (network, asset) => {
    const url = urls[network];
    if (!url) throw new Error(`no origin RPC for network ${network}: set ORIGIN_RPC_URL_${network} in the env file`);
    const client = createPublicClient({ transport: http(url, { fetchOptions: { headers: { "user-agent": USER_AGENT } } }) });
    const read = (functionName: "decimals" | "name" | "symbol") => client.readContract({ address: asset, abi: metadataAbi, functionName });
    return { decimals: Number(await read("decimals")), name: String(await read("name")), symbol: String(await read("symbol")) };
  };
}

export interface OriginRow {
  check: string;
  got: string;
  want: string;
  ok: boolean;
}

/** The three origin rows of an asset. Its decimals, name and symbol on the origin chain equal the file's. */
export function originMetadataRows(origin: OriginMetadata, spec: { originDecimals: number; name: string; symbol: string }, label: string): OriginRow[] {
  const row = (what: string, got: string | number, want: string | number): OriginRow => ({ check: `the ${label} origin token's ${what} equals the tokens file's`, got: String(got), want: String(want), ok: got === want });
  return [row("decimals", origin.decimals, spec.originDecimals), row("name", origin.name, spec.name), row("symbol", origin.symbol, spec.symbol)];
}

export const printOriginRows = (rows: OriginRow[], log: (l: string) => void) => log(rows.map((x) => `${x.ok ? "ok  " : "FAIL"} ${x.check}: ${x.got}${x.ok ? "" : ` (want ${x.want})`}`).join("\n"));

/** Prints the origin rows of a token and refuses a mismatch with the tokens file. An origin that cannot be read stops the run. */
export async function checkOriginMetadata(
  read: MetadataReader, spec: { originNetwork: number; originToken: Address; originDecimals: number; name: string; symbol: string }, label: string, log: (l: string) => void,
): Promise<OriginRow[]> {
  const rows = originMetadataRows(await read(spec.originNetwork, spec.originToken), spec, label);
  printOriginRows(rows, log);
  if (rows.some((x) => !x.ok)) throw new Error(`${label}: the origin token's decimals, name or symbol differs from the tokens file (see the rows above). Nothing is sent; fix the tokens file or check the token`);
  return rows;
}
