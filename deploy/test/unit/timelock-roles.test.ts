// `verify` replays the timelock's role events from its creation transaction and checks the live holder set of every role against the exact expected one.
// A fake chain stands in for the node: it keeps the logs, the head and the creation receipt, and answers `hasRole` from the events (or from a lie).
import { describe, expect, it } from "vitest";
import {
  canonicalAdapterRows, foldRoleLogs, mappedOrigins, originKeyOf, parseAssetBookConfig, readIfAnswered, replayTimelockRoles, scanRoleLogs, timelockHolderRows, writerRows,
  type AdapterProbe, type ChainLog, type ExpectedRole, type RoleLog, type TimelockCodeProof,
} from "../../src/assetbook.ts";
import { ContractFunctionZeroDataError, HttpRequestError, keccak256, type Address, type Hex } from "viem";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const TIMELOCK = A(0x71);
const ADMIN_SAFE = A(0xaa);
const FAST_SAFE = A(0xff);
const DEPLOYER = A(0xa1);
const STRANGER = A(0x5e);
const ZERO_ADDR = A(0);
const TX = `0x${"11".repeat(32)}` as Hex;
const role = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
const ADMIN = role(0);
const PROPOSER = role(0xb1);
const EXECUTOR = role(0xb2);
const CANCELLER = role(0xb3);
const OTHER = role(0xdd);

const grant = (block: number, logIndex: number, r: Hex, account: Address): RoleLog => ({ blockNumber: BigInt(block), logIndex, eventName: "RoleGranted", args: { role: r, account } });
const revoke = (block: number, logIndex: number, r: Hex, account: Address): RoleLog => ({ blockNumber: BigInt(block), logIndex, eventName: "RoleRevoked", args: { role: r, account } });

/** The constructor's grants (block 10) and the fast Safe's canceller grant and the deployer's renounce (blocks 11, 12). */
const GOOD: RoleLog[] = [
  grant(10, 0, ADMIN, TIMELOCK), grant(10, 1, ADMIN, DEPLOYER),
  grant(10, 2, PROPOSER, ADMIN_SAFE), grant(10, 3, CANCELLER, ADMIN_SAFE), grant(10, 4, EXECUTOR, ADMIN_SAFE),
  grant(11, 0, CANCELLER, FAST_SAFE),
  revoke(12, 0, ADMIN, DEPLOYER),
];
const EXPECTED: ExpectedRole[] = [
  { role: ADMIN, label: "DEFAULT_ADMIN_ROLE", holders: [{ name: "the timelock", account: TIMELOCK }] },
  { role: PROPOSER, label: "PROPOSER_ROLE", holders: [{ name: "the Admin Safe", account: ADMIN_SAFE }] },
  { role: EXECUTOR, label: "EXECUTOR_ROLE", holders: [{ name: "the Admin Safe", account: ADMIN_SAFE }] },
  { role: CANCELLER, label: "CANCELLER_ROLE", holders: [{ name: "the Admin Safe", account: ADMIN_SAFE }, { name: "the fast Safe", account: FAST_SAFE }] },
];

interface World {
  logs: RoleLog[];
  /** The head `getBlockNumber` answers on its first call, then on every later one. */
  heads: bigint[];
  /** What the creation receipt says. */
  creation?: { contractAddress: Address | null; blockNumber: bigint; status: string } | "missing";
  /** A range the node refuses: a getLogs call wider than this many blocks throws. */
  maxRange?: bigint;
  /** Logs that appear only after the first head read (a late grant). */
  late?: RoleLog[];
  /** The code at the timelock (default: the pinned runtime), and the creation transaction's input (default: the expected one). */
  code?: Hex;
  input?: Hex;
  /** hasRole answers that differ from the events. */
  lies?: Map<string, boolean>;
  calls: { from: bigint; to: bigint }[];
}
const RUNTIME = `0x${"60".repeat(40)}` as Hex;
const INPUT = `0x${"61".repeat(60)}` as Hex;
const PROOF: TimelockCodeProof = { runtime: RUNTIME, creationInput: INPUT };
const fresh = (over: Partial<World> = {}): World => ({ logs: GOOD, heads: [100n], creation: { contractAddress: TIMELOCK, blockNumber: 10n, status: "success" }, calls: [], ...over });

function client(w: World) {
  let headReads = 0;
  return {
    getTransactionReceipt: async () => {
      if (w.creation === "missing") throw new Error("the transaction was not found");
      return w.creation;
    },
    getCode: async () => w.code ?? RUNTIME,
    getTransaction: async () => ({ input: w.input ?? INPUT }),
    getBlockNumber: async () => w.heads[Math.min(headReads++, w.heads.length - 1)] as bigint,
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      w.calls.push({ from: fromBlock, to: toBlock });
      if (w.maxRange !== undefined && toBlock - fromBlock + 1n > w.maxRange) throw new Error("query exceeds max block range");
      const all = headReads > 1 ? [...w.logs, ...(w.late ?? [])] : w.logs;
      return all.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock);
    },
  } as never;
}
const hasRoleOf = (w: World) => async (r: Hex, a: Address) => {
  const lie = w.lies?.get(`${r.toLowerCase()}/${a.toLowerCase()}`);
  if (lie !== undefined) return lie;
  const all = [...w.logs, ...(w.late ?? [])];
  return foldRoleLogs(all).holders.get(r.toLowerCase())?.has(a.toLowerCase()) ?? false;
};
const replay = (w: World, window = 1000n, proof: TimelockCodeProof = PROOF) => replayTimelockRoles(client(w), TIMELOCK, TX, hasRoleOf(w), proof, window);
const failed = (rows: { ok: boolean; check: string }[]) => rows.filter((r) => !r.ok).map((r) => r.check);

describe("foldRoleLogs", () => {
  it("folds grants and revokes in (block, logIndex) order whatever order the node returned them in", () => {
    const shuffled = [grant(12, 1, PROPOSER, STRANGER), revoke(12, 2, PROPOSER, STRANGER), revoke(12, 0, PROPOSER, STRANGER), grant(10, 0, PROPOSER, STRANGER)];
    // 10:grant, 12:0 revoke, 12:1 grant, 12:2 revoke -> not held. Folded by arrival order it would read held.
    expect(foldRoleLogs(shuffled).holders.get(PROPOSER)?.has(STRANGER.toLowerCase())).toBe(false);
    const flipped = [grant(10, 0, PROPOSER, STRANGER), revoke(12, 0, PROPOSER, STRANGER), grant(12, 1, PROPOSER, STRANGER)];
    expect(foldRoleLogs([...flipped].reverse()).holders.get(PROPOSER)?.has(STRANGER.toLowerCase())).toBe(true);
  });
});

describe("the replay of the timelock's roles", () => {
  it("the expected holder set is accepted, with one ok row per role and no FAIL row", async () => {
    const r = await replay(fresh());
    expect(r.mismatches).toEqual([]);
    const rows = timelockHolderRows(r, EXPECTED);
    expect(failed(rows)).toEqual([]);
    expect(rows.filter((x) => x.ok).length).toBe(4);
    // The deployer's admin role was granted and renounced: it is not a holder now.
    expect(r.holders.get(ADMIN)?.has(DEPLOYER.toLowerCase())).toBe(false);
    expect(r.fromBlock).toBe(10n);
    expect(r.toBlock).toBe(100n);
  });

  it("the scan starts at the creation block (the constructor's grants are in it) and ends at the head read first", async () => {
    const w = fresh();
    await replay(w, 1000n);
    expect(w.calls[0]?.from).toBe(10n);
    expect(w.calls[w.calls.length - 1]?.to).toBe(100n);
  });

  it("an extra PROPOSER, EXECUTOR, CANCELLER or ADMIN fails, naming the role and the account", async () => {
    for (const [r, label] of [[PROPOSER, "PROPOSER_ROLE"], [EXECUTOR, "EXECUTOR_ROLE"], [CANCELLER, "CANCELLER_ROLE"], [ADMIN, "DEFAULT_ADMIN_ROLE"]] as const) {
      const w = fresh({ logs: [...GOOD, grant(20, 0, r, STRANGER)] });
      const bad = failed(timelockHolderRows(await replay(w), EXPECTED));
      expect(bad.some((c) => c.includes(label) && c.includes(STRANGER.toLowerCase()) && /not expected/.test(c)), `${label}: ${bad.join(" | ")}`).toBe(true);
    }
  });

  it("a grant that was later revoked passes", async () => {
    const w = fresh({ logs: [...GOOD, grant(20, 0, EXECUTOR, STRANGER), revoke(21, 0, EXECUTOR, STRANGER)] });
    expect(failed(timelockHolderRows(await replay(w), EXPECTED))).toEqual([]);
  });

  it("a role id nobody expects, with a live holder, fails", async () => {
    const w = fresh({ logs: [...GOOD, grant(20, 0, OTHER, STRANGER)] });
    const bad = failed(timelockHolderRows(await replay(w), EXPECTED));
    expect(bad.length).toBe(1);
    expect(bad[0]).toContain(`unknown role ${OTHER}`);
    expect(bad[0]).toContain(STRANGER.toLowerCase());
  });

  it("a role nobody expects whose only holder left passes", async () => {
    const w = fresh({ logs: [...GOOD, grant(20, 0, OTHER, STRANGER), revoke(21, 0, OTHER, STRANGER)] });
    expect(failed(timelockHolderRows(await replay(w), EXPECTED))).toEqual([]);
  });

  it("EXECUTOR held by address(0) fails and says address(0)", async () => {
    const w = fresh({ logs: [...GOOD, grant(20, 0, EXECUTOR, ZERO_ADDR)] });
    const bad = failed(timelockHolderRows(await replay(w), EXPECTED));
    expect(bad.some((c) => c.includes("EXECUTOR_ROLE") && c.includes("address(0)"))).toBe(true);
  });

  it("an expected holder that the events do not show fails as missing", async () => {
    const w = fresh({ logs: GOOD.filter((l) => !(l.args.role === CANCELLER && l.args.account === FAST_SAFE)) });
    const bad = failed(timelockHolderRows(await replay(w), EXPECTED));
    expect(bad.some((c) => c.includes("CANCELLER_ROLE") && c.includes("the fast Safe") && /does not hold/.test(c))).toBe(true);
  });

  it("a RoleAdminChanged fails (OpenZeppelin 5.1's timelock never emits one)", async () => {
    const changed: RoleLog = { blockNumber: 30n, logIndex: 0, eventName: "RoleAdminChanged", args: { role: EXECUTOR, previousAdminRole: ADMIN, newAdminRole: EXECUTOR } };
    const bad = failed(timelockHolderRows(await replay(fresh({ logs: [...GOOD, changed] })), EXPECTED));
    expect(bad.length).toBe(1);
    expect(bad[0]).toMatch(/RoleAdminChanged for EXECUTOR_ROLE in block 30/);
  });

  it("a hasRole that disagrees with the replay is reported, in both directions", async () => {
    const stranger = new Map([[`${PROPOSER.toLowerCase()}/${ADMIN_SAFE.toLowerCase()}`, false]]);
    expect((await replay(fresh({ lies: stranger }))).mismatches).toEqual([expect.stringContaining(`hasRole(${PROPOSER}, ${ADMIN_SAFE.toLowerCase()}) is false, the replayed events say true`)]);
    const w = fresh({ logs: [...GOOD, grant(20, 0, EXECUTOR, STRANGER), revoke(21, 0, EXECUTOR, STRANGER)], lies: new Map([[`${EXECUTOR.toLowerCase()}/${STRANGER.toLowerCase()}`, true]]) });
    expect((await replay(w)).mismatches).toEqual([expect.stringContaining("is true, the replayed events say false")]);
  });

  it("a missing creation transaction is an error, never a pass", async () => {
    await expect(replayTimelockRoles(client(fresh()), TIMELOCK, undefined, hasRoleOf(fresh()), PROOF)).rejects.toThrow(/no creation transaction/);
    await expect(replay(fresh({ creation: "missing" }))).rejects.toThrow(/cannot be read/);
  });

  it("a creation transaction that did not create this timelock is an error", async () => {
    await expect(replay(fresh({ creation: { contractAddress: A(0x99), blockNumber: 10n, status: "success" } }))).rejects.toThrow(/did not create the timelock/);
    await expect(replay(fresh({ creation: { contractAddress: null, blockNumber: 10n, status: "success" } }))).rejects.toThrow(/did not create the timelock/);
    await expect(replay(fresh({ creation: { contractAddress: TIMELOCK, blockNumber: 10n, status: "reverted" } }))).rejects.toThrow(/did not succeed/);
  });

  it("a timelock whose code is not the pinned TimelockController's runtime fails, however well it emits the expected events", async () => {
    await expect(replay(fresh({ code: `0x${"62".repeat(40)}` as Hex }))).rejects.toThrow(/is not the pinned TimelockController's runtime \(40 bytes, the same length but other bytes\)/);
    await expect(replay(fresh({ code: `0x${"60".repeat(41)}` as Hex }))).rejects.toThrow(/41 bytes, the artifact's is 40/);
    await expect(replay(fresh({ code: "0x" }))).rejects.toThrow(/no code/);
  });

  it("a first book's timelock whose creation input is not the deploy data of this config fails; a successor's must START WITH the artifact's creation code (arguments free)", async () => {
    await expect(replay(fresh({ input: `0x${"63".repeat(60)}` as Hex }))).rejects.toThrow(/did not carry the pinned TimelockController's creation code and this config's arguments/);
    // A successor: the creation input starts with the pinned creation code and carries any arguments after it.
    const prefix = `0x${"61".repeat(40)}` as Hex;
    const withArgs = `${prefix}${"ab".repeat(32)}` as Hex;
    expect(failed(timelockHolderRows(await replay(fresh({ input: withArgs }), 1000n, { runtime: RUNTIME, creationPrefix: prefix }), EXPECTED))).toEqual([]);
    expect(failed(timelockHolderRows(await replay(fresh({ input: prefix }), 1000n, { runtime: RUNTIME, creationPrefix: prefix }), EXPECTED))).toEqual([]);
    // Creation code that is not the artifact's (it could write a role straight into storage, with no event, and return the genuine runtime) is refused.
    await expect(replay(fresh({ input: `0x${"63".repeat(60)}` as Hex }), 1000n, { runtime: RUNTIME, creationPrefix: prefix })).rejects.toThrow(/did not start with the pinned TimelockController's creation code/);
    await expect(replay(fresh({ input: `0x${"61".repeat(39)}62${"61".repeat(10)}` as Hex }), 1000n, { runtime: RUNTIME, creationPrefix: prefix })).rejects.toThrow(/did not start with/);
    // The runtime is held for a successor too.
    await expect(replay(fresh({ code: `0x${"62".repeat(40)}` as Hex }), 1000n, { runtime: RUNTIME })).rejects.toThrow(/runtime/);
  });

  it("the scan halves its window on a range error and still reads every block once", async () => {
    const w = fresh({ maxRange: 8n });
    const r = await replay(w, 64n);
    expect(failed(timelockHolderRows(r, EXPECTED))).toEqual([]);
    expect(w.calls.some((c) => c.to - c.from + 1n > 8n)).toBe(true); // the first calls were refused
    const ok = w.calls.filter((c) => c.to - c.from + 1n <= 8n);
    // The accepted windows cover 10..100 without a gap or an overlap.
    let next = 10n;
    for (const c of ok) {
      expect(c.from).toBe(next);
      next = c.to + 1n;
    }
    expect(next).toBe(101n);
  });

  it("a node that refuses even one block is an error", async () => {
    await expect(replay(fresh({ maxRange: 0n }), 4n)).rejects.toThrow(/refused the timelock's role logs for block 10 even alone/);
  });

  it("the tail rescan catches a grant that landed while the reads ran", async () => {
    const w = fresh({ heads: [100n, 105n], late: [grant(103, 0, PROPOSER, STRANGER)] });
    const r = await replay(w);
    expect(r.toBlock).toBe(105n);
    const bad = failed(timelockHolderRows(r, EXPECTED));
    expect(bad.some((c) => c.includes("PROPOSER_ROLE") && c.includes(STRANGER.toLowerCase()))).toBe(true);
    expect(r.mismatches).toEqual([]);
  });
});

describe("scanRoleLogs", () => {
  it("reads a single block range as one call when the node allows it", async () => {
    const w = fresh();
    const logs = await scanRoleLogs(client(w), TIMELOCK, 10n, 12n, 100n);
    expect(logs.length).toBe(GOOD.length);
    expect(w.calls).toEqual([{ from: 10n, to: 12n }]);
  });
});

describe("timelockCreationTx in the config", () => {
  const base = { bridge: A(0xc3), romeSplFactory: A(0xd4), legacySplFactory: A(0xd9), homeNetwork: 74, deployer: DEPLOYER, adminSafe: ADMIN_SAFE, fastSafe: FAST_SAFE, timelockDelaySeconds: 3600 };
  it("is optional, lowercased, and refused when it is not a transaction hash", () => {
    expect(parseAssetBookConfig(base).timelockCreationTx).toBeUndefined();
    expect(parseAssetBookConfig({ ...base, timelockCreationTx: `0x${"AB".repeat(32)}` }).timelockCreationTx).toBe(`0x${"ab".repeat(32)}`);
    expect(() => parseAssetBookConfig({ ...base, timelockCreationTx: "0x1234" })).toThrow(/timelockCreationTx must be a transaction hash/);
  });
});

// ----- no other factory is a writer; the handover rule: every canonical adapter answers the verified book -----

const F_GOOD = A(0xf1);
const F_OLD = A(0xf2);

describe("the book's writers", () => {
  const live = (writers: Address[]) => async (a: Address) => writers.some((w) => w.toLowerCase() === a.toLowerCase());
  const factories = (...fs: Address[]) => new Set(fs.map((f) => f.toLowerCase()));

  it("only the configured factory is a writer: ok", async () => {
    const rows = await writerRows(factories(F_GOOD), F_GOOD, live([F_GOOD]), "from block 1 to 9");
    expect(rows.filter((r) => !r.ok)).toEqual([]);
    expect(rows.length).toBe(1);
  });

  it("a previous factory that is still a writer fails, naming it", async () => {
    const rows = await writerRows(factories(F_GOOD, F_OLD), F_GOOD, live([F_GOOD, F_OLD]), "from block 1 to 9");
    const bad = rows.filter((r) => !r.ok).map((r) => r.check);
    expect(bad.length).toBe(2);
    expect(bad.some((c) => c.includes(F_OLD.toLowerCase()) && /is a writer and is not the configured factory/.test(c))).toBe(true);
  });

  it("a factory that was a writer and was revoked passes", async () => {
    const rows = await writerRows(factories(F_GOOD, F_OLD), F_GOOD, live([F_GOOD]), "from block 1 to 9");
    expect(rows.filter((r) => !r.ok)).toEqual([]);
  });
});

describe("the canonical adapters", () => {
  const BOOK = A(0xb0);
  const PREV = A(0xb1);
  const ADAPTER = (n: number) => A(0xad00 + n);
  const probe = (n: number, book: Address | undefined, extra: Partial<AdapterProbe> = {}): AdapterProbe => ({ label: `(origin 1/${A(n)})`, adapter: ADAPTER(n), hasCode: true, book, isSplAdapter: book !== undefined, isBridgeDefault: false, ...extra });
  const bad = (rows: { ok: boolean; check: string }[]) => rows.filter((r) => !r.ok).map((r) => r.check);

  it("every canonical adapter answers this book: ok, with a summary row", () => {
    const rows = canonicalAdapterRows([probe(1, BOOK), probe(2, BOOK), probe(3, BOOK, { weth: true, label: "(the WETH slot)" })], BOOK, "from block 1 to 9");
    expect(bad(rows)).toEqual([]);
    expect(rows.length).toBe(4);
  });

  it("an adapter bound to the predecessor book fails, saying to cut it over", () => {
    const failing = bad(canonicalAdapterRows([probe(1, BOOK), probe(2, PREV)], BOOK, "r"));
    expect(failing.length).toBe(1);
    expect(failing[0]).toContain(ADAPTER(2));
    expect(failing[0]).toContain(`it answers ${PREV}`);
  });

  it("a pre-v5 adapter (no book()) is a FAIL row named 'pre-v5 adapter still canonical'", () => {
    const failing = bad(canonicalAdapterRows([probe(1, undefined, { isSplAdapter: true })], BOOK, "r"));
    expect(failing).toEqual([expect.stringContaining("pre-v5 adapter still canonical")]);
    // A pre-v5 WETH slot too, on a first book as on a successor: it is an SPL adapter, not the bridge's default token.
    expect(bad(canonicalAdapterRows([probe(9, undefined, { weth: true, isSplAdapter: true, label: "(the WETH slot)" })], BOOK, "r"))).toEqual([expect.stringContaining("pre-v5 adapter still canonical")]);
  });

  it("the WETH slot must answer book(): the bridge's default token there is a FAIL row, on a first book as on a successor (no exception)", () => {
    const def = probe(9, undefined, { weth: true, isSplAdapter: false, label: "(the WETH slot)" });
    expect(bad(canonicalAdapterRows([def], BOOK, "r"))).toEqual([expect.stringContaining("the WETH slot does not answer book()")]);
    // Even when the slot holds the default wrapper of its own key: the WETH slot is never "default: ok".
    expect(bad(canonicalAdapterRows([{ ...def, isBridgeDefault: true }], BOOK, "r"))).toEqual([expect.stringContaining("the WETH slot does not answer book()")]);
  });

  it("an origin mapped to the bridge's own default wrapper reads ok; to a contract that is neither a v5 adapter, a pre-v5 adapter nor that wrapper, or to no code, it fails", () => {
    expect(bad(canonicalAdapterRows([probe(1, undefined, { isSplAdapter: false, isBridgeDefault: true })], BOOK, "r"))).toEqual([]);
    expect(bad(canonicalAdapterRows([probe(1, undefined, { isSplAdapter: false })], BOOK, "r"))).toEqual([expect.stringContaining("neither a v5 adapter nor the bridge's own default wrapper")]);
    expect(bad(canonicalAdapterRows([probe(1, undefined, { hasCode: false, isSplAdapter: false })], BOOK, "r"))).toEqual([expect.stringContaining("has no code")]);
  });

  it("the origins come from the bridge's own mapping events too, in union with Mapped, unique by key", () => {
    const sov = (network: number, asset: Address): ChainLog => ({ blockNumber: 1n, logIndex: 0, eventName: "SetSovereignTokenAddress", args: { originNetwork: network, originTokenAddress: asset } });
    const wrapped = (network: number, asset: Address): ChainLog => ({ blockNumber: 1n, logIndex: 1, eventName: "NewWrappedToken", args: { originNetwork: network, originTokenAddress: asset } });
    const mapped = (network: number, asset: Address): ChainLog => ({ blockNumber: 2n, logIndex: 0, eventName: "Mapped", args: { originNetwork: network, originToken: asset } });
    const origins = mappedOrigins([sov(1, A(0x21)), wrapped(2, A(0x22)), mapped(1, A(0x21)), mapped(3, A(0x23)), wrapped(1, A(0x21))]);
    expect(origins.map((o) => `${o.network}/${o.asset}`)).toEqual([`1/${A(0x21)}`, `2/${A(0x22)}`, `3/${A(0x23)}`]);
  });

  it("the config's bridgeDeploymentBlock is optional and a whole number", () => {
    const base = { bridge: A(0xc3), romeSplFactory: A(0xd4), legacySplFactory: A(0xd9), homeNetwork: 74, deployer: DEPLOYER, adminSafe: ADMIN_SAFE, fastSafe: FAST_SAFE, timelockDelaySeconds: 3600 };
    expect(parseAssetBookConfig(base).bridgeDeploymentBlock).toBeUndefined();
    expect(parseAssetBookConfig({ ...base, bridgeDeploymentBlock: 123 }).bridgeDeploymentBlock).toBe(123);
    for (const bad of [-1, 1.5, "5", Number.NaN]) expect(() => parseAssetBookConfig({ ...base, bridgeDeploymentBlock: bad })).toThrow(/bridgeDeploymentBlock/);
  });

  it("the origins come from the Mapped events, unique by key, in the order first seen", () => {
    const mapped = (network: number, asset: Address): ChainLog => ({ blockNumber: 1n, logIndex: 0, eventName: "Mapped", args: { originNetwork: network, originToken: asset } });
    const logs: ChainLog[] = [mapped(1, A(0x11)), mapped(1, A(0x12)), mapped(1, A(0x11)), { blockNumber: 2n, logIndex: 0, eventName: "WriterSet", args: {} }, mapped(2, A(0x11))];
    const origins = mappedOrigins(logs);
    expect(origins.map((o) => `${o.network}/${o.asset}`)).toEqual([`1/${A(0x11)}`, `1/${A(0x12)}`, `2/${A(0x11)}`]);
    expect(origins[0]?.key).toBe(originKeyOf(1, A(0x11)));
    expect(new Set(origins.map((o) => o.key)).size).toBe(3);
  });

  it("an origin key is keccak256(abi.encodePacked(uint32 network, address token))", () => {
    // 4 bytes of network then 20 bytes of the origin asset: the book's and the bridge's tokenInfoHash.
    expect(originKeyOf(1, A(0x11))).toBe(keccak256(`0x00000001${A(0x11).slice(2)}`));
    expect(originKeyOf(1, A(0x11))).not.toBe(originKeyOf(2, A(0x11)));
    expect(originKeyOf(1, A(0x11))).toMatch(/^0x[0-9a-f]{64}$/);
  });
});

describe("readIfAnswered (a failed read is never an answer of 'missing')", () => {
  const withRead = (fn: () => Promise<unknown>) => ({ readContract: fn }) as never;
  it("a call the contract answers is its answer; a revert or an empty answer is undefined; any other error is thrown", async () => {
    expect(await readIfAnswered(withRead(async () => "0xab"), A(1), [], "book")).toBe("0xab");
    expect(await readIfAnswered(withRead(async () => { throw new ContractFunctionZeroDataError({ functionName: "book" }); }), A(1), [], "book")).toBeUndefined();
    await expect(readIfAnswered(withRead(async () => { throw new Error("fetch failed"); }), A(1), [], "book")).rejects.toThrow(/fetch failed/);
    await expect(readIfAnswered(withRead(async () => { throw new HttpRequestError({ url: "http://x", body: {} }); }), A(1), [], "book")).rejects.toThrow();
  });
});
