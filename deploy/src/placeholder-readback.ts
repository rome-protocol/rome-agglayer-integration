// The readback CLI: the unpause readback. It runs the placeholder's reads once, before
// `deactivateEmergencyState`, and exits non-zero on any deviation: P1 (the placeholder's supply is 0 and its code is the built one, on the L1), P2 (the bridge's native balance is
// the recorded baseline: a known stuck amount is the baseline, any other amount is a deviation), P3 (the gas key has no local balance and no mapping), P4 (the gas slot as
// deployed). With a from-block it also scans the bridge's BridgeEvent and ClaimEvent for the gas key above zero. A read that fails is a deviation: the bridge is not unpaused on
// a guess. Reads only: no key, no send. The RPC URLs come from the environment (they carry tokens), never from a flag or the config, and nothing prints them.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  createPublicClient, encodePacked, http, isAddress, keccak256, parseAbi,
  type Address, type Chain, type Hex, type PublicClient, type Transport,
} from "viem";
import { parseLogWindow, readLogsInWindows } from "./log-window.ts";

type Pub = PublicClient<Transport, Chain>;

export interface ReadbackConfig {
  romeNetworkId: number;
  mode: "l1" | "outpost";
  bridge: Address;
  // The placeholder token on the L1 (mode l1), or the outpost's token X on Rome.
  placeholder: Address;
  weth: Address;
  codeHash?: Hex;
  bridgeBalanceBaseline: bigint;
}
export interface Readback { ok: boolean; deviations: string[] }

const ZERO: Address = "0x0000000000000000000000000000000000000000";
const tokenAbi = parseAbi(["function totalSupply() view returns (uint256)"]);
const bridgeAbi = parseAbi([
  "function localBalanceTree(bytes32) view returns (uint256)",
  "function tokenInfoToWrappedToken(bytes32) view returns (address)",
  "function gasTokenNetwork() view returns (uint32)",
  "function gasTokenAddress() view returns (address)",
  "function WETHToken() view returns (address)",
]);
const eventsAbi = parseAbi([
  "event BridgeEvent(uint8 leafType, uint32 originNetwork, address originAddress, uint32 destinationNetwork, address destinationAddress, uint256 amount, bytes metadata, uint32 depositCount)",
  "event ClaimEvent(uint256 globalIndex, uint32 originNetwork, address originAddress, address destinationAddress, uint256 amount)",
]);

export function parseReadbackConfig(input: unknown): ReadbackConfig {
  const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const addr = (name: string): Address => {
    const v = raw[name];
    if (typeof v !== "string" || !isAddress(v, { strict: false })) throw new Error(`${name} must be an address`);
    return v.toLowerCase() as Address;
  };
  const id = raw["romeNetworkId"];
  if (!Number.isInteger(id) || (id as number) <= 0) throw new Error("romeNetworkId must be the rollup id, a positive integer");
  const mode = raw["mode"];
  if (mode !== "l1" && mode !== "outpost") throw new Error('mode must be "l1" or "outpost"');
  const hash = raw["codeHash"];
  if (mode === "l1" && (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash))) throw new Error("codeHash must be the keccak256 of the built placeholder's code");
  const base = raw["bridgeBalanceBaseline"];
  if (base !== undefined && (typeof base !== "string" || !/^\d+$/.test(base))) throw new Error("bridgeBalanceBaseline must be a whole number of wei as a string");
  return {
    romeNetworkId: id as number,
    mode,
    bridge: addr("bridge"),
    placeholder: addr("placeholder"),
    weth: addr("weth"),
    ...(mode === "l1" ? { codeHash: (hash as string).toLowerCase() as Hex } : {}),
    bridgeBalanceBaseline: base === undefined ? 0n : BigInt(base as string),
  };
}

export async function readbackPlaceholder(l1: Pub, rome: Pub, cfg: ReadbackConfig, o: { fromBlock?: undefined } | { fromBlock: bigint; logWindow: bigint } = {}): Promise<Readback> {
  const bad: string[] = [];
  const gasNetwork = cfg.mode === "l1" ? 0 : cfg.romeNetworkId;
  const gasKey = keccak256(encodePacked(["uint32", "address"], [gasNetwork, cfg.placeholder]));

  if (cfg.mode === "l1") {
    try {
      if ((await l1.readContract({ address: cfg.placeholder, abi: tokenAbi, functionName: "totalSupply" })) !== 0n) bad.push("P1: the placeholder's supply is not 0");
      const code = await l1.getCode({ address: cfg.placeholder });
      if (!code || keccak256(code) !== cfg.codeHash) bad.push("P1: the placeholder's code is not the built one (code hash differs)");
    } catch {
      bad.push("P1: the placeholder on the L1 could not be read");
    }
  }

  try {
    const read = <N extends "localBalanceTree" | "tokenInfoToWrappedToken" | "gasTokenNetwork" | "gasTokenAddress" | "WETHToken">(functionName: N, args?: readonly [Hex]) =>
      rome.readContract({ address: cfg.bridge, abi: bridgeAbi, functionName, ...(args ? { args } : {}) } as never) as Promise<unknown>;
    const balance = await rome.getBalance({ address: cfg.bridge });
    if (balance !== cfg.bridgeBalanceBaseline) bad.push(`P2: the bridge's native balance is ${balance} wei, the recorded baseline is ${cfg.bridgeBalanceBaseline}`);
    if ((await read("localBalanceTree", [gasKey])) !== 0n) bad.push("P3: the gas key has a local balance");
    if (String(await read("tokenInfoToWrappedToken", [gasKey])).toLowerCase() !== ZERO) bad.push("P3: the gas key has a mapping");
    const net = Number(await read("gasTokenNetwork"));
    const token = String(await read("gasTokenAddress")).toLowerCase();
    const weth = String(await read("WETHToken")).toLowerCase();
    if (net !== gasNetwork || token !== cfg.placeholder || weth !== cfg.weth) bad.push("P4: the gas slot is not as deployed (gasTokenNetwork, gasTokenAddress or WETHToken)");
    // The token X has no code on Rome, for ever.
    if (cfg.mode === "outpost") {
      const code = await rome.getCode({ address: cfg.placeholder });
      if (code && code !== "0x") bad.push("P4: the outpost token X has code on Rome");
    }
    if (o.fromBlock !== undefined) {
      const logs = (await readLogsInWindows((fromBlock, toBlock) => rome.getLogs({ address: cfg.bridge, events: eventsAbi, fromBlock, toBlock }), o.fromBlock, await rome.getBlockNumber(), o.logWindow)) as unknown as { eventName: string; args: { originNetwork: number; originAddress: string; amount: bigint } }[];
      for (const l of logs) {
        if (l.args.originNetwork === gasNetwork && l.args.originAddress.toLowerCase() === cfg.placeholder && l.args.amount > 0n) {
          bad.push(`${l.eventName} with the gas key as origin and an amount above 0 (${l.eventName === "BridgeEvent" ? "stop the AggSender and pause" : "a GER Ethereum does not know"})`);
        }
      }
    }
  } catch {
    bad.push("P2 to P4: the bridge on Rome could not be read");
  }
  return { ok: bad.length === 0, deviations: bad };
}

export interface ReadbackDeps {
  readFile: (path: string) => string;
  log: (line: string) => void;
  clients: (env: Record<string, string | undefined>) => { l1: Pub; rome: Pub };
}

/** Exit codes: 0 nothing deviates, 1 a deviation (do not unpause), 2 it could not run (usage, config or environment). */
export async function runReadback(argv: string[], env: Record<string, string | undefined>, deps: ReadbackDeps): Promise<number> {
  const { values } = parseArgs({ args: argv, options: { config: { type: "string" }, "from-block": { type: "string" }, "log-window": { type: "string" } } });
  if (!values.config) {
    deps.log("usage: --config <json> [--from-block <n> --log-window <blocks>]; ROME_RPC_URL and L1_RPC_URL in the environment");
    return 2;
  }
  let cfg: ReadbackConfig;
  try {
    cfg = parseReadbackConfig(JSON.parse(deps.readFile(values.config)));
  } catch (e) {
    // The config's own validation message names a field, never a value; a JSON syntax error is replaced by a fixed text.
    deps.log(`the config is not usable: ${e instanceof SyntaxError ? "not JSON" : e instanceof Error ? e.message : "unreadable"}`);
    return 2;
  }
  for (const name of ["ROME_RPC_URL", "L1_RPC_URL"]) {
    if (!env[name]?.trim()) {
      deps.log(`${name} is required in the environment`);
      return 2;
    }
  }
  const from = values["from-block"];
  if (from !== undefined && !/^\d+$/.test(from)) {
    deps.log("--from-block must be a block number");
    return 2;
  }
  let logWindow: bigint | undefined;
  if (from !== undefined) {
    try {
      logWindow = parseLogWindow(values["log-window"]);
    } catch (e) {
      deps.log(`${e instanceof Error ? e.message : "bad --log-window"} (needed with --from-block)`);
      return 2;
    }
  }
  const { l1, rome } = deps.clients(env);
  const r = await readbackPlaceholder(l1, rome, cfg, from === undefined || logWindow === undefined ? {} : { fromBlock: BigInt(from), logWindow });
  for (const d of r.deviations) deps.log(`DEVIATION ${d}`);
  deps.log(r.ok ? "placeholder readback: P1 to P4 hold, exit 0" : "placeholder readback: deviation, exit 1: the bridge stays paused");
  return r.ok ? 0 : 1;
}

export function realClients(env: Record<string, string | undefined>): { l1: Pub; rome: Pub } {
  return {
    l1: createPublicClient({ transport: http(env["L1_RPC_URL"]!.trim()) }) as unknown as Pub,
    rome: createPublicClient({ transport: http(env["ROME_RPC_URL"]!.trim()) }) as unknown as Pub,
  };
}
export const realDeps = (): ReadbackDeps => ({ readFile: (p) => readFileSync(p, "utf8"), log: (l) => console.log(l), clients: realClients });
