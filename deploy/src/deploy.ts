// Deploys Polygon's sovereign-chain contracts, unchanged, onto a chain: ProxyAdmin, the bridge
// implementation (its constructor deploys the wrapped-token implementation and BridgeLib), the
// bridge proxy, the GER implementation and proxy, then initialises the bridge and hands the
// proxy admin to its owner. The order follows agglayer-contracts tools/deploySovereignTest, with
// the roles of tools/createSovereignGenesis. A run can be repeated: finished steps are skipped.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  encodeDeployData,
  encodeFunctionData,
  pad,
  parseAbi,
  type Abi,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from "viem";
import { AGGLAYER_CONTRACTS_PIN, type Artifact, type Artifacts } from "./artifacts.ts";
import { romeConfigErrors, type DeployConfig } from "./config.ts";
import { refuseGasLimitForRomeCreation, treatAsRome } from "./rome-chain.ts";
import { assertL1GasToken, readbackGasToken } from "./l1.ts";
import { hasCode } from "./code.ts";

export interface Options {
  dryRun: boolean;
  outPath?: string;
  gasLimit?: bigint;
  legacyTx: boolean;
  log: (line: string) => void;
}

export interface Output {
  schema: 1;
  chainId: number;
  deployer: Address;
  agglayerContracts: string;
  networkID: number;
  contracts: Record<string, Address>;
  gasUsed: Record<string, string>;
  // Transaction hash per step, for the record (absent in output files from before it was added).
  txs?: Record<string, string>;
  initialized: boolean;
  ownershipTransferred: boolean;
}

interface Executor {
  deploy(name: string, art: Artifact, args: unknown[]): Promise<Address>;
  write(name: string, to: Address, abi: Abi, fn: string, args: unknown[], isDone: () => Promise<boolean>, estimable?: boolean): Promise<void>;
}

type Pub = PublicClient<Transport, Chain>;
type Wallet = WalletClient<Transport, Chain, Account>;

const gasOf = (o: Options) => (o.gasLimit === undefined ? {} : { gas: o.gasLimit });

function realExecutor(pub: Pub, wallet: Wallet, o: Options, out: Output, persist: () => void): Executor {
  const fees = async () => (o.legacyTx ? { type: "legacy" as const, gasPrice: await pub.getGasPrice() } : {});
  const settle = async (name: string, hash: Hex) => {
    // "latest" only: the Rome proxy rejects the finalized and safe tags.
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 600_000 });
    if (r.status !== "success") throw new Error(`${name} reverted in ${hash}`);
    out.gasUsed[name] = r.gasUsed.toString();
    (out.txs ??= {})[name] = hash;
    o.log(`${name}: gas used ${r.gasUsed}`);
    return r;
  };
  return {
    async deploy(name, art, args) {
      const known = out.contracts[name];
      if (known && hasCode(await pub.getCode({ address: known }))) {
        o.log(`${name}: already deployed, skipped`);
        return known;
      }
      const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode, args, ...gasOf(o), ...(await fees()) });
      const r = await settle(name, hash);
      if (!r.contractAddress) throw new Error(`${name}: no contract address in the receipt`);
      out.contracts[name] = r.contractAddress;
      persist();
      return r.contractAddress;
    },
    async write(name, to, abi, fn, args, isDone) {
      if (await isDone()) {
        o.log(`${name}: already done, skipped`);
        return;
      }
      const hash = await wallet.writeContract({ address: to, abi, functionName: fn, args, ...gasOf(o), ...(await fees()) });
      await settle(name, hash);
      persist();
    },
  };
}

// Estimates only. Later steps need the earlier contracts, so each deployed contract is stood in
// by a placeholder address that holds its runtime code through a state override (a simulated
// CREATE would land on the deployer's current nonce address, so the real addresses cannot be used).
// The bridge initialiser is not estimated: a placeholder proxy has no implementation behind it, and
// the real one accepts only the account that deployed the implementation (an immutable).
function estimator(pub: Pub, deployer: Address, o: Options): Executor {
  const overrides: { address: Address; code?: Hex; stateDiff?: { slot: Hex; value: Hex }[] }[] = [];
  let total = 0n;
  const report = async (name: string, data: Hex, to?: Address) => {
    try {
      const gas = await pub.estimateGas({ account: deployer, data, ...(to ? { to } : {}), stateOverride: overrides });
      total += gas;
      o.log(`${name}: estimated gas ${gas} (running total ${total})`);
    } catch {
      o.log(`${name}: not estimable before the earlier steps exist on chain`);
    }
  };
  return {
    async deploy(name, art, args) {
      await report(name, encodeDeployData({ abi: art.abi, bytecode: art.bytecode, args }));
      const address = `0x${(0xd0000 + overrides.length).toString(16).padStart(40, "0")}` as Address;
      // ProxyAdmin keeps its owner in slot 0.
      const owner = name === "proxyAdmin" ? [{ slot: pad("0x00"), value: pad(deployer.toLowerCase() as Hex) }] : [];
      overrides.push({ address, code: art.deployedBytecode, stateDiff: owner });
      return address;
    },
    async write(name, to, abi, fn, args, _isDone, estimable = true) {
      if (!estimable) {
        o.log(`${name}: not estimated (the proxy placeholder has no implementation behind it); the real run reports its gas`);
        return;
      }
      await report(name, encodeFunctionData({ abi, functionName: fn, args }), to);
    },
  };
}

const wethAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);

// The contracts this script creates, in order.
const CREATIONS = ["proxyAdmin", "bridgeImplementation", "bridgeProxy", "gerImplementation", "gerProxy"] as const;

const ownerOf = (pub: Pub, proxyAdmin: Address, abi: Abi) =>
  pub.readContract({ address: proxyAdmin, abi, functionName: "owner" }) as Promise<Address>;

export async function deploySovereignBridge(
  pub: Pub,
  wallet: Wallet,
  cfg: DeployConfig,
  art: Artifacts,
  o: Options,
  l1?: Pub,
): Promise<Output> {
  const deployer = wallet.account.address;
  const chainId = await pub.getChainId();
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

  // The gas-token safety rules, on the chain id the RPC reports. Rome's native USDC must never
  // cross the bridge, so a Rome chain gets the placeholder and nothing else.
  // Asked of the node, not read from a list of ids; a node that does not say it is not Rome is treated as Rome (fail closed).
  const rome = await treatAsRome(pub);
  if (rome) {
    const errs = romeConfigErrors(cfg);
    if (errs.length > 0) throw new Error(`invalid config for a Rome chain:\n- ${errs.join("\n- ")}`);
  }
  // Before any gas is spent (a dry run too): the L1 token and aggchain must match the config.
  if (cfg.l1) {
    if (!l1) throw new Error("the config has l1 addresses: set L1_RPC_URL in the env file so the L1 gas token can be read");
    await assertL1GasToken(l1, cfg, rome);
    o.log("L1 gas token: metadata, supply and aggchain match the config");
  }

  let out: Output = {
    schema: 1, chainId, deployer, agglayerContracts: AGGLAYER_CONTRACTS_PIN, networkID: cfg.networkID,
    contracts: {}, gasUsed: {}, initialized: false, ownershipTransferred: false,
  };
  if (!o.dryRun && o.outPath && existsSync(o.outPath)) {
    const prev = JSON.parse(readFileSync(o.outPath, "utf8")) as Output;
    // The bridge only lets the account that deployed its implementation initialise it.
    if (prev.chainId !== chainId || !same(prev.deployer, deployer) || prev.networkID !== cfg.networkID) {
      throw new Error(`${o.outPath} belongs to another chain, deployer or networkID; use a new --out`);
    }
    out = prev;
  }
  const persist = () => {
    if (o.dryRun || !o.outPath) return;
    mkdirSync(dirname(o.outPath), { recursive: true });
    writeFileSync(o.outPath, `${JSON.stringify(out, null, 2)}\n`);
  };

  // A creation on a Rome chain takes no --gas-limit (the same rule as foreign.ts): refused before anything is sent, in a dry run too, when a creation is still to do.
  if (o.gasLimit !== undefined && rome) {
    for (const name of CREATIONS) {
      const known = out.contracts[name];
      if (known && hasCode(await pub.getCode({ address: known }))) continue;
      refuseGasLimitForRomeCreation(name, chainId, o.gasLimit, rome);
    }
  }

  const ex = o.dryRun ? estimator(pub, deployer, o) : realExecutor(pub, wallet, o, out, persist);
  const rd = (address: Address, abi: Abi, functionName: string) => pub.readContract({ address, abi, functionName });

  const proxyAdmin = await ex.deploy("proxyAdmin", art.proxyAdmin, []);
  const bridgeImpl = await ex.deploy("bridgeImplementation", art.bridge, []);
  const bridge = await ex.deploy("bridgeProxy", art.proxy, [bridgeImpl, proxyAdmin, "0x"]);
  const gerImpl = await ex.deploy("gerImplementation", art.ger, [bridge]);
  const gerInit = encodeFunctionData({ abi: art.ger.abi, functionName: "initialize", args: [cfg.gerUpdater, cfg.gerRemover] });
  const ger = await ex.deploy("gerProxy", art.proxy, [gerImpl, proxyAdmin, gerInit]);

  await ex.write(
    "bridgeInitialize", bridge, art.bridge.abi, "initialize",
    [
      cfg.networkID, cfg.gasToken.address, cfg.gasToken.network, ger,
      "0x0000000000000000000000000000000000000000", // no rollup manager on the L2 side
      cfg.gasToken.metadata, cfg.bridgeManager, cfg.sovereignWETH.address, cfg.sovereignWETH.isNotMintable,
      cfg.emergencyPauser, cfg.emergencyUnpauser, cfg.proxiedTokensAdmin,
    ],
    async () => out.initialized || Number(await rd(bridge, art.bridge.abi, "networkID")) !== 0,
    false,
  );
  out.initialized = !o.dryRun;

  if (!same(cfg.proxyAdminOwner, deployer)) {
    await ex.write(
      "proxyAdminTransferOwnership", proxyAdmin, art.proxyAdmin.abi, "transferOwnership", [cfg.proxyAdminOwner],
      async () => same(await ownerOf(pub, proxyAdmin, art.proxyAdmin.abi), cfg.proxyAdminOwner),
    );
    out.ownershipTransferred = !o.dryRun;
  }
  if (o.dryRun) return out;

  // What the bridge's constructor and initialiser created.
  out.contracts["tokenWrappedImplementation"] = (await rd(bridge, art.bridge.abi, "getWrappedTokenBridgeImplementation")) as Address;
  out.contracts["bridgeLib"] = (await rd(bridge, art.bridge.abi, "bridgeLib")) as Address;
  const weth = (await rd(bridge, art.bridge.abi, "WETHToken")) as Address;
  if (!same(weth, "0x0000000000000000000000000000000000000000")) out.contracts["wethToken"] = weth;
  persist();
  await verifyDeployment(pub, out, cfg, art, rome);
  if (cfg.l1 && l1) {
    await readbackGasToken(l1, pub, cfg, out.contracts["bridgeProxy"] as Address);
    o.log("L1 and L2 gas token address, network and metadata agree");
  }
  return out;
}

// Reads every role and wiring value back and compares it with the config.
export async function verifyDeployment(pub: Pub, out: Output, cfg: DeployConfig, art: Artifacts, rome = false): Promise<void> {
  const c = out.contracts as Record<string, Address>;
  const rd = (address: Address | undefined, abi: Abi, fn: string, args: unknown[] = []) => {
    if (!address) throw new Error(`no address for ${fn}`);
    return pub.readContract({ address, abi, functionName: fn, args });
  };
  const b = (fn: string) => rd(c["bridgeProxy"], art.bridge.abi, fn);
  const g = (fn: string) => rd(c["gerProxy"], art.ger.abi, fn);
  const pa = (fn: string, args: unknown[] = []) => rd(c["proxyAdmin"], art.proxyAdmin.abi, fn, args);
  const checks: [string, unknown, unknown][] = [
    ["networkID", Number(await b("networkID")), cfg.networkID],
    ["globalExitRootManager", await b("globalExitRootManager"), c["gerProxy"]],
    ["bridgeManager", await b("bridgeManager"), cfg.bridgeManager],
    ["emergencyBridgePauser", await b("emergencyBridgePauser"), cfg.emergencyPauser],
    ["emergencyBridgeUnpauser", await b("emergencyBridgeUnpauser"), cfg.emergencyUnpauser],
    ["getProxiedTokensManager", await b("getProxiedTokensManager"), cfg.proxiedTokensAdmin],
    ["gasTokenAddress", await b("gasTokenAddress"), cfg.gasToken.address],
    ["gasTokenNetwork", Number(await b("gasTokenNetwork")), cfg.gasToken.network],
    ["gasTokenMetadata", await b("gasTokenMetadata"), cfg.gasToken.metadata],
    ["globalExitRootUpdater", await g("globalExitRootUpdater"), cfg.gerUpdater],
    ["globalExitRootRemover", await g("globalExitRootRemover"), cfg.gerRemover],
    ["GER bridgeAddress", await g("bridgeAddress"), c["bridgeProxy"]],
    ["bridge implementation", await pa("getProxyImplementation", [c["bridgeProxy"]]), c["bridgeImplementation"]],
    ["GER implementation", await pa("getProxyImplementation", [c["gerProxy"]]), c["gerImplementation"]],
    ["bridge proxy admin", await pa("getProxyAdmin", [c["bridgeProxy"]]), c["proxyAdmin"]],
    ["GER proxy admin", await pa("getProxyAdmin", [c["gerProxy"]]), c["proxyAdmin"]],
    ["proxy admin owner", await pa("owner"), cfg.proxyAdminOwner],
  ];
  if (rome) {
    // The bridge deploys its own WETH, so ETH arrives as an ERC-20. And on Rome the bridge never
    // holds native coin: a native balance there is what would let ether leave at the wrong rate.
    const weth = (await b("WETHToken")) as Address;
    checks.push(["WETHToken is set", weth.toLowerCase() !== "0x0000000000000000000000000000000000000000", true]);
    const wethRead = (fn: "name" | "symbol" | "decimals") => pub.readContract({ address: weth, abi: wethAbi, functionName: fn });
    checks.push(["WETH name", await wethRead("name"), "Wrapped Ether"]);
    checks.push(["WETH symbol", await wethRead("symbol"), "WETH"]);
    checks.push(["WETH decimals", Number(await wethRead("decimals")), 18]);
    checks.push(["bridge native balance", (await pub.getBalance({ address: c["bridgeProxy"] as Address })).toString(), "0"]);
  }
  const bad = checks.filter(([, got, want]) => String(got).toLowerCase() !== String(want).toLowerCase());
  if (bad.length > 0) {
    throw new Error(`verification failed:\n${bad.map(([n, got, want]) => `- ${n}: got ${String(got)}, want ${String(want)}`).join("\n")}`);
  }
}
