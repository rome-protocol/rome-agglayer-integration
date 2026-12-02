import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeFunctionData, encodePacked, getAddress, keccak256, parseAbi, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { guardUnblockCall, originsByMint, planUnblockMint, unblockedMintRows, unblockGuardRows, unblockMintOfTimelockCall, type NamedOrigin } from "../../src/unblock-mint.ts";
import { parseAssetBookConfig, type AssetBookArtifacts, type AssetBookOutput, type Pub } from "../../src/assetbook.ts";

const MINT = `0x${"11".repeat(32)}` as Hex;
const OTHER = `0x${"22".repeat(32)}` as Hex;
const TOKEN = "0x00000000000000000000000000000000000000a1" as Address;
const TOKEN2 = "0x00000000000000000000000000000000000000a2" as Address;
const BOOK = "0x00000000000000000000000000000000000000b0" as Address;
const TIMELOCK = "0x00000000000000000000000000000000000000c0" as Address;
const keyOf = (n: number, t: Address) => keccak256(encodePacked(["uint32", "address"], [n, t]));
const unblockAbi = parseAbi(["function unblockMint(bytes32 mint)"]);
const timelockAbi = parseAbi([
  "function schedule(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt, uint256 delay)",
  "function execute(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt)",
  "function scheduleBatch(address[] targets, uint256[] values, bytes[] payloads, bytes32 predecessor, bytes32 salt, uint256 delay)",
]);

const origin = (addr: Address): NamedOrigin => ({ network: 0, addr, id: keyOf(0, addr), event: "OriginRefused", block: 5n });
const Z32 = `0x${"00".repeat(32)}` as Hex;

describe("unblockGuardRows (the rule: no closed route may name the mint)", () => {
  const live = (kind: number, solanaMint: Hex) => () => ({ kind, solanaMint });

  it("a closed route that names the mint is a FAIL row (a refusal, kind 2, and an issuer route, kind 1)", () => {
    for (const kind of [1, 2]) {
      const rows = unblockGuardRows(MINT, [origin(TOKEN)], live(kind, MINT), true);
      expect(rows.filter((r) => !r.ok).length).toBe(1);
    }
  });

  it("passes when the route is Open (after openOrigin) or names a different mint", () => {
    expect(unblockGuardRows(MINT, [origin(TOKEN)], live(0, Z32), true).every((r) => r.ok)).toBe(true);
    expect(unblockGuardRows(MINT, [origin(TOKEN)], live(2, OTHER), true).every((r) => r.ok)).toBe(true);
  });

  it("one closed origin among several is enough to refuse", () => {
    const rows = unblockGuardRows(MINT, [origin(TOKEN), origin(TOKEN2)], (id) => (id === keyOf(0, TOKEN2) ? { kind: 2, solanaMint: MINT } : { kind: 0, solanaMint: Z32 }), true);
    expect(rows.filter((r) => !r.ok).map((r) => r.check).join("\n")).toContain(TOKEN2);
    expect(rows.filter((r) => !r.ok).length).toBe(1);
  });

  it("a mint that is not blocked fails its own row", () => {
    const rows = unblockGuardRows(MINT, [], () => ({ kind: 0, solanaMint: Z32 }), false);
    expect(rows.some((r) => !r.ok)).toBe(true);
  });
});

describe("originsByMint", () => {
  it("groups the origins of OriginRefused and IssuerRouteSet events by mint, each origin once, and skips a zero mint", () => {
    const log = (eventName: string, addr: Address, solanaMint: Hex, blockNumber: bigint) => ({ eventName, blockNumber, logIndex: 0, args: { originNetwork: 0, originToken: addr, solanaMint } });
    const by = originsByMint([log("OriginRefused", TOKEN, MINT, 1n), log("IssuerRouteSet", TOKEN, MINT, 9n), log("OriginRefused", TOKEN2, Z32, 2n), log("MintRefused", TOKEN2, MINT, 3n)], keyOf);
    expect([...by.keys()]).toEqual([MINT]);
    expect(by.get(MINT)?.length).toBe(1);
    expect(by.get(MINT)?.[0]?.block).toBe(9n);
  });
});

/** A fake chain: the book's events, its live routes and blocked mints, answering the reads the guard makes. */
function fakePub(state: { logs: Array<{ eventName: string; addr: Address; mint: Hex }>; routes: Map<string, { kind: number; solanaMint: Hex }>; blocked: Set<string> }): Pub {
  return {
    getBlockNumber: async () => 100n,
    getLogs: async () => state.logs.map((l, i) => ({ blockNumber: BigInt(10 + i), logIndex: i, eventName: l.eventName, args: { originNetwork: 0, originToken: l.addr, solanaMint: l.mint } })),
    readContract: async (req: { functionName: string; args?: readonly unknown[] }) => {
      const a = req.args ?? [];
      if (req.functionName === "tokenKey") return keyOf(a[0] as number, a[1] as Address);
      if (req.functionName === "routeOf") return state.routes.get(String(a[0])) ?? { kind: 0, solanaMint: Z32 };
      if (req.functionName === "mintBlocked") return state.blocked.has(String(a[0]));
      throw new Error(`unexpected read ${req.functionName}`);
    },
  } as unknown as Pub;
}

describe("unblockedMintRows (the verify row)", () => {
  it("passes when every mint a route named is blocked, or no closed route names it", async () => {
    const state = { logs: [{ eventName: "OriginRefused", addr: TOKEN, mint: MINT }], routes: new Map([[keyOf(0, TOKEN), { kind: 2, solanaMint: MINT }]]), blocked: new Set([MINT]) };
    expect((await unblockedMintRows(fakePub(state), BOOK, 1n, 5_000n)).every((r) => r.ok)).toBe(true);
    state.routes.clear();
    state.blocked.clear();
    expect((await unblockedMintRows(fakePub(state), BOOK, 1n, 5_000n)).every((r) => r.ok)).toBe(true);
  });

  it("fails when a mint is unblocked while a closed route still names it", async () => {
    const state = { logs: [{ eventName: "IssuerRouteSet", addr: TOKEN, mint: MINT }], routes: new Map([[keyOf(0, TOKEN), { kind: 1, solanaMint: MINT }]]), blocked: new Set<string>() };
    const rows = await unblockedMintRows(fakePub(state), BOOK, 1n, 5_000n);
    expect(rows.filter((r) => !r.ok).length).toBe(2);
    expect(rows.some((r) => !r.ok && r.check.includes("is NOT blocked while a closed route"))).toBe(true);
  });
});

describe("the timelock calls", () => {
  const data = encodeFunctionData({ abi: unblockAbi, functionName: "unblockMint", args: [MINT] });
  const schedule = encodeFunctionData({ abi: timelockAbi, functionName: "schedule", args: [BOOK, 0n, data, Z32, Z32, 3600n] });
  const execute = encodeFunctionData({ abi: timelockAbi, functionName: "execute", args: [BOOK, 0n, data, Z32, Z32] });

  it("finds the mint in a schedule and an execute of unblockMint, and nothing in any other call", () => {
    expect(unblockMintOfTimelockCall(schedule)).toEqual({ kind: "schedule", target: getAddress(BOOK), mint: MINT });
    expect(unblockMintOfTimelockCall(execute)).toEqual({ kind: "execute", target: getAddress(BOOK), mint: MINT });
    const other = encodeFunctionData({ abi: timelockAbi, functionName: "schedule", args: [BOOK, 0n, "0x12345678", Z32, Z32, 3600n] });
    expect(unblockMintOfTimelockCall(other)).toBeUndefined();
    expect(unblockMintOfTimelockCall("0x")).toBeUndefined();
  });

  it("a batch that carries unblockMint is refused outright", () => {
    const batch = encodeFunctionData({ abi: timelockAbi, functionName: "scheduleBatch", args: [[BOOK], [0n], [data], Z32, Z32, 3600n] });
    expect(() => unblockMintOfTimelockCall(batch)).toThrow(/single operations only/);
  });

  const out = { chainId: 7, book: BOOK, timelock: TIMELOCK, txs: {} } as unknown as AssetBookOutput;

  it("the executor guard refuses a call at another book, and a call when the book's creation is not recorded", async () => {
    const elsewhere = encodeFunctionData({ abi: timelockAbi, functionName: "schedule", args: [TOKEN, 0n, data, Z32, Z32, 3600n] });
    await expect(guardUnblockCall(fakePub({ logs: [], routes: new Map(), blocked: new Set() }), out, elsewhere, 5_000n, () => {})).rejects.toThrow(/not the output file's book/);
    await expect(guardUnblockCall(fakePub({ logs: [], routes: new Map(), blocked: new Set() }), out, schedule, 5_000n, () => {})).rejects.toThrow(/no creation transaction of the book/);
  });

  it("a call that is not an unblockMint is not the guard's business", async () => {
    expect(await guardUnblockCall(fakePub({ logs: [], routes: new Map(), blocked: new Set() }), out, "0xdeadbeef", 5_000n, () => {})).toBeUndefined();
  });
});

describe("planUnblockMint", () => {
  const cfg = parseAssetBookConfig({ bridge: BOOK, romeSplFactory: TOKEN, legacySplFactory: TOKEN2, homeNetwork: 74, deployer: "0x00000000000000000000000000000000000000a5", adminSafe: "0x00000000000000000000000000000000000000aa", fastSafe: "0x00000000000000000000000000000000000000ff", timelockDelaySeconds: 3600 });
  const arts = { book: { abi: unblockAbi } } as unknown as AssetBookArtifacts;
  const mk = (state: Parameters<typeof fakePub>[0], exists = false) => {
    const base = fakePub(state);
    const read = base.readContract as unknown as (r: { functionName: string; args?: readonly unknown[] }) => Promise<unknown>;
    return {
      ...base,
      readContract: async (r: { functionName: string; args?: readonly unknown[] }) => {
        if (r.functionName === "hashOperation") {
          const { encodeAbiParameters } = await import("viem");
          const a = r.args as readonly unknown[];
          return keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }, { type: "bytes" }, { type: "bytes32" }, { type: "bytes32" }], [a[0] as Address, a[1] as bigint, a[2] as Hex, a[3] as Hex, a[4] as Hex]));
        }
        if (r.functionName === "isOperation") return exists;
        if (r.functionName === "getMinDelay") return 3600n;
        return read(r);
      },
    } as unknown as Pub;
  };
  const mkOut = () => ({ chainId: 7, book: BOOK, timelock: TIMELOCK, txs: {}, gasUsed: {} }) as unknown as AssetBookOutput & { book: Address; timelock: Address };

  it("plans the schedule and execute when the guard passes, and the executor finds them in unblockPlan", async () => {
    const lines: string[] = [];
    const state = { logs: [{ eventName: "OriginRefused", addr: TOKEN, mint: MINT }], routes: new Map(), blocked: new Set([MINT]) };
    const out = mkOut();
    const outPath = join(mkdtempSync(join(tmpdir(), "unblock-")), "out.json");
    const steps = await planUnblockMint(mk(state), cfg, arts, { log: (l) => lines.push(l), outPath, readRent: async () => 0n, readMetadataRent: async () => 0n }, out, MINT, 1n);
    expect(steps.map((s) => s.name)).toEqual([`schedule:unblockMint:${MINT}`, `execute:unblockMint:${MINT}`]);
    expect(out.unblockPlan).toBeDefined();
  });

  it("refuses (and plans nothing) while a closed route names the mint", async () => {
    const state = { logs: [{ eventName: "OriginRefused", addr: TOKEN, mint: MINT }], routes: new Map([[keyOf(0, TOKEN), { kind: 2, solanaMint: MINT }]]), blocked: new Set([MINT]) };
    const out = mkOut();
    await expect(planUnblockMint(mk(state), cfg, arts, { log: () => {}, readRent: async () => 0n, readMetadataRent: async () => 0n }, out, MINT, 1n)).rejects.toThrow(/the guard refuses unblockMint/);
    expect(out.unblockPlan).toBeUndefined();
  });

  it("refuses when the operation already exists", async () => {
    const state = { logs: [], routes: new Map(), blocked: new Set([MINT]) };
    await expect(planUnblockMint(mk(state, true), cfg, arts, { log: () => {}, readRent: async () => 0n, readMetadataRent: async () => 0n }, mkOut(), MINT, 1n)).rejects.toThrow(/already exists/);
  });
});
