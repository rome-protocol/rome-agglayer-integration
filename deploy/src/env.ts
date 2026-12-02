// Keys and the RPC URL come from an env file, never from flags or the config. Values are never
// printed: errors name the variable only.
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { isHex, type Hex } from "viem";

export interface DeployEnv {
  privateKey: Hex;
  rpcUrl: string;
  // Read-only L1 endpoint for the gas-token readback. Optional off Rome; the config decides.
  l1RpcUrl?: string;
}

function key(vars: Record<string, string | undefined>, name: string, path: string): Hex {
  const raw = (vars[name] ?? "").trim();
  const privateKey = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex;
  if (!isHex(privateKey, { strict: true }) || privateKey.length !== 66) {
    throw new Error(`${name} is missing or not a 32-byte hex key in ${path}`);
  }
  return privateKey;
}

function url(vars: Record<string, string | undefined>, name: string, path: string): string {
  const v = (vars[name] ?? "").trim();
  if (!v) throw new Error(`${name} is missing in ${path}`);
  return v;
}

export function loadEnvFile(path: string): DeployEnv {
  const vars = parseEnv(readFileSync(path, "utf8"));
  const env: DeployEnv = {
    privateKey: key(vars, "DEPLOYER_PRIVATE_KEY", path),
    rpcUrl: url(vars, "RPC_URL", path),
  };
  const l1 = (vars["L1_RPC_URL"] ?? "").trim();
  if (l1) env.l1RpcUrl = l1;
  return env;
}

// The placeholder token goes to L1 with its own dedicated deployer key, never the L2 key.
export function loadL1EnvFile(path: string): { privateKey: Hex; rpcUrl: string } {
  const vars = parseEnv(readFileSync(path, "utf8"));
  return { privateKey: key(vars, "L1_DEPLOYER_PRIVATE_KEY", path), rpcUrl: url(vars, "L1_RPC_URL", path) };
}

// The SPL adapter factory scripts: the Rome test chain key and RPC as above, and the Solana RPC that rent is
// read from. The key is only needed to send, so a read-only verify runs without one.
export interface ForeignEnv {
  privateKey?: Hex;
  rpcUrl: string;
  solanaRpcUrl: string;
  // What Metaplex charges as the create fee, in lamports: a setting (METADATA_CREATE_FEE_LAMPORTS), not a constant.
  // Absent: the default below, 10,000,000 (what the Metaplex programs on devnet and mainnet charge today).
  metadataCreateFee?: bigint;
  // Feature switches, off unless the env file says "on". ESCROW_ATA: gates `ensure-escrow`, the command that sends. PASS_THROUGH: gates `ensure-passthrough`, the command that sends. (`escrow-check`, `passthrough-check` and `verify` read only and read both kinds of account whatever they say.) HEADROOM_CHECK: prepare-erc20's u64 headroom check; its
  // threshold is the setting HEADROOM_DIVISOR (u64::MAX divided by it), with no default.
  escrowAta: boolean;
  passThrough: boolean;
  headroomDivisor?: bigint;
  // Where an origin network's totalSupply is read: ORIGIN_RPC_URL_<network id>.
  originRpcUrls: Record<number, string>;
}

function onOff(vars: Record<string, string | undefined>, name: string, path: string): boolean {
  const v = (vars[name] ?? "").trim().toLowerCase();
  if (v === "" || v === "off") return false;
  if (v === "on") return true;
  throw new Error(`${name} in ${path} must be "on" or "off"`);
}

export function loadForeignEnv(path: string, needKey: boolean): ForeignEnv {
  const vars = parseEnv(readFileSync(path, "utf8"));
  const env: ForeignEnv = { rpcUrl: url(vars, "RPC_URL", path), solanaRpcUrl: url(vars, "SOLANA_RPC_URL", path), escrowAta: onOff(vars, "ESCROW_ATA", path), passThrough: onOff(vars, "PASS_THROUGH", path), originRpcUrls: {} };
  if (onOff(vars, "HEADROOM_CHECK", path)) {
    const d = (vars["HEADROOM_DIVISOR"] ?? "").trim();
    if (!/^[1-9][0-9]*$/.test(d)) throw new Error(`HEADROOM_DIVISOR in ${path} must be a positive whole number when HEADROOM_CHECK is on (no default)`);
    env.headroomDivisor = BigInt(d);
  }
  for (const [k, v] of Object.entries(vars)) {
    const m = /^ORIGIN_RPC_URL_([0-9]+)$/.exec(k);
    if (m && (v ?? "").trim()) env.originRpcUrls[Number(m[1])] = (v ?? "").trim();
  }
  const fee = (vars["METADATA_CREATE_FEE_LAMPORTS"] ?? "").trim();
  if (fee) {
    if (!/^[0-9]+$/.test(fee)) throw new Error(`METADATA_CREATE_FEE_LAMPORTS in ${path} must be a whole number of lamports`);
    env.metadataCreateFee = BigInt(fee);
  }
  if (needKey || (vars["DEPLOYER_PRIVATE_KEY"] ?? "").trim()) env.privateKey = key(vars, "DEPLOYER_PRIVATE_KEY", path);
  return env;
}
