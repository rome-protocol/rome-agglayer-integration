import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { describe, expect, it } from "vitest";

const CLI = join(import.meta.dirname, "../../src/address-cli.ts");
// A made-up key (not a real account) and the public test mnemonic of Foundry and Hardhat.
const KEY: `0x${string}` = `0x${"11".repeat(32)}`;
const MNEMONIC = "test test test test test test test test test test test junk";

describe("address-cli", () => {
  it("derives addresses from keys and mnemonics read on stdin, and the key of mnemonic account 0", () => {
    const text = execFileSync("node", [CLI], { input: JSON.stringify({ role: KEY, seed: MNEMONIC }), encoding: "utf8" });
    const out = JSON.parse(text) as Record<string, { address: string; privateKey?: string }>;
    expect(out["role"]).toEqual({ address: privateKeyToAccount(KEY).address });
    // The key it prints for the mnemonic is the key of the address it prints.
    expect(out["seed"]?.address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(privateKeyToAccount(out["seed"]?.privateKey as `0x${string}`).address).toBe(out["seed"]?.address);
  });

  it("fails naming the entry, never quoting its value", () => {
    const r = spawnSync("node", [CLI], { input: JSON.stringify({ role: "0xnot-a-key-SENTINEL" }), encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("role");
    expect(r.stderr).not.toContain("SENTINEL");
  });
});
