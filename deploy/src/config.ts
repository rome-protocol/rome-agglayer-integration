// The deploy parameters. networkID comes from the L1 registration, so it is always set by hand.
import { decodeAbiParameters, encodeAbiParameters, isAddress, type Address, type Hex } from "viem";

const ZERO: Address = "0x0000000000000000000000000000000000000000";

// Rome's native coin is USDC: it must never cross the AggLayer bridge. The gas token declared to the
// bridge is therefore a placeholder with no supply, never ether and never a real token (see
// deploy/README.md). Which chains are Rome chains is not a list of ids:
// rome-chain.ts asks the node.

export interface ParseOptions {
  // Whether the chain being deployed to is a Rome chain (rome-chain.ts treatAsRome of its client). The Rome rules apply to it.
  rome?: boolean;
}

export interface DeployConfig {
  networkID: number;
  gasToken: { address: Address; network: number; metadata: Hex };
  sovereignWETH: { address: Address; isNotMintable: boolean };
  bridgeManager: Address;
  gerUpdater: Address;
  gerRemover: Address;
  emergencyPauser: Address;
  emergencyUnpauser: Address;
  proxiedTokensAdmin: Address;
  proxyAdminOwner: Address;
  // The L1 contracts the gas-token readback reads: the L1 bridge and Rome's L1 aggchain (consensus).
  l1?: { bridge: Address; aggchain: Address };
}

type Obj = Record<string, unknown>;

// The rules for a Rome chain, on a parsed config. The deploy script runs them again on the chain id
// it reads from the RPC, so a config parsed without a chain id cannot get past them.
export function romeConfigErrors(cfg: DeployConfig): string[] {
  const errors: string[] = [];
  const g = cfg.gasToken;
  if (g.address.toLowerCase() === ZERO) {
    errors.push(
      "gasToken.address must not be ether on a Rome chain: the bridge would pay Rome's native USDC out one wei for one wei as ETH. Use the zero-supply placeholder token",
    );
  } else {
    const decimals = g.metadata === "0x" ? undefined : decodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], g.metadata)[2];
    if (decimals !== 18) {
      errors.push(`gasToken.metadata.decimals must be 18 on a Rome chain (got ${String(decimals)}): the placeholder is an 18-decimal token`);
    }
  }
  if (g.network !== 0) errors.push("gasToken.network must be 0 on a Rome chain (the placeholder is an L1 token)");
  // The bridge deploys its own WETH (AgglayerBridgeL2's "external token" case).
  if (cfg.sovereignWETH.address.toLowerCase() !== ZERO || cfg.sovereignWETH.isNotMintable) {
    errors.push("on a Rome chain sovereignWETH.address must be the zero address and isNotMintable false: the bridge deploys its own WETH");
  }
  if (!cfg.l1) errors.push("l1.bridge and l1.aggchain are required on a Rome chain, so the gas-token readback can run");
  return errors;
}

export function parseConfig(input: unknown, opts: ParseOptions = {}): DeployConfig {
  const errors: string[] = [];
  const rome = opts.rome === true;
  const raw = (input ?? {}) as Obj;
  const addr = (name: string, v: unknown, opts: { zeroOk?: boolean } = {}): Address => {
    if (typeof v !== "string" || !isAddress(v, { strict: false })) {
      errors.push(`${name} must be an address`);
      return ZERO;
    }
    if (v.toLowerCase() === ZERO && !opts.zeroOk) errors.push(`${name} must not be the zero address`);
    return v as Address;
  };

  const networkID = raw["networkID"];
  if (!Number.isInteger(networkID) || (networkID as number) <= 0 || (networkID as number) > 0xffffffff) {
    errors.push("networkID must be a positive integer (the id the L1 registration assigned)");
  }

  const gt = (raw["gasToken"] ?? {}) as Obj;
  const gasTokenAddress = addr("gasToken.address", gt["address"] ?? ZERO, { zeroOk: true });
  const gasTokenNetwork = Number(gt["network"] ?? 0);
  if (!Number.isInteger(gasTokenNetwork) || gasTokenNetwork < 0) errors.push("gasToken.network must be a non-negative integer");
  const isEther = gasTokenAddress.toLowerCase() === ZERO;
  let metadata: Hex = "0x";
  if (isEther) {
    if (gasTokenNetwork !== 0) errors.push("gasToken.network must be 0 when the gas token is ether");
  } else {
    const m = gt["metadata"] as Obj | undefined;
    if (!m || typeof m["name"] !== "string" || typeof m["symbol"] !== "string" || !Number.isInteger(m["decimals"])) {
      errors.push("gasToken.metadata needs name, symbol and decimals for an ERC-20 gas token");
    } else {
      metadata = encodeAbiParameters(
        [{ type: "string" }, { type: "string" }, { type: "uint8" }],
        [m["name"], m["symbol"], m["decimals"] as number],
      );
    }
  }

  const w = (raw["sovereignWETH"] ?? {}) as Obj;
  const wethAddress = addr("sovereignWETH.address", w["address"] ?? ZERO, { zeroOk: true });
  const wethNotMintable = w["isNotMintable"] === true;
  // The bridge reverts on these combinations (AgglayerBridgeL2.initialize); fail before spending gas.
  if (isEther && (wethAddress.toLowerCase() !== ZERO || wethNotMintable)) {
    errors.push("with ether as the gas token, sovereignWETH must be the zero address and mintable");
  }
  if (!isEther && wethAddress.toLowerCase() === ZERO && wethNotMintable) {
    errors.push("with no sovereignWETH address, isNotMintable must be false");
  }

  const l1Raw = raw["l1"] as Obj | undefined;
  let l1: DeployConfig["l1"];
  if (l1Raw !== undefined || rome) {
    // Both are needed on Rome, so the readback of the L1 and L2 gas token always runs.
    l1 = { bridge: addr("l1.bridge", l1Raw?.["bridge"]), aggchain: addr("l1.aggchain", l1Raw?.["aggchain"]) };
  }

  const emergencyManager = addr("emergencyManager", raw["emergencyManager"]);
  const unpauser = raw["emergencyUnpauser"] === undefined ? emergencyManager : addr("emergencyUnpauser", raw["emergencyUnpauser"]);
  const config: DeployConfig = {
    networkID: networkID as number,
    gasToken: { address: gasTokenAddress, network: gasTokenNetwork, metadata },
    sovereignWETH: { address: wethAddress, isNotMintable: wethNotMintable },
    bridgeManager: addr("bridgeManager", raw["bridgeManager"]),
    gerUpdater: addr("gerUpdater", raw["gerUpdater"]),
    gerRemover: addr("gerRemover", raw["gerRemover"] ?? ZERO, { zeroOk: true }),
    emergencyPauser: emergencyManager,
    emergencyUnpauser: unpauser,
    // 0xff..ff disables wrapped-token upgrades; the bridge rejects zero and its own address.
    proxiedTokensAdmin: addr("proxiedTokensAdmin", raw["proxiedTokensAdmin"]),
    proxyAdminOwner: addr("proxyAdminOwner", raw["proxyAdminOwner"]),
    ...(l1 ? { l1 } : {}),
  };
  if (rome && errors.length === 0) errors.push(...romeConfigErrors(config));
  if (errors.length > 0) throw new Error(`invalid config:\n- ${errors.join("\n- ")}`);
  return config;
}
