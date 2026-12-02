// Usage: node src/cli.ts --config <json> --env-file <path> [--out <json>] [--dry-run]
// [--gas-limit <n>] [--legacy-tx]
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createPublicClient, createWalletClient, defineChain, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadArtifacts, sizes } from "./artifacts.ts";
import { parseConfig } from "./config.ts";
import { deploySovereignBridge } from "./deploy.ts";
import { loadEnvFile } from "./env.ts";
import { redact, secretsFor } from "./redact.ts";
import { treatAsRome } from "./rome-chain.ts";

const { values } = parseArgs({
  options: {
    config: { type: "string" },
    "env-file": { type: "string" },
    out: { type: "string" },
    "dry-run": { type: "boolean", default: false },
    "gas-limit": { type: "string" },
    "legacy-tx": { type: "boolean", default: false },
  },
});

// A client error can quote the RPC URL, which may carry a provider token: scrub it before printing.
let secrets: string[] = [];

async function main(): Promise<void> {
  if (!values.config || !values["env-file"]) throw new Error("usage: --config <json> --env-file <path> [--out <json>] [--dry-run]");
  const dryRun = values["dry-run"] === true;
  if (!dryRun && !values.out) throw new Error("--out <json> is required unless --dry-run");
  const rawConfig: unknown = JSON.parse(readFileSync(values.config, "utf8"));
  const env = loadEnvFile(values["env-file"]);
  secrets = [...secretsFor(env.rpcUrl, env.privateKey), ...(env.l1RpcUrl ? secretsFor(env.l1RpcUrl, env.privateKey) : [])];
  const artifacts = loadArtifacts();
  console.log("sizes (bytes):", JSON.stringify(sizes(artifacts)));

  const probe = createPublicClient({ transport: http(env.rpcUrl) });
  const chain = defineChain({
    id: await probe.getChainId(),
    name: "target",
    nativeCurrency: { name: "gas", symbol: "GAS", decimals: 18 },
    rpcUrls: { default: { http: [env.rpcUrl] } },
  });
  const pub = createPublicClient({ chain, transport: http(env.rpcUrl) });
  // The Rome rules (no ether, no real token, no native balance) follow what the node says it is, not a list of ids; a node that does not say it is not Rome is treated as Rome.
  const cfg = parseConfig(rawConfig, { rome: await treatAsRome(pub) });
  const account = privateKeyToAccount(env.privateKey);
  const wallet = createWalletClient({ account, chain, transport: http(env.rpcUrl) });
  console.log(`${dryRun ? "dry run on" : "deploying to"} chain ${chain.id} as ${account.address}`);

  let l1: Parameters<typeof deploySovereignBridge>[5];
  if (env.l1RpcUrl) {
    const l1probe = createPublicClient({ transport: http(env.l1RpcUrl) });
    const l1Chain = defineChain({
      id: await l1probe.getChainId(),
      name: "l1",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: { default: { http: [env.l1RpcUrl] } },
    });
    l1 = createPublicClient({ chain: l1Chain, transport: http(env.l1RpcUrl) });
  }

  const out = await deploySovereignBridge(pub, wallet, cfg, artifacts, {
    dryRun,
    legacyTx: values["legacy-tx"] === true,
    log: (l) => console.log(l),
    ...(values.out ? { outPath: values.out } : {}),
    ...(values["gas-limit"] ? { gasLimit: BigInt(values["gas-limit"]) } : {}),
  }, l1);
  if (!dryRun) console.log(`done: addresses in ${values.out}\n${JSON.stringify(out.contracts, null, 2)}`);
}

main().catch((e: unknown) => {
  const message = e instanceof Error ? e.message : "failed";
  console.error(redact(message, secrets));
  process.exit(1);
});
