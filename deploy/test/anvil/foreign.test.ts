// The foreign-token scripts end to end on a local anvil: the real compiled bridge (deployed by the 2a script), our
// SplAdapterFactory, and doubles for the Rome precompiles and Rome's SPL factory (the contracts' own test
// doubles, etched at the precompile addresses). deploy, verify, a repeat, rollback, deploy again. The
// Solana RPC is a small local server that answers the rent call. Nothing is deployed anywhere real.
import { spawn } from "node:child_process";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, defineChain, http, parseAbi, type Abi, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadArtifacts, loadFactory, loadPlaceholder } from "../../src/artifacts.ts";
import { deploySovereignBridge } from "../../src/deploy.ts";
import { deployForeign, parseForeignConfig, type ForeignOutput } from "../../src/foreign.ts";
import { startAnvil, type Anvil } from "../helpers/anvil.ts";

const HELPER = "0xff00000000000000000000000000000000000009";
const SPL_CACHED = "0xff00000000000000000000000000000000000005";
const SYSTEM_PROGRAM = "0xff00000000000000000000000000000000000007";
const CPI = "0xff00000000000000000000000000000000000008";
const RENT = 1_066_800; // today's devnet rent of an 82-byte mint, not the factory's built-in default
const META_PRICE = 5_000; // lamports per byte the chain answers for the metadata sizes: not devnet's 5,080 behind the factory's built-in default
// What CreateMetadataAccountV3 takes from the payer: rent(607) + 10,000,000 = 3,675,000 + 10,000,000. The factory's built-in default is 13,733,800.
const META_RENT = (128 + 607) * META_PRICE + 10_000_000;
const deployDir = new URL("../..", import.meta.url).pathname;

let anvil: Anvil;
let solana: Server;
let registry: Server;
let registryUrl = "";
let dir: string;
let bridge: Address;
const keys = Object.fromEntries(["deployer", "updater", "admin", "worker"].map((n) => [n, generatePrivateKey()])) as Record<string, Hex>;
const who = (n: string) => privateKeyToAccount(keys[n] as Hex);
const secret = (n: string) => (keys[n] as Hex).slice(2);
const mockArtifact = (name: string) => {
  const j = JSON.parse(readFileSync(new URL(`../../../contracts/out/RomeMocks.sol/${name}.json`, import.meta.url), "utf8")) as { abi: Abi; bytecode: { object: Hex }; deployedBytecode: { object: Hex } };
  return { abi: j.abi, bytecode: j.bytecode.object, code: j.deployedBytecode.object };
};

// The Solana RPC double: the rent of an 82-byte mint, or of a 607-byte account (the metadata account), by the size asked for.
function solanaAnswers(mintRent: number, metadataPrice: number) {
  return (req: IncomingMessage, res: ServerResponse) => {
    let body = "";
    req.on("data", (d: Buffer) => (body += d.toString()));
    req.on("end", () => {
      const bytes = (JSON.parse(body) as { params: number[] }).params[0];
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: bytes === 607 ? (128 + bytes) * metadataPrice : mintRent }));
    });
  };
}

function cli(args: string[]): Promise<{ status: number | null; text: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["src/foreign-cli.ts", ...args], { cwd: deployDir });
    let text = "";
    child.stdout.on("data", (d: Buffer) => (text += d.toString()));
    child.stderr.on("data", (d: Buffer) => (text += d.toString()));
    child.on("close", (status) => {
      for (const n of Object.keys(keys)) expect(text).not.toContain(secret(n));
      expect(text).not.toContain("SOLANATOKEN");
      resolve({ status, text });
    });
  });
}

// deploy --send sends one transaction a run, and only the one a dry run recorded: run it until it says nothing is left, as a deployer does (a dry run first, which sends nothing,
// then the send of the transaction it recorded).
async function cliAll(args: string[]): Promise<{ status: number | null; text: string }> {
  let text = "";
  const dryArgs = args.filter((x) => x !== "--send");
  for (let i = 0; i < 12; i++) {
    const d = await cli(dryArgs);
    text += d.text;
    if (d.status !== 0 || /nothing is left to send/.test(d.text)) return { status: d.status, text };
    const r = await cli(args);
    text += r.text;
    if (r.status !== 0 || /nothing is left to send/.test(r.text)) return { status: r.status, text };
  }
  throw new Error("deploy did not finish in 12 runs");
}

beforeAll(async () => {
  // The factory carries the adapter's creation code: its runtime (about 45,000 bytes) is over EIP-170's 24,576 bytes, so anvil is told to allow it.
  anvil = await startAnvil(31337, ["--code-size-limit", "50000"]);
  solana = createServer(solanaAnswers(RENT, META_PRICE));
  await new Promise<void>((r) => solana.listen(0, "127.0.0.1", r));
  const solanaUrl = `http://127.0.0.1:${(solana.address() as { port: number }).port}/SOLANATOKEN`;
  dir = mkdtempSync(join(tmpdir(), "agglayer-foreign-"));
  const raw = createPublicClient({ transport: http(anvil.url) });
  for (const n of Object.keys(keys)) await raw.request({ method: "anvil_setBalance" as never, params: [who(n).address, "0x56bc75e2d63100000"] as never });
  // The Rome precompiles are doubles at their addresses; the mock's rent matches the chain's.
  await raw.request({ method: "anvil_setCode" as never, params: [HELPER, mockArtifact("MockHelper").code] as never });
  await raw.request({ method: "anvil_setCode" as never, params: [SPL_CACHED, mockArtifact("MockSplCached").code] as never });
  await raw.request({ method: "anvil_setCode" as never, params: [SYSTEM_PROGRAM, mockArtifact("MockSystemProgram").code] as never });
  await raw.request({ method: "anvil_setCode" as never, params: [CPI, mockArtifact("MockCpi").code] as never });

  const chain = defineChain({ id: 31337, name: "anvil", nativeCurrency: { name: "g", symbol: "G", decimals: 18 }, rpcUrls: { default: { http: [anvil.url] } } });
  const pub = createPublicClient({ chain, transport: http(anvil.url) });
  const wallet = (n: string) => createWalletClient({ account: who(n), chain, transport: http(anvil.url) });
  const wait = (hash: Hex) => pub.waitForTransactionReceipt({ hash });
  await wait(await wallet("admin").writeContract({ address: HELPER, abi: parseAbi(["function setRent(uint64)"]), functionName: "setRent", args: [BigInt(RENT)] }));
  await wait(await wallet("admin").writeContract({ address: CPI, abi: parseAbi(["function setMetadataRent(uint64)"]), functionName: "setMetadataRent", args: [BigInt(META_RENT)] }));
  const rome = mockArtifact("MockRomeSplFactory");
  const romeSplFactory = (await wait(await wallet("admin").deployContract({ abi: rome.abi, bytecode: rome.bytecode }))).contractAddress as Address;
  // The registry is a local server whose contracts.json lists the mock as the chain's live ERC20SPLFactory.
  registry = createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url !== "/chains/anvil/contracts.json") { res.statusCode = 404; res.end("{}"); return; }
    res.end(JSON.stringify([{ name: "ERC20SPLFactory", versions: [{ status: "live", address: romeSplFactory }] }]));
  });
  await new Promise<void>((r) => registry.listen(0, "127.0.0.1", r));
  registryUrl = `http://127.0.0.1:${(registry.address() as { port: number }).port}`;

  // The real compiled bridge, with the placeholder as its gas token so it deploys its own WETH, and the admin as its manager.
  const ph = loadPlaceholder();
  const placeholder = (await wait(await wallet("deployer").deployContract({ abi: ph.abi, bytecode: ph.bytecode }))).contractAddress as Address;
  const cfg = {
    networkID: 7,
    gasToken: { address: placeholder, network: 0, metadata: "0x" as Hex },
    sovereignWETH: { address: "0x0000000000000000000000000000000000000000" as Address, isNotMintable: false },
    bridgeManager: who("admin").address, gerUpdater: who("updater").address, gerRemover: who("admin").address,
    emergencyPauser: who("admin").address, emergencyUnpauser: who("admin").address,
    proxiedTokensAdmin: who("admin").address, proxyAdminOwner: who("admin").address,
  };
  const { encodeAbiParameters } = await import("viem");
  cfg.gasToken.metadata = encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], ["Rome Gas Placeholder", "RGP", 18]);
  const out = await deploySovereignBridge(pub, wallet("deployer") as never, cfg, loadArtifacts(), { dryRun: false, legacyTx: false, log: () => undefined });
  bridge = out.contracts["bridgeProxy"] as Address;

  writeFileSync(join(dir, "env"), `DEPLOYER_PRIVATE_KEY=${secret("admin")}\nRPC_URL=${anvil.url}\nSOLANA_RPC_URL=${solanaUrl}\n`);
  writeFileSync(join(dir, "env-ro"), `RPC_URL=${anvil.url}\nSOLANA_RPC_URL=${solanaUrl}\n`);
  writeFileSync(join(dir, "cfg.json"), JSON.stringify({ bridge, romeSplFactory, admin: who("admin").address }));
});
afterAll(() => {
  anvil?.stop();
  solana?.close();
  registry?.close();
});

describe("the factory deploy commands on anvil", () => {
  const a = (command: string, env = "env", ...extra: string[]) => ["--config", join(dir, "cfg.json"), "--env-file", join(dir, env), "--out", join(dir, "out.json"), "--registry-url", registryUrl, "--registry-chain-dir", "anvil"].reduce<string[]>((acc, x) => acc.concat(x), [command, ...extra]);
  const pub = () => createPublicClient({ transport: http(anvil.url) });
  const bridgeAbi = parseAbi(["function bridgeManager() view returns (address)", "function WETHToken() view returns (address)"]);
  const manager = () => pub().readContract({ address: bridge, abi: bridgeAbi, functionName: "bridgeManager" });
  const nonce = () => pub().getTransactionCount({ address: who("admin").address });
  const fArt = loadFactory();
  const factoryAddress = () => (JSON.parse(readFileSync(join(dir, "out.json"), "utf8")) as ForeignOutput).factory as Address;

  it("a deploy against a registry that cannot be read stops before sending anything", async () => {
    const before = await nonce();
    const r = await cli(a("deploy", "env", "--send").slice(0, -1).concat("elsewhere")); // the last flag is the registry directory
    expect(r.status).not.toBe(0);
    expect(r.text).toMatch(/registry answered 404/);
    expect(await nonce()).toBe(before);
  });

  it("deploy and rollback without --send are a dry run: the plan, the balance and the estimates are printed, and nothing is sent", async () => {
    const before = await nonce();
    const d = await cli(a("deploy"));
    expect(d.status, d.text).toBe(0);
    expect(d.text).toContain("dry run (no --send)");
    expect(d.text).toMatch(/factory: deploy, estimated \d+ gas/);
    expect(d.text).toContain(`balance of ${who("admin").address}`);
    expect(d.text).toContain("Add --send to send that one transaction");
    expect(d.text).not.toMatch(/done: the factory/);
    expect(await nonce()).toBe(before);
    const eth = await cli(a("deploy", "env", "--eth"));
    expect(eth.status, eth.text).toBe(0);
    expect(await nonce()).toBe(before);
    // The dry run records the next transaction's payload in the --out file, and nothing else: no factory yet.
    const saved = JSON.parse(readFileSync(join(dir, "out.json"), "utf8")) as ForeignOutput;
    expect(saved.factory).toBeUndefined();
    expect(saved.plan).toMatchObject({ name: "factory", simulation: "estimate", to: null });
  });

  it("a send without a dry run of the same transaction is refused: nothing is sent", async () => {
    writeFileSync(join(dir, "out-nodry.json"), JSON.stringify({ ...(JSON.parse(readFileSync(join(dir, "out.json"), "utf8")) as ForeignOutput), plan: undefined }));
    const before = await nonce();
    const r = await cli(a("deploy", "env", "--send").map((x) => (x === join(dir, "out.json") ? join(dir, "out-nodry.json") : x)));
    expect(r.status).not.toBe(0);
    expect(r.text).toMatch(/no dry run of this transaction is recorded.*nothing sent/);
    expect(await nonce()).toBe(before);
  });

  it("verify takes no --send", async () => {
    const r = await cli(a("verify", "env-ro", "--send"));
    expect(r.status).not.toBe(0);
    expect(r.text).toMatch(/verify is read only and takes no --send/);
  });

  it("deploys the factory and hands over the role without touching ETH; verify passes", async () => {
    const wethBefore = await pub().readContract({ address: bridge, abi: bridgeAbi, functionName: "WETHToken" });
    // One transaction a run: the first --send sends the factory and nothing else.
    const n0 = await nonce();
    await cli(a("deploy", "env"));
    const first = await cli(a("deploy", "env", "--send"));
    expect(first.status, first.text).toBe(0);
    expect(first.text).toContain("this run sends only factory");
    expect(first.text).toMatch(/sent factory\. That is one transaction/);
    expect(await nonce()).toBe(n0 + 1);
    const r = await cliAll(a("deploy", "env", "--send"));
    expect(r.text).toMatch(/done: nothing is left to send; the factory is 0x/);
    expect(r.text).toContain("ETH step skipped");
    expect(r.status).toBe(0);
    const f = factoryAddress();
    expect((await manager()).toLowerCase()).toBe(f.toLowerCase());
    const read = (functionName: string, args: unknown[] = []) => pub().readContract({ address: f, abi: fArt.abi, functionName, args });
    expect(await read("mintRentLamports")).toBe(BigInt(RENT));
    expect(await read("metadataRentLamports")).toBe(BigInt(META_RENT));
    expect(await read("openSetup")).toBe(false);
    // No worker and no daily cap: the factory has neither.
    await expect(read("isWorker", [who("worker").address])).rejects.toThrow();
    expect(await pub().readContract({ address: bridge, abi: bridgeAbi, functionName: "WETHToken" })).toBe(wethBefore);
    const v = await cli(a("verify", "env-ro"));
    expect(v.text).toContain("verify: every check matches");
    expect(v.status).toBe(0);
  });

  it("an ETH claim during the metadata step cannot strand the old WETH: the script stops, and finishEth itself refuses", async () => {
    const chain = defineChain({ id: 31337, name: "anvil", nativeCurrency: { name: "g", symbol: "G", decimals: 18 }, rpcUrls: { default: { http: [anvil.url] } } });
    const client = createPublicClient({ chain, transport: http(anvil.url) });
    const rpc = (method: string, params: unknown[] = []) => client.request({ method: method as never, params: params as never }) as Promise<unknown>;
    const snapshot = await rpc("evm_snapshot");
    try {
      const oldWeth = await client.readContract({ address: bridge, abi: bridgeAbi, functionName: "WETHToken" });
      const wethAbi = parseAbi(["function totalSupply() view returns (uint256)", "function mint(address,uint256)", "function burn(address,uint256)"]);
      // What an ETH claim does: the bridge, and only the bridge, mints its WETH.
      await rpc("anvil_impersonateAccount", [bridge]);
      await rpc("anvil_setBalance", [bridge, "0x56bc75e2d63100000"]);
      const asBridge = createWalletClient({ account: bridge, chain, transport: http(anvil.url) });
      const claim = async () => { await client.waitForTransactionReceipt({ hash: await asBridge.writeContract({ address: oldWeth, abi: wethAbi, functionName: "mint", args: [who("worker").address, 3n] }) }); };

      // 1. The script, in this process, with the claim landing right after metadataEth is sent: it stops before finishEth.
      const racePath = join(dir, "out-race.json");
      copyFileSync(join(dir, "out.json"), racePath);
      const cfg = parseForeignConfig(JSON.parse(readFileSync(join(dir, "cfg.json"), "utf8")));
      const admin = createWalletClient({ account: who("admin"), chain, transport: http(anvil.url) });
      const racing = new Proxy(admin, {
        get(target, prop, receiver) {
          if (prop !== "writeContract") return Reflect.get(target, prop, receiver);
          return async (args: { functionName: string }) => {
            const hash = await (target.writeContract as (a: unknown) => Promise<Hex>)(args);
            if (args.functionName === "metadataEth") await claim();
            return hash;
          };
        },
      });
      const o = { send: true, log: () => undefined, outPath: racePath, eth: true, readRent: async () => BigInt(RENT), readMetadataRent: async () => BigInt(META_RENT), readRegistryFactory: async () => cfg.romeSplFactory };
      // One transaction a run: the begin call, then the metadata call (the claim lands right after it), then the run that stops before finishEth.
      const runs = async () => {
        for (let i = 0; i < 6; i++) {
          await deployForeign(client as never, racing as never, cfg, fArt, { ...o, send: false });
          await deployForeign(client as never, racing as never, cfg, fArt, o);
        }
      };
      await expect(runs()).rejects.toThrow(/ETH step not finished.*supply of 3 \(read by totalSupply\(\)\)/);
      expect(await client.readContract({ address: bridge, abi: bridgeAbi, functionName: "WETHToken" })).toBe(oldWeth);

      // 2. The factory is the guard, with no script check in front of it: finishEth refuses while the old WETH has supply.
      const f = factoryAddress();
      const key = await client.readContract({ address: f, abi: fArt.abi, functionName: "tokenKey", args: [0, "0x0000000000000000000000000000000000000000"] });
      expect(await client.readContract({ address: f, abi: fArt.abi, functionName: "pending", args: [key] })).not.toBe("0x0000000000000000000000000000000000000000");
      await expect(client.simulateContract({ account: who("admin"), address: f, abi: fArt.abi, functionName: "finishEth", args: [] })).rejects.toThrow(/OldWethHasSupply/);
      // Sent anyway (a fixed gas limit skips the estimate): it reverts on chain and changes nothing.
      const sent = await client.waitForTransactionReceipt({ hash: await admin.writeContract({ address: f, abi: fArt.abi, functionName: "finishEth", args: [], gas: 5_000_000n }) });
      expect(sent.status).toBe("reverted");
      expect(await client.readContract({ address: bridge, abi: bridgeAbi, functionName: "WETHToken" })).toBe(oldWeth);
      expect(await client.readContract({ address: oldWeth, abi: wethAbi, functionName: "totalSupply" })).toBe(3n);
    } finally {
      await rpc("evm_revert", [snapshot]);
    }
  });

  it("deploy --eth sets ETH up as SPL; verify --eth passes", async () => {
    const r = await cliAll(a("deploy", "env", "--eth", "--send"));
    expect(r.status).toBe(0);
    const f = factoryAddress();
    const weth = await pub().readContract({ address: bridge, abi: bridgeAbi, functionName: "WETHToken" });
    expect(await pub().readContract({ address: f, abi: fArt.abi, functionName: "isAdapter", args: [weth] })).toBe(true);
    // Three calls, in this order: begin, the metadata step, finish. The adapter has its metadata.
    expect(r.text.indexOf("ownerBeginEth: gas used")).toBeGreaterThan(-1);
    expect(r.text.indexOf("metadataEth: gas used")).toBeGreaterThan(r.text.indexOf("ownerBeginEth: gas used"));
    expect(r.text.indexOf("finishEth: gas used")).toBeGreaterThan(r.text.indexOf("metadataEth: gas used"));
    expect(Object.keys((JSON.parse(readFileSync(join(dir, "out.json"), "utf8")) as ForeignOutput).txs)).toEqual(expect.arrayContaining(["ownerBeginEth", "metadataEth", "finishEth"]));
    expect(await pub().readContract({ address: weth, abi: parseAbi(["function metadataCreated() view returns (bool)"]), functionName: "metadataCreated" })).toBe(true);
    const v = await cli(a("verify", "env-ro", "--eth"));
    expect(v.text).toContain("verify: every check matches");
    expect(v.status).toBe(0);
  });

  it("a repeat deploy sends nothing", async () => {
    const before = await nonce();
    const r = await cli(a("deploy", "env", "--eth", "--send"));
    expect(r.status).toBe(0);
    expect(r.text).toContain("ethSetup: already done, skipped");
    expect(await nonce()).toBe(before);
  });

  it("rollback gives the role back; verify then fails on it; deploy again hands it over", async () => {
    // A dry run first: it records the rollback transaction, which the send then sends.
    const dryRun = await cli(a("rollback", "env"));
    expect(dryRun.status, dryRun.text).toBe(0);
    expect(dryRun.text).toMatch(/rollbackSetBridgeManager: to do, estimated \d+ gas/);
    const r = await cli(a("rollback", "env", "--send"));
    expect(r.status).toBe(0);
    expect(r.text).toContain("rolled back");
    expect(await manager()).toBe(who("admin").address);
    const v = await cli(a("verify", "env-ro"));
    expect(v.status).not.toBe(0);
    expect(v.text).toMatch(/FAIL bridge\.bridgeManager\(\) is the factory/);
    const again = await cliAll(a("deploy", "env", "--eth", "--send"));
    expect(again.status).toBe(0);
    expect((await manager()).toLowerCase()).toBe(factoryAddress().toLowerCase());
  });

  it("verify fails when the chain's rent moves", async () => {
    // The Solana double answers another figure from now on: the factory's stored rent no longer matches.
    solana.removeAllListeners("request");
    solana.on("request", solanaAnswers(RENT + 1, META_PRICE + 1));
    const v = await cli(a("verify", "env-ro"));
    expect(v.status).not.toBe(0);
    expect(v.text).toMatch(/FAIL factory\.mintRentLamports\(\)/);
    expect(v.text).toMatch(/FAIL factory\.metadataRentLamports\(\)/);
  });
});
