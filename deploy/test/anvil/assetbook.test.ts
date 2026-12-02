// The asset book deploy end to end on a local anvil: the real compiled bridge,
// the MintReader, the real TimelockController from its pinned artifact, the AssetBook and factory v2, with the contracts' own doubles for the Rome
// precompiles, the wrapper factory and the legacy wrapper factory. The Safes are two accounts of the test (the Safe contracts themselves are proven in
// a Safe executor). One transaction per run, each gated by the deployer's nonce, a dry run before every send, the readbacks, the timelock's roles
// (the deployer renounced its admin role), the ETH adapter's `prepare`, and the Admin Safe's plan run to the end: `finishEth` and `metadataEth`
// after the delay, at 1 hour and at 3 days. Nothing is deployed anywhere real.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPublicClient, createWalletClient, defineChain, encodeAbiParameters, encodeFunctionData, getAddress, getContractAddress, http, keccak256, parseAbi, type Abi, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadArtifacts, loadAssetBook, loadFactoryV2, loadMintReader, loadPlaceholder, loadTimelock } from "../../src/artifacts.ts";
import { deploySovereignBridge } from "../../src/deploy.ts";
import {
  base58ToBytes32, grandfatherHash, loadAssetBookOutput, parseAssetBookConfig, readMint, runAssetBook, verifyAssetBook,
  type AssetBookConfig, type AssetBookOptions, type AssetBookOutput, type Pub, type Row,
} from "../../src/assetbook.ts";
import { parseErc20Tokens, planErc20Operation, runErc20Prepare, type Erc20Spec } from "../../src/erc20-adapter.ts";
import { romeFront, startAnvil, type Anvil } from "../helpers/anvil.ts";

const HELPER = "0xff00000000000000000000000000000000000009";
const SPL_CACHED = "0xff00000000000000000000000000000000000005";
const SYSTEM_PROGRAM = "0xff00000000000000000000000000000000000007";
const CPI = "0xff00000000000000000000000000000000000008";
const ZERO = "0x0000000000000000000000000000000000000000";
const NETWORK = 7;
const HOUR = 3600;
const THREE_DAYS = 259_200;
const ETH_SALT = keccak256("0x65746820" as Hex);
const RENT = 1_066_800;
const META_PRICE = 5_000;
const META_RENT = (128 + 607) * META_PRICE + 10_000_000;
const MINT_A = "So11111111111111111111111111111111111111112";
const MINT_B = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_PROGRAM = base58ToBytes32("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const deployDir = new URL("../..", import.meta.url).pathname;

let anvil: Anvil;
let solana: Server;
let dir: string;
let solanaUrl = "";
let bridge: Address;
/** A block before the bridge was deployed: the config's `bridgeDeploymentBlock` (the verifier scans the bridge's own mapping events from it). */
let bridgeBlock = 0;
let e1: Address;
let legacy: Address;
let wrapperA: Address;
const keys = Object.fromEntries(["deployer", "updater", "adminSafe", "fastSafe", "stranger"].map((n) => [n, generatePrivateKey()])) as Record<string, Hex>;
const who = (n: string) => privateKeyToAccount(keys[n] as Hex);
const secret = (n: string) => (keys[n] as Hex).slice(2);
const mockArtifact = (name: string) => {
  const j = JSON.parse(readFileSync(new URL(`../../../contracts/out/RomeMocks.sol/${name}.json`, import.meta.url), "utf8")) as { abi: Abi; bytecode: { object: Hex }; deployedBytecode: { object: Hex } };
  return { abi: j.abi, bytecode: j.bytecode.object, code: j.deployedBytecode.object };
};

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

const chain = () => defineChain({ id: 31337, name: "anvil", nativeCurrency: { name: "g", symbol: "G", decimals: 18 }, rpcUrls: { default: { http: [anvil.url] } } });
const pub = () => createPublicClient({ chain: chain(), transport: http(anvil.url) });
const wallet = (n: string) => createWalletClient({ account: who(n), chain: chain(), transport: http(anvil.url) });
const wait = (hash: Hex) => pub().waitForTransactionReceipt({ hash });
const rpc = (method: string, params: unknown[] = []) => pub().request({ method: method as never, params: params as never }) as Promise<unknown>;
// The chain's clock is the block's: move it past a delay and mine, as time passes between two runs of the script.
const advance = async (seconds: number) => {
  await rpc("evm_increaseTime", [seconds]);
  await rpc("evm_mine");
};

function config(extra: Record<string, unknown> = {}): AssetBookConfig {
  return parseAssetBookConfig({
    bridge, romeSplFactory: e1, legacySplFactory: legacy, homeNetwork: NETWORK, deployer: who("deployer").address, adminSafe: who("adminSafe").address,
    fastSafe: who("fastSafe").address, timelockDelaySeconds: HOUR, grandfather: [{ mint: MINT_A, wrapper: wrapperA }], bridgeDeploymentBlock: bridgeBlock,
    ...extra,
  });
}

function opts(outPath: string, extra: Partial<AssetBookOptions> = {}): AssetBookOptions {
  // The Solana-side rows (escrow and pass-through accounts) are unit-tested in test/unit/passthrough.test.ts and escrow.test.ts; a verify with none wired fails closed, tested below.
  return { log: () => undefined, outPath, readRent: async () => BigInt(RENT), readMetadataRent: async () => BigInt(META_RENT), randomSalt: () => ETH_SALT, waitMs: 0, pollMs: 1, escrowRows: async () => [], throughRows: async () => [], ...extra };
}

const arts = () => ({ mintReader: loadMintReader(), timelock: loadTimelock(), book: loadAssetBook(), factory: loadFactoryV2() });

function cli(args: string[]): Promise<{ status: number | null; text: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["src/assetbook-cli.ts", ...args], { cwd: deployDir });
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

const rd = <T>(address: Address, abi: Abi, functionName: string, args: unknown[] = []) => pub().readContract({ address, abi, functionName, args }) as Promise<T>;
const nonceOf = (n: string) => pub().getTransactionCount({ address: who(n).address });

const mintOf = (adapter: Address, salt: Hex) => rd<Hex>(HELPER, parseAbi(["function pda_with_salt(address user, bytes32 salt) view returns (bytes32)"]) as Abi, "pda_with_salt", [adapter, salt]);

/** The mint of the ETH adapter the next `prepare` will make: the double's PDA derivation, from the adapter's CREATE address and the salt. The double of the Solana side needs the mint account in place for the readback. */
async function stageEthMint(factory: Address, salt: Hex = ETH_SALT, factoryNonce = 1n, decimalsHex = "09"): Promise<void> {
  const adapter = getContractAddress({ from: factory, nonce: factoryNonce });
  const mint = await mintOf(adapter, salt);
  const authority = await rd<Hex>(HELPER, parseAbi(["function pda(address user) view returns (bytes32)"]) as Abi, "pda", [adapter]);
  // An 82-byte classic mint: the adapter's PDA as mint authority, supply 0, 9 decimals, initialised, no freeze authority.
  const data = `0x01000000${authority.slice(2)}${"00".repeat(8)}${decimalsHex}${"01"}${"00000000"}${"00".repeat(32)}` as Hex;
  const cpi = mockArtifact("MockCpi");
  await wait(await wallet("deployer").writeContract({ address: CPI, abi: cpi.abi, functionName: "setAccount", args: [mint, TOKEN_PROGRAM, data] }));
}

/** Runs the deploy to its end, one transaction per run, each after a dry run, each with its nonce. */
async function deployAll(cfg: AssetBookConfig, outPath: string, log: string[] = []): Promise<AssetBookOutput> {
  for (let i = 0; i < 20; i++) {
    const o = opts(outPath, { log: (l) => log.push(l) });
    const dry = await runAssetBook(pub(), undefined, cfg, arts(), o, { send: false });
    if (!dry.step) return loadAssetBookOutput(outPath);
    if (dry.step.name === "ethPrepare") {
      const f = loadAssetBookOutput(outPath).factory as Address;
      await stageEthMint(f);
    }
    const before = await nonceOf("deployer");
    const sent = await runAssetBook(pub(), wallet("deployer") as never, cfg, arts(), o, { send: true, expectNonce: BigInt(before) });
    expect(sent.sent).toBe(true);
    expect(await nonceOf("deployer")).toBe(before + 1);
  }
  throw new Error("the deploy did not finish in 20 steps");
}

beforeAll(async () => {
  // The book and the factory are over EIP-170's 24,576 bytes (the factory carries the adapter's creation code), so anvil is told to allow them.
  anvil = await startAnvil(31337, ["--code-size-limit", "50000"]);
  solana = createServer(solanaAnswers(RENT, META_PRICE));
  await new Promise<void>((r) => solana.listen(0, "127.0.0.1", r));
  solanaUrl = `http://127.0.0.1:${(solana.address() as { port: number }).port}/SOLANATOKEN`;
  dir = mkdtempSync(join(tmpdir(), "agglayer-assetbook-"));
  for (const n of Object.keys(keys)) await rpc("anvil_setBalance", [who(n).address, "0x56bc75e2d63100000"]);
  await rpc("anvil_setCode", [HELPER, mockArtifact("MockHelper").code]);
  await rpc("anvil_setCode", [SPL_CACHED, mockArtifact("MockSplCached").code]);
  await rpc("anvil_setCode", [SYSTEM_PROGRAM, mockArtifact("MockSystemProgram").code]);
  await rpc("anvil_setCode", [CPI, mockArtifact("MockCpi").code]);
  // Solana's rents on the double: what the factory's constructor is given is what the chain charges.
  const helperArt = mockArtifact("MockHelper");
  await wait(await wallet("deployer").writeContract({ address: HELPER, abi: helperArt.abi, functionName: "setRent", args: [BigInt(RENT)] }));
  const cpiArt = mockArtifact("MockCpi");
  await wait(await wallet("deployer").writeContract({ address: CPI, abi: cpiArt.abi, functionName: "setMetadataRent", args: [BigInt(META_RENT)] }));

  const legacyArt = mockArtifact("MockRomeSplFactory");
  legacy = (await wait(await wallet("deployer").deployContract({ abi: legacyArt.abi, bytecode: legacyArt.bytecode }))).contractAddress as Address;
  // Rome already made a wrapper for the first grandfathered mint (any contract stands in for it here).
  const ph = loadPlaceholder();
  wrapperA = (await wait(await wallet("stranger").deployContract({ abi: ph.abi, bytecode: ph.bytecode }))).contractAddress as Address;
  await wait(await wallet("deployer").writeContract({ address: legacy, abi: legacyArt.abi, functionName: "forceToken", args: [base58ToBytes32(MINT_A), wrapperA, 1] }));
  // The wrapper factory, made for the same grandfather list (the hash is what the deploy compares).
  const e1Art = mockArtifact("MockE1");
  e1 = (await wait(await wallet("deployer").deployContract({ abi: e1Art.abi, bytecode: e1Art.bytecode }))).contractAddress as Address;
  await wait(await wallet("deployer").writeContract({ address: e1, abi: e1Art.abi, functionName: "setGrandfatherHash", args: [grandfatherHash([{ network: NETWORK, mint: base58ToBytes32(MINT_A), wrapper: wrapperA }])] }));

  const bridgeCfg = {
    networkID: NETWORK,
    gasToken: { address: wrapperA, network: 0, metadata: encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], ["Rome Gas Placeholder", "RGP", 18]) as Hex },
    sovereignWETH: { address: ZERO as Address, isNotMintable: false },
    bridgeManager: who("deployer").address, gerUpdater: who("updater").address, gerRemover: who("deployer").address,
    emergencyPauser: who("deployer").address, emergencyUnpauser: who("deployer").address,
    proxiedTokensAdmin: who("deployer").address, proxyAdminOwner: who("deployer").address,
  };
  bridgeBlock = Number(await pub().getBlockNumber());
  const out = await deploySovereignBridge(pub(), wallet("stranger") as never, bridgeCfg, loadArtifacts(), { dryRun: false, legacyTx: false, log: () => undefined });
  bridge = out.contracts["bridgeProxy"] as Address;

  writeFileSync(join(dir, "env"), `DEPLOYER_PRIVATE_KEY=${secret("deployer")}\nRPC_URL=${anvil.url}\nSOLANA_RPC_URL=${solanaUrl}\n`);
  writeFileSync(join(dir, "env-ro"), `RPC_URL=${anvil.url}\nSOLANA_RPC_URL=${solanaUrl}\n`);
  writeFileSync(
    join(dir, "cfg.json"),
    JSON.stringify({ bridge, romeSplFactory: e1, legacySplFactory: legacy, homeNetwork: NETWORK, deployer: who("deployer").address, adminSafe: who("adminSafe").address, fastSafe: who("fastSafe").address, timelockDelaySeconds: HOUR, grandfather: [{ mint: MINT_A, wrapper: wrapperA }], bridgeDeploymentBlock: bridgeBlock }),
  );
});

afterAll(() => {
  anvil?.stop();
  solana?.close();
});

describe("the asset book deploy on anvil", () => {
  const outPath = () => join(dir, "out.json");
  const output = () => JSON.parse(readFileSync(outPath(), "utf8")) as AssetBookOutput;

  it("on a Rome chain (a node that answers the Rome-only method) --gas-limit is refused while a creation is still to do, and nothing is sent; a plain chain takes it", async () => {
    const front = await romeFront(anvil.url);
    try {
      writeFileSync(join(dir, "env-rome"), `DEPLOYER_PRIVATE_KEY=${secret("deployer")}\nRPC_URL=${front.url}\nSOLANA_RPC_URL=${solanaUrl}\n`);
      const before = await nonceOf("deployer");
      const r = await cli(["deploy", "--send", "--expect-nonce", String(before), "--config", join(dir, "cfg.json"), "--env-file", join(dir, "env-rome"), "--out", join(dir, "gl.json"), "--gas-limit", "30000000"]);
      expect(r.status, r.text).toBe(1);
      expect(r.text).toMatch(/mintReader: --gas-limit is refused for a creation on a Rome chain.*nothing sent/);
      expect(await nonceOf("deployer")).toBe(before);
    } finally {
      front.stop();
    }
  });

  it("refuses before sending anything: a home network the bridge does not have, a grandfathered pair the legacy factory does not know, an E1 made for another list, a key that is not the deployer", async () => {
    const before = await nonceOf("deployer");
    const never = opts(join(dir, "never.json"));
    await expect(runAssetBook(pub(), undefined, config({ homeNetwork: NETWORK + 1 }), arts(), never, { send: false })).rejects.toThrow(/networkID/);
    await expect(runAssetBook(pub(), undefined, config({ grandfather: [{ mint: MINT_B, wrapper: wrapperA }] }), arts(), never, { send: false })).rejects.toThrow(/legacy factory does not know|token_by_mint/);
    // The wrapper factory was made for the config's list; another list hashes differently.
    await expect(runAssetBook(pub(), undefined, config({ grandfather: [] }), arts(), never, { send: false })).rejects.toThrow(/E1's grandfatherHash\(\) is .*another list/);
    await expect(runAssetBook(pub(), undefined, config({ romeSplFactory: wrapperA }), arts(), never, { send: false })).rejects.toThrow(/does not answer grandfatherHash/);
    await expect(runAssetBook(pub(), wallet("stranger") as never, config(), arts(), never, { send: true, expectNonce: 0n })).rejects.toThrow(/not the deployer/);
    expect(await nonceOf("deployer")).toBe(before);
    expect(existsSync(join(dir, "never.json"))).toBe(false);
  });

  it("a dry run prints the next step with its decoded call, the nonce and the balance, reads no key and sends nothing", async () => {
    const lines: string[] = [];
    const before = await nonceOf("deployer");
    const r = await runAssetBook(pub(), undefined, config(), arts(), opts(outPath(), { log: (l) => lines.push(l) }), { send: false });
    expect(r.sent).toBe(false);
    expect(r.step?.name).toBe("mintReader");
    const text = lines.join("\n");
    expect(text).toMatch(/next step: mintReader/);
    expect(text).toMatch(/create MintReader/);
    expect(text).toMatch(new RegExp(`transaction count \\(nonce\\) ${before}`));
    expect(text).toMatch(new RegExp(`add --send --expect-nonce ${before}`));
    expect(await nonceOf("deployer")).toBe(before);
  });

  it("a send needs --expect-nonce, and a stale nonce sends nothing", async () => {
    const before = await nonceOf("deployer");
    await expect(runAssetBook(pub(), wallet("deployer") as never, config(), arts(), opts(outPath()), { send: true })).rejects.toThrow(/--send needs --expect-nonce/);
    await expect(runAssetBook(pub(), wallet("deployer") as never, config(), arts(), opts(outPath()), { send: true, expectNonce: BigInt(before + 1) })).rejects.toThrow(/--expect-nonce is/);
    expect(await nonceOf("deployer")).toBe(before);
  });

  it("deploys one transaction a run: the reader, the timelock, the fast Safe as canceller, the deployer's admin role renounced, the book, the factory (rents in its constructor) and the ETH prepare", async () => {
    const log: string[] = [];
    const out = await deployAll(config(), outPath(), log);
    expect(Object.keys(out.txs)).toEqual(["mintReader", "timelock", "timelock:grantCancellerToFastSafe", "timelock:renounceDeployerAdmin", "book", "factory", "ethPrepare"]);
    for (const k of ["mintReader", "timelock", "book", "factory"] as const) expect(out[k], k).toMatch(/^0x[0-9a-fA-F]{40}$/);
    const text = log.join("\n");
    expect(text).toMatch(/create TimelockController\(minDelay 3600 s, proposers \[0x[0-9a-fA-F]+\], executors \[0x[0-9a-fA-F]+\], admin 0x[0-9a-fA-F]+ \(temporary\)\)/);
    expect(text).toMatch(/grantRole\(0x[0-9a-f]+, 0x[0-9a-fA-F]+\)/);
    expect(text).toMatch(/renounceRole\(0x0+, 0x[0-9a-fA-F]+\)/);
    expect(text).toMatch(/prepare\(Ether, ETH, 18, 9, 0x[0-9a-f]+\)/);
    const a = arts();
    const book = out.book as Address;
    const factory = out.factory as Address;
    const timelock = out.timelock as Address;
    expect((await rd<Address>(book, a.book.abi, "owner")).toLowerCase()).toBe(timelock.toLowerCase());
    expect((await rd<Address>(book, a.book.abi, "refuser")).toLowerCase()).toBe(who("fastSafe").address.toLowerCase());
    expect(await rd<boolean>(book, a.book.abi, "isWriter", [factory])).toBe(true);
    expect(await rd<bigint>(factory, a.factory.abi, "mintRentLamports")).toBe(BigInt(RENT));
    expect(await rd<bigint>(factory, a.factory.abi, "metadataRentLamports")).toBe(BigInt(META_RENT));
    expect(await rd<boolean>(factory, a.factory.abi, "openSetup")).toBe(false);
    expect((await rd<Address>(factory, a.factory.abi, "originAttester")).toLowerCase()).toBe(ZERO);
    expect((await rd<Address>(factory, a.factory.abi, "owner")).toLowerCase()).toBe(timelock.toLowerCase());
    // The book holds no role at deploy: the bridge's manager is still the deployer.
    expect((await rd<Address>(bridge, parseAbi(["function bridgeManager() view returns (address)"]) as Abi, "bridgeManager")).toLowerCase()).toBe(who("deployer").address.toLowerCase());
    // The ETH adapter is prepared with its salt kept in the file, and finished by nobody yet.
    expect(out.ethPrepare?.salt).toBe(ETH_SALT);
    expect(await rd<boolean>(factory, a.factory.abi, "prepared", [out.ethPrepare?.adapter])).toBe(true);
    expect(await rd<boolean>(factory, a.factory.abi, "finished", [out.ethPrepare?.adapter])).toBe(false);
  });

  it("the timelock has the Admin Safe as proposer, executor and canceller, the fast Safe as a canceller, and no admin but itself: read back", async () => {
    const out = output();
    const timelock = out.timelock as Address;
    const t = arts().timelock.abi;
    const has = async (role: Hex, who_: string) => rd<boolean>(timelock, t, "hasRole", [role, who(who_).address]);
    const role = (name: string) => rd<Hex>(timelock, t, name);
    const ZERO32 = `0x${"00".repeat(32)}` as Hex;
    expect(await has(await role("PROPOSER_ROLE"), "adminSafe")).toBe(true);
    expect(await has(await role("EXECUTOR_ROLE"), "adminSafe")).toBe(true);
    expect(await has(await role("CANCELLER_ROLE"), "adminSafe")).toBe(true);
    expect(await has(await role("CANCELLER_ROLE"), "fastSafe")).toBe(true);
    expect(await has(await role("PROPOSER_ROLE"), "fastSafe")).toBe(false);
    expect(await has(await role("EXECUTOR_ROLE"), "fastSafe")).toBe(false);
    for (const r of ["PROPOSER_ROLE", "EXECUTOR_ROLE", "CANCELLER_ROLE"]) expect(await has(await role(r), "deployer")).toBe(false);
    expect(await has(ZERO32, "deployer")).toBe(false);
    expect(await has(ZERO32, "adminSafe")).toBe(false);
    expect(await has(ZERO32, "fastSafe")).toBe(false);
    expect(await rd<boolean>(timelock, t, "hasRole", [ZERO32, timelock])).toBe(true);
    expect(await rd<bigint>(timelock, t, "getMinDelay")).toBe(BigInt(HOUR));
    // The deployer can no longer change a role.
    await expect(wallet("deployer").writeContract({ address: timelock, abi: t, functionName: "grantRole", args: [await role("PROPOSER_ROLE"), who("deployer").address] })).rejects.toThrow();
  });

  it("reads everything back: the roles, the grandfather list and its hash against E1's, both factories, the rents, the flags, the prepared ETH adapter", async () => {
    const rows = await verifyAssetBook(pub(), config(), output(), arts(), opts(outPath()));
    const names = rows.map((r) => r.check);
    for (const want of [/getMinDelay/, /Admin Safe holds PROPOSER/, /fast Safe holds CANCELLER/, /deployer holds no admin role/, /no admin but itself/, /equals E1\.grandfatherHash/, /grandfathered\(/, /legacySplFactory/, /isWriter/, /openSetup\(\) is off/, /uriBase/, /prepared\(the ETH adapter\)/, /mint's authority is the adapter's PDA/, /bridgeManager/]) {
      expect(names.some((n) => want.test(n)), String(want)).toBe(true);
    }
    // A fresh deploy: the bridge's WETH slot holds its own default token until `finishEth` (the Admin Safe's plan below) cuts it over to the ETH adapter. No exception lets that
    // pass without a book: it is the one FAIL row, and it clears in the plan's test.
    expect(rows.filter((r) => !r.ok).map((r) => r.check)).toEqual([expect.stringMatching(/canonical adapter \(the WETH slot\) 0x[0-9a-fA-F]+: the WETH slot does not answer book\(\)/)]);
    expect(await rd<Hex>(output().book as Address, arts().book.abi, "grandfatherHash")).toBe(grandfatherHash(config().grandfather));
  });

  it("verify fails closed when no escrow-account or pass-through check is wired, and runs the wired ones whatever the env switches say", async () => {
    const bare = opts(outPath());
    delete bare.escrowRows;
    delete bare.throughRows;
    const rows = await verifyAssetBook(pub(), config(), output(), arts(), bare);
    expect(rows.filter((r) => !r.ok && /no check was wired/.test(r.check)).map((r) => r.check)).toEqual([
      "escrow accounts: no check was wired into this verify",
      "pass-through accounts: no check was wired into this verify",
    ]);
  });

  it("verify compares the settings the timelock may change with the configured expectation and prints the live value", async () => {
    const live = (rs: Row[], re: RegExp) => rs.find((r) => re.test(r.check))!;
    const reader = output().mintReader as Address;
    const floorOk = live(await verifyAssetBook(pub(), config({ expect: { minOpenSplDecimals: 9 } }), output(), arts(), opts(outPath())), /minOpenSplDecimals\(\) is the expected floor/);
    expect(floorOk).toMatchObject({ ok: true, got: "9", want: "9" });
    const floorMoved = live(await verifyAssetBook(pub(), config({ expect: { minOpenSplDecimals: 6 } }), output(), arts(), opts(outPath())), /minOpenSplDecimals\(\) is the expected floor/);
    expect(floorMoved).toMatchObject({ ok: false, got: "9", want: "6" });
    expect(floorMoved.check).toContain("a timelock setMinOpenSplDecimals is a config update");
    const readerOk = live(await verifyAssetBook(pub(), config({ expect: { mintReader: reader } }), output(), arts(), opts(outPath())), /book\.mintReader\(\) is the expected reader/);
    expect(readerOk.ok).toBe(true);
    expect(readerOk.got.toLowerCase()).toBe(reader.toLowerCase());
    const other = who("fastSafe").address;
    const readerMoved = live(await verifyAssetBook(pub(), config({ expect: { mintReader: other } }), output(), arts(), opts(outPath())), /book\.mintReader\(\) is the expected reader/);
    expect(readerMoved.ok).toBe(false);
    expect(readerMoved.got.toLowerCase()).toBe(reader.toLowerCase());
    expect(readerMoved.want.toLowerCase()).toBe(other.toLowerCase());
  });

  it("a repeat deploy sends nothing and writes the Admin Safe's plan: schedule finishEth and metadataEth, then their executes", async () => {
    const before = await nonceOf("deployer");
    const log: string[] = [];
    const r = await runAssetBook(pub(), wallet("deployer") as never, config(), arts(), opts(outPath(), { log: (l) => log.push(l) }), { send: true, expectNonce: BigInt(before) });
    expect(r.sent).toBe(false);
    expect(await nonceOf("deployer")).toBe(before);
    const plan = output().safePlan ?? [];
    expect(plan.map((s) => s.name)).toEqual(["schedule:finishEth", "schedule:metadataEth", "execute:finishEth", "execute:metadataEth"]);
    expect(log.join("\n")).toMatch(/schedule:finishEth: to 0x[0-9a-fA-F]+: timelock\.schedule\(factory\.finishEth\(/);
  });

  it("verify fails when the role is expected on the book and has not moved, and when the book was deployed for another grandfather list", async () => {
    const rows = await verifyAssetBook(pub(), config(), output(), arts(), opts(outPath()), true);
    expect(rows.filter((r) => !r.ok).map((r) => r.check)).toEqual([expect.stringMatching(/the WETH slot does not answer book\(\)/), expect.stringMatching(/bridgeManager/)]);
    const other = await verifyAssetBook(pub(), config({ grandfather: [] }), output(), arts(), opts(outPath()));
    expect(other.some((r) => !r.ok && /grandfatherHash/.test(r.check))).toBe(true);
  });

  it("move-bridge-manager against the real bridge and book: a dry run sends nothing; a wrong target, a wrong key and a missing nonce are refused with the manager unchanged; the right send moves it and reads it back", async () => {
    const managerOf = async () => (await rd<Address>(bridge, parseAbi(["function bridgeManager() view returns (address)"]) as Abi, "bridgeManager")).toLowerCase();
    const book = (output().book as Address).toLowerCase();
    expect(await managerOf()).toBe(who("deployer").address.toLowerCase());
    const move = (env: string, ...extra: string[]) => cli(["move-bridge-manager", "--config", join(dir, "cfg.json"), "--env-file", join(dir, env), "--out", outPath(), ...extra]);
    const before = await nonceOf("deployer");
    // A dry run with no key file: every row green, the exact call printed, nothing sent.
    const dry = await move("env-ro");
    expect(dry.status, dry.text).toBe(0);
    expect(dry.text).toContain(`bridge.setBridgeManager(${getAddress(book)})`);
    expect(dry.text).toMatch(/the book's runtime hash \(immutables blanked\) is the pinned AssetBook's/);
    expect(dry.text).toMatch(/verify on the output file \(the gate\): \d+ checks/);
    expect(dry.text).toMatch(/dry run: nothing sent, and no key was read/);
    // With the manager's key the dry run prints the nonce to pass.
    const keyed = await move("env");
    expect(keyed.status, keyed.text).toBe(0);
    expect(keyed.text).toContain(`dry run: nothing sent. To send this call, add --send --expect-nonce ${before}.`);
    // A target that is not the output file's book, and a code hash that is not the book's, are refused.
    const factory = output().factory as string;
    const wrongTo = await move("env", "--send", "--expect-nonce", String(before), "--to", factory);
    expect(wrongTo.status, wrongTo.text).toBe(1);
    expect(wrongTo.text).toMatch(/FAIL the target you named is the output file's book/);
    const wrongHash = await move("env", "--send", "--expect-nonce", String(before), "--expect-code-hash", keccak256("0x1234"));
    expect(wrongHash.status, wrongHash.text).toBe(1);
    expect(wrongHash.text).toMatch(/FAIL the book's runtime hash .* the hash the plan recorded/);
    // An output file whose book is another contract (the factory, the timelock) is refused: the code hash and the book's own reads fail.
    for (const other of [output().factory, output().timelock] as Address[]) {
      const file = join(dir, `out-wrong-book-${other.slice(2, 8)}.json`);
      writeFileSync(file, JSON.stringify({ ...output(), book: other }));
      const r = await cli(["move-bridge-manager", "--config", join(dir, "cfg.json"), "--env-file", join(dir, "env"), "--out", file, "--send", "--expect-nonce", String(before)]);
      expect(r.status, r.text).toBe(1);
      expect(r.text).toMatch(/REFUSED/);
    }
    // The out file of a complete deploy made for another config (a dropped run: another timelock delay) passes the target rows and is refused by verify on the out file.
    const dropCfg = join(dir, "cfg-dropped.json");
    writeFileSync(dropCfg, JSON.stringify({ ...JSON.parse(readFileSync(join(dir, "cfg.json"), "utf8")), timelockDelaySeconds: 2 * HOUR }));
    const dropped = await cli(["move-bridge-manager", "--config", dropCfg, "--env-file", join(dir, "env"), "--out", outPath(), "--send", "--expect-nonce", String(before), "--to", book]);
    expect(dropped.status, dropped.text).toBe(1);
    expect(dropped.text).toMatch(/FAIL timelock\.getMinDelay\(\) is the config's delay/);
    expect(dropped.text).toMatch(/REFUSED: verify on the output file has \d+ FAIL row/);
    // Another key than the manager's is refused.
    writeFileSync(join(dir, "env-stranger"), `DEPLOYER_PRIVATE_KEY=${secret("stranger")}\nRPC_URL=${anvil.url}\nSOLANA_RPC_URL=${solanaUrl}\n`);
    const wrongKey = await move("env-stranger", "--send", "--expect-nonce", String(await nonceOf("stranger")));
    expect(wrongKey.status, wrongKey.text).toBe(1);
    expect(wrongKey.text).toMatch(/FAIL the signer is the bridge's current manager/);
    // A send without --expect-nonce is refused before anything is read.
    const noNonce = await move("env", "--send");
    expect(noNonce.status).toBe(1);
    expect(noNonce.text).toMatch(/--send needs --expect-nonce/);
    expect(await managerOf()).toBe(who("deployer").address.toLowerCase());
    expect(await nonceOf("deployer")).toBe(before);
    // The send: one transaction, the manager is the book, verify --role-moved is green except the cutover's rows.
    const sent = await move("env", "--send", "--expect-nonce", String(before), "--to", book);
    expect(sent.status, sent.text).toBe(0);
    expect(await managerOf()).toBe(book);
    expect(await nonceOf("deployer")).toBe(before + 1);
    expect(sent.text).toMatch(/bridge\.bridgeManager\(\) is now the book/);
    expect(sent.text).toMatch(/verify --role-moved: \d+ checks, \d+ green, \d+ left for the cutover/);
    expect(output().txs["bridgeManager"]).toMatch(/^0x[0-9a-f]{64}$/);
    // Run again: the book already holds the role, nothing to move, nothing sent.
    const again = await move("env", "--send", "--expect-nonce", String(before + 1));
    expect(again.status, again.text).toBe(1);
    expect(again.text).toMatch(/FAIL bridge\.bridgeManager\(\) is not the book already/);
    expect(await nonceOf("deployer")).toBe(before + 1);
  });

  it("the Admin Safe's plan runs to the end: finishEth and metadataEth scheduled (chained), then executed after the delay, and ETH is the bridge's WETH", async () => {
    const out = output();
    const a = arts();
    const factory = out.factory as Address;
    const adapter = out.ethPrepare?.adapter as Address;
    // The role moved in the move-bridge-manager test above: the book is the bridge's manager.
    const send = async (s: { to: Address; data: Hex }) => wait(await wallet("adminSafe").sendTransaction({ to: s.to, data: s.data }));
    const plan = out.safePlan ?? [];
    for (const s of plan.slice(0, 2)) expect((await send(s)).status).toBe("success");
    // Not ripe: the executor of the Admin Safe is refused until the delay has passed.
    await expect(wallet("adminSafe").sendTransaction({ to: plan[2]?.to as Address, data: plan[2]?.data as Hex })).rejects.toThrow();
    await advance(HOUR + 1);
    // metadataEth first (its predecessor is not done): refused, and it stays Ready; then in order.
    await expect(wallet("adminSafe").sendTransaction({ to: plan[3]?.to as Address, data: plan[3]?.data as Hex })).rejects.toThrow();
    expect((await send(plan[2] as never)).status).toBe("success");
    expect((await send(plan[3] as never)).status).toBe("success");
    expect(await rd<boolean>(factory, a.factory.abi, "finished", [adapter])).toBe(true);
    expect((await rd<Address>(bridge, parseAbi(["function WETHToken() view returns (address)"]) as Abi, "WETHToken")).toLowerCase()).toBe(adapter.toLowerCase());
    const eth = parseAbi(["function name() view returns (string)", "function symbol() view returns (string)", "function wrapper() view returns (address)", "function metadataCreated() view returns (bool)"]) as Abi;
    expect(await rd<boolean>(adapter, eth, "metadataCreated")).toBe(true);
    const w = await rd<Address>(adapter, eth, "wrapper");
    expect(await rd<string>(w, eth, "name")).toBe("Ether (Rome)");
    expect(await rd<string>(w, eth, "symbol")).toBe("ETH");
    expect(await rd<string>(adapter, eth, "name")).toBe("Ether");
  });

  it("the role replay finds a holder nobody asked about: a stray executor granted through the timelock fails naming its role and account, and the same grant revoked passes again", async () => {
    const out = output();
    const timelock = out.timelock as Address;
    const t = arts().timelock.abi;
    const stray = who("stranger").address;
    const executor = await rd<Hex>(timelock, t, "EXECUTOR_ROLE");
    const viaTimelock = async (fn: "grantRole" | "revokeRole", salt: Hex) => {
      const data = encodeFunctionData({ abi: t, functionName: fn, args: [executor, stray] });
      await wait(await wallet("adminSafe").writeContract({ address: timelock, abi: t, functionName: "schedule", args: [timelock, 0n, data, `0x${"00".repeat(32)}`, salt, BigInt(HOUR)] }));
      await advance(HOUR + 1);
      await wait(await wallet("adminSafe").writeContract({ address: timelock, abi: t, functionName: "execute", args: [timelock, 0n, data, `0x${"00".repeat(32)}`, salt] }));
    };
    // The book is the bridge's manager by now (the plan's test above moved the role), so this verify expects it.
    const before = await verifyAssetBook(pub(), config(), out, arts(), opts(outPath()), true);
    expect(before.filter((r) => !r.ok)).toEqual([]);
    expect(before.some((r) => /EXECUTOR_ROLE: its holders, replayed from the creation block, are exactly the Admin Safe/.test(r.check) && r.ok)).toBe(true);
    await viaTimelock("grantRole", keccak256("0x01" as Hex));
    // A window of 2 blocks: the replay reads the whole history in many calls.
    const grantedRows = await verifyAssetBook(pub(), config(), out, arts(), opts(outPath(), { logWindow: 2n }), true);
    const failed = grantedRows.filter((r) => !r.ok);
    expect(failed.length).toBe(2);
    expect(failed.some((r) => r.check.includes("EXECUTOR_ROLE") && r.check.includes(stray.toLowerCase()) && /not expected/.test(r.check))).toBe(true);
    await viaTimelock("revokeRole", keccak256("0x02" as Hex));
    const after = await verifyAssetBook(pub(), config(), out, arts(), opts(outPath()), true);
    expect(after.filter((r) => !r.ok)).toEqual([]);
  });

  it("the writers replay finds a second writer on the book (a factory the timelock listed and forgot to revoke): it fails naming the factory, and passes again once revoked", async () => {
    const out = output();
    const timelock = out.timelock as Address;
    const t = arts().timelock.abi;
    const book = out.book as Address;
    const stray = who("stranger").address;
    const viaTimelock = async (allowed: boolean, salt: Hex) => {
      const data = encodeFunctionData({ abi: arts().book.abi, functionName: "setWriter", args: [stray, allowed] });
      await wait(await wallet("adminSafe").writeContract({ address: timelock, abi: t, functionName: "schedule", args: [book, 0n, data, `0x${"00".repeat(32)}`, salt, BigInt(HOUR)] }));
      await advance(HOUR + 1);
      await wait(await wallet("adminSafe").writeContract({ address: timelock, abi: t, functionName: "execute", args: [book, 0n, data, `0x${"00".repeat(32)}`, salt] }));
    };
    await viaTimelock(true, keccak256("0x03" as Hex));
    const granted = await verifyAssetBook(pub(), config(), out, arts(), opts(outPath(), { logWindow: 2n }), true);
    const failed = granted.filter((r) => !r.ok).map((r) => r.check);
    expect(failed.length).toBe(2);
    expect(failed.some((c) => c.includes(stray.toLowerCase()) && /is a writer and is not the configured factory/.test(c))).toBe(true);
    await viaTimelock(false, keccak256("0x04" as Hex));
    const after = await verifyAssetBook(pub(), config(), out, arts(), opts(outPath()), true);
    expect(after.filter((r) => !r.ok)).toEqual([]);
    expect(after.some((r) => r.ok && /no factory other than the configured one is a writer/.test(r.check))).toBe(true);
  });

  it("verify probes the reader the book uses now: a setMintReader through the timelock moves the probes with it, and a reader with no code is a FAIL row", async () => {
    const out = output();
    const timelock = out.timelock as Address;
    const t = arts().timelock.abi;
    const book = out.book as Address;
    const first = out.mintReader as Address;
    const live = (rs: Row[], re: RegExp) => rs.find((r) => re.test(r.check))!;
    const viaTimelock = async (reader: Address, salt: Hex) => {
      const data = encodeFunctionData({ abi: arts().book.abi, functionName: "setMintReader", args: [reader] });
      await wait(await wallet("adminSafe").writeContract({ address: timelock, abi: t, functionName: "schedule", args: [book, 0n, data, `0x${"00".repeat(32)}`, salt, BigInt(HOUR)] }));
      await advance(HOUR + 1);
      await wait(await wallet("adminSafe").writeContract({ address: timelock, abi: t, functionName: "execute", args: [book, 0n, data, `0x${"00".repeat(32)}`, salt] }));
    };
    const a = arts();
    const before = await verifyAssetBook(pub(), config(), out, a, opts(outPath()), true);
    expect(before.filter((r) => /book\.mintReader\(\)/.test(r.check)).every((r) => r.ok)).toBe(true);
    expect(before.some((r) => /classify gives an armed transfer fee SolanaAndRomeOnly \/ TransferFee/.test(r.check) && r.ok)).toBe(true);
    expect(before.some((r) => /classify gives an armable transfer fee SolanaAndRomeOnly \/ TransferFee/.test(r.check) && r.ok)).toBe(true);
    // A second MintReader: the book now reads it, and the probes follow the book, not the output file.
    const second = (await wait(await wallet("deployer").deployContract({ abi: a.mintReader.abi, bytecode: a.mintReader.bytecode, args: [] } as never))).contractAddress as Address;
    await viaTimelock(second, keccak256("0x05" as Hex));
    expect((await rd<Address>(book, a.book.abi, "mintReader")).toLowerCase()).toBe(second.toLowerCase());
    const moved = await verifyAssetBook(pub(), config({ expect: { mintReader: second } }), out, a, opts(outPath()), true);
    // read-mint follows the book too: inspect and gasVerdict go to the live reader, not the output file's.
    const targets: string[] = [];
    const spy = { ...pub(), readContract: (args: { address: Address; functionName: string }) => { if (args.functionName !== "mintReader") targets.push(args.address.toLowerCase()); return pub().readContract(args as never); } } as unknown as Pub;
    await readMint(spy, out, a, base58ToBytes32("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"));
    expect(targets.slice(0, 2)).toEqual([second.toLowerCase(), second.toLowerCase()]);
    expect(live(moved, /book\.mintReader\(\) is the expected reader/).ok).toBe(true);
    expect(live(moved, /book\.mintReader\(\) has code/).ok).toBe(true);
    expect(live(moved, /book\.mintReader\(\)\.parse reads a classic mint/).ok).toBe(true);
    expect(live(moved, /classify gives an armed transfer fee/).ok).toBe(true);
    expect(live(moved, /classify gives an armable transfer fee/).ok).toBe(true);
    // Without the config's expectation the live reader differs from the output file's: that row alone is red.
    const unexpected = await verifyAssetBook(pub(), config(), out, a, opts(outPath()), true);
    expect(unexpected.filter((r) => !r.ok).map((r) => r.check)).toEqual([expect.stringMatching(/book\.mintReader\(\) is the expected reader/)]);
    // The book refuses a reader with no code, so the timelock cannot set one.
    await expect(viaTimelock(who("stranger").address, keccak256("0x06" as Hex))).rejects.toThrow();
    // Back to the first reader, as the later tests expect.
    await viaTimelock(first, keccak256("0x07" as Hex));
    const after = await verifyAssetBook(pub(), config(), out, a, opts(outPath()), true);
    expect(after.filter((r) => !r.ok)).toEqual([]);
  });

  it("verify follows factory v8's settings: the attester and open setup as the config expects them, the order of the two, an older factory closed, and the pinned MintReader build", async () => {
    const out = output();
    const a = arts();
    const factory = out.factory as Address;
    const timelock = out.timelock as Address;
    const live = (rs: Row[], re: RegExp) => rs.find((r) => re.test(r.check))!;
    const viaTimelock = async (data: Hex, salt: Hex) => {
      await wait(await wallet("adminSafe").writeContract({ address: timelock, abi: a.timelock.abi, functionName: "schedule", args: [factory, 0n, data, `0x${"00".repeat(32)}`, salt, BigInt(HOUR)] }));
      await advance(HOUR + 1);
      await wait(await wallet("adminSafe").writeContract({ address: timelock, abi: a.timelock.abi, functionName: "execute", args: [factory, 0n, data, `0x${"00".repeat(32)}`, salt] }));
    };
    const call = (fn: "setOriginAttester" | "setOpenSetup", arg: Address | boolean) => encodeFunctionData({ abi: a.factory.abi, functionName: fn, args: [arg] as never });
    const key = who("updater").address;

    // Launch state: off and no attester. Stating the launch expectations is the same as stating none (Rubicon's), and the MintReader is the pinned build.
    const launch = await verifyAssetBook(pub(), config({ expect: { originAttester: ZERO, openSetup: false } }), out, a, opts(outPath()), true);
    expect(launch.filter((r) => !r.ok).map((r) => r.check)).toEqual([]);
    expect(live(launch, /book\.mintReader\(\) runtime code is the pinned MintReader build/)).toMatchObject({ ok: true, got: "the pinned build" });
    // An older factory that is not a factory (the legacy mock has no openSetup) and the live factory itself are FAIL rows, never skipped.
    const named = await verifyAssetBook(pub(), config({ expect: { olderFactories: [{ address: legacy, label: "v6" }, { address: factory, label: "v7" }] } }), out, a, opts(outPath()), true);
    expect(live(named, new RegExp(`older factory v6 ${legacy}`, "i"))).toMatchObject({ ok: false, got: "not read" });
    expect(live(named, /expect\.olderFactories names the live factory/).ok).toBe(false);

    // Step 15 of the recut: the attester first, then open setup ON (each its own timelock operation).
    await viaTimelock(call("setOriginAttester", key), keccak256("0x15" as Hex));
    const attested = await verifyAssetBook(pub(), config({ expect: { originAttester: key, openSetup: false } }), out, a, opts(outPath()), true);
    expect(attested.filter((r) => !r.ok).map((r) => r.check)).toEqual([]);
    expect(live(attested, /originAttester\(\) is the config's expect\.originAttester/)).toMatchObject({ ok: true });
    // The launch wording now fails: the attester is set and the config says none.
    expect(live(await verifyAssetBook(pub(), config(), out, a, opts(outPath()), true), /factory\.originAttester\(\) is 0/).ok).toBe(false);

    await viaTimelock(call("setOpenSetup", true), keccak256("0x16" as Hex));
    expect(await rd<boolean>(factory, a.factory.abi, "openSetup")).toBe(true);
    const on = await verifyAssetBook(pub(), config({ expect: { originAttester: key, openSetup: true } }), out, a, opts(outPath()), true);
    expect(on.filter((r) => !r.ok).map((r) => r.check)).toEqual([]);
    expect(live(on, /factory\.openSetup\(\) is on \(the config's expect\.openSetup\)/)).toMatchObject({ ok: true });
    expect(live(on, /open setup is on only with an origin attester set/).ok).toBe(true);
    // The row the project's verify had before still fails by design when open setup is on and the config does not expect it.
    expect(live(await verifyAssetBook(pub(), config({ expect: { originAttester: key } }), out, a, opts(outPath()), true), /factory\.openSetup\(\) is off/)).toMatchObject({ ok: false, got: "true" });

    // Open setup on with no attester (the order broken): its own FAIL row, whatever the config expects.
    await viaTimelock(call("setOriginAttester", ZERO), keccak256("0x17" as Hex));
    const broken = await verifyAssetBook(pub(), config({ expect: { originAttester: ZERO, openSetup: true } }), out, a, opts(outPath()), true);
    expect(live(broken, /open setup is on only with an origin attester set/)).toMatchObject({ ok: false, got: "openSetup true, attester none" });

    // Back to the launch state, as the later tests expect: the refuser (the fast Safe) closes open setup at once.
    await wait(await wallet("fastSafe").writeContract({ address: factory, abi: a.factory.abi, functionName: "setOpenSetup", args: [false] }));
    const closed = await verifyAssetBook(pub(), config(), out, a, opts(outPath()), true);
    expect(closed.filter((r) => !r.ok).map((r) => r.check)).toEqual([]);
  });

  it("the same deploy runs with a 3-day delay: nothing in it depends on one hour or three days, and the plan names the config's delay", async () => {
    const cfg = config({ timelockDelaySeconds: THREE_DAYS });
    const path = join(dir, "three-days.json");
    const out = await deployAll(cfg, path);
    expect(await rd<bigint>(out.timelock as Address, arts().timelock.abi, "getMinDelay")).toBe(BigInt(THREE_DAYS));
    const rows = await verifyAssetBook(pub(), cfg, out, arts(), opts(path));
    // The first deploy's book holds the role now, not this one: this book holds none, as at deploy. The bridge's WETH slot is the first deploy's ETH adapter, bound to that
    // book: for this one it is a canonical adapter that answers another book, the one failing row (the handover rule).
    expect(rows.filter((r) => !r.ok).map((r) => r.check)).toEqual([expect.stringMatching(/canonical adapter \(the WETH slot\) 0x[0-9a-fA-F]+: book\(\) is this book \(it answers 0x[0-9a-fA-F]+: cut it over after the role has moved to this book and before the unfreeze\)/)]);
    await runAssetBook(pub(), undefined, cfg, arts(), opts(path), { send: false });
    const plan = loadAssetBookOutput(path).safePlan ?? [];
    expect(plan[0]?.decoded).toContain(`delay ${THREE_DAYS} s`);
    // A verify against a config with the other delay fails on the delay row.
    const wrong = await verifyAssetBook(pub(), config(), out, arts(), opts(path));
    expect(wrong.some((r) => !r.ok && /getMinDelay/.test(r.check))).toBe(true);
  });

  it("the MintReader answers by eth_call: a mint it reads, and the verdict for a gas mint", async () => {
    const mint = base58ToBytes32("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
    // An 82-byte classic mint: a mint authority, 6 decimals, initialised, no freeze authority.
    const authority = `01000000${"ab".repeat(32)}`;
    const data = `0x${authority}${"40420f0000000000"}${"06"}${"01"}${"00000000"}${"00".repeat(32)}` as Hex;
    const cpi = mockArtifact("MockCpi");
    await wait(await wallet("deployer").writeContract({ address: CPI, abi: cpi.abi, functionName: "setAccount", args: [mint, TOKEN_PROGRAM, data] }));
    const r = await readMint(pub(), output(), arts(), mint);
    expect(r.class).toBe("CopiedOut");
    expect(r.reason).toBe("None");
    expect(r.gas.ok).toBe(true);
    expect(r.decimals).toBe(6);
    // The wrapper factory has made no wrapper for this mint: `record` reverts, and the estimate says so without sending anything.
    expect(r.record).toMatch(/^reverts: .*NoWrapper/);
  });

  it("a successor book (--predecessor): the same timelock and MintReader are kept and nothing is deployed for them; the new book's predecessor() is the old book, so the old one can hand the role over", async () => {
    const old = output();
    const path = join(dir, "successor.json");
    const cfg = config({ predecessor: old.book, timelockCreationTx: old.txs["timelock"] });
    const log: string[] = [];
    const out = await deployAll(cfg, path, log);
    // The steps are the book, its factory and the ETH prepare: no MintReader, no timelock, no role steps.
    expect(Object.keys(out.txs)).toEqual(["book", "factory", "ethPrepare"]);
    expect(out.timelock?.toLowerCase()).toBe(old.timelock?.toLowerCase());
    expect(out.mintReader?.toLowerCase()).toBe(old.mintReader?.toLowerCase());
    expect(out.predecessor?.toLowerCase()).toBe((old.book as string).toLowerCase());
    expect(out.book?.toLowerCase()).not.toBe((old.book as string).toLowerCase());
    expect(log.join("\n")).not.toMatch(/create MintReader|create TimelockController/);
    const a = arts();
    expect((await rd<Address>(out.book as Address, a.book.abi, "predecessor")).toLowerCase()).toBe((old.book as string).toLowerCase());
    expect((await rd<Address>(out.book as Address, a.book.abi, "owner")).toLowerCase()).toBe((old.timelock as string).toLowerCase());
    expect((await rd<Address>(out.book as Address, a.book.abi, "mintReader")).toLowerCase()).toBe((old.mintReader as string).toLowerCase());
    const rows = await verifyAssetBook(pub(), cfg, out, a, opts(path));
    // The handover rule: the bridge's WETH slot is the old book's ETH adapter, which answers the old book, not this successor: a failing row until it is cut over. The old book's ETH mint is EVM-born
    // there and not held here (two rows); the bridge's manager is the predecessor (the first book took the role), so that row passes.
    expect(rows.filter((r) => !r.ok).map((r) => r.check)).toEqual([expect.stringMatching(/canonical adapter \(the WETH slot\) 0x[0-9a-fA-F]+: book\(\) is this book \(it answers 0x[0-9a-fA-F]+: cut it over after the role has moved to this book and before the unfreeze\)/), expect.stringMatching(/handover: the mint 0x[0-9a-f]+ is EVM-born .* neither EVM-born nor blocked in this one/), expect.stringMatching(/handover: this book holds the 1 refusals/)]);
    expect(rows.some((r) => /predecessor\(\) is the config's predecessor/.test(r.check))).toBe(true);
    expect(rows.some((r) => r.ok && /the predecessor's refuser\(\) is this book's refuser/.test(r.check))).toBe(true);
    expect(rows.some((r) => r.ok && /bridge\.bridgeManager\(\) is the predecessor/.test(r.check))).toBe(true);
    expect(rows.some((r) => r.ok && /the predecessor's grandfatherHash\(\) is this book's/.test(r.check))).toBe(true);
    expect(rows.some((r) => r.ok && /E1 has the grandfatherHash of the predecessor's E1/.test(r.check))).toBe(true);
    expect(rows.some((r) => r.ok && /no factory other than the configured one is a writer/.test(r.check))).toBe(true);
    // A verify of the same file as a first book fails on the predecessor row, and a file made for one predecessor is refused for another.
    await expect(verifyAssetBook(pub(), config(), out, a, opts(path))).rejects.toThrow(/predecessor/);
    await expect(runAssetBook(pub(), undefined, config({ predecessor: wrapperA }), a, opts(path), { send: false })).rejects.toThrow(/predecessor|not a book/);
  });

  it("a predecessor that is not a book of this bridge, home network and fast Safe is refused before anything is sent: each refusal is reached on its own, with its own message", async () => {
    const a = arts();
    // A book that differs from the live one in exactly one field: the book's constructor takes any of them, so each check in `readPredecessor` can be reached with the
    // config passing every check before it (the bridge's networkID, the wrapper factory's list, the legacy factory's grandfathered pair). The constructor itself reads the wrapper factory's list hash and
    // the legacy factory's wrapper for the listed mint, so every book carries the live list and a second legacy factory knows the same pair.
    const live = output();
    const list = [{ network: NETWORK, mint: base58ToBytes32(MINT_A), wrapper: wrapperA }];
    const legacyArt = mockArtifact("MockRomeSplFactory");
    const secondLegacy = (await wait(await wallet("deployer").deployContract({ abi: legacyArt.abi, bytecode: legacyArt.bytecode }))).contractAddress as Address;
    await wait(await wallet("deployer").writeContract({ address: secondLegacy, abi: legacyArt.abi, functionName: "forceToken", args: [base58ToBytes32(MINT_A), wrapperA, 1] }));
    // A book of another home network cannot carry the live list (every entry must be of its home network): it takes the empty list and a wrapper factory that carries the empty hash.
    const e1Art = mockArtifact("MockE1");
    const emptyE1 = (await wait(await wallet("deployer").deployContract({ abi: e1Art.abi, bytecode: e1Art.bytecode }))).contractAddress as Address;
    const bookWith = async (field: string, value: unknown, extra: Record<string, unknown> = {}, bookList: typeof list = list): Promise<Address> => {
      const c = {
        bridge, mintReader: live.mintReader as Address, romeSplFactory: e1, legacySplFactory: legacy, homeNetwork: NETWORK, timelock: live.timelock as Address,
        refuser: who("fastSafe").address, predecessor: ZERO as Address, gasNetwork: 0, gasToken: wrapperA, [field]: value, ...extra,
      };
      const r = await wait(await wallet("stranger").deployContract({ abi: a.book.abi, bytecode: a.book.bytecode, args: [c, [], bookList] }));
      return r.contractAddress as Address;
    };
    const otherBridge = await bookWith("bridge", e1);
    const otherLegacy = await bookWith("legacySplFactory", secondLegacy);
    const otherHome = await bookWith("homeNetwork", NETWORK + 1, { romeSplFactory: emptyE1 }, []);
    const otherRefuser = await bookWith("refuser", who("stranger").address);
    const before = await nonceOf("deployer");
    const never = opts(join(dir, "never-successor.json"));
    const refused = (cfg: AssetBookConfig, message: RegExp) => expect(runAssetBook(pub(), undefined, cfg, a, never, { send: false })).rejects.toThrow(message);
    await refused(config({ predecessor: ETH_SALT.slice(0, 42) }), /^the predecessor 0x[0-9a-fA-F]{40} has no code on this chain; stopping$/);
    await refused(config({ predecessor: wrapperA }), /does not answer owner\(\): it is not a book; stopping$/);
    await refused(config({ predecessor: otherBridge }), /^the predecessor's bridge\(\) is 0x\w+, the config's is 0x\w+: not a book of this bridge; stopping$/);
    await refused(config({ predecessor: otherLegacy }), /^the predecessor's legacySplFactory\(\) is 0x\w+, the config's is 0x\w+; stopping$/);
    await refused(config({ predecessor: otherHome }), new RegExp(`^the predecessor's homeNetwork\\(\\) is ${NETWORK + 1}, the config's is ${NETWORK}; stopping$`));
    await refused(config({ predecessor: otherRefuser }), /^the predecessor's refuser\(\) is 0x\w+, the config's fast Safe is 0x\w+; stopping$/);
    // The live book with another fast Safe in the config: the same refuser check, from the other side.
    await refused(config({ predecessor: live.book, fastSafe: who("stranger").address }), /^the predecessor's refuser\(\) is 0x\w+, the config's fast Safe is 0x\w+; stopping$/);
    // And a config for another home network never reaches the predecessor: the bridge's own networkID stops it first.
    await refused(config({ predecessor: live.book, homeNetwork: NETWORK + 1 }), new RegExp(`^the config's homeNetwork is ${NETWORK + 1} but the bridge's networkID\\(\\) is ${NETWORK}; stopping$`));
    expect(await nonceOf("deployer")).toBe(before);
    expect(existsSync(join(dir, "never-successor.json"))).toBe(false);
  });

  it("the CLI takes --predecessor, and refuses one that differs from the config's", async () => {
    const withPred = join(dir, "cfg-pred.json");
    writeFileSync(withPred, JSON.stringify({ ...JSON.parse(readFileSync(join(dir, "cfg.json"), "utf8")), predecessor: wrapperA }));
    const r = await cli(["deploy", "--config", withPred, "--env-file", join(dir, "env-ro"), "--out", join(dir, "cli-pred.json"), "--predecessor", output().book as string]);
    expect(r.status, r.text).toBe(1);
    expect(r.text).toMatch(/--predecessor and the config's predecessor differ/);
    // The same address twice is one choice: a dry run of the successor's first step (the book).
    const ok = await cli(["deploy", "--config", join(dir, "cfg.json"), "--env-file", join(dir, "env-ro"), "--out", join(dir, "cli-pred2.json"), "--predecessor", output().book as string]);
    expect(ok.status, ok.text).toBe(0);
    expect(ok.text).toMatch(/next step: book/);
    // A config whose "predecessor" is "" or null is a config with none: --predecessor fills it in (it is not a difference).
    for (const [i, empty] of ["", null].entries()) {
      const file = join(dir, `cfg-empty-pred-${i}.json`);
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(join(dir, "cfg.json"), "utf8")), predecessor: empty }));
      const filled = await cli(["deploy", "--config", file, "--env-file", join(dir, "env-ro"), "--out", join(dir, `cli-pred-empty-${i}.json`), "--predecessor", output().book as string]);
      expect(filled.status, filled.text).toBe(0);
      expect(filled.text).toMatch(/next step: book/);
    }
    // An empty --predecessor is not "no predecessor": it would deploy a first book by mistake, so it is refused with a message that says so, before anything is read or sent.
    const blank = await cli(["deploy", "--config", join(dir, "cfg.json"), "--env-file", join(dir, "env-ro"), "--out", join(dir, "cli-pred-blank.json"), "--predecessor", ""]);
    expect(blank.status).toBe(1);
    expect(blank.text).toMatch(/--predecessor is empty: give the predecessor book's address, or leave the flag out for a first book/);
    expect(existsSync(join(dir, "cli-pred-blank.json"))).toBe(false);
  });

  it("the CLI: a dry run needs no key and prints the plan; verify exits with a code; read-mint reads; no key or URL in any output", async () => {
    const a = (command: string, env = "env", ...extra: string[]) => [command, "--config", join(dir, "cfg.json"), "--env-file", join(dir, env), "--out", outPath(), ...extra];
    const before = await nonceOf("deployer");
    const d = await cli(a("deploy", "env-ro"));
    expect(d.status, d.text).toBe(0);
    expect(d.text).toMatch(/nothing left to send from the deployer/);
    expect(await nonceOf("deployer")).toBe(before);
    // The role moved in the plan's test above (the book is the bridge's manager now): verify without --role-moved fails on that row only.
    const v = await cli(a("verify", "env-ro"));
    expect(v.status).not.toBe(0);
    expect(v.text).toMatch(/FAIL .*bridgeManager/);
    const role = await cli(a("verify", "env-ro", "--role-moved"));
    // The env file names neither ESCROW_ATA nor PASS_THROUGH, and verify still reads the escrow accounts and the pass-through accounts (fail closed): this chain's Solana double holds no
    // accounts, and the config names no wsolMint, so those rows, and only those, are red.
    expect(role.status).not.toBe(0);
    const red = role.text.split("\n").filter((l) => l.startsWith("FAIL"));
    expect(red).toEqual([
      expect.stringMatching(/^FAIL escrow account of the ETH adapter \(the WETH slot\) 0x[0-9a-fA-F]+: could not be read/),
      expect.stringMatching(/^FAIL escrow account of the wSOL wrapper: the config has no wsolMint/),
      expect.stringMatching(/^FAIL E1's wSOL wrapper has ensure_account\(address\).*: the config has no wsolMint/),
      expect.stringMatching(/^FAIL pass-through account of the ETH adapter \(the WETH slot\) 0x[0-9a-fA-F]+: could not be read/),
    ]);
    expect(role.text).toMatch(/ok\s+escrow accounts: 2 wrapper\(s\) read/);
    expect(role.text).toMatch(/ok\s+pass-through accounts: 1 adapter\(s\) read/);
    const m = await cli(a("read-mint", "env-ro", "--mint", "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"));
    expect(m.status).toBe(0);
    expect(m.text).toMatch(/class\s+CopiedOut/);
  });

  it("the CLI refuses a send without a key, and without --expect-nonce, before sending anything", async () => {
    const before = await nonceOf("deployer");
    const noKey = await cli(["deploy", "--send", "--expect-nonce", "0", "--config", join(dir, "cfg.json"), "--env-file", join(dir, "env-ro"), "--out", join(dir, "fresh.json")]);
    expect(noKey.status).not.toBe(0);
    const noNonce = await cli(["deploy", "--send", "--config", join(dir, "cfg.json"), "--env-file", join(dir, "env"), "--out", join(dir, "fresh.json")]);
    expect(noNonce.status).not.toBe(0);
    expect(noNonce.text).toMatch(/--send needs --expect-nonce/);
    expect(await nonceOf("deployer")).toBe(before);
  });
});

// The ETH `prepare` keeps no salt that cannot land, never loses an adapter it sent, never writes the Admin Safe's plan for an
// adapter that does not read back, and refuses a send the node will not estimate. Each test deploys its own set (its own output file).
describe("the ETH prepare: retries, resumes and readbacks", () => {
  const SALT_2 = keccak256("0x65746820322d" as Hex);
  const lastStepIs = (name: string) => async (cfg: AssetBookConfig, path: string) => {
    for (let i = 0; i < 20; i++) {
      const o = opts(path);
      const dry = await runAssetBook(pub(), undefined, cfg, arts(), o, { send: false });
      if (!dry.step || dry.step.name === name) return;
      const before = await nonceOf("deployer");
      await runAssetBook(pub(), wallet("deployer") as never, cfg, arts(), o, { send: true, expectNonce: BigInt(before) });
    }
    throw new Error("the deploy did not reach the step");
  };
  const untilEthPrepare = lastStepIs("ethPrepare");
  const mockHelper = mockArtifact("MockHelper");

  it("a prepare the node refuses (a pre-funded mint) is never sent, drops its salt, and the next run draws a fresh one that lands", async () => {
    const cfg = config();
    const path = join(dir, "retry.json");
    await untilEthPrepare(cfg, path);
    const factory = loadAssetBookOutput(path).factory as Address;
    const adapter = getContractAddress({ from: factory, nonce: 1n });
    // Anyone can send lamports to the mint's address: the creation then reverts.
    await wait(await wallet("deployer").writeContract({ address: HELPER, abi: mockHelper.abi, functionName: "fund", args: [await mintOf(adapter, ETH_SALT), 1n] }));
    const before = await nonceOf("deployer");
    const log: string[] = [];
    const salts = [SALT_2];
    const o = opts(path, { log: (l) => log.push(l), randomSalt: () => salts.shift() as Hex });
    // The node refuses the estimate, so --send is refused, whatever the balance.
    await expect(runAssetBook(pub(), wallet("deployer") as never, cfg, arts(), o, { send: true, expectNonce: BigInt(before) })).rejects.toThrow(/refused the gas estimate: nothing is sent/);
    expect(await nonceOf("deployer")).toBe(before);
    // The salt that cannot land is gone from the file.
    expect(loadAssetBookOutput(path).ethPrepare).toBeUndefined();
    // The next dry run draws a fresh salt, and that one lands.
    const dry = await runAssetBook(pub(), undefined, cfg, arts(), o, { send: false });
    expect(dry.step?.name).toBe("ethPrepare");
    expect(dry.step?.decoded).toContain(SALT_2);
    expect(loadAssetBookOutput(path).ethPrepare?.salt).toBe(SALT_2);
    await stageEthMint(factory, SALT_2);
    const sent = await runAssetBook(pub(), wallet("deployer") as never, cfg, arts(), o, { send: true, expectNonce: BigInt(await nonceOf("deployer")) });
    expect(sent.sent).toBe(true);
    const out = loadAssetBookOutput(path);
    expect(out.ethPrepare?.salt).toBe(SALT_2);
    expect(out.ethPrepare?.adapter).toBe(adapter);
    expect(await rd<boolean>(factory, arts().factory.abi, "prepared", [adapter])).toBe(true);
  });

  it("a send whose receipt was never read is not lost: the tx hash is kept before the wait, and the next run adopts the one adapter it made, with no second prepare", async () => {
    const cfg = config();
    const path = join(dir, "resume.json");
    await untilEthPrepare(cfg, path);
    const factory = loadAssetBookOutput(path).factory as Address;
    await stageEthMint(factory, ETH_SALT);
    const adapter = getContractAddress({ from: factory, nonce: 1n });
    const real = pub();
    const crashing = { ...real, waitForTransactionReceipt: async () => { throw new Error("connection lost while waiting"); } };
    const before = await nonceOf("deployer");
    await expect(runAssetBook(crashing as never, wallet("deployer") as never, cfg, arts(), opts(path), { send: true, expectNonce: BigInt(before) })).rejects.toThrow(/connection lost/);
    expect(await nonceOf("deployer")).toBe(before + 1);
    expect(loadAssetBookOutput(path).ethPrepare?.txHash).toMatch(/^0x[0-9a-f]{64}$/);
    // The run again: nothing is sent; the adapter comes from the receipt, reads back, and the plan is written for it.
    const again = await runAssetBook(pub(), wallet("deployer") as never, cfg, arts(), opts(path), { send: true, expectNonce: BigInt(before + 1) });
    expect(again.sent).toBe(false);
    expect(await nonceOf("deployer")).toBe(before + 1);
    const out = loadAssetBookOutput(path);
    expect(out.ethPrepare?.adapter).toBe(adapter);
    expect(out.safePlan?.map((x) => x.name)).toEqual(["schedule:finishEth", "schedule:metadataEth", "execute:finishEth", "execute:metadataEth"]);
    expect((await pub().getCode({ address: getContractAddress({ from: factory, nonce: 2n }) })) ?? "0x").toBe("0x");
  });

  it("an adapter that does not read back is kept in the file, stops the run, and no Admin Safe plan is written for it, on this run or the next", async () => {
    const cfg = config();
    const path = join(dir, "badreadback.json");
    await untilEthPrepare(cfg, path);
    const factory = loadAssetBookOutput(path).factory as Address;
    // A mint of 8 decimals: the adapter says 9.
    await stageEthMint(factory, ETH_SALT, 1n, "08");
    const before = await nonceOf("deployer");
    await expect(runAssetBook(pub(), wallet("deployer") as never, cfg, arts(), opts(path), { send: true, expectNonce: BigInt(before) })).rejects.toThrow(/does not read back/);
    const kept = loadAssetBookOutput(path);
    expect(kept.ethPrepare?.adapter).toBeDefined();
    expect(kept.safePlan).toBeUndefined();
    await expect(runAssetBook(pub(), undefined, cfg, arts(), opts(path), { send: false })).rejects.toThrow(/does not read back/);
    expect(loadAssetBookOutput(path).safePlan).toBeUndefined();
    expect(await nonceOf("deployer")).toBe(before + 1);
  });
});

// ----- the handover rule, end to end, on a second bridge  -----
//
// Bridge 2: its manager (the deployer) maps an origin X to a PRE-v5 adapter BEFORE any book exists, so no book ever emits `Mapped` for it; the bridge's own
// `SetSovereignTokenAddress` is the only trace. The verifier must still fail on it. Then the order that can be followed: freeze the bridge, move the manager
// role to the successor, cut over every canonical adapter and the WETH slot, verify with --role-moved (all green), only then unfreeze.
describe("the handover rule on a second bridge: freeze, move the role, cut over, verify green, unfreeze", () => {
  const ORIGIN_X = "0x00000000000000000000000000000000000c0de1" as Address;
  const ORIGIN_NETWORK = 1;
  const ORIGIN_Y = "0x00000000000000000000000000000000000c0de2" as Address;
  const Y_SALT = keccak256("0x59" as Hex);
  const bridgeAbi = parseAbi([
    "function setMultipleSovereignTokenAddress(uint32[] originNetworks, address[] originTokenAddresses, address[] sovereignTokenAddresses, bool[] isNotMintable)",
    "function setBridgeManager(address)", "function bridgeManager() view returns (address)", "function WETHToken() view returns (address)",
    "function tokenInfoToWrappedToken(bytes32) view returns (address)", "function computeTokenProxyAddress(uint32 originNetwork, address originTokenAddress) view returns (address)", "function activateEmergencyState()", "function deactivateEmergencyState()", "function isEmergencyState() view returns (bool)",
  ]);
  let bridge2: Address;
  let block2 = 0;
  let cfg1: AssetBookConfig;
  let cfg2: AssetBookConfig;
  let path1 = "";
  let path2 = "";
  let out1: AssetBookOutput;
  let out2: AssetBookOutput;
  let preV5: Address;
  /** The bridge's default ERC-20 of origin Y: the form the first book's real `map` marks legacy. */
  let yDefault: Address;

  const bad = (rows: { ok: boolean; check: string }[]) => rows.filter((r) => !r.ok).map((r) => r.check);
  const ok_ = (r: { ok: boolean }) => r.ok;
  const asBridge = (fn: string, args: unknown[], from = "deployer") => wallet(from).writeContract({ address: bridge2, abi: bridgeAbi, functionName: fn as never, args: args as never } as never).then(wait);
  const deployMock = async (name: string, args: unknown[] = []): Promise<Address> => {
    const m = mockArtifact(name);
    return (await wait(await wallet("deployer").deployContract({ abi: m.abi, bytecode: m.bytecode, args } as never))).contractAddress as Address;
  };
  /** The old book's owner, the timelock, runs one call after its delay: the Admin Safe schedules, time passes, the Admin Safe executes. */
  const viaTimelock = async (out: AssetBookOutput, target: Address, data: Hex, salt: Hex) => {
    const timelock = out.timelock as Address;
    const t = arts().timelock.abi;
    await wait(await wallet("adminSafe").writeContract({ address: timelock, abi: t, functionName: "schedule", args: [target, 0n, data, `0x${"00".repeat(32)}`, salt, BigInt(HOUR)] }));
    await advance(HOUR + 1);
    await wait(await wallet("adminSafe").writeContract({ address: timelock, abi: t, functionName: "execute", args: [target, 0n, data, `0x${"00".repeat(32)}`, salt] }));
  };
  /** The Admin Safe's plan for the ETH adapter: finishEth and metadataEth scheduled together, executed in order after the delay. */
  const runEthPlan = async (cfg: AssetBookConfig, path: string) => {
    await runAssetBook(pub(), undefined, cfg, arts(), opts(path), { send: false });
    const plan = loadAssetBookOutput(path).safePlan ?? [];
    expect(plan.map((s) => s.name)).toEqual(["schedule:finishEth", "schedule:metadataEth", "execute:finishEth", "execute:metadataEth"]);
    const send = async (s: { to: Address; data: Hex }) => expect((await wait(await wallet("adminSafe").sendTransaction({ to: s.to, data: s.data }))).status).toBe("success");
    await send(plan[0] as never);
    await send(plan[1] as never);
    await advance(HOUR + 1);
    await send(plan[2] as never);
    await send(plan[3] as never);
  };
  /** Stands in for a factory's `finish` of an origin: the BOOK (the bridge's manager) remaps the origin to `adapter`. The real `map` is covered by the forge suites. */
  const remapAsBook = async (book: Address, adapter: Address, origin: Address = ORIGIN_X) => {
    await rpc("anvil_setBalance", [book, "0x56bc75e2d63100000"]);
    await rpc("anvil_impersonateAccount", [book]);
    try {
      const w = createWalletClient({ account: book, chain: chain(), transport: http(anvil.url) });
      await wait(await w.writeContract({ address: bridge2, abi: bridgeAbi, functionName: "setMultipleSovereignTokenAddress", args: [[ORIGIN_NETWORK], [origin], [adapter], [false]] }));
    } finally {
      await rpc("anvil_stopImpersonatingAccount", [book]);
    }
  };
  const mappingOf = (origin: Address) => rd<Address>(bridge2, bridgeAbi as Abi, "tokenInfoToWrappedToken", [keccak256(`0x0000000${ORIGIN_NETWORK}${origin.slice(2)}` as Hex)]);
  const mappingOfX = () => mappingOf(ORIGIN_X);

  it("a mapping that predates the first book and stays pre-v5 fails, though no book ever emitted Mapped for it; the config's bridgeDeploymentBlock is needed", async () => {
    block2 = Number(await pub().getBlockNumber());
    const bridgeCfg = {
      networkID: NETWORK,
      gasToken: { address: wrapperA, network: 0, metadata: encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], ["Rome Gas Placeholder", "RGP", 18]) as Hex },
      sovereignWETH: { address: ZERO as Address, isNotMintable: false },
      bridgeManager: who("deployer").address, gerUpdater: who("updater").address, gerRemover: who("deployer").address,
      emergencyPauser: who("deployer").address, emergencyUnpauser: who("deployer").address,
      proxiedTokensAdmin: who("deployer").address, proxyAdminOwner: who("deployer").address,
    };
    bridge2 = (await deploySovereignBridge(pub(), wallet("stranger") as never, bridgeCfg, loadArtifacts(), { dryRun: false, legacyTx: false, log: () => undefined })).contracts["bridgeProxy"] as Address;
    // The manager (the deployer) maps X to a pre-v5 adapter before any book exists.
    preV5 = await deployMock("MockPreV5Adapter");
    await asBridge("setMultipleSovereignTokenAddress", [[ORIGIN_NETWORK], [ORIGIN_X], [preV5], [false]]);
    expect((await mappingOfX()).toLowerCase()).toBe(preV5.toLowerCase());

    cfg1 = config({ bridge: bridge2, bridgeDeploymentBlock: block2 });
    path1 = join(dir, "handover-first.json");
    out1 = await deployAll(cfg1, path1);
    const rows = await verifyAssetBook(pub(), cfg1, out1, arts(), opts(path1));
    // Two FAIL rows: X (pre-v5, no Mapped event anywhere) and the WETH slot (the bridge's own default token until finishEth).
    expect(bad(rows)).toEqual([
      expect.stringMatching(new RegExp(`canonical adapter \\(origin ${ORIGIN_NETWORK}/${ORIGIN_X}\\) ${preV5}: pre-v5 adapter still canonical`, "i")),
      expect.stringMatching(/the WETH slot does not answer book\(\)/),
    ]);
    // No book has emitted Mapped: the origin came from the bridge's own event.
    expect(await pub().getLogs({ address: out1.book as Address, event: parseAbi(["event Mapped(uint32 indexed originNetwork, address indexed originToken, address adapter, address previous, bool cutover)"])[0], fromBlock: 0n })).toEqual([]);
    // Without the bridge's deployment block in the config the rows cannot read the bridge's events: a FAIL row, never a shorter list.
    const { bridgeDeploymentBlock: _unused, ...withoutBlock } = cfg1;
    void _unused;
    const none = await verifyAssetBook(pub(), withoutBlock as AssetBookConfig, out1, arts(), opts(path1));
    expect(bad(none)).toEqual([expect.stringMatching(/canonical adapters: they could not be read \(the config has no bridgeDeploymentBlock/)]);
    // A bridgeDeploymentBlock later than the bridge's deployment would silently drop the mappings before it: the bridge already has code at block - 1, so it is a FAIL row, never a shorter list.
    const late = await verifyAssetBook(pub(), { ...cfg1, bridgeDeploymentBlock: Number(await pub().getBlockNumber()) } as AssetBookConfig, out1, arts(), opts(path1));
    expect(bad(late)).toEqual([expect.stringMatching(/canonical adapters: they could not be read \(bridgeDeploymentBlock \d+ is later than the bridge's deployment: the bridge already has code at block/)]);
    // The right block passes the check and says so.
    expect(rows.some((r) => r.ok && /the scan of the bridge's mapping events starts at bridgeDeploymentBlock \d+, the bridge has no code at block/.test(r.check))).toBe(true);
  });

  it("the first book takes the role and cuts every canonical adapter over (X remapped to an adapter of its book, the ETH adapter finished): the run with --role-moved is green", async () => {
    await asBridge("setBridgeManager", [out1.book as Address]);
    await remapAsBook(out1.book as Address, await deployMock("MockV5Adapter", [out1.book as Address]));
    await runEthPlan(cfg1, path1);
    const eth1 = out1.ethPrepare?.adapter as Address;
    expect((await rd<Address>(bridge2, bridgeAbi as Abi, "WETHToken")).toLowerCase()).toBe(eth1.toLowerCase());
    const rows = await verifyAssetBook(pub(), cfg1, out1, arts(), opts(path1), true);
    expect(bad(rows)).toEqual([]);
    // The WETH slot and X were both probed: no row passes without book.
    expect(rows.some((r) => r.ok && /canonical adapter \(the WETH slot\) .*: book\(\) is this book/.test(r.check))).toBe(true);
    expect(rows.some((r) => r.ok && new RegExp(`canonical adapter \\(origin ${ORIGIN_NETWORK}/${ORIGIN_X}\\) .*: book\\(\\) is this book`, "i").test(r.check))).toBe(true);
  });

  it("an ERC-20 end to end on the first book: prepare-erc20 against the real factory, schedule-erc20 against the real timelock, the plan's steps; the real map marks the bridge's default ERC-20 legacy", async () => {
    const a = arts();
    const book1 = out1.book as Address;
    const factory1 = out1.factory as Address;
    // Origin Y sits on the bridge's default ERC-20 (the computed proxy address, as a claim of it leaves it).
    yDefault = await rd<Address>(bridge2, bridgeAbi as Abi, "computeTokenProxyAddress", [ORIGIN_NETWORK, ORIGIN_Y]);
    await remapAsBook(book1, yDefault, ORIGIN_Y);
    expect((await mappingOf(ORIGIN_Y)).toLowerCase()).toBe(yDefault.toLowerCase());
    const spec = parseErc20Tokens({ y: { originNetwork: ORIGIN_NETWORK, originToken: ORIGIN_Y, name: "Token Y (Rome)", symbol: "TKY", originDecimals: 18, splDecimals: 9 } })["y"] as Erc20Spec;
    const o = opts(path1, { randomSalt: () => Y_SALT });

    // prepare-erc20: a dry run sends nothing; the send makes the adapter (the mint staged on the double of the Solana side), reads it back, and a second send does nothing.
    const dry = await runErc20Prepare(pub(), undefined, cfg1, a, o, { send: false }, "y", spec);
    expect(dry.sent).toBe(false);
    await stageEthMint(factory1, Y_SALT, BigInt(await pub().getTransactionCount({ address: factory1 })));
    const nonce = await nonceOf("deployer");
    const prepared = await runErc20Prepare(pub(), wallet("deployer") as never, cfg1, a, o, { send: true, expectNonce: BigInt(nonce) }, "y", spec);
    expect(prepared.sent).toBe(true);
    const adapter = prepared.adapter as Address;
    expect(await rd<boolean>(factory1, a.factory.abi, "prepared", [adapter])).toBe(true);
    expect(loadAssetBookOutput(path1).erc20?.["y"]?.adapter?.toLowerCase()).toBe(adapter.toLowerCase());
    const again = await runErc20Prepare(pub(), wallet("deployer") as never, cfg1, a, o, { send: true, expectNonce: BigInt(await nonceOf("deployer")) }, "y", spec);
    expect(again.sent).toBe(false);

    // schedule-erc20: one operation, its id the timelock's own, the steps in the output file.
    const steps = await planErc20Operation(pub(), cfg1, a, o, "y", spec, "finish");
    expect(steps.map((s) => s.name)).toEqual(["schedule:finish:y", "execute:finish:y"]);
    expect(loadAssetBookOutput(path1).erc20Plan?.map((s) => s.name)).toEqual(["schedule:finish:y", "execute:finish:y"]);
    // A config delay below the timelock's minimum is refused.
    await expect(planErc20Operation(pub(), { ...cfg1, timelockDelaySeconds: HOUR - 1 } as AssetBookConfig, a, o, "y", spec, "finish")).rejects.toThrow(/below the timelock's getMinDelay/);

    // The plan's steps from the Admin Safe (the executor takes them by name: schedule:finish:y, then execute:finish:y after the delay).
    const send = async (s: { to: Address; data: Hex }) => wait(await wallet("adminSafe").sendTransaction({ to: s.to, data: s.data }));
    expect((await send(steps[0] as never)).status).toBe("success");
    await expect(wallet("adminSafe").sendTransaction({ to: steps[1]?.to as Address, data: steps[1]?.data as Hex })).rejects.toThrow();
    await advance(HOUR + 1);
    expect((await send(steps[1] as never)).status).toBe("success");
    expect(await rd<boolean>(factory1, a.factory.abi, "finished", [adapter])).toBe(true);
    expect((await mappingOf(ORIGIN_Y)).toLowerCase()).toBe(adapter.toLowerCase());
    // The book's own `map` marked the old default ERC-20 legacy.
    expect(await rd<boolean>(book1, a.book.abi, "isLegacy", [yDefault])).toBe(true);
    const marked = await pub().getLogs({ address: book1, event: parseAbi(["event LegacyMarked(bytes32 indexed key, address indexed token)"])[0], fromBlock: 0n });
    expect(marked.map((l) => l.args.token?.toLowerCase())).toEqual([yDefault.toLowerCase()]);
  });

  it("a successor book: freeze, move the role, cut over every adapter and the WETH slot, verify with --role-moved (green), and only then unfreeze", async () => {
    cfg2 = config({ bridge: bridge2, bridgeDeploymentBlock: block2, predecessor: out1.book, timelockCreationTx: out1.txs["timelock"] });
    path2 = join(dir, "handover-successor.json");
    out2 = await deployAll(cfg2, path2);
    const a = arts();
    const book1 = out1.book as Address;
    const book2 = out2.book as Address;

    // Before the handover the successor can cut nothing over: X and the WETH slot answer the first book, two FAIL rows (the order below is what clears them).
    const before = await verifyAssetBook(pub(), cfg2, out2, a, opts(path2));
    // Three for the adapters (X, Y and the WETH slot), and the first book's two EVM-born mints (ETH's and Y's adapter) are not held by the successor: a row each and the summary. Y's legacy form is held
    // without a mark: the first book's real `map` marked it, and the successor's factory did not make it, so it can never map (or mark) it.
    expect(bad(before).length).toBe(6);
    expect(bad(before).some((c) => new RegExp(`origin ${ORIGIN_NETWORK}/${ORIGIN_Y}`, "i").test(c) && /it answers/.test(c))).toBe(true);
    expect(bad(before).some((c) => /legacy in a predecessor/.test(c))).toBe(false);
    expect(bad(before).some((c) => /\(the WETH slot\)/.test(c) && /it answers/.test(c))).toBe(true);
    expect(bad(before).some((c) => new RegExp(`origin ${ORIGIN_NETWORK}/${ORIGIN_X}`, "i").test(c) && /it answers/.test(c))).toBe(true);

    // The open-path expectation: X and Y answer the first book and are counted as exit-only there (two expected), so their rows turn ok; the WETH slot and the first book's
    // EVM-born mints stay FAIL rows, and a count that is not the expected one is its own FAIL row.
    const counted = await verifyAssetBook(pub(), { ...cfg2, expect: { ...cfg2.expect, openPathLegacy: 2 } } as AssetBookConfig, out2, a, opts(path2));
    expect(bad(counted).length).toBe(4);
    expect(bad(counted).some((c) => /open-path legacy/.test(c))).toBe(false);
    expect(bad(counted).some((c) => /\(the WETH slot\)/.test(c) && /it answers/.test(c))).toBe(true);
    expect(counted.filter((r) => ok_(r) && /open-path legacy adapter, still answers the predecessor book/.test(r.check)).length).toBe(2);
    expect(counted.find((r) => /open-path legacy adapter\(s\) still answer/.test(r.check))).toMatchObject({ ok: true, got: "2", want: "2" });
    const miscounted = await verifyAssetBook(pub(), { ...cfg2, expect: { ...cfg2.expect, openPathLegacy: 7 } } as AssetBookConfig, out2, a, opts(path2));
    expect(miscounted.find((r) => /open-path legacy adapter\(s\) still answer/.test(r.check))).toMatchObject({ ok: false, got: "2", want: "7" });

    // 1. Freeze the bridge.
    await asBridge("activateEmergencyState", []);
    expect(await rd<boolean>(bridge2, bridgeAbi as Abi, "isEmergencyState")).toBe(true);

    // 2. Move the manager role to the successor: the first book's owner (the timelock) calls the first book's setBridgeManager. The freeze leaves the manager's calls open.
    await viaTimelock(out1, book1, encodeFunctionData({ abi: a.book.abi, functionName: "setBridgeManager", args: [book2] }), keccak256("0x11" as Hex));
    expect((await rd<Address>(bridge2, bridgeAbi as Abi, "bridgeManager")).toLowerCase()).toBe(book2.toLowerCase());
    // The role is moved but nothing is cut over yet: still the same two FAIL rows, and the bridgeManager row passes.
    const moved = await verifyAssetBook(pub(), cfg2, out2, a, opts(path2), true);
    expect(bad(moved).length).toBe(6);
    expect(rows(moved, /bridgeManager\(\) is the book/)).toBe(true);

    // 3. Cut over: X to an adapter of the successor's book, the WETH slot to the successor's ETH adapter (finishEth, through the timelock, while frozen).
    await remapAsBook(book2, await deployMock("MockV5Adapter", [book2]));
    await remapAsBook(book2, await deployMock("MockV5Adapter", [book2]), ORIGIN_Y);
    await runEthPlan(cfg2, path2);
    expect((await rd<Address>(bridge2, bridgeAbi as Abi, "WETHToken")).toLowerCase()).toBe((out2.ethPrepare?.adapter as Address).toLowerCase());

    // The successor learns an EVM-born mint only from an adapter of its own factory, so the first book's EVM-born mints are blocked on the successor (the refuser, instantly).
    const born = await pub().getLogs({ address: book1, event: parseAbi(["event EvmBornMint(bytes32 indexed mint, bytes32 indexed originKey)"])[0], fromBlock: 0n });
    expect(born.length).toBeGreaterThan(0);
    for (const l of born) await wait(await wallet("fastSafe").writeContract({ address: book2, abi: a.book.abi, functionName: "refuseMint", args: [l.args.mint as Hex, "the first book's EVM-born mint", ""] }));

    // 4. The run with the role moved: every row green.
    const after = await verifyAssetBook(pub(), cfg2, out2, a, opts(path2), true);
    expect(bad(after)).toEqual([]);
    // Held: two EVM-born mints (blocked above) and Y's legacy form, which the successor does not mark.
    expect(rows(after, /handover: this book holds the 3 refusals/)).toBe(true);
    expect(await rd<boolean>(book1, a.book.abi, "isLegacy", [yDefault])).toBe(true);
    expect(await rd<boolean>(book2, a.book.abi, "isLegacy", [yDefault])).toBe(false);
    expect(await rd<boolean>(out2.factory as Address, a.factory.abi, "isAdapter", [yDefault])).toBe(false);
    expect(await rd<boolean>(bridge2, bridgeAbi as Abi, "isEmergencyState")).toBe(true);

    // 5. Only then unfreeze.
    await asBridge("deactivateEmergencyState", []);
    expect(await rd<boolean>(bridge2, bridgeAbi as Abi, "isEmergencyState")).toBe(false);
  });

  const rows = (list: { ok: boolean; check: string }[], re: RegExp) => list.some((r) => r.ok && re.test(r.check));
});
