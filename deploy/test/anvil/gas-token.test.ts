// The Rome gas-token setup end to end on two local anvils: an "L1" (chain id 31338) and a "Hadrian"
// (chain id 200010, behind a Rome-shaped front that answers the Rome-only method, so the CLI applies its Rome rules for real). The placeholder is deployed to the
// L1, the sovereign bridge to Hadrian with the placeholder as its gas token, and then the design's
// tests run:
// Readback, ETH in arrives as WETH, WETH out leaves as ETH, native out is refused.
// Nothing here is deployed anywhere real.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  concat, createPublicClient, createWalletClient, decodeErrorResult, decodeEventLog, encodeAbiParameters,
  encodeFunctionData, http, keccak256, encodePacked, pad, parseAbi, parseEther, zeroAddress, type Address, type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadArtifacts } from "../../src/artifacts.ts";
import type { Output } from "../../src/deploy.ts";
import { PLACEHOLDER_METADATA, type PlaceholderOutput } from "../../src/placeholder.ts";
import { startAnvil, startRomeLike, type Anvil } from "../helpers/anvil.ts";
import { forgeArtifact } from "../helpers/forge.ts";
import { ExitTree, leafValue } from "../helpers/merkle.ts";

const ROME_ID = 200010;
const L1_ID = 31338;
const NETWORK_ID = 7;
const deployDir = new URL("../..", import.meta.url).pathname;
const art = loadArtifacts();
const l1BridgeArtifact = JSON.parse(
  readFileSync(new URL("../../../contracts/lib/agglayer-contracts/compiled-contracts/AgglayerBridge.json", import.meta.url), "utf8"),
) as { abi: never; bytecode: Hex };

let l1: Anvil;
let l2: Anvil;
let dir: string;
const keys = Object.fromEntries(
  ["deployer", "l1deployer", "updater", "admin", "user", "other"].map((n) => [n, generatePrivateKey()]),
) as Record<string, Hex>;
const who = (n: string) => privateKeyToAccount(keys[n] as Hex);
const secret = (n: string) => (keys[n] as Hex).slice(2);

function run(script: string, args: string[]) {
  const r = spawnSync(process.execPath, [script, ...args], { cwd: deployDir, encoding: "utf8" });
  const text = `${r.stdout}${r.stderr}`;
  for (const n of Object.keys(keys)) expect(text).not.toContain(secret(n));
  return { status: r.status, text };
}
const cli = (args: string[]) => run("src/cli.ts", args);
const placeholderCli = (args: string[]) => run("src/placeholder-cli.ts", args);

const l1pub = () => createPublicClient({ transport: http(l1.url) });
const l2pub = () => createPublicClient({ transport: http(l2.url) });
const fund = async (anvil: Anvil, addr: Address) =>
  void (await createPublicClient({ transport: http(anvil.url) }).request({ method: "anvil_setBalance" as never, params: [addr, "0x56bc75e2d63100000"] as never }));

const erc20 = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function totalSupply() view returns (uint256)",
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function approve(address,uint256) returns (bool)",
]);

beforeAll(async () => {
  l1 = await startAnvil(L1_ID);
  l2 = await startRomeLike(ROME_ID);
  dir = mkdtempSync(join(tmpdir(), "agglayer-gastoken-"));
  for (const n of Object.keys(keys)) {
    await fund(l1, who(n).address);
    await fund(l2, who(n).address);
  }
  // The L2 env carries the read-only L1 endpoint as well; the L1 env file carries the L1 deployer key.
  writeFileSync(join(dir, "env"), `DEPLOYER_PRIVATE_KEY=${secret("deployer")}\nRPC_URL=${l2.url}\nL1_RPC_URL=${l1.url}\n`);
  writeFileSync(join(dir, "env-l1"), `L1_DEPLOYER_PRIVATE_KEY=${secret("l1deployer")}\nL1_RPC_URL=${l1.url}\n`);
});
afterAll(() => {
  l1?.stop();
  l2?.stop();
});

describe("the placeholder and the bridge on anvil", () => {
  let placeholder: Address;
  let l1Bridge: Address;
  let aggchain: Address;
  let result: Output;
  let bridge: Address;
  let wrappedEth: Address;

  const config = (extra: object = {}, name = "rome") => {
    const p = join(dir, `${name}.json`);
    writeFileSync(p, JSON.stringify({
      networkID: NETWORK_ID,
      gasToken: { address: placeholder, network: 0, metadata: { name: "Rome Gas Placeholder", symbol: "RGP", decimals: 18 } },
      sovereignWETH: { address: zeroAddress, isNotMintable: false },
      l1: { bridge: l1Bridge, aggchain },
      bridgeManager: who("admin").address, gerUpdater: who("updater").address, emergencyManager: who("admin").address,
      proxiedTokensAdmin: who("admin").address, proxyAdminOwner: who("admin").address, ...extra,
    }));
    return p;
  };
  const deployArgs = (cfg: string, more: string[] = []) => ["--config", cfg, "--env-file", join(dir, "env"), ...more];

  it("the placeholder deploy is a dry run unless --send is given", async () => {
    const before = await l1pub().getTransactionCount({ address: who("l1deployer").address });
    const r = placeholderCli(["--env-file", join(dir, "env-l1")]);
    expect(r.status).toBe(0);
    expect(r.text).toMatch(/dry run: nothing was sent/);
    expect(r.text).toContain(PLACEHOLDER_METADATA);
    expect(await l1pub().getTransactionCount({ address: who("l1deployer").address })).toBe(before);
    // --send without --out is refused before anything is sent.
    expect(placeholderCli(["--env-file", join(dir, "env-l1"), "--send"]).status).toBe(1);
    expect(await l1pub().getTransactionCount({ address: who("l1deployer").address })).toBe(before);
  });

  it("the placeholder deploy refuses a Rome chain", () => {
    writeFileSync(join(dir, "env-rome-as-l1"), `L1_DEPLOYER_PRIVATE_KEY=${secret("l1deployer")}\nL1_RPC_URL=${l2.url}\n`);
    const r = placeholderCli(["--env-file", join(dir, "env-rome-as-l1"), "--send", "--out", join(dir, "nope.json")]);
    expect(r.status).toBe(1);
    expect(r.text).toMatch(/Rome chain/);
    expect(existsSync(join(dir, "nope.json"))).toBe(false);
  });

  it("deploys the placeholder to the L1, with zero supply and the configured metadata", async () => {
    // The L1 bridge stand-in: Polygon's L1 bridge, uninitialised. getTokenMetadata is a view that
    // reads the token, which is all the script asks of it.
    const wallet = createWalletClient({ account: who("l1deployer"), transport: http(l1.url) });
    const hash = await wallet.deployContract({ abi: l1BridgeArtifact.abi, bytecode: l1BridgeArtifact.bytecode, chain: null });
    l1Bridge = (await l1pub().waitForTransactionReceipt({ hash })).contractAddress as Address;

    const out = join(dir, "placeholder.json");
    const r = placeholderCli(["--env-file", join(dir, "env-l1"), "--send", "--out", out, "--l1-bridge", l1Bridge]);
    expect(r.text).toContain("done:");
    expect(r.status).toBe(0);
    const o = JSON.parse(readFileSync(out, "utf8")) as PlaceholderOutput;
    placeholder = o.address;
    expect(o.metadata).toBe(PLACEHOLDER_METADATA);
    expect(o.txHash).toMatch(/^0x[0-9a-f]{64}$/);

    const rd = (functionName: "totalSupply" | "name" | "symbol" | "decimals") => l1pub().readContract({ address: placeholder, abi: erc20, functionName });
    expect(await rd("totalSupply")).toBe(0n);
    expect(await rd("name")).toBe("Rome Gas Placeholder");
    expect(await rd("symbol")).toBe("RGP");
    expect(await rd("decimals")).toBe(18);
    // The L1 bridge reports exactly the bytes the L2 bridge is initialised with.
    const reported = await l1pub().readContract({ address: l1Bridge, abi: l1BridgeArtifact.abi, functionName: "getTokenMetadata", args: [placeholder] });
    expect(reported).toBe(PLACEHOLDER_METADATA);
    expect(reported).toBe(encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], ["Rome Gas Placeholder", "RGP", 18]));

    // A repeat run changes nothing.
    const nonce = await l1pub().getTransactionCount({ address: who("l1deployer").address });
    expect(placeholderCli(["--env-file", join(dir, "env-l1"), "--send", "--out", out]).text).toMatch(/already deployed, skipped/);
    expect(await l1pub().getTransactionCount({ address: who("l1deployer").address })).toBe(nonce);
    //...and keeps the deploy transaction on record.
    expect((JSON.parse(readFileSync(out, "utf8")) as PlaceholderOutput).txHash).toBe(o.txHash);

    // Rome's L1 aggchain stand-in, declaring the same placeholder.
    const mock = forgeArtifact("GasTokenAggchainMock");
    const mh = await wallet.deployContract({ abi: mock.abi, bytecode: mock.bytecode, args: [placeholder], chain: null });
    aggchain = (await l1pub().waitForTransactionReceipt({ hash: mh })).contractAddress as Address;
  });

  it("refuses ether, a USDC-like token, a real WETH address and a wrong L1 setup on a Rome chain, before any transaction", async () => {
    const nonce = () => l2pub().getTransactionCount({ address: who("deployer").address });
    const before = await nonce();
    const bad = (extra: object, name: string, want: RegExp, args: string[] = ["--out", join(dir, "bad-out.json")]) => {
      const r = cli(deployArgs(config(extra, name), args));
      expect(r.status, r.text).toBe(1);
      expect(r.text).toMatch(want);
    };
    bad({ gasToken: { address: zeroAddress, network: 0 } }, "ether", /must not be ether on a Rome chain/);
    bad({ gasToken: undefined }, "default", /must not be ether on a Rome chain/);
    bad({ gasToken: { address: placeholder, network: 0, metadata: { name: "USD Coin", symbol: "USDC", decimals: 6 } } }, "usdc", /decimals must be 18/);
    bad({ sovereignWETH: { address: who("admin").address, isNotMintable: false } }, "weth", /sovereignWETH/);
    bad({ l1: undefined }, "nol1", /l1\.bridge/);
    // Metadata that is not byte-equal to what the L1 bridge reports for the token (dry run too).
    bad({ gasToken: { address: placeholder, network: 0, metadata: { name: "Rome Gas Placeholder", symbol: "RGX", decimals: 18 } } }, "meta", /byte-equal/, ["--dry-run"]);
    // The L1 aggchain declares another token.
    const other = forgeArtifact("GasTokenAggchainMock");
    const wallet = createWalletClient({ account: who("l1deployer"), transport: http(l1.url) });
    const h = await wallet.deployContract({ abi: other.abi, bytecode: other.bytecode, args: [who("admin").address], chain: null });
    const wrongAggchain = (await l1pub().waitForTransactionReceipt({ hash: h })).contractAddress as Address;
    bad({ l1: { bridge: l1Bridge, aggchain: wrongAggchain } }, "aggchain", /the L1 aggchain declares gas token/, ["--dry-run"]);
    expect(await nonce()).toBe(before);
    expect(existsSync(join(dir, "bad-out.json"))).toBe(false);
  });

  it("a dry run against the right L1 reads it and sends nothing", async () => {
    const before = await l2pub().getTransactionCount({ address: who("deployer").address });
    const r = cli(deployArgs(config(), ["--dry-run"]));
    expect(r.status, r.text).toBe(0);
    expect(r.text).toMatch(/L1 gas token: metadata, supply and aggchain match the config/);
    expect(await l2pub().getTransactionCount({ address: who("deployer").address })).toBe(before);
  });

  it("a creation on a Rome chain refuses --gas-limit, in a dry run and in a send, and sends nothing", async () => {
    const before = await l2pub().getTransactionCount({ address: who("deployer").address });
    for (const more of [["--dry-run"], ["--out", join(dir, "gas-limit.json")]]) {
      const r = cli(deployArgs(config(), ["--gas-limit", "30000000", ...more]));
      expect(r.status, r.text).toBe(1);
      expect(r.text).toMatch(/--gas-limit is refused for a creation on a Rome chain.*nothing sent/);
    }
    expect(existsSync(join(dir, "gas-limit.json"))).toBe(false);
    expect(await l2pub().getTransactionCount({ address: who("deployer").address })).toBe(before);
  });

  it("deploys the bridge with the placeholder and reads L1 and L2 back", async () => {
    const out = join(dir, "out.json");
    const r = cli(deployArgs(config(), ["--out", out]));
    expect(r.status, r.text).toBe(0);
    expect(r.text).toMatch(/L1 and L2 gas token address, network and metadata agree/);
    result = JSON.parse(readFileSync(out, "utf8")) as Output;
    bridge = result.contracts["bridgeProxy"] as Address;
    wrappedEth = result.contracts["wethToken"] as Address;
    const rd = (functionName: string) => l2pub().readContract({ address: bridge, abi: art.bridge.abi, functionName });
    expect(String(await rd("gasTokenAddress")).toLowerCase()).toBe(placeholder.toLowerCase());
    expect(await rd("gasTokenNetwork")).toBe(0);
    expect(await rd("gasTokenMetadata")).toBe(PLACEHOLDER_METADATA);
    expect(String(await rd("WETHToken")).toLowerCase()).toBe(wrappedEth.toLowerCase());
    expect(wrappedEth).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(await l2pub().readContract({ address: wrappedEth, abi: erc20, functionName: "name" })).toBe("Wrapped Ether");
    expect(await l2pub().readContract({ address: wrappedEth, abi: erc20, functionName: "symbol" })).toBe("WETH");
    expect(await l2pub().readContract({ address: wrappedEth, abi: erc20, functionName: "decimals" })).toBe(18);
    // On Rome the bridge never holds native coin.
    expect(await l2pub().getBalance({ address: bridge })).toBe(0n);
  });

  const wallet = (n: string) => createWalletClient({ account: who(n), transport: http(l2.url) });
  const send = async (n: string, address: Address, abi: typeof art.bridge.abi, functionName: string, args: unknown[], value = 0n) => {
    const hash = await wallet(n).writeContract({ address, abi, functionName, args, value, chain: null });
    const rc = await l2pub().waitForTransactionReceipt({ hash });
    expect(rc.status).toBe("success");
    return rc;
  };
  const balanceKey = (network: number, token: Address) => keccak256(encodePacked(["uint32", "address"], [network, token]));
  const localBalance = (network: number, token: Address) =>
    l2pub().readContract({ address: bridge, abi: art.bridge.abi, functionName: "localBalanceTree", args: [balanceKey(network, token)] }) as Promise<bigint>;
  const depositCount = () => l2pub().readContract({ address: bridge, abi: art.bridge.abi, functionName: "depositCount" }) as Promise<bigint>;

  const amount = parseEther("0.001");
  const tree = new ExitTree();

  it("ETH in arrives as WETH, the native balance is unchanged and the bridge holds none", async () => {
    const user = who("user").address;
    tree.add(leafValue({ leafType: 0, originNetwork: 0, originToken: zeroAddress, destNetwork: NETWORK_ID, destAddress: user, amount, metadata: "0x" }));
    const mainnetRoot = tree.root();
    const rollupRoot = pad("0x00");
    await send("updater", result.contracts["gerProxy"] as Address, art.ger.abi, "insertGlobalExitRoot", [keccak256(concat([mainnetRoot, rollupRoot]))]);

    const nativeBefore = await l2pub().getBalance({ address: user });
    // A separate claimer pays the claim, so the user's native balance has no fee in it.
    await send("other", bridge, art.bridge.abi, "claimAsset", [
      tree.proof(0), Array(32).fill(rollupRoot), 2n ** 64n, mainnetRoot, rollupRoot, 0, zeroAddress, NETWORK_ID, user, amount, "0x",
    ]);
    expect(await l2pub().getBalance({ address: user })).toBe(nativeBefore);
    expect(await l2pub().readContract({ address: wrappedEth, abi: erc20, functionName: "balanceOf", args: [user] })).toBe(amount);
    expect(await l2pub().getBalance({ address: bridge })).toBe(0n);
    expect(await localBalance(0, zeroAddress)).toBe(amount);
  });

  it("WETH out burns the WETH and leaves as a (0, 0x0) exit, which the L1 pays as ETH", async () => {
    const user = who("user").address;
    const before = await depositCount();
    const rc = await send("user", bridge, art.bridge.abi, "bridgeAsset", [0, who("other").address, amount, wrappedEth, true, "0x"]);
    expect(await depositCount()).toBe(before + 1n);
    expect(await l2pub().readContract({ address: wrappedEth, abi: erc20, functionName: "balanceOf", args: [user] })).toBe(0n);
    expect(await l2pub().getBalance({ address: bridge })).toBe(0n);
    expect(await localBalance(0, zeroAddress)).toBe(0n);

    // The exit leaf names L1 ether: origin network 0, origin address 0x0. The L1 bridge pays a leaf
    // like that as ETH (AgglayerBridge.claimAsset, originNetwork == 0 and originTokenAddress == 0).
    const log = rc.logs.map((l) => { try { return decodeEventLog({ abi: art.bridge.abi, data: l.data, topics: l.topics }); } catch { return undefined; } })
      .find((e) => e?.eventName === "BridgeEvent");
    const e = log?.args as unknown as { leafType: number; originNetwork: number; originAddress: Address; destinationNetwork: number; destinationAddress: Address; amount: bigint; metadata: Hex; depositCount: number };
    expect(e).toMatchObject({ leafType: 0, originNetwork: 0, originAddress: zeroAddress, destinationNetwork: 0, amount });
    expect(e.destinationAddress.toLowerCase()).toBe(who("other").address.toLowerCase());
    // The leaf is in the bridge's exit tree. (The L1 claim itself needs a full L1 rollup manager;
    // anvil here has the leaf, not the L1 contracts around it.)
    const exit = new ExitTree();
    exit.add(leafValue({ leafType: 0, originNetwork: 0, originToken: zeroAddress, destNetwork: 0, destAddress: who("other").address, amount, metadata: "0x" }));
    expect(await l2pub().readContract({ address: bridge, abi: art.bridge.abi, functionName: "getRoot" })).toBe(exit.root());
  });

  describe("sending native coin out is refused and costs nothing", () => {
    const callData = (value: bigint) => encodeFunctionData({
      abi: art.bridge.abi, functionName: "bridgeAsset", args: [0, who("other").address, value, zeroAddress, true, "0x"],
    });
    const revertName = async (data: Hex, value: bigint): Promise<{ name: string; args: readonly unknown[] | undefined }> => {
      try {
        await l2pub().call({ account: who("user").address, to: bridge, data, value });
      } catch (err) {
        const d = (err as { walk?: (f: (e: unknown) => boolean) => { data?: Hex } | null }).walk?.((x) => typeof (x as { data?: unknown }).data === "string");
        if (d?.data && d.data.length >= 10) {
          const decoded = decodeErrorResult({ abi: art.bridge.abi, data: d.data });
          return { name: decoded.errorName, args: decoded.args };
        }
        return { name: "reverted", args: undefined };
      }
      throw new Error("the call did not revert");
    };

    it.each([1n, parseEther("1")])("bridgeAsset(token 0x0) with value %s reverts LocalBalanceTreeUnderflow", async (value) => {
      const r = await revertName(callData(value), value);
      expect(r.name).toBe("LocalBalanceTreeUnderflow");
      expect(r.args?.map((a) => (typeof a === "string" ? a.toLowerCase() : a))).toEqual([0, placeholder.toLowerCase(), value, 0n]);
      await expect(l2pub().estimateGas({ account: who("user").address, to: bridge, data: callData(value), value })).rejects.toThrow();
    });

    it("bridgeMessage with value reverts NoValueInMessagesOnGasTokenNetworks", async () => {
      const data = encodeFunctionData({ abi: art.bridge.abi, functionName: "bridgeMessage", args: [0, who("other").address, true, "0x"] });
      expect((await revertName(data, 1n)).name).toBe("NoValueInMessagesOnGasTokenNetworks");
    });

    it("a plain value transfer to the bridge reverts", async () => {
      await expect(l2pub().call({ account: who("user").address, to: bridge, value: 1n })).rejects.toThrow();
    });

    it("a real transaction that lands reverted leaves the deposit count, the bridge and the sender (minus fee) unchanged", async () => {
      const user = who("user").address;
      const [countBefore, bridgeBefore, userBefore] = [await depositCount(), await l2pub().getBalance({ address: bridge }), await l2pub().getBalance({ address: user })];
      const value = parseEther("1");
      // An explicit gas limit skips the estimate, so the transaction is mined and reverts.
      const hash = await wallet("user").sendTransaction({ to: bridge, data: callData(value), value, gas: 600_000n, chain: null });
      const rc = await l2pub().waitForTransactionReceipt({ hash });
      expect(rc.status).toBe("reverted");
      expect(await depositCount()).toBe(countBefore);
      expect(await l2pub().getBalance({ address: bridge })).toBe(bridgeBefore);
      expect(bridgeBefore).toBe(0n);
      expect(userBefore - (await l2pub().getBalance({ address: user }))).toBe(rc.gasUsed * rc.effectiveGasPrice);
      expect(await localBalance(0, placeholder)).toBe(0n);
    });
  });

  it("the deploy output the CLI wrote never holds a key or an RPC URL", () => {
    const text = readFileSync(join(dir, "out.json"), "utf8") + readFileSync(join(dir, "placeholder.json"), "utf8");
    for (const n of Object.keys(keys)) expect(text).not.toContain(secret(n));
    expect(text).not.toContain("127.0.0.1");
  });
});
