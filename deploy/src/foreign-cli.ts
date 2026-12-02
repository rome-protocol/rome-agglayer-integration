// Usage: node src/foreign-cli.ts <deploy|verify|rollback> --config <json> --env-file <path> --out <json> [--send]
// deploy and rollback are a dry run unless --send is given: they run every check, print the plan, the key's balance and the node's gas estimate
// for the next transaction, and send nothing. verify is read only and takes no --send.
// deploy sends ONE transaction a run (the factory, then each setting, the hand-over and, with --eth, begin, metadata and finish): later steps depend on
// the earlier ones and cannot be estimated until they exist. The dry run records the next transaction's exact payload (to, data, value), its hash and its estimate in the --out file.
// --send sends only that transaction: it refuses unless a fresh plan has the same payload hash and a fresh simulation succeeds (the node's estimate; when Rome's proxy refuses
// the estimate of a large call, --gas-limit counts only if an eth_call of the exact payload succeeds, and a failed eth_call always refuses; a creation on a Rome chain has no
// eth_call fallback at all and refuses --gas-limit: there an eth_call of a creation answers ok even when it would revert), and only if the key's balance
// covers its cost bound (the estimate, or --gas-limit) at the fee the send sets (maxFeePerGas of a type-2 send, gasPrice with --legacy-tx) plus 20%. Run it again, a dry run first, until it says nothing is left; then run verify. rollback is gated the same way.
// node src/foreign-cli.ts set-uri-base <https url> --config <json> --env-file <path> --out <json> [--send] [--gas-limit <n>] [--legacy-tx]
// [--gas-limit <n>] [--legacy-tx] [--expect-open-setup] [--eth]
// --registry-url <registry-raw-url>/<ref> --registry-chain-dir <dir> (both required by deploy and verify)
// REGISTRY_AUTH_TOKEN in the environment: a token that can read the registry repository
// deploy: the SPL adapter factory and the bridge-manager hand-over; with --eth, ETH as SPL too (a separate step). verify: read only, exits
// non-zero on any mismatch. rollback: the factory gives the role back to the admin. set-uri-base: the factory owner sets the base of the metadata
// uri: a dry run unless --send (the key is read from the env file in this process, never from a flag), then uriBase is read back.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createPublicClient, createWalletClient, defineChain, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadFactory } from "./artifacts.ts";
import { loadForeignEnv } from "./env.ts";
import {
  checkUriBase, deployForeign, loadForeignOutput, parseForeignConfig, readMetadataRent, readMintRent, readRegistryFactory, requireRegistryFlags, rollbackForeign, setUriBase, verifyForeign,
  type ForeignOptions,
} from "./foreign.ts";
import { redact, secretsFor } from "./redact.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    config: { type: "string" },
    "env-file": { type: "string" },
    out: { type: "string" },
    "gas-limit": { type: "string" },
    "legacy-tx": { type: "boolean", default: false },
    "expect-open-setup": { type: "boolean", default: false },
    eth: { type: "boolean", default: false },
    send: { type: "boolean", default: false },
    // The internal registry ref and chain folder the live ERC20SPLFactory is read from: required by deploy and verify, no default.
    "registry-url": { type: "string" },
    "registry-chain-dir": { type: "string" },
  },
});

// A client error can quote an RPC URL, which may carry a provider token: scrub it before printing.
let secrets: string[] = [];

async function main(): Promise<void> {
  const command = positionals[0];
  if (!["deploy", "verify", "rollback", "set-uri-base"].includes(command ?? "") || !values.config || !values["env-file"] || !values.out) {
    throw new Error("usage: <deploy|verify|rollback> --config <json> --env-file <path> --out <json>, or set-uri-base <https url> --config <json> --env-file <path> --out <json> [--send]");
  }
  // set-uri-base: the url is checked before any file is read, so a typo never gets as far as the key.
  if (command === "set-uri-base") {
    if (positionals.length !== 2) throw new Error("usage: set-uri-base <https url> --config <json> --env-file <path> --out <json> [--send]");
    checkUriBase(positionals[1] ?? "");
  } else if (values.send && command === "verify") {
    throw new Error("usage: verify is read only and takes no --send (deploy, rollback and set-uri-base send only with it)");
  }
  // Deploy and verify name the registry; stop before anything is read or sent when it is not named.
  const registry = command === "rollback" || command === "set-uri-base" ? undefined : requireRegistryFlags(values["registry-url"], values["registry-chain-dir"], process.env["REGISTRY_AUTH_TOKEN"]);
  const cfg = parseForeignConfig(JSON.parse(readFileSync(values.config, "utf8")));
  const env = loadForeignEnv(values["env-file"], command !== "verify");
  const key = env.privateKey ?? "";
  secrets = [...secretsFor(env.rpcUrl, key), ...secretsFor(env.solanaRpcUrl, key), ...(registry?.token ? [registry.token] : [])];
  const art = loadFactory();

  const probe = createPublicClient({ transport: http(env.rpcUrl) });
  const chain = defineChain({
    id: await probe.getChainId(),
    name: "target",
    nativeCurrency: { name: "gas", symbol: "GAS", decimals: 18 },
    rpcUrls: { default: { http: [env.rpcUrl] } },
  });
  const pub = createPublicClient({ chain, transport: http(env.rpcUrl) });
  const wallet = env.privateKey ? createWalletClient({ account: privateKeyToAccount(env.privateKey), chain, transport: http(env.rpcUrl) }) : undefined;
  const o: ForeignOptions = {
    log: (l) => console.log(l),
    outPath: values.out,
    legacyTx: values["legacy-tx"] === true,
    send: values.send === true,
    eth: values.eth === true,
    readRent: () => readMintRent(env.solanaRpcUrl),
    readMetadataRent: () => readMetadataRent(env.solanaRpcUrl, fetch, env.metadataCreateFee),
    readRegistryFactory: () => readRegistryFactory(registry?.url ?? "", registry?.chainDir ?? "", fetch, registry?.token),
    ...(values["gas-limit"] ? { gasLimit: BigInt(values["gas-limit"]) } : {}),
  };
  console.log(`${command} on chain ${chain.id}${wallet ? ` as ${wallet.account.address}` : ""}${command === "deploy" || command === "rollback" ? (values.send ? ": SENDING (--send)" : ": dry run (no --send)") : ""}`);

  if (command === "verify") {
    const rows = await verifyForeign(pub, cfg, loadForeignOutput(values.out), art, o, values["expect-open-setup"] === true);
    if (rows.some((r) => !r.ok)) throw new Error("verify failed: see the FAIL rows above");
    console.log("verify: every check matches");
    return;
  }
  if (!wallet) throw new Error("unreachable: a sending command always has a key");
  if (command === "set-uri-base") {
    const result = await setUriBase(pub, wallet, cfg, loadForeignOutput(values.out), art, o, positionals[1] ?? "", values.send === true);
    console.log(`set-uri-base: ${result}`);
    return;
  }
  if (command === "deploy") {
    // One transaction a run: the dry run plans and estimates the next one, --send sends exactly that one. Run again, a dry run first, for the step after it.
    const r = await deployForeign(pub, wallet, cfg, art, o);
    if (r.sent) console.log(`sent ${r.step}. That is one transaction of the sequence: run deploy again (a dry run first) for the next step.`);
    else if (!r.step) console.log(`done: nothing is left to send; the factory is ${r.out.factory}; run verify next. Record the address in the registry repository, never in this repo.`);
  } else {
    await rollbackForeign(pub, wallet, cfg, loadForeignOutput(values.out), art, o);
  }
}

main().catch((e: unknown) => {
  console.error(redact(e instanceof Error ? e.message : "failed", secrets));
  process.exit(1);
});
