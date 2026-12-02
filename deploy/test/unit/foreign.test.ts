import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseAbi, type Address, type Hex } from "viem";
import type { Artifact } from "../../src/artifacts.ts";
import { fakeRequest, type FakeNode } from "../helpers/rome.ts";
import { hasCode } from "../../src/code.ts";
import { loadForeignEnv } from "../../src/env.ts";
import {
  deployForeign, loadForeignOutput, parseForeignConfig, readMetadataRent, readMintRent, readRegistryFactory, requireRegistryFlags, rollbackForeign, verifyForeign,
  type ForeignConfig, type ForeignOptions, type ForeignOutput,
} from "../../src/foreign.ts";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const ADMIN = A(0xa1);
const cfg: ForeignConfig = { bridge: A(0xb1), romeSplFactory: A(0xf1), admin: ADMIN, ethWrapperSymbol: "" };
const FACTORY = A(0xfa);
const ETH_ADAPTER = A(0xe7);
const OLD_WETH = A(0xee);

// A chain in memory: the bridge, the factory and the old WETH, as far as the script reads and writes them.
function fakeChain(init: { chainId?: number; node?: FakeNode; manager?: Address; wethSupply?: bigint; wethCirculating?: bigint; wethAnswers?: string[]; wethTransportError?: string } = {}) {
  const st = {
    manager: init.manager ?? ADMIN, wethSupply: init.wethSupply ?? 0n, weth: OLD_WETH,
    factoryCode: false, noMetadataFn: false, rent: 0n, metadataRent: 0n, open: false,
    pending: A(0), adapter: A(0), named: false, calls: [] as string[], args: {} as Record<string, unknown[]>, owner: ADMIN, factoryBridge: cfg.bridge, factoryRome: cfg.romeSplFactory, chainId: init.chainId ?? 200010,
    codes: new Set<Address>([cfg.bridge, cfg.romeSplFactory, A(0xf2)]),
    // Addresses a node answers "0x" for (no code), as some RPCs do instead of null.
    emptyCodes: new Set<Address>(), balance: 10n ** 18n, estimate: 2_000_000n, gasPrice: 1n, maxFeePerGas: 1n, baseFee: true,
    // Rome's proxy can refuse eth_estimateGas for a big creation that a send still fits: the estimate fails, eth_call may still pass.
    estimateFails: false, callFails: false, simulated: [] as Array<{ to?: Address; data: Hex; value?: bigint; gas?: bigint }>, gasSent: {} as Record<string, bigint | undefined>,
  };
  const pub = {
    getChainId: async () => st.chainId,
    // What the node says it is (rome-chain.ts): a Rome proxy by default; chain 31337 stands in for a plain EVM node (anvil), which does not know the Rome-only method.
    request: fakeRequest(init.node ?? (init.chainId === 31337 ? "not-rome" : "rome")),
    getGasPrice: async () => st.gasPrice,
    getBalance: async () => st.balance,
    // The fee a type-2 send would set (viem's own estimate); a chain without a base fee has no type-2 fees, and is sent as legacy.
    estimateFeesPerGas: async (a?: { type?: string }) => {
      if (a?.type === "legacy") return { gasPrice: st.gasPrice };
      if (!st.baseFee) throw new Error("Eip1559FeesNotSupportedError");
      return { maxFeePerGas: st.maxFeePerGas, maxPriorityFeePerGas: 0n };
    },
    estimateGas: async () => {
      if (st.estimateFails) throw new Error("execution reverted: Emulation error");
      return st.estimate;
    },
    estimateContractGas: async () => st.estimate,
    call: async (c: { to?: Address; data: Hex; value?: bigint; gas?: bigint }) => {
      st.simulated.push(c);
      if (st.callFails) throw new Error("execution reverted: the call fails");
      return { data: "0x" };
    },
    getCode: async ({ address }: { address: Address }) => (st.emptyCodes.has(address) ? "0x" : st.codes.has(address) || (address === FACTORY && st.factoryCode) ? "0x60" : undefined),
    waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => ({ status: "success", gasUsed: 1n, contractAddress: FACTORY, transactionHash: hash }),
    readContract: async ({ address, functionName, args }: { address: Address; functionName: string; args?: unknown[] }) => {
      if (address === cfg.bridge) return { bridgeManager: st.manager, WETHToken: st.weth }[functionName];
      if (address === OLD_WETH) {
        if (init.wethTransportError) throw Object.assign(new Error(init.wethTransportError), { name: "HttpRequestError" });
        if (!(init.wethAnswers ?? ["circulating", "totalSupply"]).includes(functionName)) throw Object.assign(new Error(`the contract function ${functionName} reverted`), { name: "ContractFunctionRevertedError" });
        // circulating answers its own number when the test gives one (a custom WETH can differ from totalSupply).
        return functionName === "circulating" ? (init.wethCirculating ?? st.wethSupply) : st.wethSupply;
      }
      if (address === ETH_ADAPTER) return { name: "Ether", symbol: "ETH", decimals: 18, metadataCreated: st.named }[functionName];
      switch (functionName) {
        case "tokenKey": return "0x01";
        case "mintRentLamports": return st.rent;
        case "metadataRentLamports":
          if (st.noMetadataFn) throw Object.assign(new Error("the contract function reverted"), { name: "ContractFunctionRevertedError" });
          return st.metadataRent;
        case "openSetup": return st.open;
        case "pending": return st.pending;
        case "adapterOf": return st.adapter;
        case "isAdapter": return args?.[0] === st.adapter && st.adapter !== A(0);
        case "owner": return st.owner;
        case "bridge": return st.factoryBridge;
        case "romeSplFactory": return st.factoryRome;
        default: throw new Error(`unexpected read ${functionName}`);
      }
    },
  };
  const wallet = {
    account: { address: ADMIN },
    deployContract: async ({ gas }: { gas?: bigint }) => { st.calls.push("deploy"); st.gasSent["deploy"] = gas; st.factoryCode = true; st.emptyCodes.delete(FACTORY); return "0xaa" as Hex; },
    writeContract: async ({ functionName, args, gas }: { functionName: string; args: unknown[]; gas?: bigint }) => {
      st.calls.push(functionName);
      st.gasSent[functionName] = gas;
      st.args[functionName] = args;
      if (functionName === "setMintRentLamports") st.rent = args[0] as bigint;
      if (functionName === "setMetadataRentLamports") st.metadataRent = args[0] as bigint;
      if (functionName === "setBridgeManager") st.manager = args[0] as Address;
      if (functionName === "ownerBeginEth") st.pending = ETH_ADAPTER;
      if (functionName === "metadataEth") st.named = true;
      // As the factory does: finishEth reverts while the bridge's current WETH has supply, in the same transaction.
      if (functionName === "finishEth" && st.weth === OLD_WETH && (st.wethSupply !== 0n || (init.wethCirculating ?? 0n) !== 0n)) throw new Error(`The contract function "finishEth" reverted with the following signature: OldWethHasSupply(${OLD_WETH}, ${init.wethCirculating || st.wethSupply})`);
      if (functionName === "finishEth") { st.adapter = ETH_ADAPTER; st.pending = A(0); st.weth = ETH_ADAPTER; }
      return "0xbb" as Hex;
    },
  };
  return { st, pub: pub as never, wallet: wallet as never };
}

// The factory's own surface as far as the script encodes it: a plan carries each transaction's exact calldata, so the functions must exist in the ABI.
const art = {
  abi: [
    { type: "constructor", stateMutability: "nonpayable", inputs: [{ name: "bridge", type: "address" }, { name: "romeSplFactory", type: "address" }, { name: "owner", type: "address" }] },
    ...parseAbi([
      "function setMintRentLamports(uint64 lamports)", "function setMetadataRentLamports(uint64 lamports)", "function setBridgeManager(address newManager)",
      "function ownerBeginEth(string wrapperSymbol, bytes32 mintSalt, bool replace)", "function metadataEth() returns (address)", "function finishEth() returns (address)",
    ]),
  ],
  bytecode: "0x60", deployedBytecode: "0x60",
} as unknown as Artifact;
const opts = (rent = 1_066_800n, extra: Partial<ForeignOptions> = {}): ForeignOptions => ({ send: true, eth: true, log: () => undefined, readRent: async () => rent, readMetadataRent: async () => 13_733_800n, readRegistryFactory: async () => cfg.romeSplFactory, waitMs: 50, pollMs: 1, ...extra });
// deploy sends one transaction a run: send every one of them, as repeated runs do, and return the output file's content.
async function deployAll(pub: never, wallet: never, c: ForeignConfig, a: Artifact, o: ForeignOptions): Promise<ForeignOutput> {
  const withOut = { ...o, outPath: o.outPath ?? tmpOut() };
  for (let i = 0; i < 20; i++) {
    // A send needs the dry run of the same transaction before it: the dry run records its payload in the --out file.
    if (withOut.send) await deployForeign(pub, wallet, c, a, { ...withOut, send: false });
    const r = await deployForeign(pub, wallet, c, a, withOut);
    if (!r.sent) return r.out;
  }
  throw new Error("deploy did not finish in 20 runs");
}
const tmpOut = () => join(mkdtempSync(join(tmpdir(), "f3-")), "out.json");

describe("parseForeignConfig", () => {
  const good = { bridge: cfg.bridge, romeSplFactory: cfg.romeSplFactory, admin: ADMIN };
  it("takes the addresses and an optional wrapper symbol", () => {
    expect(parseForeignConfig(good)).toEqual({ ...cfg });
    expect(parseForeignConfig({ ...good, ethWrapperSymbol: "ETH-S" })).toMatchObject({ ethWrapperSymbol: "ETH-S" });
  });
  it("names every bad field", () => {
    expect(() => parseForeignConfig({ bridge: "nope", admin: A(0) })).toThrow(/bridge[\s\S]*romeSplFactory[\s\S]*admin/);
  });
});

describe("readMintRent", () => {
  const reply = (body: unknown) => (async () => ({ json: async () => body })) as unknown as typeof fetch;
  it("asks for the rent of an 82-byte account and returns it", async () => {
    let sent = "";
    const f = (async (_u: string, init: { body: string; headers: Record<string, string> }) => {
      sent = init.body;
      expect(init.headers["user-agent"]).toContain("rome@romeprotocol.com");
      return { json: async () => ({ result: 1_066_800 }) };
    }) as unknown as typeof fetch;
    expect(await readMintRent("http://x", f)).toBe(1_066_800n);
    expect(sent).toContain('"getMinimumBalanceForRentExemption"');
    expect(sent).toContain("[82,");
  });
  it("refuses an answer that is not a positive whole number", async () => {
    await expect(readMintRent("http://x", reply({ error: { message: "boom" } }))).rejects.toThrow(/positive whole number.*boom/);
    await expect(readMintRent("http://x", reply({ result: 0 }))).rejects.toThrow(/positive whole number/);
  });
});

describe("readMetadataRent", () => {
  it("asks for the rent of 607 bytes and adds the fixed 10,000,000 create fee", async () => {
    const sent: string[] = [];
    // devnet: (128 + n) * 5,080
    const f = (async (_u: string, init: { body: string }) => {
      sent.push(init.body);
      const n = (JSON.parse(init.body) as { params: [number] }).params[0];
      return { json: async () => ({ result: (128 + n) * 5080 }) };
    }) as unknown as typeof fetch;
    // 3,733,800 + 10,000,000
    expect(await readMetadataRent("http://x", f)).toBe(13_733_800n);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("[607,");
    expect(sent.join("")).not.toContain("1308");
    expect(sent.join("")).not.toContain("679");
  });
  it("takes Metaplex's create fee from the setting when one is given (it is not a constant)", async () => {
    const f = (async (_u: string, init: { body: string }) => {
      const n = (JSON.parse(init.body) as { params: [number] }).params[0];
      return { json: async () => ({ result: (128 + n) * 5080 }) };
    }) as unknown as typeof fetch;
    expect(await readMetadataRent("http://x", f, 25_000_000n)).toBe(3_733_800n + 25_000_000n);
    expect(await readMetadataRent("http://x", f, 0n)).toBe(3_733_800n);
  });
  it("refuses an answer that is not a positive whole number", async () => {
    const f = (async () => ({ json: async () => ({ result: -1 }) })) as unknown as typeof fetch;
    await expect(readMetadataRent("http://x", f)).rejects.toThrow(/getMinimumBalanceForRentExemption\(607\).*positive whole number/);
  });
});

describe("requireRegistryFlags", () => {
  it("returns the named release and chain folder", () => {
    expect(requireRegistryFlags(" http://r/x ", "7531-rubicon")).toEqual({ url: "http://r/x", chainDir: "7531-rubicon" });
  });
  it("names each flag that is missing or blank, and keeps no default", () => {
    expect(() => requireRegistryFlags(undefined, undefined)).toThrow(/--registry-url.*and --registry-chain-dir/);
    expect(() => requireRegistryFlags("http://r", undefined)).toThrow(/pass --registry-chain-dir/);
    expect(() => requireRegistryFlags(undefined, "d")).toThrow(/pass --registry-url/);
    expect(() => requireRegistryFlags("  ", "d")).toThrow(/pass --registry-url/);
  });
  it("reads the internal registry only: a token is required for it, and the public copy is refused", () => {
    const internal = "https://raw.githubusercontent.com/rome-protocol/registry/main";
    expect(requireRegistryFlags(internal, "200010-hadrian", " pat-for-tests ")).toEqual({ url: internal, chainDir: "200010-hadrian", token: "pat-for-tests" });
    expect(() => requireRegistryFlags(internal, "200010-hadrian")).toThrow(/REGISTRY_AUTH_TOKEN is required to read the registry repository/);
    expect(() => requireRegistryFlags(internal, "200010-hadrian", "  ")).toThrow(/REGISTRY_AUTH_TOKEN is required/);
    expect(() => requireRegistryFlags("https://cdn.jsdelivr.net/gh/rome-protocol/rome-registry@v0.3.0", "d", "pat-for-tests")).toThrow(/not a public copy.*raw\.githubusercontent\.com\/rome-protocol\/registry\/<ref>/);
  });
});

describe("readRegistryFactory", () => {
  const reply = (body: unknown, ok = true, status = 200) => (async () => ({ ok, status, json: async () => body })) as unknown as typeof fetch;
  const list = (status: string) => [{ name: "Other", versions: [{ status: "live", address: A(0x01) }] }, { name: "ERC20SPLFactory", versions: [{ status: "old", address: A(0x02) }, { status, address: A(0xf1) }] }];
  it("reads the live ERC20SPLFactory of the chain, naming the project contact", async () => {
    let url = "";
    let ua = "";
    const f = (async (u: string, init: { headers: Record<string, string> }) => {
      url = u;
      ua = init.headers["user-agent"] ?? "";
      return { ok: true, status: 200, json: async () => list("live") };
    }) as unknown as typeof fetch;
    expect(await readRegistryFactory("http://reg/", "200010-hadrian", f)).toBe(A(0xf1));
    expect(url).toBe("http://reg/chains/200010-hadrian/contracts.json");
    expect(ua).toContain("rome@romeprotocol.com");
  });
  it("sends the bearer token when it has one, and none otherwise", async () => {
    const seen: (string | undefined)[] = [];
    const f = (async (_u: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers["authorization"]);
      return { ok: true, status: 200, json: async () => list("live") };
    }) as unknown as typeof fetch;
    await readRegistryFactory("https://raw.githubusercontent.com/rome-protocol/registry/main", "200010-hadrian", f, "pat-for-tests");
    await readRegistryFactory("http://reg", "200010-hadrian", f);
    expect(seen).toEqual(["Bearer pat-for-tests", undefined]);
  });
  it("sends the token only to the internal registry's raw files, never to another host", async () => {
    const seen: (string | undefined)[] = [];
    const f = (async (_u: string, init: { headers: Record<string, string> }) => {
      seen.push(init.headers["authorization"]);
      return { ok: true, status: 200, json: async () => list("live") };
    }) as unknown as typeof fetch;
    await readRegistryFactory("https://registry.example.invalid/rome-protocol/registry/main", "200010-hadrian", f, "pat-for-tests");
    await readRegistryFactory("https://raw.githubusercontent.com/rome-protocol/registry-copy/main", "200010-hadrian", f, "pat-for-tests");
    expect(seen).toEqual([undefined, undefined]);
  });
  it("refuses a registry with no live factory, a bad address or a failed read", async () => {
    await expect(readRegistryFactory("http://r", "d", reply(list("old")))).rejects.toThrow(/no live ERC20SPLFactory/);
    await expect(readRegistryFactory("http://r", "d", reply([{ name: "ERC20SPLFactory", versions: [{ status: "live", address: "nope" }] }]))).rejects.toThrow(/no live ERC20SPLFactory/);
    await expect(readRegistryFactory("http://r", "d", reply({}, false, 404))).rejects.toThrow(/answered 404/);
  });
});

describe("deployForeign", () => {
  it("runs every step in order, with ETH as three calls (begin, metadata, finish) and the rent from the chain", async () => {
    const { st, pub, wallet } = fakeChain();
    const out = await deployAll(pub, wallet, cfg, art, opts(1_066_800n));
    expect(st.calls).toEqual(["deploy", "setMintRentLamports", "setMetadataRentLamports", "setBridgeManager", "ownerBeginEth", "metadataEth", "finishEth"]);
    expect(st.rent).toBe(1_066_800n);
    expect(st.metadataRent).toBe(13_733_800n);
    expect(out.metadataRentLamports).toBe("13733800");
    expect(st.open).toBe(false);
    expect(st.manager).toBe(FACTORY);
    expect(out.ethAdapter).toBe(ETH_ADAPTER);
  });

  it("leaves ETH alone unless asked: no ETH call, WETHToken() unchanged, no ETH rows", async () => {
    const { st, pub, wallet } = fakeChain();
    const out = await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { eth: false }));
    expect(st.calls).toEqual(["deploy", "setMintRentLamports", "setMetadataRentLamports", "setBridgeManager"]);
    expect(st.weth).toBe(OLD_WETH);
    expect(out.ethAdapter).toBeUndefined();
    const rows = await verifyForeign(pub, cfg, out, art, opts(1_066_800n, { eth: false }));
    expect(rows.every((r) => r.ok)).toBe(true);
    expect(rows.some((r) => /ETH/.test(r.check))).toBe(false);
  });

  it("makes ETH's metadata between begin and finish, and skips it when the adapter already has it", async () => {
    const a = fakeChain();
    await deployAll(a.pub, a.wallet, cfg, art, opts());
    const order = a.st.calls.filter((c) => /Eth$/.test(c));
    expect(order).toEqual(["ownerBeginEth", "metadataEth", "finishEth"]);
    // A resumed run: begun and named already, only finishEth is sent.
    const b = fakeChain();
    b.st.pending = ETH_ADAPTER;
    b.st.named = true;
    await deployAll(b.pub, b.wallet, cfg, art, opts());
    expect(b.st.calls.filter((c) => /Eth$/.test(c))).toEqual(["finishEth"]);
    // Begun but not named: metadata, then finish, never a second begin.
    const c = fakeChain();
    c.st.pending = ETH_ADAPTER;
    await deployAll(c.pub, c.wallet, cfg, art, opts());
    expect(c.st.calls.filter((x) => /Eth$/.test(x))).toEqual(["metadataEth", "finishEth"]);
  });

  it("stops before finishEth when the metadata step fails", async () => {
    const { st, pub, wallet } = fakeChain();
    const write = (wallet as unknown as { writeContract: (a: { functionName: string; args: unknown[] }) => Promise<Hex> }).writeContract;
    (wallet as unknown as { writeContract: unknown }).writeContract = async (a: { functionName: string; args: unknown[] }) => {
      if (a.functionName === "metadataEth") throw new Error("the contract function reverted");
      return write(a);
    };
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/reverted/);
    expect(st.calls).toContain("ownerBeginEth");
    expect(st.calls).not.toContain("finishEth");
  });

  it("sends ownerBeginEth with replace=false", async () => {
    const { st, pub, wallet } = fakeChain();
    await deployAll(pub, wallet, cfg, art, opts());
    expect(st.args["ownerBeginEth"]?.[2]).toBe(false);
  });

  it("stops when the factory has an ETH adapter but the bridge's WETH is something else", async () => {
    const { st, pub, wallet } = fakeChain();
    st.adapter = ETH_ADAPTER; // set up on the factory, yet WETHToken is still the old WETH
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/ETH adapter is .* but the bridge's WETH is/);
    expect(st.calls).not.toContain("ownerBeginEth");
  });

  it("sets no worker and no cap: the factory has neither", async () => {
    const { st, pub, wallet } = fakeChain();
    await deployAll(pub, wallet, cfg, art, opts());
    expect(st.calls.filter((c) => /Worker|DailyCap/.test(c))).toEqual([]);
  });

  it("a repeat run sends nothing, and resumes from the output file", async () => {
    const { st, pub, wallet } = fakeChain();
    const outPath = tmpOut();
    await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath }));
    const sent = st.calls.length;
    await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath }));
    expect(st.calls.length).toBe(sent);
    expect((JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput).factory).toBe(FACTORY);
  });

  it("a rent that changed is set again", async () => {
    const { st, pub, wallet } = fakeChain();
    const outPath = tmpOut();
    await deployAll(pub, wallet, cfg, art, opts(1_461_600n, { outPath }));
    await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath }));
    expect(st.rent).toBe(1_066_800n);
  });

  it("a metadata rent that changed is set again, and verify compares it with the chain", async () => {
    const { st, pub, wallet } = fakeChain();
    const outPath = tmpOut();
    await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false, readMetadataRent: async () => 12_000_000n }));
    expect(st.metadataRent).toBe(12_000_000n);
    const out = await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false, readMetadataRent: async () => 13_733_800n }));
    expect(st.metadataRent).toBe(13_733_800n);
    const same = await verifyForeign(pub, cfg, out, art, opts(1_066_800n, { eth: false }));
    expect(same.find((r) => /metadataRentLamports/.test(r.check))?.ok).toBe(true);
    const moved = await verifyForeign(pub, cfg, out, art, opts(1_066_800n, { eth: false, readMetadataRent: async () => 3_000_000n }));
    expect(moved.find((r) => /metadataRentLamports/.test(r.check))?.ok).toBe(false);
  });

  it("verify skips the metadata row on a factory that has no metadataRentLamports(); deploy stops on it", async () => {
    const { st, pub, wallet } = fakeChain();
    const outPath = tmpOut();
    const out = await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }));
    st.noMetadataFn = true;
    const rows = await verifyForeign(pub, cfg, out, art, opts(1_066_800n, { eth: false }));
    const row = rows.find((r) => /metadataRentLamports/.test(r.check));
    expect(row).toMatchObject({ got: "skipped", ok: true });
    expect(rows.every((r) => r.ok)).toBe(true);
    await expect(deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }))).rejects.toThrow(/has no metadataRentLamports\(\).*only with the metadata factory/);
  });

  it("verify does not hide another failure of the metadata read", async () => {
    const { st, pub, wallet } = fakeChain();
    const outPath = tmpOut();
    const out = await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }));
    const real = (pub as { readContract: (a: { functionName: string }) => Promise<unknown> }).readContract;
    (pub as { readContract: unknown }).readContract = async (a: { functionName: string }) => {
      if (a.functionName === "metadataRentLamports") throw new Error("fetch failed");
      return real(a as never);
    };
    void st;
    await expect(verifyForeign(pub, cfg, out, art, opts(1_066_800n, { eth: false }))).rejects.toThrow(/fetch failed/);
  });

  it("refuses an output file of another chain, admin or bridge", async () => {
    const { pub, wallet } = fakeChain();
    const outPath = tmpOut();
    await deployAll(pub, wallet, cfg, art, opts(1n, { outPath }));
    const other = { ...cfg, romeSplFactory: A(0xf2) };
    await expect(deployAll(pub, wallet, other, art, opts(1n, { outPath, readRegistryFactory: async () => A(0xf2) }))).rejects.toThrow(/another chain, admin or bridge/);
  });

  it("stops before the ETH step while the bridge's WETH has supply", async () => {
    const { st, pub, wallet } = fakeChain({ wethSupply: 5n });
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/ETH step not run.*supply of 5/);
    expect(st.manager).toBe(FACTORY); // everything before it is done
    expect(st.calls).not.toContain("ownerBeginEth");
  });

  it("stops before finishEth when the old WETH got supply after begin", async () => {
    const { st, pub, wallet } = fakeChain();
    const w = wallet as { writeContract: (a: { functionName: string; args: unknown[] }) => Promise<Hex> };
    const real = w.writeContract;
    w.writeContract = async (a) => {
      const h = await real(a);
      if (a.functionName === "ownerBeginEth") st.wethSupply = 3n; // an ETH claim lands after begin
      return h;
    };
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/ETH step not finished.*supply of 3/);
    expect(st.calls).toContain("ownerBeginEth");
    expect(st.calls).not.toContain("finishEth");
  });

  it("stops before finishEth when the old WETH got supply during the metadata step (the check runs after it)", async () => {
    const { st, pub, wallet } = fakeChain();
    const w = wallet as { writeContract: (a: { functionName: string; args: unknown[] }) => Promise<Hex> };
    const real = w.writeContract;
    w.writeContract = async (a) => {
      const h = await real(a);
      if (a.functionName === "metadataEth") st.wethSupply = 3n; // an ETH claim lands while the metadata step is waited for
      return h;
    };
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/ETH step not finished.*supply of 3/);
    expect(st.calls).toEqual(expect.arrayContaining(["ownerBeginEth", "metadataEth"]));
    expect(st.calls).not.toContain("finishEth");
    expect(st.weth).toBe(OLD_WETH);
  });

  it("reads an ETH adapter from an earlier factory by circulating() when it has no totalSupply()", async () => {
    const zero = fakeChain({ wethAnswers: ["circulating"] });
    await deployAll(zero.pub, zero.wallet, cfg, art, opts());
    expect(zero.st.calls).toContain("finishEth");
    const some = fakeChain({ wethSupply: 3n, wethAnswers: ["circulating"] });
    await expect(deployAll(some.pub, some.wallet, cfg, art, opts())).rejects.toThrow(/ETH step not run.*supply of 3/);
    expect(some.st.calls).not.toContain("ownerBeginEth");
  });

  it("reads a plain ERC-20 WETH by totalSupply() when it has no circulating()", async () => {
    const some = fakeChain({ wethSupply: 3n, wethAnswers: ["totalSupply"] });
    await expect(deployAll(some.pub, some.wallet, cfg, art, opts())).rejects.toThrow(/ETH step not run.*supply of 3/);
    const zero = fakeChain({ wethAnswers: ["totalSupply"] });
    await deployAll(zero.pub, zero.wallet, cfg, art, opts());
    expect(zero.st.calls).toContain("finishEth");
  });

  it("reads both: circulating() 0 with totalSupply() 5 is supply, and the message names the read", async () => {
    const some = fakeChain({ wethSupply: 5n, wethCirculating: 0n });
    await expect(deployAll(some.pub, some.wallet, cfg, art, opts())).rejects.toThrow(/ETH step not run.*supply of 5 \(read by totalSupply\(\)\)/);
    expect(some.st.calls).not.toContain("ownerBeginEth");
    const other = fakeChain({ wethSupply: 0n, wethCirculating: 4n });
    await expect(deployAll(other.pub, other.wallet, cfg, art, opts())).rejects.toThrow(/supply of 4 \(read by circulating\(\)\)/);
    // Both non-zero: circulating is named.
    const both = fakeChain({ wethSupply: 9n, wethCirculating: 4n });
    await expect(deployAll(both.pub, both.wallet, cfg, art, opts())).rejects.toThrow(/supply of 4 \(read by circulating\(\)\)/);
    // Both 0 passes.
    const zero = fakeChain({ wethSupply: 0n, wethCirculating: 0n });
    await deployAll(zero.pub, zero.wallet, cfg, art, opts());
    expect(zero.st.calls).toContain("finishEth");
  });

  it("does not count an RPC failure as 'answers neither': it is rethrown", async () => {
    const { st, pub, wallet } = fakeChain({ wethTransportError: "fetch failed" });
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/fetch failed/);
    expect(st.calls).not.toContain("ownerBeginEth");
  });

  it("stops when the bridge's WETH answers neither circulating() nor totalSupply()", async () => {
    const { st, pub, wallet } = fakeChain({ wethAnswers: [] });
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/answers neither circulating\(\) nor totalSupply\(\)/);
    expect(st.calls).not.toContain("ownerBeginEth");
  });

  it("the contract refuses finishEth when supply lands after the script's last read, and the WETH stays", async () => {
    const { st, pub, wallet } = fakeChain();
    // The script's read right before finishEth sees zero, then a claim lands: finishEth is what stops it.
    const p = pub as unknown as { readContract: (a: { address: Address; functionName: string; args?: unknown[] }) => Promise<unknown> };
    const real = p.readContract;
    let supplyReads = 0;
    p.readContract = async (a) => {
      // Each dry run and each send that has ETH to do checks the supply with two reads (circulating, totalSupply): from the second one (reads 3 and 4) on, every read sees 0, then the supply lands.
      if (a.address === OLD_WETH && ++supplyReads >= 3) { st.wethSupply = 3n; return 0n; }
      return real(a);
    };
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/OldWethHasSupply/);
    expect(supplyReads).toBe(12);
    expect(st.calls.slice(-2)).toEqual(["metadataEth", "finishEth"]);
    expect(st.weth).toBe(OLD_WETH);
    expect(st.adapter).toBe(A(0));
  });

  it("stops when the bridge's manager is neither the admin nor the factory", async () => {
    const { st, pub, wallet } = fakeChain({ manager: A(0x99) });
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/only the current manager/);
    expect(st.calls).not.toContain("setBridgeManager");
  });

  it("refuses a key that is not the admin", async () => {
    const { pub, wallet } = fakeChain();
    await expect(deployAll(pub, wallet, { ...cfg, admin: A(0x77) }, art, opts())).rejects.toThrow(/not the admin/);
  });

  it("stops when open setup is on", async () => {
    const { st, pub, wallet } = fakeChain();
    st.open = true;
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/openSetup\(\) is true/);
    expect(st.calls).not.toContain("setBridgeManager");
  });

  it("stops before anything is sent when romeSplFactory has no code", async () => {
    const { st, pub, wallet } = fakeChain();
    st.codes.delete(cfg.romeSplFactory);
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/romeSplFactory .* has no code/);
    expect(st.calls).toEqual([]);
  });

  it("stops before anything is sent when romeSplFactory is not the registry's live factory", async () => {
    const { st, pub, wallet } = fakeChain();
    await expect(deployAll(pub, wallet, cfg, art, opts(1n, { readRegistryFactory: async () => A(0xf9) }))).rejects.toThrow(/not the registry's live ERC20SPLFactory/);
    expect(st.calls).toEqual([]);
  });

  it("stops when the registry cannot be read", async () => {
    const { st, pub, wallet } = fakeChain();
    await expect(deployAll(pub, wallet, cfg, art, opts(1n, { readRegistryFactory: async () => { throw new Error("registry answered 404 for contracts.json"); } }))).rejects.toThrow(/registry answered 404/);
    expect(st.calls).toEqual([]);
  });

  it("stops before the role moves when the new factory's owner is not the admin", async () => {
    const { st, pub, wallet } = fakeChain();
    st.owner = A(0x66);
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/factory\.owner\(\) is .* not the admin/);
    expect(st.calls).not.toContain("setBridgeManager");
  });

  it("stops before the role moves when the new factory's bridge is not the config's", async () => {
    const { st, pub, wallet } = fakeChain();
    st.factoryBridge = A(0xb2);
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/factory\.bridge\(\) is .* not the config's bridge/);
    expect(st.calls).not.toContain("setBridgeManager");
  });

  it("stops before the role moves when the new factory's romeSplFactory is not the config's", async () => {
    const { st, pub, wallet } = fakeChain();
    st.factoryRome = A(0xf2);
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/factory\.romeSplFactory\(\) is .* not the config's romeSplFactory/);
    expect(st.calls).not.toContain("setBridgeManager");
  });

  it("fails clearly when an effect never shows on the read-back", async () => {
    const { st, pub, wallet } = fakeChain();
    const w = wallet as { writeContract: (a: { functionName: string; args: unknown[] }) => Promise<Hex> };
    const real = w.writeContract;
    w.writeContract = async (a) => {
      if (a.functionName !== "setMetadataRentLamports") return real(a);
      st.calls.push("setMetadataRentLamports"); // sent, but the chain does not show it
      return "0xbb" as Hex;
    };
    await expect(deployAll(pub, wallet, cfg, art, opts())).rejects.toThrow(/did not show on the read-back/);
  });
});

describe("verifyForeign and rollbackForeign", () => {
  it("passes after a deploy and fails on each mismatch", async () => {
    const { st, pub, wallet } = fakeChain();
    const out = await deployAll(pub, wallet, cfg, art, opts(1_066_800n));
    expect((await verifyForeign(pub, cfg, out, art, opts(1_066_800n))).every((r) => r.ok)).toBe(true);
    // The chain's rent moved, the role went elsewhere, and open setup is on.
    st.manager = A(0x99);
    st.open = true;
    const bad = (await verifyForeign(pub, cfg, out, art, opts(1_461_600n))).filter((r) => !r.ok).map((r) => r.check).join("\n");
    expect(bad).toMatch(/bridgeManager/);
    expect(bad).toMatch(/openSetup/);
    expect(bad).toMatch(/rent/);
    expect((await verifyForeign(pub, cfg, out, art, opts(1_066_800n), true)).find((r) => /openSetup/.test(r.check))?.ok).toBe(true);
  });

  it("fails on a different owner and a different Rome factory", async () => {
    const { st, pub, wallet } = fakeChain();
    const out = await deployAll(pub, wallet, cfg, art, opts());
    st.owner = A(0x66);
    st.factoryRome = A(0x67);
    const bad = (await verifyForeign(pub, cfg, out, art, opts())).filter((r) => !r.ok).map((r) => r.check).join("\n");
    expect(bad).toMatch(/owner/);
    expect(bad).toMatch(/romeSplFactory/);
  });

  it("fails the ETH rows when the ETH step did not run", async () => {
    const { pub, wallet } = fakeChain({ wethSupply: 1n });
    await expect(deployAll(pub, wallet, cfg, art, opts(1n, { outPath: tmpOut() }))).rejects.toThrow(/ETH step not run/);
    const out = { schema: 1, chainId: 200010, admin: ADMIN, bridge: cfg.bridge, romeSplFactory: cfg.romeSplFactory, factory: FACTORY, txs: {}, gasUsed: {} } as ForeignOutput;
    const rows = await verifyForeign(pub, cfg, out, art, opts());
    expect(rows.filter((r) => !r.ok).map((r) => r.check).join()).toMatch(/ETH/);
  });

  it("fails the ETH row when the adapter exists but WETHToken() points elsewhere", async () => {
    const { st, pub, wallet } = fakeChain();
    const out = await deployAll(pub, wallet, cfg, art, opts());
    st.weth = OLD_WETH; // e.g. an owner setSovereignWETH pass-through
    const bad = (await verifyForeign(pub, cfg, out, art, opts())).filter((r) => !r.ok).map((r) => r.check).join("\n");
    expect(bad).toMatch(/WETHToken\(\) is the factory's ETH adapter/);
  });

  it("verify and rollback refuse an output file of another chain, admin, bridge or Rome factory", async () => {
    const { st, pub, wallet } = fakeChain();
    const out = await deployAll(pub, wallet, cfg, art, opts());
    const sent = st.calls.length;
    for (const other of [{ ...out, admin: A(0x77) }, { ...out, bridge: A(0x78) }, { ...out, romeSplFactory: A(0x79) }, { ...out, chainId: 1 }]) {
      await expect(verifyForeign(pub, cfg, other, art, opts())).rejects.toThrow(/another chain, admin or bridge/);
      await expect(rollbackForeign(pub, wallet, cfg, other, art, opts())).rejects.toThrow(/another chain, admin or bridge/);
    }
    expect(st.calls.length).toBe(sent);
  });

  it("rollback stops when the factory is for another bridge than the config's", async () => {
    const { st, pub, wallet } = fakeChain();
    const out = await deployAll(pub, wallet, cfg, art, opts());
    st.factoryBridge = A(0xb2);
    const sent = st.calls.length;
    await expect(rollbackForeign(pub, wallet, cfg, out, art, opts())).rejects.toThrow(/factory's bridge is .* not the config's/);
    expect(st.calls.length).toBe(sent);
  });

  it("rollback refuses a key that is not the factory's owner", async () => {
    const { st, pub, wallet } = fakeChain();
    const out = await deployAll(pub, wallet, cfg, art, opts());
    st.owner = A(0x66);
    const sent = st.calls.length;
    await expect(rollbackForeign(pub, wallet, cfg, out, art, opts())).rejects.toThrow(/not the factory's owner/);
    expect(st.calls.length).toBe(sent);
  });

  it("rollback hands the role back and reads it; a second run sends nothing", async () => {
    const { st, pub, wallet } = fakeChain();
    const outPath = tmpOut();
    await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath }));
    // each send is of the payload the dry run before it recorded in the output file
    await rollbackForeign(pub, wallet, cfg, loadForeignOutput(outPath), art, { ...opts(1_066_800n, { outPath }), send: false });
    await rollbackForeign(pub, wallet, cfg, loadForeignOutput(outPath), art, opts(1_066_800n, { outPath }));
    expect(st.manager).toBe(ADMIN);
    const sent = st.calls.length;
    await rollbackForeign(pub, wallet, cfg, loadForeignOutput(outPath), art, opts(1_066_800n, { outPath }));
    expect(st.calls.length).toBe(sent);
  });
});

describe("dry run by default: nothing is sent without send", () => {
  const dry = (extra: Partial<ForeignOptions> = {}) => ({ ...opts(1_066_800n, extra), send: undefined as unknown as boolean });
  it("deploy without send makes no write and no deploy, records the next transaction's payload in the output file, and prints the plan, the balance and the estimates", async () => {
    const { st, pub, wallet } = fakeChain();
    const outPath = tmpOut();
    const lines: string[] = [];
    const out = await deployAll(pub, wallet, cfg, art, dry({ outPath, log: (l) => lines.push(l) }));
    expect(st.calls).toEqual([]);
    expect(out.factory).toBeUndefined();
    const saved = JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput;
    expect(saved.factory).toBeUndefined();
    expect(saved.plan).toMatchObject({ name: "factory", from: ADMIN, to: null, data: expect.stringMatching(/^0x60[0-9a-f]+$/), value: "0", estimate: "2000000", simulation: "estimate" });
    expect(saved.plan?.hash).toMatch(/^0x[0-9a-f]{64}$/);
    const text = lines.join("\n");
    expect(text).toMatch(/dry run/i);
    expect(text).toMatch(/Add --send/);
    expect(text).toContain(`balance of ${ADMIN}`);
    expect(text).toMatch(/factory: deploy, estimated 2000000 gas/);
    for (const step of ["setMintRentLamports", "setMetadataRentLamports", "setBridgeManager", "ownerBeginEth", "metadataEth", "finishEth"]) expect(text).toContain(step);
  });
  it("send false is the same as no send", async () => {
    const { st, pub, wallet } = fakeChain();
    await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { send: false }));
    expect(st.calls).toEqual([]);
  });
  it("a dry run still runs every check that stops a send: the registry, the code and the admin", async () => {
    const a = fakeChain();
    await expect(deployAll(a.pub, a.wallet, cfg, art, dry({ readRegistryFactory: async () => A(0xf9) }))).rejects.toThrow(/not the registry's live ERC20SPLFactory/);
    const b = fakeChain();
    await expect(deployAll(b.pub, b.wallet, { ...cfg, admin: A(0x77) }, art, dry())).rejects.toThrow(/not the admin/);
  });
  it("a dry run says when the balance does not cover the estimates; a send stops before the first transaction", async () => {
    const a = fakeChain();
    a.st.balance = 1n;
    a.st.estimate = 5n;
    a.st.gasPrice = 2n;
    const lines: string[] = [];
    await deployAll(a.pub, a.wallet, cfg, art, dry({ log: (l) => lines.push(l) }));
    expect(lines.join("\n")).toMatch(/does NOT cover/);
    const b = fakeChain();
    b.st.balance = 1n;
    b.st.estimate = 5n;
    b.st.gasPrice = 2n;
    await expect(deployAll(b.pub, b.wallet, cfg, art, opts())).rejects.toThrow(/balance.*does not cover/);
    expect(b.st.calls).toEqual([]);
  });
  it("a dry run after the factory exists lists the steps already done and estimates the rest", async () => {
    const { st, pub, wallet } = fakeChain();
    const outPath = tmpOut();
    await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }));
    st.calls.length = 0;
    st.manager = ADMIN; // the role is back with the admin: the hand-over is still to do
    st.rent = 0n;
    const lines: string[] = [];
    await deployAll(pub, wallet, cfg, art, dry({ outPath, eth: false, log: (l) => lines.push(l) }));
    expect(st.calls).toEqual([]);
    const text = lines.join("\n");
    expect(text).toMatch(/factory: already deployed/);
    expect(text).toMatch(/setMintRentLamports: to do, estimated/);
    expect(text).toMatch(/setMetadataRentLamports: already done/);
    expect(text).toMatch(/setBridgeManager: to do in a later run/);
    expect(text).toMatch(/this run sends \(with --send\) only setMintRentLamports/);
  });
  // Regression: deploy sent every transaction of the sequence on --send while the dry run estimated only the first; now each run plans, estimates,
  // balance-checks and sends exactly one transaction.
  it("--send sends exactly one transaction a run, and the dry run names that one", async () => {
    const { st, pub, wallet } = fakeChain();
    const outPath = tmpOut();
    const names = ["deploy", "setMintRentLamports", "setMetadataRentLamports", "setBridgeManager", "ownerBeginEth", "metadataEth", "finishEth"];
    for (const [i, name] of names.entries()) {
      const lines: string[] = [];
      const d = await deployForeign(pub, wallet, cfg, art, dry({ outPath, log: (l) => lines.push(l) }));
      expect(d.sent).toBe(false);
      expect(d.step).toBe(i === 0 ? "factory" : name);
      expect(lines.join("\n")).toContain(`this run sends (with --send) only ${i === 0 ? "factory" : name}`);
      expect(st.calls.length).toBe(i);
      const r = await deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath }));
      expect(r.sent).toBe(true);
      expect(st.calls).toEqual(names.slice(0, i + 1));
    }
    const last = await deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath }));
    expect(last.sent).toBe(false);
    expect(last.step).toBeUndefined();
    expect(st.calls.length).toBe(names.length);
  });
  it("on a fresh chain the dry run estimates the factory only; the later steps are listed as for a later run", async () => {
    const { pub, wallet } = fakeChain();
    const lines: string[] = [];
    await deployForeign(pub, wallet, cfg, art, dry({ log: (l) => lines.push(l) }));
    const text = lines.join("\n");
    expect(text.match(/estimated \d+ gas/g)?.length).toBe(1);
    for (const step of ["setMintRentLamports", "setMetadataRentLamports", "setBridgeManager", "ownerBeginEth", "metadataEth", "finishEth"]) expect(text).toMatch(new RegExp(`${step}: to do in a later run`));
  });
  it("with --eth the dry run estimates ownerBeginEth, then metadataEth, then finishEth, as each becomes next", async () => {
    const { st, pub, wallet } = fakeChain();
    const outPath = tmpOut();
    await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }));
    for (const [name, advance] of [["ownerBeginEth", "ownerBeginEth"], ["metadataEth", "metadataEth"], ["finishEth", "finishEth"]] as const) {
      const lines: string[] = [];
      const d = await deployForeign(pub, wallet, cfg, art, dry({ outPath, log: (l) => lines.push(l) }));
      expect(d.step).toBe(name);
      expect(lines.join("\n")).toMatch(new RegExp(`${name}: to do, estimated 2000000 gas`));
      expect(st.calls).not.toContain(advance);
      await deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath }));
      expect(st.calls).toContain(advance);
    }
  });
  it("the ETH salt a dry run chose is the one the send uses", async () => {
    const { st, pub, wallet } = fakeChain();
    const outPath = tmpOut();
    await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }));
    await deployForeign(pub, wallet, cfg, art, dry({ outPath }));
    const planned = (JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput).ethSalt;
    expect(planned).toMatch(/^0x[0-9a-f]{64}$/);
    await deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath }));
    expect(st.args["ownerBeginEth"]?.[1]).toBe(planned);
    expect((JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput).ethSalt).toBe(planned);
  });
  it("a send needs the balance to cover the full cost of the transaction plus 20%", async () => {
    const lowFor = async (balance: bigint) => {
      const c = fakeChain();
      c.st.estimate = 1_000n;
      // the send is type-2: it sets maxFeePerGas, and the bound is priced at it, not at eth_gasPrice (1 wei here)
      c.st.gasPrice = 1n;
      c.st.maxFeePerGas = 3n;
      c.st.balance = balance;
      const outPath = tmpOut();
      await deployForeign(c.pub, c.wallet, cfg, art, dry({ outPath }));
      return { c, run: () => deployForeign(c.pub, c.wallet, cfg, art, opts(1_066_800n, { outPath })).then(() => undefined).catch((e: Error) => e.message) };
    };
    // 1,000 gas at 3 wei = 3,000 wei; plus 20% = 3,600 wei.
    const short = await lowFor(3_599n);
    expect(await short.run()).toMatch(/does not cover the 3600 wei factory needs/);
    expect(short.c.st.calls).toEqual([]);
    const exact = await lowFor(3_600n);
    expect(await exact.run()).toBeUndefined();
    expect(exact.c.st.calls).toEqual(["deploy"]);
  });
  // Regression: Rome charges the FULL maxFeePerGas of a type-2 send, so the balance gate prices the bound at the fee the send will set, and prints it.
  describe("the balance gate prices the cost bound at the fee the send sets", () => {
    const run = async (init: (st: ReturnType<typeof fakeChain>["st"]) => void, extra: Partial<ForeignOptions> = {}) => {
      const c = fakeChain();
      c.st.estimate = 1_000n;
      init(c.st);
      const outPath = tmpOut();
      const lines: string[] = [];
      await deployForeign(c.pub, c.wallet, cfg, art, { ...opts(1_066_800n, { outPath, ...extra }), send: false, log: (l) => lines.push(l) });
      return { c, outPath, lines: lines.join("\n"), send: () => deployForeign(c.pub, c.wallet, cfg, art, opts(1_066_800n, { outPath, ...extra })).then(() => undefined).catch((e: Error) => e.message) };
    };
    it("type-2: a maxFeePerGas far above eth_gasPrice is the price, and the dry run prints it", async () => {
      const r = await run((st) => { st.gasPrice = 1n; st.maxFeePerGas = 50n; st.balance = 59_999n; });
      // 1,000 gas at 50 wei = 50,000; plus 20% = 60,000
      expect(r.lines).toMatch(/Cost bound: the estimate 1000 gas at 50 wei a gas \(the maxFeePerGas of the type-2 send.*\) plus 20% = 60000 wei/);
      expect(r.lines).toMatch(/does NOT cover that/);
      expect(await r.send()).toMatch(/does not cover the 60000 wei factory needs/);
      expect(r.c.st.calls).toEqual([]);
      r.c.st.balance = 60_000n;
      expect(await r.send()).toBeUndefined();
      expect(r.c.st.calls).toEqual(["deploy"]);
    });
    it("--legacy-tx: the bound is priced at gasPrice, the fee a legacy send sets", async () => {
      const r = await run((st) => { st.gasPrice = 4n; st.maxFeePerGas = 50n; st.balance = 4_799n; }, { legacyTx: true });
      expect(r.lines).toMatch(/Cost bound: the estimate 1000 gas at 4 wei a gas \(the gasPrice of the --legacy-tx send\) plus 20% = 4800 wei/);
      expect(await r.send()).toMatch(/does not cover the 4800 wei factory needs/);
    });
    it("a chain with no base fee is sent as legacy: the bound is priced at its gasPrice", async () => {
      const r = await run((st) => { st.gasPrice = 4n; st.maxFeePerGas = 50n; st.baseFee = false; st.balance = 4_800n; });
      expect(r.lines).toMatch(/at 4 wei a gas \(the gasPrice of the send/);
      expect(await r.send()).toBeUndefined();
    });
  });
  // Regression: --gas-limit used to stand in for a failed estimate, so a transaction nobody had simulated could be sent. Now a send needs the dry run's recorded
  // payload, the same payload from a fresh plan, and a fresh simulation that succeeds. Rome's proxy can refuse eth_estimateGas for a big creation a send still fits:
  // then only a successful eth_call of the exact payload lets --gas-limit set the limit.
  describe("a send is only ever of a payload that a dry run recorded and a simulation passed", () => {
    // The eth_call fallback is for a chain that is not Rome (a Rome chain's eth_call of a creation always answers ok: see the Rome creation tests below).
    const failingEstimate = () => {
      const c = fakeChain({ chainId: 31337 });
      c.st.estimateFails = true;
      return c;
    };
    it("a send with no dry run before it is refused, and nothing is sent", async () => {
      const { st, pub, wallet } = fakeChain();
      await expect(deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath: tmpOut() }))).rejects.toThrow(/no dry run.*nothing sent/);
      expect(st.calls).toEqual([]);
    });
    it("a send whose output file has no recorded plan (a dry run of another run, or an old file) is refused", async () => {
      const { st, pub, wallet } = fakeChain();
      const outPath = tmpOut();
      await deployForeign(pub, wallet, cfg, art, dry({ outPath }));
      const saved = JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput;
      delete saved.plan;
      writeFileSync(outPath, JSON.stringify(saved));
      await expect(deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath }))).rejects.toThrow(/no dry run/);
      expect(st.calls).toEqual([]);
    });
    it("a payload that changed between the dry run and --send is refused: the rent the chain now asks is another transaction", async () => {
      const { st, pub, wallet } = fakeChain();
      const outPath = tmpOut();
      await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }));
      st.calls.length = 0;
      st.rent = 0n;
      await deployForeign(pub, wallet, cfg, art, dry({ outPath, eth: false }));
      expect((JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput).plan?.name).toBe("setMintRentLamports");
      await expect(deployForeign(pub, wallet, cfg, art, opts(1_300_000n, { outPath, eth: false }))).rejects.toThrow(/not the one the dry run recorded.*nothing sent/);
      expect(st.calls).toEqual([]);
      // the same payload as the dry run goes through
      await deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }));
      expect(st.calls).toEqual(["setMintRentLamports"]);
    });
    it("a recorded plan whose fields were edited away from its hash, or that is another transaction's, is refused", async () => {
      const { st, pub, wallet } = fakeChain();
      const outPath = tmpOut();
      await deployForeign(pub, wallet, cfg, art, dry({ outPath }));
      const saved = JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput;
      writeFileSync(outPath, JSON.stringify({ ...saved, plan: { ...saved.plan, data: "0x6001" } }));
      await expect(deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath }))).rejects.toThrow(/not the one the dry run recorded/);
      writeFileSync(outPath, JSON.stringify({ ...saved, plan: { ...saved.plan, name: "setBridgeManager" } }));
      await expect(deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath }))).rejects.toThrow(/not the one the dry run recorded/);
      expect(st.calls).toEqual([]);
    });
    it("the plan is used once: after the send, the next send needs its own dry run", async () => {
      const { st, pub, wallet } = fakeChain();
      const outPath = tmpOut();
      await deployForeign(pub, wallet, cfg, art, dry({ outPath }));
      await deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath }));
      expect((JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput).plan).toBeUndefined();
      await expect(deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath }))).rejects.toThrow(/no dry run/);
      expect(st.calls).toEqual(["deploy"]);
    });
    it("--gas-limit never stands in for a failed estimate: the exact payload must pass an eth_call, or nothing is sent", async () => {
      const a = failingEstimate();
      a.st.callFails = true;
      const outPath = tmpOut();
      const lines: string[] = [];
      await deployForeign(a.pub, a.wallet, cfg, art, { ...opts(1_066_800n, { outPath, gasLimit: 3_000_000n }), send: false, log: (l) => lines.push(l) });
      expect(lines.join("\n")).toMatch(/estimate fails.*eth_call simulation fails/);
      expect((JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput).plan?.simulation).toBe("failed");
      // the dry run's failure is not what decides: a send simulates again, and a failed eth_call always refuses, with or without --gas-limit
      await expect(deployForeign(a.pub, a.wallet, cfg, art, opts(1_066_800n, { outPath, gasLimit: 3_000_000n }))).rejects.toThrow(/factory: .*not simulated.*nothing sent/);
      await expect(deployForeign(a.pub, a.wallet, cfg, art, opts(1_066_800n, { outPath }))).rejects.toThrow(/not simulated.*nothing sent/);
      expect(a.st.calls).toEqual([]);
    });
    it("an estimate that fails with an eth_call that passes still needs --gas-limit; with it, the limit is set and the exact payload was simulated", async () => {
      const { st, pub, wallet } = failingEstimate();
      const outPath = tmpOut();
      const lines: string[] = [];
      await deployForeign(pub, wallet, cfg, art, { ...opts(1_066_800n, { outPath, gasLimit: 1_350_000n }), send: false, log: (l) => lines.push(l) });
      expect(lines.join("\n")).toMatch(/factory: deploy, but its estimate fails.*the exact call simulates \(eth_call\) ok/);
      const plan = (JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput).plan;
      expect(plan).toMatchObject({ name: "factory", simulation: "eth_call" });
      expect(plan?.estimate).toBeUndefined();
      expect(st.simulated).toEqual([{ account: ADMIN, data: plan?.data, gas: 1_350_000n }]);
      // no --gas-limit: refused, nothing sent
      await expect(deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath }))).rejects.toThrow(/estimate fails.*name the gas with --gas-limit.*nothing sent/);
      expect(st.calls).toEqual([]);
      // with it: simulated again by eth_call, then sent with that limit
      st.simulated.length = 0;
      await deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath, gasLimit: 1_350_000n }));
      expect(st.simulated).toEqual([{ account: ADMIN, data: plan?.data, gas: 1_350_000n }]);
      expect(st.calls).toEqual(["deploy"]);
      expect(st.gasSent["deploy"]).toBe(1_350_000n);
    });
    it("the limit is the cost bound: a balance below limit * price + 20% is refused", async () => {
      const b = failingEstimate();
      b.st.balance = 1_000n;
      const outPath = tmpOut();
      await deployForeign(b.pub, b.wallet, cfg, art, { ...opts(1_066_800n, { outPath, gasLimit: 1_000n }), send: false });
      await expect(deployForeign(b.pub, b.wallet, cfg, art, opts(1_066_800n, { gasLimit: 1_000n, outPath }))).rejects.toThrow(/does not cover the 1200 wei factory needs/);
      expect(b.st.calls).toEqual([]);
      const c = failingEstimate();
      c.st.balance = 1_200n;
      const outC = tmpOut();
      await deployForeign(c.pub, c.wallet, cfg, art, { ...opts(1_066_800n, { outPath: outC, gasLimit: 1_000n }), send: false });
      await deployForeign(c.pub, c.wallet, cfg, art, opts(1_066_800n, { gasLimit: 1_000n, outPath: outC }));
      expect(c.st.calls).toEqual(["deploy"]);
    });
    it("a send whose fresh estimate fails is not rescued by an estimate the dry run once had", async () => {
      const { st, pub, wallet } = fakeChain({ chainId: 31337 });
      const outPath = tmpOut();
      await deployForeign(pub, wallet, cfg, art, dry({ outPath }));
      expect((JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput).plan?.estimate).toBe("2000000");
      st.estimateFails = true;
      st.callFails = true;
      await expect(deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath, gasLimit: 3_000_000n }))).rejects.toThrow(/not simulated/);
      expect(st.calls).toEqual([]);
    });
    it("the same rule holds for every step after the factory: its call is simulated by eth_call with the exact calldata", async () => {
      const { st, pub, wallet } = fakeChain();
      const outPath = tmpOut();
      await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }));
      st.rent = 0n;
      st.calls.length = 0;
      st.estimateFails = true;
      st.simulated.length = 0;
      await deployForeign(pub, wallet, cfg, art, { ...opts(1_066_800n, { outPath, eth: false, gasLimit: 900_000n }), send: false });
      const plan = (JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput).plan;
      expect(plan).toMatchObject({ name: "setMintRentLamports", to: FACTORY, simulation: "eth_call" });
      expect(st.simulated[0]).toMatchObject({ to: FACTORY, data: plan?.data, gas: 900_000n });
      await deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false, gasLimit: 900_000n }));
      expect(st.calls).toEqual(["setMintRentLamports"]);
      expect(st.gasSent["setMintRentLamports"]).toBe(900_000n);
    });
  });
  // Regression: on a Rome chain an eth_call of a CREATION answers ok even when the creation would revert, so it is not a simulation there. The estimate must
  // answer for the factory, and --gas-limit is refused for it. A chain that is not Rome keeps the eth_call fallback (tests above, on chain 31337).
  describe("a creation on a Rome chain: the node's estimate is the only simulation, and --gas-limit is refused", () => {
    for (const chainId of [200010, 7531]) {
      it(`chain ${chainId}: a failed estimate is never rescued by an eth_call that answers ok, with or without --gas-limit`, async () => {
        const { st, pub, wallet } = fakeChain({ chainId });
        st.estimateFails = true;
        st.callFails = false;
        const outPath = tmpOut();
        const lines: string[] = [];
        await deployForeign(pub, wallet, cfg, art, { ...opts(1_066_800n, { outPath }), send: false, log: (l) => lines.push(l) });
        expect(lines.join("\n")).toMatch(/factory: deploy, but its estimate fails.*on a Rome chain an eth_call of a creation is no simulation.*the node's estimate must answer/);
        expect(st.simulated).toEqual([]); // no eth_call was even tried
        expect((JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput).plan?.simulation).toBe("failed");
        await expect(deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath }))).rejects.toThrow(/factory: not simulated successfully.*Rome chain.*--gas-limit is refused.*nothing sent/);
        await expect(deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath, gasLimit: 1_350_000n }))).rejects.toThrow(/--gas-limit is refused for a creation on a Rome chain.*nothing sent/);
        expect(st.calls).toEqual([]);
        expect(st.simulated).toEqual([]);
      });
    }
    it("--gas-limit is refused for the factory creation even when the estimate answers, in a dry run and in a send", async () => {
      const { st, pub, wallet } = fakeChain();
      const outPath = tmpOut();
      await expect(deployForeign(pub, wallet, cfg, art, { ...opts(1_066_800n, { outPath, gasLimit: 1_350_000n }), send: false })).rejects.toThrow(/factory: --gas-limit is refused for a creation on a Rome chain/);
      await deployForeign(pub, wallet, cfg, art, { ...opts(1_066_800n, { outPath }), send: false });
      await expect(deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath, gasLimit: 1_350_000n }))).rejects.toThrow(/--gas-limit is refused for a creation on a Rome chain.*nothing sent/);
      expect(st.calls).toEqual([]);
      // without it, the same send passes on the node's estimate and sets no gas of its own
      await deployForeign(pub, wallet, cfg, art, opts(1_066_800n, { outPath }));
      expect(st.calls).toEqual(["deploy"]);
      expect(st.gasSent["deploy"]).toBeUndefined();
    });
    // Rome is what the node says it is, not a chain id. A Rome proxy on any id refuses; an anvil that borrows 200010 or 7531 is not Rome; an undecided chain is treated as Rome.
    it("Rome follows the node, not the chain id: an unlisted id on a Rome proxy refuses, and a plain node on a Rome id keeps the eth_call fallback", async () => {
      const unlisted = fakeChain({ chainId: 123456789, node: "rome" });
      unlisted.st.estimateFails = true;
      const o1 = tmpOut();
      await deployForeign(unlisted.pub, unlisted.wallet, cfg, art, { ...opts(1_066_800n, { outPath: o1 }), send: false });
      expect((JSON.parse(readFileSync(o1, "utf8")) as ForeignOutput).plan?.simulation).toBe("failed");
      expect(unlisted.st.simulated).toEqual([]);
      await expect(deployForeign(unlisted.pub, unlisted.wallet, cfg, art, { ...opts(1_066_800n, { outPath: tmpOut(), gasLimit: 1_350_000n }), send: false })).rejects.toThrow(/--gas-limit is refused for a creation on a Rome chain \(chain 123456789\)/);
      for (const chainId of [200010, 7531]) {
        const plain = fakeChain({ chainId, node: "not-rome" });
        plain.st.estimateFails = true;
        const o2 = tmpOut();
        await deployForeign(plain.pub, plain.wallet, cfg, art, { ...opts(1_066_800n, { outPath: o2, gasLimit: 1_350_000n }), send: false });
        expect((JSON.parse(readFileSync(o2, "utf8")) as ForeignOutput).plan?.simulation).toBe("eth_call");
      }
    });
    for (const node of ["unreachable", "refuses"] as const) {
      it(`a probe that cannot decide (${node}) is treated as Rome: --gas-limit is refused for the creation and no eth_call stands in for the estimate`, async () => {
        const { st, pub, wallet } = fakeChain({ chainId: 31337, node });
        const outPath = tmpOut();
        await expect(deployForeign(pub, wallet, cfg, art, { ...opts(1_066_800n, { outPath, gasLimit: 1_350_000n }), send: false })).rejects.toThrow(/--gas-limit is refused for a creation on a Rome chain/);
        st.estimateFails = true;
        await deployForeign(pub, wallet, cfg, art, { ...opts(1_066_800n, { outPath }), send: false });
        expect((JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput).plan?.simulation).toBe("failed");
        expect(st.simulated).toEqual([]);
        expect(st.calls).toEqual([]);
      });
    }
    it("a call (not a creation) on a Rome chain still takes the eth_call fallback and --gas-limit", async () => {
      // covered by "the same rule holds for every step after the factory" above, on chain 200010
      const { pub, wallet, st } = fakeChain();
      const outPath = tmpOut();
      await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }));
      st.rent = 0n;
      st.estimateFails = true;
      await deployForeign(pub, wallet, cfg, art, { ...opts(1_066_800n, { outPath, eth: false, gasLimit: 900_000n }), send: false });
      expect((JSON.parse(readFileSync(outPath, "utf8")) as ForeignOutput).plan?.simulation).toBe("eth_call");
    });
  });
  it("a send without an output file is refused: the file carries the factory and the salt to the next run", async () => {
    const { st, pub, wallet } = fakeChain();
    await expect(deployForeign(pub, wallet, cfg, art, opts())).rejects.toThrow(/needs --out/);
    expect(st.calls).toEqual([]);
  });
  it("rollback without send makes no write and prints the plan; with send it writes, after a dry run that recorded it", async () => {
    const { st, pub, wallet } = fakeChain();
    const outPath = tmpOut();
    const out = await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }));
    st.calls.length = 0;
    const lines: string[] = [];
    await rollbackForeign(pub, wallet, cfg, out, art, dry({ outPath, log: (l) => lines.push(l) }));
    expect(st.calls).toEqual([]);
    expect(st.manager).toBe(FACTORY);
    expect(lines.join("\n")).toMatch(/rollbackSetBridgeManager: to do, estimated 2000000 gas/);
    expect(lines.join("\n")).toMatch(/Add --send/);
    expect(loadForeignOutput(outPath).plan).toMatchObject({ name: "rollbackSetBridgeManager", to: FACTORY, simulation: "estimate", estimate: "2000000" });
    await rollbackForeign(pub, wallet, cfg, loadForeignOutput(outPath), art, opts(1_066_800n, { outPath }));
    expect(st.calls).toEqual(["setBridgeManager"]);
    expect(st.manager).toBe(ADMIN);
    expect(loadForeignOutput(outPath).plan).toBeUndefined();
  });
  describe("rollback sends only a payload that a dry run recorded and a simulation passed", () => {
    const deployed = async () => {
      const c = fakeChain();
      const outPath = tmpOut();
      await deployAll(c.pub, c.wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }));
      c.st.calls.length = 0;
      return { ...c, outPath };
    };
    it("a send with no dry run before it is refused", async () => {
      const { st, pub, wallet, outPath } = await deployed();
      await expect(rollbackForeign(pub, wallet, cfg, loadForeignOutput(outPath), art, opts(1_066_800n, { outPath }))).rejects.toThrow(/no dry run.*nothing sent/);
      expect(st.calls).toEqual([]);
    });
    it("a recorded plan of the deploy's next step is not the rollback's: refused", async () => {
      const { st, pub, wallet, outPath } = await deployed();
      st.rent = 0n; // the deploy's next step is setMintRentLamports; the role is still with the factory, so the rollback has a step too
      await deployForeign(pub, wallet, cfg, art, dry({ outPath, eth: false }));
      expect(loadForeignOutput(outPath).plan?.name).toBe("setMintRentLamports");
      await expect(rollbackForeign(pub, wallet, cfg, loadForeignOutput(outPath), art, opts(1_066_800n, { outPath }))).rejects.toThrow(/no dry run|not the one the dry run recorded/);
      expect(st.calls).toEqual([]);
    });
    it("--gas-limit needs the exact payload to pass an eth_call when the estimate fails; a failed eth_call always refuses", async () => {
      const { st, pub, wallet, outPath } = await deployed();
      st.estimateFails = true;
      await rollbackForeign(pub, wallet, cfg, loadForeignOutput(outPath), art, { ...opts(1_066_800n, { outPath, gasLimit: 800_000n }), send: false });
      expect(loadForeignOutput(outPath).plan).toMatchObject({ name: "rollbackSetBridgeManager", simulation: "eth_call" });
      await expect(rollbackForeign(pub, wallet, cfg, loadForeignOutput(outPath), art, opts(1_066_800n, { outPath }))).rejects.toThrow(/estimate fails.*--gas-limit.*nothing sent/);
      st.callFails = true;
      await expect(rollbackForeign(pub, wallet, cfg, loadForeignOutput(outPath), art, opts(1_066_800n, { outPath, gasLimit: 800_000n }))).rejects.toThrow(/not simulated.*nothing sent/);
      expect(st.calls).toEqual([]);
      st.callFails = false;
      await rollbackForeign(pub, wallet, cfg, loadForeignOutput(outPath), art, opts(1_066_800n, { outPath, gasLimit: 800_000n }));
      expect(st.calls).toEqual(["setBridgeManager"]);
      expect(st.gasSent["setBridgeManager"]).toBe(800_000n);
    });
    it("a payload that changed between the dry run and --send is refused", async () => {
      const { st, pub, wallet, outPath } = await deployed();
      await rollbackForeign(pub, wallet, cfg, loadForeignOutput(outPath), art, { ...opts(1_066_800n, { outPath }), send: false });
      const o = loadForeignOutput(outPath);
      await expect(rollbackForeign(pub, wallet, { ...cfg, admin: ADMIN }, { ...o, plan: { ...(o.plan as NonNullable<ForeignOutput["plan"]>), data: "0x6001" } }, art, opts(1_066_800n, { outPath }))).rejects.toThrow(/not the one the dry run recorded/);
      expect(st.calls).toEqual([]);
    });
  });
});

describe('"0x" is no code', () => {
  it("a bridge, a Rome SPL factory or a recorded factory a node answers \"0x\" for counts as absent", async () => {
    const a = fakeChain();
    a.st.emptyCodes.add(cfg.bridge);
    await expect(deployAll(a.pub, a.wallet, cfg, art, opts())).rejects.toThrow(/bridge address has no code/);
    const b = fakeChain();
    b.st.emptyCodes.add(cfg.romeSplFactory);
    await expect(deployAll(b.pub, b.wallet, cfg, art, opts())).rejects.toThrow(/romeSplFactory .* has no code/);
    expect(b.st.calls).toEqual([]);
  });
  it("a resumed run whose recorded factory answers \"0x\" deploys it again", async () => {
    const { st, pub, wallet } = fakeChain();
    const outPath = tmpOut();
    await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }));
    st.calls.length = 0;
    st.emptyCodes.add(FACTORY);
    st.factoryCode = false;
    await deployAll(pub, wallet, cfg, art, opts(1_066_800n, { outPath, eth: false }));
    expect(st.calls).toContain("deploy");
  });
  it("hasCode is false for undefined and \"0x\" and true for any code", () => {
    expect(hasCode(undefined)).toBe(false);
    expect(hasCode("0x")).toBe(false);
    expect(hasCode("0x60")).toBe(true);
  });
  it("no deploy script tests a getCode answer for truthiness: every one goes through hasCode", () => {
    const dir = new URL("../../src/", import.meta.url);
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith(".ts"))
      .filter((f) => /(?<!hasCode\()(await \w+\.getCode\()/.test(readFileSync(new URL(f, dir), "utf8").replace(/const code = await \w+\.getCode\([^)]*\);/g, "")));
    expect(offenders).toEqual([]);
  });
});

describe("loadForeignEnv: Metaplex's create fee is a setting", () => {
  const write = (body: string): string => {
    const dir = mkdtempSync(join(tmpdir(), "foreign-env-"));
    const path = join(dir, ".env");
    writeFileSync(path, body);
    return path;
  };
  it("is absent unless the env file sets it, and then a whole number of lamports", () => {
    const base = "RPC_URL=http://localhost:1\nSOLANA_RPC_URL=http://localhost:2\n";
    expect(loadForeignEnv(write(base), false).metadataCreateFee).toBeUndefined();
    expect(loadForeignEnv(write(`${base}METADATA_CREATE_FEE_LAMPORTS=25000000\n`), false).metadataCreateFee).toBe(25_000_000n);
    expect(() => loadForeignEnv(write(`${base}METADATA_CREATE_FEE_LAMPORTS=0.01\n`), false)).toThrow(/whole number of lamports/);
  });
});
