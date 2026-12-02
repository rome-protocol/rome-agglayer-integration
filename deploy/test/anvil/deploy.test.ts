// Deploys the sovereign bridge and GER to a local anvil through the real CLI, then moves assets
// through the deployed bridge: claimAsset (ether and a wrapped ERC-20) and bridgeAsset back out.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createPublicClient, createWalletClient, encodeAbiParameters, http, keccak256, concat, pad, parseEther, zeroAddress,
  type Address, type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadArtifacts } from "../../src/artifacts.ts";
import type { Output } from "../../src/deploy.ts";
import { startAnvil, type Anvil } from "../helpers/anvil.ts";
import { ExitTree, leafValue } from "../helpers/merkle.ts";

const NETWORK_ID = 7;
const deployDir = new URL("../..", import.meta.url).pathname;
const art = loadArtifacts();

let anvil: Anvil;
let dir: string;
const keys = Object.fromEntries(
  ["deployer", "updater", "admin", "user", "other"].map((n) => [n, generatePrivateKey()]),
) as Record<string, Hex>;
const who = (n: string) => privateKeyToAccount(keys[n] as Hex);
const secret = (n: string) => (keys[n] as Hex).slice(2);

function cli(args: string[]) {
  const r = spawnSync(process.execPath, ["src/cli.ts", ...args], { cwd: deployDir, encoding: "utf8" });
  const text = `${r.stdout}${r.stderr}`;
  // Keys and the key-bearing env file never show up in output.
  for (const n of Object.keys(keys)) expect(text).not.toContain(secret(n));
  return { status: r.status, text };
}

function writeConfig(name: string, extra: object = {}): string {
  const addr = (n: string) => who(n).address;
  const p = join(dir, `${name}.json`);
  writeFileSync(p, JSON.stringify({
    networkID: NETWORK_ID, bridgeManager: addr("admin"), gerUpdater: addr("updater"), emergencyManager: addr("admin"),
    proxiedTokensAdmin: addr("admin"), proxyAdminOwner: addr("admin"), ...extra,
  }));
  return p;
}

beforeAll(async () => {
  anvil = await startAnvil();
  dir = mkdtempSync(join(tmpdir(), "agglayer-deploy-"));
  writeFileSync(join(dir, "env"), `DEPLOYER_PRIVATE_KEY=${secret("deployer")}\nRPC_URL=${anvil.url}\n`);
  const pub = createPublicClient({ transport: http(anvil.url) });
  for (const n of Object.keys(keys)) await pub.request({ method: "anvil_setBalance" as never, params: [who(n).address, "0x56bc75e2d63100000"] as never });
});
afterAll(() => anvil?.stop());

describe("sovereign bridge on anvil", () => {
  const out = () => join(dir, "out.json");
  const pub = () => createPublicClient({ transport: http(anvil.url) });
  let result: Output;

  it("a dry run only estimates", async () => {
    const before = await pub().getTransactionCount({ address: who("deployer").address });
    const r = cli(["--config", writeConfig("cfg"), "--env-file", join(dir, "env"), "--dry-run"]);
    expect(r.status).toBe(0);
    for (const step of ["proxyAdmin", "bridgeImplementation", "bridgeProxy", "gerImplementation", "gerProxy", "proxyAdminTransferOwnership"]) {
      expect(r.text).toMatch(new RegExp(`${step}: estimated gas \\d+`));
    }
    expect(r.text).toMatch(/bridgeInitialize: not estimated/);
    expect(await pub().getTransactionCount({ address: who("deployer").address })).toBe(before);
    expect(existsSync(out())).toBe(false);
  });

  it("deploys, initialises and verifies every role", () => {
    const r = cli(["--config", join(dir, "cfg.json"), "--env-file", join(dir, "env"), "--out", out()]);
    expect(r.text).toContain("done:");
    expect(r.status).toBe(0);
    result = JSON.parse(readFileSync(out(), "utf8")) as Output;
    expect(Object.keys(result.contracts).sort()).toEqual(
      ["bridgeImplementation", "bridgeLib", "bridgeProxy", "gerImplementation", "gerProxy", "proxyAdmin", "tokenWrappedImplementation"],
    );
    expect(result.initialized && result.ownershipTransferred).toBe(true);
    expect(Object.keys(result.txs ?? {})).toEqual(expect.arrayContaining(["bridgeProxy", "gerProxy", "bridgeInitialize"]));
    expect(result.txs?.["bridgeProxy"]).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("a chain that is not Rome keeps --gas-limit for a creation (only a node that answers the Rome-only method is Rome, whatever its chain id)", async () => {
    // A dry run: it reads and estimates and sends nothing, so it shows the flag is not refused here without a send's timing on the runner.
    const before = await pub().getTransactionCount({ address: who("deployer").address });
    const r = cli(["--config", join(dir, "cfg.json"), "--env-file", join(dir, "env"), "--gas-limit", "12000000", "--dry-run"]);
    expect(r.status, r.text).toBe(0);
    expect(r.text).toMatch(/proxyAdmin: estimated gas \d+/);
    expect(r.text).not.toMatch(/refused/);
    expect(await pub().getTransactionCount({ address: who("deployer").address })).toBe(before);
  });

  it("a repeat run changes nothing", async () => {
    const before = await pub().getTransactionCount({ address: who("deployer").address });
    const r = cli(["--config", join(dir, "cfg.json"), "--env-file", join(dir, "env"), "--out", out()]);
    expect(r.status).toBe(0);
    expect(r.text).toContain("bridgeProxy: already deployed, skipped");
    expect(await pub().getTransactionCount({ address: who("deployer").address })).toBe(before);
  });

  it("claimAsset and bridgeAsset work on the deployed bridge", async () => {
    const c = result.contracts as Record<string, Address>;
    const bridge = c["bridgeProxy"] as Address;
    const ger = c["gerProxy"] as Address;
    const client = pub();
    const wallet = (n: string) => createWalletClient({ account: who(n), transport: http(anvil.url) });
    const send = async (n: string, address: Address, abi: typeof art.bridge.abi, functionName: string, args: unknown[], value = 0n) => {
      const hash = await wallet(n).writeContract({ address, abi, functionName, args, value, chain: null });
      const rc = await client.waitForTransactionReceipt({ hash });
      expect(rc.status).toBe("success");
    };
    const user = who("user").address;
    const token = "0x00000000000000000000000000000000000000c1" as Address;
    const meta = encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], ["Test Token", "TST", 18]);

    // The L1 side: one ether deposit and one ERC-20 deposit for the user, in one exit tree.
    const leaf = (originToken: Address, amount: bigint, metadata: Hex) =>
      leafValue({ leafType: 0, originNetwork: 0, originToken, destNetwork: NETWORK_ID, destAddress: user, amount, metadata });
    const etherAmount = parseEther("1");
    const tokenAmount = 500n;
    const tree = new ExitTree();
    tree.add(leaf(zeroAddress, etherAmount, "0x"));
    tree.add(leaf(token, tokenAmount, meta));
    const mainnetRoot = tree.root();
    const rollupRoot = pad("0x00");

    // The AggOracle key inserts the global exit root; the bridge needs native balance to pay out
    // ether, as a sovereign genesis pre-funds it.
    await send("updater", ger, art.ger.abi, "insertGlobalExitRoot", [keccak256(concat([mainnetRoot, rollupRoot]))]);
    await client.request({ method: "anvil_setBalance" as never, params: [bridge, "0x56bc75e2d63100000"] as never });

    const mainnetFlag = 2n ** 64n;
    const claim = (index: number, originToken: Address, amount: bigint, metadata: Hex) =>
      send("other", bridge, art.bridge.abi, "claimAsset", [
        tree.proof(index), Array(32).fill(rollupRoot), mainnetFlag + BigInt(index), mainnetRoot, rollupRoot,
        0, originToken, NETWORK_ID, user, amount, metadata,
      ]);

    const ethBefore = await client.getBalance({ address: user });
    await claim(0, zeroAddress, etherAmount, "0x");
    expect((await client.getBalance({ address: user })) - ethBefore).toBe(etherAmount);

    await claim(1, token, tokenAmount, meta);
    const wrapped = (await client.readContract({
      address: bridge, abi: art.bridge.abi, functionName: "getTokenWrappedAddress", args: [0, token],
    })) as Address;
    const erc20 = [{ type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] }] as const;
    expect(await client.readContract({ address: wrapped, abi: erc20, functionName: "balanceOf", args: [user] })).toBe(tokenAmount);
    // The wrapped token's proxy admin is the proxied-tokens admin from the config.
    const adminSlot = await client.getStorageAt({ address: wrapped, slot: "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103" });
    expect(`0x${adminSlot?.slice(26)}`.toLowerCase()).toBe(who("admin").address.toLowerCase());

    // Out again: ether and the wrapped token both leave as new exit-tree leaves.
    const count = () => client.readContract({ address: bridge, abi: art.bridge.abi, functionName: "depositCount" });
    expect(await count()).toBe(0n);
    await send("user", bridge, art.bridge.abi, "bridgeAsset", [0, who("other").address, parseEther("0.25"), zeroAddress, true, "0x"], parseEther("0.25"));
    const approve = [{ type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "bool" }] }] as const;
    const hash = await wallet("user").writeContract({ address: wrapped, abi: approve, functionName: "approve", args: [bridge, tokenAmount], chain: null });
    await client.waitForTransactionReceipt({ hash });
    await send("user", bridge, art.bridge.abi, "bridgeAsset", [0, who("other").address, tokenAmount, wrapped, true, "0x"]);
    expect(await count()).toBe(2n);
    expect(await client.readContract({ address: wrapped, abi: erc20, functionName: "balanceOf", args: [user] })).toBe(0n);
  });

  it("an ERC-20 gas token chain also deploys its wrapped WETH", () => {
    const cfg = writeConfig("erc20", {
      gasToken: { address: "0x00000000000000000000000000000000000000d1", network: 0, metadata: { name: "USD Coin", symbol: "USDC", decimals: 6 } },
    });
    const r = cli(["--config", cfg, "--env-file", join(dir, "env"), "--out", join(dir, "erc20-out.json")]);
    expect(r.status).toBe(0);
    const o = JSON.parse(readFileSync(join(dir, "erc20-out.json"), "utf8")) as Output;
    expect(o.contracts["wethToken"]).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });

  it("a wrong deployer on an existing output file is refused", () => {
    writeFileSync(join(dir, "env2"), `DEPLOYER_PRIVATE_KEY=${secret("other")}\nRPC_URL=${anvil.url}\n`);
    const r = cli(["--config", join(dir, "cfg.json"), "--env-file", join(dir, "env2"), "--out", out()]);
    expect(r.status).toBe(1);
    expect(r.text).toMatch(/another chain, deployer or networkID/);
  });
});
