// Usage: node src/placeholder-cli.ts --env-file <path> [--send] [--out <json>] [--l1-bridge <address>]
// [--gas-limit <n>]
// A dry run unless --send is given. The env file carries L1_DEPLOYER_PRIVATE_KEY (a dedicated L1
// deployer key) and L1_RPC_URL.
import { parseArgs } from "node:util";
import { createPublicClient, createWalletClient, defineChain, http, isAddress, type Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { defaultPinnedPlaceholderPath, loadPlaceholder } from "./artifacts.ts";
import { loadL1EnvFile } from "./env.ts";
import { deployPlaceholder } from "./placeholder.ts";
import { redact, secretsFor } from "./redact.ts";

const { values } = parseArgs({
  options: {
    "env-file": { type: "string" },
    send: { type: "boolean", default: false },
    out: { type: "string" },
    "l1-bridge": { type: "string" },
    "gas-limit": { type: "string" },
  },
});

let secrets: string[] = [];

async function main(): Promise<void> {
  if (!values["env-file"]) throw new Error("usage: --env-file <path> [--send] [--out <json>] [--l1-bridge <address>]");
  const dryRun = values.send !== true;
  if (!dryRun && !values.out) throw new Error("--out <json> is required with --send");
  const l1Bridge = values["l1-bridge"];
  if (l1Bridge !== undefined && !isAddress(l1Bridge, { strict: false })) throw new Error("--l1-bridge must be an address");
  const env = loadL1EnvFile(values["env-file"]);
  secrets = secretsFor(env.rpcUrl, env.privateKey);
  // The pinned build (FOUNDRY_PROFILE=rgp, contracts/out-rgp): the one whose runtime is the RomeGasPlaceholder runtime.
  let art: ReturnType<typeof loadPlaceholder>;
  try {
    art = loadPlaceholder(defaultPinnedPlaceholderPath());
  } catch {
    throw new Error("the pinned RomeGasPlaceholder build is missing: run FOUNDRY_PROFILE=rgp forge build --contracts src/RomeGasPlaceholder.sol in contracts/ first");
  }

  const probe = createPublicClient({ transport: http(env.rpcUrl) });
  const chain = defineChain({
    id: await probe.getChainId(),
    name: "l1",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [env.rpcUrl] } },
  });
  const account = privateKeyToAccount(env.privateKey);
  const pub = createPublicClient({ chain, transport: http(env.rpcUrl) });
  const wallet = createWalletClient({ account, chain, transport: http(env.rpcUrl) });
  console.log(`${dryRun ? "dry run on" : "deploying to"} chain ${chain.id} as ${account.address}`);

  const out = await deployPlaceholder(pub, wallet, art, {
    dryRun,
    log: (l) => console.log(l),
    ...(values.out ? { outPath: values.out } : {}),
    ...(l1Bridge ? { l1Bridge: l1Bridge as Address } : {}),
    ...(values["gas-limit"] ? { gasLimit: BigInt(values["gas-limit"]) } : {}),
  });
  if (out) console.log(`done: ${JSON.stringify({ address: out.address, metadata: out.metadata }, null, 2)}\nset gasToken.address in the deploy config to this address`);
}

main().catch((e: unknown) => {
  console.error(redact(e instanceof Error ? e.message : "failed", secrets));
  process.exit(1);
});
