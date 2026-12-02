import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeAbiParameters } from "viem";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { parseConfig } from "../../src/config.ts";
import { loadEnvFile, loadL1EnvFile } from "../../src/env.ts";

const A = "0x00000000000000000000000000000000000000a1";
const base = {
  networkID: 7, bridgeManager: A, gerUpdater: A, emergencyManager: A, proxiedTokensAdmin: A, proxyAdminOwner: A,
};

describe("parseConfig", () => {
  it("accepts an ether-gas config and defaults the optional roles", () => {
    const c = parseConfig(base);
    expect(c.gasToken.metadata).toBe("0x");
    expect(c.emergencyUnpauser).toBe(A);
    expect(c.gerRemover).toBe("0x0000000000000000000000000000000000000000");
  });

  it("refuses the placeholder values of config.example.json", () => {
    expect(() => parseConfig({ ...base, bridgeManager: "REPLACE_WITH_ADDRESS", networkID: 0 })).toThrow(/networkID[\s\S]*bridgeManager/);
  });

  it("encodes ERC-20 gas token metadata and checks the WETH rules", () => {
    const gasToken = { address: A, network: 0, metadata: { name: "USD Coin", symbol: "USDC", decimals: 6 } };
    expect(parseConfig({ ...base, gasToken }).gasToken.metadata).toMatch(/^0x[0-9a-f]+$/);
    expect(() => parseConfig({ ...base, gasToken: { address: A, network: 0 } })).toThrow(/metadata/);
    expect(() => parseConfig({ ...base, sovereignWETH: { address: A, isNotMintable: false } })).toThrow(/sovereignWETH/);
  });

  it("refuses the zero address for the roles the bridge requires", () => {
    expect(() => parseConfig({ ...base, proxiedTokensAdmin: "0x0000000000000000000000000000000000000000" })).toThrow(/proxiedTokensAdmin/);
  });
});

// The gas-token safety rules for Rome. Rome's
// native coin is USDC and must never cross the bridge: ether as the gas token pays native USDC
// 1:1 as ETH, and a real token such as USDC with 6 decimals pays it at the wrong scale.
describe("parseConfig on a Rome chain", () => {
  const L1 = "0x00000000000000000000000000000000000000b1";
  const placeholder = {
    address: "0x00000000000000000000000000000000000000d1",
    network: 0,
    metadata: { name: "Rome Gas Placeholder", symbol: "RGP", decimals: 18 },
  };
  const rome = { ...base, gasToken: placeholder, l1: { bridge: L1, aggchain: L1 } };

  // Which chain is a Rome chain is asked of the node (rome-chain.test.ts), not read from ids: parseConfig takes the answer.
  const ROME = { rome: true };

  it("accepts the placeholder shape on a Rome chain", () => {
    const c = parseConfig(rome, ROME);
    expect(c.gasToken.address).toBe(placeholder.address);
    expect(c.gasToken.network).toBe(0);
    expect(c.sovereignWETH).toEqual({ address: "0x0000000000000000000000000000000000000000", isNotMintable: false });
    expect(c.l1).toEqual({ bridge: L1, aggchain: L1 });
    // abi.encode("Rome Gas Placeholder", "RGP", uint8(18)), the bytes the L1 bridge reports for it.
    expect(c.gasToken.metadata).toBe(encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], ["Rome Gas Placeholder", "RGP", 18]));
  });

  it("rejects ether as the gas token on a Rome chain", () => {
    expect(() => parseConfig({ ...rome, gasToken: { address: "0x0000000000000000000000000000000000000000", network: 0 } }, ROME))
      .toThrow(/gasToken\.address[\s\S]*ether/);
    // The old default of config.example.json: no gasToken at all means ether.
    expect(() => parseConfig({ ...rome, gasToken: undefined }, ROME)).toThrow(/ether/);
  });

  it("rejects a USDC-like token (6 decimals) on a Rome chain", () => {
    const usdc = { address: "0x00000000000000000000000000000000000000c6", network: 0, metadata: { name: "USD Coin", symbol: "USDC", decimals: 6 } };
    expect(() => parseConfig({ ...rome, gasToken: usdc }, ROME)).toThrow(/decimals must be 18/);
  });

  it("rejects any decimals other than 18, and a non-zero network", () => {
    for (const decimals of [0, 8, 17, 19, 255]) {
      expect(() => parseConfig({ ...rome, gasToken: { ...placeholder, metadata: { ...placeholder.metadata, decimals } } }, ROME)).toThrow(/decimals must be 18/);
    }
    expect(() => parseConfig({ ...rome, gasToken: { ...placeholder, network: 1 } }, ROME)).toThrow(/network must be 0/);
  });

  it("requires sovereignWETH zero and mintable", () => {
    expect(() => parseConfig({ ...rome, sovereignWETH: { address: A, isNotMintable: false } }, ROME)).toThrow(/sovereignWETH/);
    expect(() => parseConfig({ ...rome, sovereignWETH: { address: "0x0000000000000000000000000000000000000000", isNotMintable: true } }, ROME)).toThrow(/isNotMintable/);
  });

  it("requires the L1 bridge and aggchain, so the readback can run", () => {
    expect(() => parseConfig({ ...rome, l1: undefined }, ROME)).toThrow(/l1\.bridge[\s\S]*l1\.aggchain/);
    expect(() => parseConfig({ ...rome, l1: { bridge: L1 } }, ROME)).toThrow(/l1\.aggchain/);
  });

  it("leaves other chains alone, so the anvil tests can still use ether and 6 decimals", () => {
    expect(parseConfig(base, { rome: false }).gasToken.metadata).toBe("0x");
    expect(parseConfig({ ...base, gasToken: { address: A, network: 0, metadata: { name: "USD Coin", symbol: "USDC", decimals: 6 } } }, { rome: false }).gasToken.address).toBe(A);
  });

  it("config.example.json has the placeholder shape and passes once filled in", () => {
    const example = JSON.parse(readFileSync(new URL("../../config.example.json", import.meta.url), "utf8")) as Record<string, unknown>;
    const filled = JSON.parse(JSON.stringify(example).replaceAll("REPLACE_WITH_ADDRESS", A).replaceAll("REPLACE_WITH_L1_PLACEHOLDER_ADDRESS", A)) as Record<string, unknown>;
    filled["networkID"] = 7;
    const c = parseConfig(filled, ROME);
    expect(c.gasToken.network).toBe(0);
    expect(example["gasToken"]).toMatchObject({ network: 0, metadata: { name: "Rome Gas Placeholder", symbol: "RGP", decimals: 18 } });
    expect(example["sovereignWETH"]).toEqual({ address: "0x0000000000000000000000000000000000000000", isNotMintable: false });
    // As shipped, it is not deployable: every placeholder value is refused.
    expect(() => parseConfig(example, ROME)).toThrow();
  });
});

describe("loadEnvFile", () => {
  const write = (body: string) => {
    const p = join(mkdtempSync(join(tmpdir(), "env-")), ".env");
    writeFileSync(p, body);
    return p;
  };

  it("reads the key and url, with or without the 0x prefix", () => {
    const key = "11".repeat(32);
    expect(loadEnvFile(write(`DEPLOYER_PRIVATE_KEY=${key}\nRPC_URL=http://localhost:1\n`)).privateKey).toBe(`0x${key}`);
    expect(loadEnvFile(write(`DEPLOYER_PRIVATE_KEY=0x${key}\nRPC_URL=http://localhost:1\n`)).privateKey).toBe(`0x${key}`);
  });

  it("reads the optional L1 RPC url, and the dedicated L1 deployer key", () => {
    const key = "11".repeat(32);
    const l1key = "22".repeat(32);
    const e = loadEnvFile(write(`DEPLOYER_PRIVATE_KEY=${key}\nRPC_URL=http://localhost:1\nL1_RPC_URL=http://localhost:2\n`));
    expect(e.l1RpcUrl).toBe("http://localhost:2");
    expect(loadEnvFile(write(`DEPLOYER_PRIVATE_KEY=${key}\nRPC_URL=http://localhost:1\n`)).l1RpcUrl).toBeUndefined();
    const l1 = loadL1EnvFile(write(`L1_DEPLOYER_PRIVATE_KEY=${l1key}\nL1_RPC_URL=http://localhost:2\nDEPLOYER_PRIVATE_KEY=${key}\n`));
    expect(l1).toEqual({ privateKey: `0x${l1key}`, rpcUrl: "http://localhost:2" });
    expect(() => loadL1EnvFile(write(`DEPLOYER_PRIVATE_KEY=${key}\nRPC_URL=http://localhost:1\n`))).toThrow(/L1_DEPLOYER_PRIVATE_KEY/);
  });

  it("names the variable, never the value, when the key is bad", () => {
    try {
      loadEnvFile(write("DEPLOYER_PRIVATE_KEY=not-a-secret-value\nRPC_URL=http://localhost:1\n"));
      expect.unreachable();
    } catch (e) {
      expect((e as Error).message).toMatch(/DEPLOYER_PRIVATE_KEY/);
      expect((e as Error).message).not.toMatch(/not-a-secret-value/);
    }
  });
});
