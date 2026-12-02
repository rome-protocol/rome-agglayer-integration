import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keccak256, pad, parseAbi, toHex, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { operationId, parseAssetBookConfig, type AssetBookArtifacts, type AssetBookOutput } from "../../src/assetbook.ts";
import { parseErc20Tokens, planErc20Operation, runErc20Prepare } from "../../src/erc20-adapter.ts";
import { checkOriginMetadata } from "../../src/headroom.ts";

const A = "0x00000000000000000000000000000000000000a1";
const FACTORY = "0x00000000000000000000000000000000000000c2";
const TIMELOCK = "0x00000000000000000000000000000000000000c1";
const READER = "0x00000000000000000000000000000000000000c4";
const ADAPTER = "0x00000000000000000000000000000000000000c3";
const ZERO32 = `0x${"00".repeat(32)}` as Hex;
const PDA = `0x${"cd".repeat(32)}` as Hex;
const MINT = `0x${"ab".repeat(32)}` as Hex;
const base = { bridge: "0x00000000000000000000000000000000000000c5", romeSplFactory: "0x00000000000000000000000000000000000000d4", legacySplFactory: "0x00000000000000000000000000000000000000d9", homeNetwork: 74, deployer: A, adminSafe: "0x00000000000000000000000000000000000000aa", fastSafe: "0x00000000000000000000000000000000000000ff", timelockDelaySeconds: 3600 };
const cfg = parseAssetBookConfig(base);
const TOKEN = { originNetwork: 0, originToken: "0x00000000000000000000000000000000000000e1", name: "Token (Rome)", symbol: "TKN", originDecimals: 18, splDecimals: 9 };
const spec = parseErc20Tokens({ tkn: TOKEN })["tkn"]!;
const SALT = `0x${"11".repeat(32)}` as Hex;
const arts = {
  factory: { abi: parseAbi([
    "function prepare(string name_, string symbol_, uint8 originDecimals, uint8 splDecimals, bytes32 mintSalt) returns (address adapter)",
    "function finish(uint32 originNetwork, address originToken, address adapter, string name_, string symbol_, uint8 originDecimals, uint8 splDecimals, bool cutover)",
    "function metadata(uint32 originNetwork, address originToken, bytes32 metadataAccount, uint8 bump) returns (address adapter)",
    "function prepared(address) view returns (bool)", "function finished(address) view returns (bool)",
  ]) },
  mintReader: { abi: parseAbi(["function inspect(bytes32 mint) view returns ((bool token2022, uint8 decimals, bytes32 freezeAuthority, bytes32 mintAuthority, uint64 supply) info)"]) },
} as unknown as AssetBookArtifacts;

describe("parseErc20Tokens", () => {
  it("takes a token and checksums its address; cutover defaults to false", () => {
    expect(spec.originToken).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(spec.cutover).toBe(false);
    expect(parseErc20Tokens({ tkn: { ...TOKEN, cutover: true } })["tkn"]?.cutover).toBe(true);
  });
  it("refuses an empty file, a bad label, a bad address and a decimals value out of range", () => {
    expect(() => parseErc20Tokens({})).toThrow(/at least one token/);
    expect(() => parseErc20Tokens({ "Bad Label": TOKEN })).toThrow(/token label/);
    expect(() => parseErc20Tokens({ tkn: { ...TOKEN, originToken: "0x12" } })).toThrow(/originToken must be an address/);
    expect(() => parseErc20Tokens({ tkn: { ...TOKEN, splDecimals: 300 } })).toThrow(/splDecimals must be a whole number from 0 to 255/);
    expect(() => parseErc20Tokens({ tkn: { ...TOKEN, name: "" } })).toThrow(/name must be a non-empty string/);
  });
});

function fixture(over: { rent?: bigint; metadataRent?: bigint; prepared?: boolean; finished?: boolean; opExists?: boolean; badHash?: boolean; name?: string; minDelay?: bigint; receipt?: { status: string; logs: unknown[] } } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "erc20-"));
  const outPath = join(dir, "out.json");
  const out: AssetBookOutput = { schema: 2, chainId: 31337, deployer: A, bridge: base.bridge, romeSplFactory: base.romeSplFactory, legacySplFactory: base.legacySplFactory, adminSafe: base.adminSafe, fastSafe: base.fastSafe, factory: FACTORY, timelock: TIMELOCK, mintReader: READER, txs: {}, gasUsed: {} } as unknown as AssetBookOutput;
  writeFileSync(outPath, JSON.stringify(out));
  const st = { prepared: over.prepared ?? false, sent: [] as unknown[], nonce: 3 };
  const read = ({ address, functionName, args }: { address: string; functionName: string; args?: unknown[] }): unknown => {
    switch (functionName) {
      case "prepared": return st.prepared;
      case "finished": return over.finished ?? false;
      case "name": return over.name ?? spec.name;
      case "symbol": return spec.symbol;
      case "decimals": return spec.originDecimals;
      case "splDecimals": return spec.splDecimals;
      case "factory": return FACTORY;
      case "wrapper": return over.finished ? "0x00000000000000000000000000000000000000b7" : "0x0000000000000000000000000000000000000000";
      case "mintId": return MINT;
      case "mintCreated": return true;
      case "inspect": return [{ decimals: spec.splDecimals, supply: 0n, freezeAuthority: ZERO32, mintAuthority: PDA }];
      case "pda": return PDA;
      case "find_program_address": return [`0x${"ee".repeat(32)}`, 254];
      case "hashOperation": {
        const a = args as [`0x${string}`, bigint, Hex, Hex, Hex];
        return over.badHash ? ZERO32 : operationId(a[0], a[2], a[3], a[4]);
      }
      case "isOperation": return over.opExists ?? false;
      case "mintRentLamports": return over.rent ?? 0n;
      case "metadataRentLamports": return over.metadataRent ?? 0n;
      case "getMinDelay": return over.minDelay ?? 3600n;
      default: throw new Error(`unexpected read ${functionName} at ${address}`);
    }
  };
  const pub = {
    getChainId: async () => 31337,
    getCode: async () => "0x60",
    getTransactionCount: async () => st.nonce,
    getGasPrice: async () => 0n,
    getBalance: async () => 10n ** 20n,
    estimateGas: async () => 500_000n,
    getTransactionReceipt: async () => over.receipt,
    waitForTransactionReceipt: async () => ({ status: "success", gasUsed: 400_000n, logs: [{ address: FACTORY, topics: [keccak256(toHex("Prepared(address,address)")), pad(ADAPTER, { size: 32 })] }] }),
    readContract: async (a: never) => read(a),
  };
  const wallet = { account: { address: A }, sendTransaction: async (tx: unknown) => { st.sent.push(tx); st.prepared = true; return `0x${"99".repeat(32)}` as Hex; } };
  const lines: string[] = [];
  const o = { log: (l: string) => lines.push(l), outPath, readRent: async () => 0n, readMetadataRent: async () => 0n, randomSalt: () => SALT };
  const saved = () => JSON.parse(readFileSync(outPath, "utf8")) as AssetBookOutput;
  return { pub: pub as never, wallet: wallet as never, st, lines, o, saved };
}

describe("runErc20Prepare", () => {
  it("a dry run sends nothing, needs no key, keeps the salt in the output file and prints the nonce to pass", async () => {
    const f = fixture();
    const r = await runErc20Prepare(f.pub, undefined, cfg, arts, f.o, { send: false }, "tkn", spec);
    expect(r.sent).toBe(false);
    expect(f.st.sent).toEqual([]);
    expect(f.saved().erc20?.["tkn"]).toEqual({ salt: SALT });
    expect(f.lines.join("\n")).toMatch(/prepare\(Token \(Rome\), TKN, 18, 9, 0x1111/);
    expect(f.lines.join("\n")).toMatch(/dry run: nothing sent\. To send this step, add --send --expect-nonce 3\./);
  });

  it("a send needs --expect-nonce and the deployer's key, and a wrong nonce sends nothing", async () => {
    const f = fixture();
    await expect(runErc20Prepare(f.pub, f.wallet, cfg, arts, f.o, { send: true }, "tkn", spec)).rejects.toThrow(/--send needs --expect-nonce/);
    await expect(runErc20Prepare(f.pub, undefined, cfg, arts, f.o, { send: true, expectNonce: 3n }, "tkn", spec)).rejects.toThrow(/needs the deployer's key/);
    await expect(runErc20Prepare(f.pub, f.wallet, cfg, arts, f.o, { send: true, expectNonce: 2n }, "tkn", spec)).rejects.toThrow(/nonce is 3, --expect-nonce is 2/);
    expect(f.st.sent).toEqual([]);
  });

  it("sends exactly the call the dry run showed, records the adapter and the hash, reads it back, and a second run sends nothing", async () => {
    const f = fixture();
    const r = await runErc20Prepare(f.pub, f.wallet, cfg, arts, f.o, { send: true, expectNonce: 3n }, "tkn", spec);
    expect(r.sent).toBe(true);
    expect(r.adapter?.toLowerCase()).toBe(ADAPTER);
    expect(f.st.sent).toHaveLength(1);
    const rec = f.saved().erc20?.["tkn"];
    expect(rec?.adapter?.toLowerCase()).toBe(ADAPTER);
    expect(rec?.salt).toBe(SALT);
    expect(rec?.txHash).toBe(`0x${"99".repeat(32)}`);
    expect(f.saved().txs["erc20Prepare:tkn"]).toBe(`0x${"99".repeat(32)}`);
    expect(f.lines.join("\n")).not.toMatch(/FAIL/);
    const again = await runErc20Prepare(f.pub, f.wallet, cfg, arts, f.o, { send: true, expectNonce: 3n }, "tkn", spec);
    expect(again.sent).toBe(false);
    expect(again.adapter?.toLowerCase()).toBe(ADAPTER);
    expect(f.st.sent).toHaveLength(1);
  });

  it("a factory whose mint or metadata rent differs from the chain's refuses the prepare, a dry run included", async () => {
    for (const over of [{ rent: 5n }, { metadataRent: 7n }]) {
      const f = fixture(over);
      await expect(runErc20Prepare(f.pub, undefined, cfg, arts, f.o, { send: false }, "tkn", spec)).rejects.toThrow(/rent figures differ/);
      expect(f.lines.join("\n")).toMatch(/FAIL factory\.(mint|metadata)RentLamports\(\)/);
      expect(f.st.sent).toEqual([]);
    }
  });

  it("an adapter that does not read back as the token's values is an error", async () => {
    const f = fixture({ name: "Other" });
    await expect(runErc20Prepare(f.pub, f.wallet, cfg, arts, f.o, { send: true, expectNonce: 3n }, "tkn", spec)).rejects.toThrow(/does not read back as it should/);
    expect(f.lines.join("\n")).toMatch(/FAIL the tkn adapter's name: Other/);
  });

  describe("a send whose receipt no run read", () => {
    const SALT2 = `0x${"22".repeat(32)}` as Hex;
    const HASH = `0x${"77".repeat(32)}` as Hex;
    const recorded = (f: ReturnType<typeof fixture>) => {
      const out = f.saved();
      out.erc20 = { tkn: { salt: SALT2, txHash: HASH } };
      writeFileSync(f.o.outPath, JSON.stringify(out));
    };
    const prepared = { status: "success", logs: [{ address: FACTORY, topics: [keccak256(toHex("Prepared(address,address)")), pad(ADAPTER, { size: 32 })] }] };

    it("adopts the adapter the receipt names and sends nothing", async () => {
      const f = fixture({ prepared: true, receipt: prepared });
      recorded(f);
      const r = await runErc20Prepare(f.pub, f.wallet, cfg, arts, f.o, { send: true, expectNonce: 3n }, "tkn", spec);
      expect(r.sent).toBe(false);
      expect(r.adapter?.toLowerCase()).toBe(ADAPTER);
      expect(f.st.sent).toEqual([]);
      expect(f.saved().erc20?.["tkn"]?.adapter?.toLowerCase()).toBe(ADAPTER);
    });

    it("drops the salt of a reverted send and draws a new one", async () => {
      const f = fixture({ receipt: { status: "reverted", logs: [] } });
      recorded(f);
      await runErc20Prepare(f.pub, undefined, cfg, arts, f.o, { send: false }, "tkn", spec);
      expect(f.lines.join("\n")).toMatch(/reverted in 0x77.*its salt is dropped/);
      expect(f.saved().erc20?.["tkn"]).toEqual({ salt: SALT });
    });

    it("stops while no receipt exists, and says when the record can be deleted", async () => {
      const f = fixture();
      recorded(f);
      await expect(runErc20Prepare(f.pub, f.wallet, cfg, arts, f.o, { send: true, expectNonce: 3n }, "tkn", spec)).rejects.toThrow(/receipt is not there yet.*Nothing is sent.*transaction count has passed that transaction's nonce.*can be deleted/);
      expect(f.st.sent).toEqual([]);
      expect(f.saved().erc20?.["tkn"]).toEqual({ salt: SALT2, txHash: HASH });
    });

    it("stops on a successful receipt without the factory's Prepared event", async () => {
      const f = fixture({ receipt: { status: "success", logs: [] } });
      recorded(f);
      await expect(runErc20Prepare(f.pub, f.wallet, cfg, arts, f.o, { send: true, expectNonce: 3n }, "tkn", spec)).rejects.toThrow(/has no Prepared event/);
      expect(f.st.sent).toEqual([]);
    });
  });

  it("refuses an output file of another deployer", async () => {
    const f = fixture();
    const other = parseAssetBookConfig({ ...base, deployer: "0x00000000000000000000000000000000000000a9" });
    await expect(runErc20Prepare(f.pub, undefined, other, arts, f.o, { send: false }, "tkn", spec)).rejects.toThrow(/belongs to another chain, deployer or bridge/);
  });
});

describe("planErc20Operation", () => {
  const withAdapter = (f: ReturnType<typeof fixture>) => {
    const out = f.saved();
    out.erc20 = { tkn: { salt: SALT, adapter: ADAPTER } };
    writeFileSync(f.o.outPath, JSON.stringify(out));
  };

  it("plans the finish as ONE operation (no predecessor), its id equal to the timelock's hashOperation, as a schedule step and an execute step", async () => {
    const f = fixture({ prepared: true });
    withAdapter(f);
    const steps = await planErc20Operation(f.pub, cfg, arts, f.o, "tkn", spec, "finish");
    expect(steps.map((s) => s.name)).toEqual(["schedule:finish:tkn", "execute:finish:tkn"]);
    expect(steps.every((s) => s.safe === "admin" && s.to === TIMELOCK)).toBe(true);
    const op = steps[0]?.operation;
    expect(op?.predecessor).toBe(ZERO32);
    expect(op?.salt).toBe(keccak256(toHex(`solgate-assetbook:finish:${ADAPTER}`)));
    expect(op?.id).toBe(operationId(FACTORY, op?.data as Hex, ZERO32, op?.salt as Hex));
    expect(steps[0]?.decoded).toMatch(/finish\(0, 0x0+e1, 0x0+c3, Token \(Rome\), TKN, 18, 9, false\)/i);
    expect(steps[0]?.decoded).toContain("delay 3600 s");
    expect(f.saved().erc20Plan).toEqual(steps);
    expect(f.lines.join("\n")).toContain(`id ${op?.id}`);
  });

  it("plans the metadata call with the account the chain derives, and planning twice replaces the steps", async () => {
    const f = fixture({ prepared: true });
    withAdapter(f);
    const steps = await planErc20Operation(f.pub, cfg, arts, f.o, "tkn", spec, "metadata");
    expect(steps[0]?.decoded).toMatch(/metadata\(0, 0x0+e1, 0xeeee[0-9a-f]+, 254\)/i);
    await planErc20Operation(f.pub, cfg, arts, f.o, "tkn", spec, "metadata");
    expect(f.saved().erc20Plan).toHaveLength(2);
    // The same call as a direct step for any funded key, once; the schedule and execute above are the fallback.
    const direct = f.saved().directPlan ?? [];
    expect(direct.map((s) => s.name)).toEqual(["metadata:tkn"]);
    expect(direct[0]?.to).toBe(FACTORY);
    expect(direct[0]?.decoded).toMatch(/metadata\(0, 0x0+e1, 0xeeee[0-9a-f]+, 254\)/i);
    expect(f.lines.join("\n")).toMatch(/WARNING: the config's uriBase is empty/);
    const withBase = fixture({ prepared: true });
    withAdapter(withBase);
    await planErc20Operation(withBase.pub, parseAssetBookConfig({ ...base, uriBase: "https://solgate.example/t/" }), arts, withBase.o, "tkn", spec, "metadata");
    expect(withBase.lines.join("\n")).not.toMatch(/uriBase is empty/);
    await planErc20Operation(f.pub, cfg, arts, f.o, "tkn", spec, "finish");
    expect(f.saved().erc20Plan?.map((s) => s.name)).toEqual(["schedule:metadata:tkn", "execute:metadata:tkn", "schedule:finish:tkn", "execute:finish:tkn"]);
  });

  it("stops: no adapter recorded, not prepared, already finished, an operation that exists, a hash the timelock does not agree with, a config delay below the timelock's minimum, values that do not read back", async () => {
    const none = fixture({ prepared: true });
    await expect(planErc20Operation(none.pub, cfg, arts, none.o, "tkn", spec, "finish")).rejects.toThrow(/run prepare-erc20 first/);
    const unprepared = fixture({ prepared: false });
    withAdapter(unprepared);
    await expect(planErc20Operation(unprepared.pub, cfg, arts, unprepared.o, "tkn", spec, "finish")).rejects.toThrow(/does not know .* as prepared/);
    const done = fixture({ prepared: true, finished: true });
    withAdapter(done);
    await expect(planErc20Operation(done.pub, cfg, arts, done.o, "tkn", spec, "finish")).rejects.toThrow(/already finished/);
    const exists = fixture({ prepared: true, opExists: true });
    withAdapter(exists);
    await expect(planErc20Operation(exists.pub, cfg, arts, exists.o, "tkn", spec, "finish")).rejects.toThrow(/already exists on the timelock/);
    const bad = fixture({ prepared: true, badHash: true });
    withAdapter(bad);
    await expect(planErc20Operation(bad.pub, cfg, arts, bad.o, "tkn", spec, "finish")).rejects.toThrow(/not the timelock's own hashOperation/);
    const slow = fixture({ prepared: true, minDelay: 7200n });
    withAdapter(slow);
    await expect(planErc20Operation(slow.pub, cfg, arts, slow.o, "tkn", spec, "finish")).rejects.toThrow(/timelockDelaySeconds 3600 is below the timelock's getMinDelay\(\) 7200/);
    expect(slow.saved().erc20Plan).toBeUndefined();
    const wrong = fixture({ prepared: true, name: "Other" });
    withAdapter(wrong);
    await expect(planErc20Operation(wrong.pub, cfg, arts, wrong.o, "tkn", spec, "finish")).rejects.toThrow(/does not read back as it should/);
    expect(wrong.saved().erc20Plan).toBeUndefined();
  });

  it("a drifted rent refuses both operations", async () => {
    for (const op of ["finish", "metadata"] as const) {
      const f = fixture({ prepared: true, rent: 1n });
      withAdapter(f);
      await expect(planErc20Operation(f.pub, cfg, arts, f.o, "tkn", spec, op)).rejects.toThrow(/rent figures differ/);
      expect(f.saved().erc20Plan).toBeUndefined();
    }
  });
});

describe("checkOriginMetadata", () => {
  const origin = { decimals: 18, name: "Token (Rome)", symbol: "TKN" };
  it("passes when decimals, name and symbol equal the tokens file's, printing three rows", async () => {
    const lines: string[] = [];
    const rows = await checkOriginMetadata(async () => origin, spec, "tkn", (l) => lines.push(l));
    expect(rows).toHaveLength(3);
    expect(lines.join("\n")).not.toMatch(/FAIL/);
  });
  it("refuses a mismatch of any of the three, and an origin that cannot be read", async () => {
    for (const bad of [{ ...origin, decimals: 6 }, { ...origin, name: "Other" }, { ...origin, symbol: "OTH" }]) {
      const lines: string[] = [];
      await expect(checkOriginMetadata(async () => bad, spec, "tkn", (l) => lines.push(l))).rejects.toThrow(/differs from the tokens file/);
      expect(lines.join("\n")).toMatch(/FAIL/);
    }
    await expect(checkOriginMetadata(async () => { throw new Error("no origin RPC for network 0"); }, spec, "tkn", () => undefined)).rejects.toThrow(/no origin RPC/);
  });
});
