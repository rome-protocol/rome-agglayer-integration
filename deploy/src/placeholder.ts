// Deploys RomeGasPlaceholder to an L1 (Sepolia for the Rome test chain, Ethereum for Rubicon). A dry run is the
// default and sends nothing: deploying needs an explicit --send. The token has no supply, no mint
// and no owner, so nothing can be done with it afterwards except read it.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  encodeAbiParameters, encodeDeployData, encodeFunctionData, parseAbi,
  type Account, type Address, type Chain, type Hex, type PublicClient, type Transport, type WalletClient,
} from "viem";
import { loadPlaceholderRuntime, type Artifact } from "./artifacts.ts";
import { probeRome, refuseGasLimitForRomeCreation, treatAsRome } from "./rome-chain.ts";
import { hasCode } from "./code.ts";

type Pub = PublicClient<Transport, Chain>;
type Wallet = WalletClient<Transport, Chain, Account>;

export const PLACEHOLDER = { name: "Rome Gas Placeholder", symbol: "RGP", decimals: 18 } as const;

// What the L1 bridge reports for the token, and what the L2 bridge is initialised with.
export const PLACEHOLDER_METADATA: Hex = encodeAbiParameters(
  [{ type: "string" }, { type: "string" }, { type: "uint8" }],
  [PLACEHOLDER.name, PLACEHOLDER.symbol, PLACEHOLDER.decimals],
);

const tokenAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
]);
const l1BridgeAbi = parseAbi([
  "function getTokenMetadata(address token) view returns (bytes)",
  "function bridgeAsset(uint32 destinationNetwork, address destinationAddress, uint256 amount, address token, bool forceUpdateGlobalExitRoot, bytes permitData) payable",
]);

export interface PlaceholderOptions {
  dryRun: boolean;
  // The runtime the token on chain must have: contracts/pinned/RomeGasPlaceholder.runtime.hex (the RomeGasPlaceholder runtime) unless a test says otherwise.
  expectedRuntime?: Hex;
  outPath?: string;
  l1Bridge?: Address;
  gasLimit?: bigint;
  log: (line: string) => void;
}

export interface PlaceholderOutput {
  schema: 1;
  chainId: number;
  deployer: Address;
  address: Address;
  metadata: Hex;
  // The deploy transaction, when this run (or an earlier one on the same --out) sent it.
  txHash?: Hex;
}

export async function deployPlaceholder(pub: Pub, wallet: Wallet, art: Artifact, o: PlaceholderOptions): Promise<PlaceholderOutput | undefined> {
  const chainId = await pub.getChainId();
  // The placeholder lives on L1. On Rome it would be a token Rome itself created.
  // Refuses only when the node plainly answers as a Rome proxy: an L1 provider that answers an unknown method oddly must not block the L1 deploy.
  if ((await probeRome(pub)) === "rome") throw new Error(`chain ${chainId} is a Rome chain: the placeholder goes to the L1, not to Rome`);
  // The one rule of every CLI: no --gas-limit for a creation on a Rome chain (fail closed: a node that cannot be told counts as Rome), in a dry run too.
  if (o.gasLimit !== undefined) refuseGasLimitForRomeCreation("placeholder", chainId, o.gasLimit, await treatAsRome(pub));
  const deployer = wallet.account.address;
  // A fresh deploy must give the pinned RGP: the build handed in has that runtime, or nothing is sent (a dry run says so too).
  const expected = o.expectedRuntime ?? loadPlaceholderRuntime();
  if (art.deployedBytecode.toLowerCase() !== expected.toLowerCase()) {
    throw new Error("the built RomeGasPlaceholder is not the pinned runtime (contracts/pinned): build it with FOUNDRY_PROFILE=rgp forge build --contracts src/RomeGasPlaceholder.sol in contracts/");
  }

  const data = encodeDeployData({ abi: art.abi, bytecode: art.bytecode });
  if (o.dryRun) {
    const gas = await pub.estimateGas({ account: deployer, data }).catch(() => undefined);
    o.log(`placeholder: ${gas === undefined ? "gas not estimable" : `estimated gas ${gas}`}`);
    o.log(`metadata the L2 bridge must carry: ${PLACEHOLDER_METADATA}`);
    o.log("dry run: nothing was sent. Add --send to deploy.");
    return undefined;
  }

  let address: Address | undefined;
  let txHash: Hex | undefined;
  if (o.outPath && existsSync(o.outPath)) {
    const prev = JSON.parse(readFileSync(o.outPath, "utf8")) as PlaceholderOutput;
    if (prev.chainId !== chainId || prev.deployer.toLowerCase() !== deployer.toLowerCase()) {
      throw new Error(`${o.outPath} belongs to another chain or deployer; use a new --out`);
    }
    if (hasCode(await pub.getCode({ address: prev.address }))) {
      o.log("placeholder: already deployed, skipped");
      address = prev.address;
      txHash = prev.txHash;
    }
  }
  if (!address) {
    // "latest" only: the proxies and some providers reject the finalized and safe tags.
    const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode, ...(o.gasLimit === undefined ? {} : { gas: o.gasLimit }) });
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 600_000 });
    if (r.status !== "success" || !r.contractAddress) throw new Error(`placeholder deploy failed in ${hash}`);
    address = r.contractAddress;
    txHash = hash;
    o.log(`placeholder: gas used ${r.gasUsed}`);
  }

  await verifyPlaceholder(pub, address, expected, o.l1Bridge, { from: deployer, log: o.log });
  const out: PlaceholderOutput = { schema: 1, chainId, deployer, address, metadata: PLACEHOLDER_METADATA, ...(txHash ? { txHash } : {}) };
  if (o.outPath) {
    mkdirSync(dirname(o.outPath), { recursive: true });
    writeFileSync(o.outPath, `${JSON.stringify(out, null, 2)}\n`);
  }
  return out;
}

// Reads the deployed token back: the runtime is the pinned one (`expectedRuntime`, the committed RGP runtime), the supply is zero, and the L1 bridge reports
// the metadata the config carries. With an L1 bridge and a caller (`check`), the bridge is also asked by eth_call to bridge 1 RGP from that
// caller, which must revert: nobody holds RGP, so no exit of it can exist.
export async function verifyPlaceholder(pub: Pub, address: Address, expectedRuntime: Hex, l1Bridge?: Address, check?: { from: Address; log: (line: string) => void }): Promise<void> {
  const bad: string[] = [];
  const code = await pub.getCode({ address });
  if (!code || code.toLowerCase() !== expectedRuntime.toLowerCase()) bad.push("the code on chain is not the pinned RomeGasPlaceholder runtime");
  const rd = (functionName: "name" | "symbol" | "decimals" | "totalSupply") => pub.readContract({ address, abi: tokenAbi, functionName });
  if ((await rd("name")) !== PLACEHOLDER.name) bad.push("name");
  if ((await rd("symbol")) !== PLACEHOLDER.symbol) bad.push("symbol");
  if (Number(await rd("decimals")) !== PLACEHOLDER.decimals) bad.push("decimals");
  if ((await rd("totalSupply")) !== 0n) bad.push("total supply is not zero");
  if (l1Bridge) {
    const reported = await pub.readContract({ address: l1Bridge, abi: l1BridgeAbi, functionName: "getTokenMetadata", args: [address] });
    if (reported.toLowerCase() !== PLACEHOLDER_METADATA.toLowerCase()) bad.push(`the L1 bridge reports other metadata bytes: ${reported}`);
  }
  if (l1Bridge && check) {
    // destinationNetwork 1 (not the bridge's own network 0), to the caller itself, 1 unit of the placeholder, no permit.
    const data = encodeFunctionData({ abi: l1BridgeAbi, functionName: "bridgeAsset", args: [1, check.from, 1n, address, false, "0x"] });
    try {
      await pub.call({ account: check.from, to: l1Bridge, data });
      bad.push("bridgeAsset of 1 RGP on the L1 bridge did not revert: the placeholder must not be bridgeable");
    } catch (e) {
      const why = (e instanceof Error ? e.message : "").split("\n")[0] ?? "";
      // Only a revert counts: a failure of the transport says nothing about the bridge.
      if (/revert/i.test(why)) check.log(`bridgeAsset of 1 RGP on the L1 bridge: reverts (${why})`);
      else bad.push(`bridgeAsset of 1 RGP on the L1 bridge could not be checked: ${why}`);
    }
  }
  if (bad.length > 0) throw new Error(`placeholder verification failed:\n- ${bad.join("\n- ")}`);
}
