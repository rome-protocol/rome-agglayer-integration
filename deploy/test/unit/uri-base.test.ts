// foreign-cli set-uri-base: the factory owner sets the metadata uri base, dry run by default, read back after a send.
import { mkdtempSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import type { Artifact } from "../../src/artifacts.ts";
import { MAX_URI_BYTES, setUriBase, URI_ADDRESS_BYTES, type ForeignConfig, type ForeignOptions, type ForeignOutput } from "../../src/foreign.ts";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const ADMIN = A(0xa1);
const FACTORY = A(0xfa);
const cfg: ForeignConfig = { bridge: A(0xb1), romeSplFactory: A(0xf1), admin: ADMIN, ethWrapperSymbol: "" };
const out = (over: Partial<ForeignOutput> = {}): ForeignOutput => ({ schema: 1, chainId: 7531, admin: ADMIN, bridge: cfg.bridge, romeSplFactory: cfg.romeSplFactory, factory: FACTORY, txs: {}, gasUsed: {}, ...over });
const URL_BASE = "https://solgate.example.invalid/v1/token-json/";
const art = { abi: [], bytecode: "0x60", deployedBytecode: "0x60" } as unknown as Artifact;
const opts = (): ForeignOptions & { lines: string[] } => {
  const lines: string[] = [];
  return { lines, log: (l) => lines.push(l), readRent: async () => 0n, readMetadataRent: async () => 0n, readRegistryFactory: async () => cfg.romeSplFactory, waitMs: 30, pollMs: 1 };
};

function chain(init: { owner?: Address; uri?: string; factoryBridge?: Address; ignoreWrite?: boolean; chainId?: number } = {}) {
  const sentWith: Record<string, unknown>[] = [];
  const st = { owner: init.owner ?? ADMIN, uri: init.uri ?? "", factoryBridge: init.factoryBridge ?? cfg.bridge, reads: [] as string[], simulated: [] as unknown[][], written: [] as unknown[][] };
  const pub = {
    getChainId: async () => init.chainId ?? 7531,
    getGasPrice: async () => 7_000_000_000n,
    readContract: async ({ address, functionName }: { address: Address; functionName: string }) => {
      st.reads.push(functionName);
      if (address !== FACTORY) throw new Error(`unexpected read of ${address}`);
      switch (functionName) {
        case "owner": return st.owner;
        case "uriBase": return st.uri;
        case "bridge": return st.factoryBridge;
        default: throw new Error(`unexpected read ${functionName}`);
      }
    },
    simulateContract: async ({ functionName, args, account }: { functionName: string; args: unknown[]; account: Address }) => {
      if (functionName !== "setUriBase") throw new Error("unexpected simulate");
      if (account.toLowerCase() !== st.owner.toLowerCase()) throw new Error("OwnableUnauthorizedAccount");
      st.simulated.push(args);
      return { request: {} };
    },
    waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => ({ status: "success", gasUsed: 1n, transactionHash: hash }),
  };
  const wallet = {
    account: { address: ADMIN },
    writeContract: async (req: { functionName: string; args: unknown[] } & Record<string, unknown>) => {
      const { functionName, args } = req;
      sentWith.push(req);
      if (functionName !== "setUriBase") throw new Error("unexpected write");
      st.written.push(args);
      if (!init.ignoreWrite) st.uri = args[0] as string;
      return "0xbb" as Hex;
    },
  };
  return { st, sentWith, pub: pub as never, wallet: wallet as never };
}

describe("setUriBase", () => {
  it("dry run: reads the factory, simulates the call from the key, sends nothing", async () => {
    const c = chain({ uri: "" });
    const o = opts();
    expect(await setUriBase(c.pub, c.wallet, cfg, out(), art, o, URL_BASE, false)).toBe("dry-run");
    expect(c.st.simulated).toEqual([[URL_BASE]]);
    expect(c.st.written).toEqual([]);
    const all = o.lines.join("\n");
    expect(all).toContain("uriBase() is now empty");
    expect(all).toContain(URL_BASE);
    expect(all).toContain("dry run: nothing sent");
  });
  it("--send: one setUriBase, then uriBase() reads it back", async () => {
    const c = chain({ uri: "https://old.example.invalid/" });
    const o = opts();
    expect(await setUriBase(c.pub, c.wallet, cfg, out(), art, o, URL_BASE, true)).toBe("set");
    expect(c.st.written).toEqual([[URL_BASE]]);
    expect(c.st.uri).toBe(URL_BASE);
    expect(o.lines.join("\n")).toContain(`uriBase() reads back ${URL_BASE}`);
  });
  it("--legacy-tx is honoured on the send, like deploy and rollback (type legacy, the node's gas price), and absent otherwise", async () => {
    const c = chain();
    await setUriBase(c.pub, c.wallet, cfg, out(), art, { ...opts(), legacyTx: true }, URL_BASE, true);
    expect(c.sentWith[0]).toMatchObject({ type: "legacy", gasPrice: 7_000_000_000n });
    const d = chain();
    await setUriBase(d.pub, d.wallet, cfg, out(), art, opts(), URL_BASE, true);
    expect(d.sentWith[0]).not.toHaveProperty("type");
    expect(d.sentWith[0]).not.toHaveProperty("gasPrice");
  });
  it("already set to the value: nothing is sent, even with --send", async () => {
    const c = chain({ uri: URL_BASE });
    const o = opts();
    expect(await setUriBase(c.pub, c.wallet, cfg, out(), art, o, URL_BASE, true)).toBe("already");
    expect(c.st.written).toEqual([]);
  });
  it("a send that the chain accepts but does not apply fails on the read-back", async () => {
    const c = chain({ ignoreWrite: true });
    await expect(setUriBase(c.pub, c.wallet, cfg, out(), art, opts(), URL_BASE, true)).rejects.toThrow(/uriBase\(\).*did not show/);
  });
  it("refuses a url the factory would refuse (length + 42 > 200), before anything is read", async () => {
    const c = chain();
    const fits = `https://${"a".repeat(MAX_URI_BYTES - URI_ADDRESS_BYTES - 8)}`;
    expect(new TextEncoder().encode(fits).length + URI_ADDRESS_BYTES).toBe(MAX_URI_BYTES);
    expect(await setUriBase(c.pub, c.wallet, cfg, out(), art, opts(), fits, false)).toBe("dry-run");
    const c2 = chain();
    await expect(setUriBase(c2.pub, c2.wallet, cfg, out(), art, opts(), `${fits}a`, true)).rejects.toThrow(/too long/);
    expect(c2.st.reads).toEqual([]);
    // Bytes, not characters.
    const c3 = chain();
    await expect(setUriBase(c3.pub, c3.wallet, cfg, out(), art, opts(), `https://${"é".repeat(80)}`, true)).rejects.toThrow(/too long/);
  });
  it("refuses an empty url, and one with spaces or no https", async () => {
    const c = chain();
    for (const bad of ["", " ", "http://x.example.invalid/", "https://x y/"]) {
      await expect(setUriBase(c.pub, c.wallet, cfg, out(), art, opts(), bad, true)).rejects.toThrow(/https URL/);
    }
    expect(c.st.reads).toEqual([]);
  });
  it("a key that is not the factory's owner stops it, dry run or --send", async () => {
    for (const send of [false, true]) {
      const c = chain({ owner: A(0x99) });
      await expect(setUriBase(c.pub, c.wallet, cfg, out(), art, opts(), URL_BASE, send)).rejects.toThrow(/not the factory's owner/);
      expect(c.st.written).toEqual([]);
    }
  });
  it("an output file with no factory, or from another chain or bridge, stops it", async () => {
    const c = chain();
    const { factory: _unused, ...noFactory } = out();
    void _unused;
    await expect(setUriBase(c.pub, c.wallet, cfg, noFactory as ForeignOutput, art, opts(), URL_BASE, true)).rejects.toThrow(/no factory/);
    await expect(setUriBase(c.pub, c.wallet, cfg, out({ chainId: 200010 }), art, opts(), URL_BASE, true)).rejects.toThrow(/another chain/);
    const d = chain({ factoryBridge: A(0x55) });
    await expect(setUriBase(d.pub, d.wallet, cfg, out(), art, opts(), URL_BASE, true)).rejects.toThrow(/factory's bridge/);
    expect(c.st.written).toEqual([]);
  });
});

describe("foreign-cli set-uri-base", () => {
  const cli = fileURLToPath(new URL("../../src/foreign-cli.ts", import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  it("refuses a url that is too long before it reads the config or the env file (so before any key is read)", () => {
    const dir = mkdtempSync(join(tmpdir(), "uri-"));
    // Node itself reads an --env-file given after the script name, so the env file here exists (and holds nothing); the config does not.
    const envFile = join(dir, "empty.env");
    writeFileSync(envFile, "");
    const r = run("set-uri-base", `https://${"a".repeat(200)}`, "--config", join(dir, "no.json"), "--env-file", envFile, "--out", join(dir, "o.json"));
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/too long/);
    expect(r.stderr).not.toMatch(/ENOENT/);
  });
  it("needs the url and the three files, and says so", () => {
    const dir = mkdtempSync(join(tmpdir(), "uri2-"));
    const envFile = join(dir, "empty.env");
    writeFileSync(envFile, "");
    const r = run("set-uri-base", "--config", "a", "--env-file", envFile, "--out", "c");
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/usage: set-uri-base <https url>/);
  });
});
