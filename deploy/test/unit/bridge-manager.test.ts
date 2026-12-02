// The first book's `bridge.setBridgeManager(book)`: one way, so every check runs before anything is signed. A fake chain stands in for the node (no forge build, no anvil):
// it holds code, the contracts' answers, the signer's nonce and the bridge's manager, and records every transaction sent. The anvil suite proves the same call against the real bridge.
import { decodeFunctionData, getAddress, keccak256, parseAbi, toFunctionSelector, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import type { AssetBookArtifacts, AssetBookConfig, AssetBookOptions, AssetBookOutput, Pub, Row, Wallet } from "../../src/assetbook.ts";
import { blankImmutables, bookBuildHash, bridgeManagerCall, bridgeManagerRows, CUTOVER_ROWS, runBridgeManagerMove } from "../../src/bridge-manager.ts";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const BRIDGE = A(0xb1);
const BOOK = A(0xb0);
const FACTORY = A(0xfa);
const TIMELOCK = A(0x71);
const ADMIN_SAFE = A(0xaa);
const FAST_SAFE = A(0xff);
const DEPLOYER = A(0xde);
const E1 = A(0xe1);
const LEGACY = A(0x1e);
const SOVEREIGN = A(0x50);
const STRANGER = A(0x5e);
const OTHER_BOOK = A(0xb2);
const NETWORK = 31;
// The fixtures run on a test chain; the Rubicon-only rules (chain 7531) are the tests that say so.
const TEST_CHAIN = 200010;
const RUBICON = 7531;
const TX = `0x${"ab".repeat(32)}` as Hex;

// A 96-byte "runtime" with two immutable slots: the live code differs from the artifact's only inside them.
const PINNED = `0x${"60".repeat(20)}${"00".repeat(32)}${"61".repeat(10)}${"00".repeat(20)}${"62".repeat(14)}` as Hex;
const REFS = { "1": [{ start: 20, length: 32 }], "2": [{ start: 62, length: 20 }] };
const fill = (code: Hex, byte: number): Hex => {
  const bytes = Buffer.from(code.slice(2), "hex");
  for (const list of Object.values(REFS)) for (const r of list) bytes.fill(byte, r.start, r.start + r.length);
  return `0x${bytes.toString("hex")}`;
};
const flip = (code: Hex, at: number): Hex => {
  const bytes = Buffer.from(code.slice(2), "hex");
  bytes[at] = (bytes[at] ?? 0) ^ 0xff;
  return `0x${bytes.toString("hex")}`;
};
const LIVE_CODE = fill(PINNED, 0x7e);

const arts = { book: { abi: [], bytecode: "0x00", deployedBytecode: PINNED, immutableReferences: REFS }, factory: { abi: [], bytecode: "0x", deployedBytecode: "0x" }, mintReader: { abi: [], bytecode: "0x", deployedBytecode: "0x" }, timelock: { abi: [], bytecode: "0x", deployedBytecode: "0x" } } as unknown as AssetBookArtifacts;

const cfg: AssetBookConfig = {
  network: "testnet", bridge: BRIDGE, romeSplFactory: E1, legacySplFactory: LEGACY, homeNetwork: NETWORK, deployer: DEPLOYER, adminSafe: ADMIN_SAFE, fastSafe: FAST_SAFE,
  timelockDelaySeconds: 3600, uriBase: "", grandfather: [],
};
const out = (over: Partial<AssetBookOutput> = {}): AssetBookOutput => ({
  schema: 2, chainId: TEST_CHAIN, deployer: DEPLOYER, bridge: BRIDGE, romeSplFactory: E1, legacySplFactory: LEGACY, adminSafe: ADMIN_SAFE, fastSafe: FAST_SAFE,
  mintReader: A(0x44), timelock: TIMELOCK, book: BOOK, factory: FACTORY, txs: {}, gasUsed: {}, ...over,
});

interface World {
  chainId?: number;
  codes?: Record<string, Hex | undefined>;
  answers?: Record<string, unknown>;
  manager?: Address;
  nonce?: number;
  balance?: bigint;
  reverts?: boolean;
  receiptStatus?: "success" | "reverted";
  /** What bridgeManager answers after the send (the chain's own effect; default: the call's argument). */
  afterManager?: Address | "as called";
  sent: { to: Address; data: Hex }[];
  /** The nonce each sent transaction carried (undefined: the wallet was left to choose). */
  nonces: (number | undefined)[];
  /** The node's gas price read fails. */
  priceFails?: boolean;
}

const world = (over: Partial<World> = {}) => {
  const w: World = { sent: [], nonces: [], manager: SOVEREIGN, nonce: 4, balance: 10n ** 18n, ...over };
  const codes: Record<string, Hex | undefined> = {
    [BOOK.toLowerCase()]: LIVE_CODE, [FACTORY.toLowerCase()]: "0x6001", [TIMELOCK.toLowerCase()]: "0x6002", [BRIDGE.toLowerCase()]: "0x6003", ...w.codes,
  };
  const answers: Record<string, unknown> = { "book.bridge": BRIDGE, "book.homeNetwork": NETWORK, "book.owner": TIMELOCK, "book.refuser": FAST_SAFE, "book.predecessor": A(0), "book.isWriter": true, "bridge.networkID": NETWORK, ...w.answers };
  const pub = {
    getChainId: async () => w.chainId ?? TEST_CHAIN,
    getCode: async ({ address }: { address: Address }) => codes[address.toLowerCase()],
    readContract: async ({ address, functionName }: { address: Address; functionName: string }) => {
      if (same(address, BRIDGE) && functionName === "bridgeManager") return w.manager;
      const key = `${same(address, BRIDGE) ? "bridge" : "book"}.${functionName}`;
      if (!(key in answers)) throw new Error(`no answer for ${key}`);
      return answers[key];
    },
    getTransactionCount: async () => w.nonce,
    getBalance: async () => w.balance,
    getGasPrice: async () => {
      if (w.priceFails) throw new Error("no gas price");
      return 100n;
    },
    estimateGas: async () => 50_000n,
    call: async () => {
      if (w.reverts) throw new Error("execution reverted");
      return { data: "0x" };
    },
    waitForTransactionReceipt: async () => ({ status: w.receiptStatus ?? "success", blockNumber: 9n, gasUsed: 40_000n }),
  } as unknown as Pub;
  const wallet = (address: Address) => ({
    account: { address },
    sendTransaction: async (tx: { to: Address; data: Hex; nonce?: number }) => {
      w.sent.push({ to: tx.to, data: tx.data });
      w.nonces.push(tx.nonce);
      w.manager = w.afterManager === undefined || w.afterManager === "as called" ? (decodeFunctionData({ abi: parseAbi(["function setBridgeManager(address)"]), data: tx.data }).args?.[0] as Address) : w.afterManager;
      return TX;
    },
  }) as unknown as Wallet;
  return { w, pub, wallet };
};
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const logOpts = (lines: string[]): AssetBookOptions => ({ log: (l) => lines.push(l), readRent: async () => 0n, readMetadataRent: async () => 0n });
const bad = (rows: Row[]) => rows.filter((r) => !r.ok).map((r) => r.check);
const greenBefore = async (): Promise<Row[]> => [
  { check: "book.owner() is the timelock", got: "x", want: "x", ok: true },
  { check: "canonical adapter the WETH slot 0x1: cut it over after the role has moved", got: "no book()", want: "book", ok: false },
  { check: "pass-through account of adapter 0x2: could not be read", got: "x", want: "y", ok: false },
];
const greenAfter = async (): Promise<Row[]> => [
  { check: "bridge.bridgeManager() is the book (the cutover has moved the role)", got: "x", want: "x", ok: true },
  { check: "canonical adapter the WETH slot 0x1: the WETH slot does not answer book()", got: "no book()", want: "book", ok: false },
  { check: "escrow account of the ETH adapter (the WETH slot) 0x1: could not be read", got: "x", want: "y", ok: false },
];

describe("the build identity of a book", () => {
  it("blanks the immutable slots, so two books of one build with other constructor arguments hash the same, and any other byte changes the hash", () => {
    expect(bookBuildHash(LIVE_CODE, REFS)).toBe(bookBuildHash(PINNED, REFS));
    expect(bookBuildHash(PINNED, REFS)).toBe(keccak256(blankImmutables(PINNED, REFS)));
    const edited = flip(PINNED, 3);
    expect(bookBuildHash(edited, REFS)).not.toBe(bookBuildHash(PINNED, REFS));
    expect(() => blankImmutables(PINNED, { "9": [{ start: 90, length: 20 }] })).toThrow(/outside the code/);
  });

  it("the call is bridge.setBridgeManager(book), the compiled bridge's selector", () => {
    const c = bridgeManagerCall(BRIDGE, BOOK);
    expect(c.to).toBe(BRIDGE);
    expect(c.data.slice(0, 10)).toBe(toFunctionSelector("setBridgeManager(address)"));
    expect(decodeFunctionData({ abi: parseAbi(["function setBridgeManager(address)"]), data: c.data }).args?.[0]).toBe(getAddress(BOOK));
    expect(c.decoded).toBe(`bridge.setBridgeManager(${BOOK})`);
  });
});

describe("bridgeManagerRows: what must hold before the call is signed", () => {
  it("is all green for the output file's book, run by the pinned build, read as the config says, with the signer the current manager", async () => {
    const { pub } = world();
    const rows = await bridgeManagerRows(pub, cfg, out(), arts, { signer: SOVEREIGN, named: BOOK });
    expect(bad(rows)).toEqual([]);
    expect(rows.some((r) => /runtime hash .* is the pinned AssetBook's/.test(r.check))).toBe(true);
  });

  it("refuses an address that is not the output file's book (a named --to: the factory, the timelock, a Safe, the book of another run)", async () => {
    const { pub } = world();
    for (const wrong of [FACTORY, TIMELOCK, ADMIN_SAFE, FAST_SAFE, E1, OTHER_BOOK, BRIDGE]) {
      const rows = await bridgeManagerRows(pub, cfg, out(), arts, { signer: SOVEREIGN, named: wrong });
      expect(bad(rows), String(wrong)).toContain("the target you named is the output file's book");
    }
  });

  it("refuses an output file whose book is a pasted factory, timelock or Safe, and one whose book is not the pinned build", async () => {
    const { pub } = world();
    for (const pasted of [FACTORY, TIMELOCK, ADMIN_SAFE, FAST_SAFE, DEPLOYER, E1, LEGACY, BRIDGE]) {
      const rows = await bridgeManagerRows(pub, cfg, out({ book: pasted }), arts, { signer: SOVEREIGN });
      expect(bad(rows).length, String(pasted)).toBeGreaterThan(0);
    }
  });

  it("refuses a wrong code hash: a book whose runtime differs outside the immutable slots, a target with no code, and a plan hash that does not match", async () => {
    const tampered = flip(LIVE_CODE, 5);
    const { pub } = world({ codes: { [BOOK.toLowerCase()]: tampered } });
    expect(bad(await bridgeManagerRows(pub, cfg, out(), arts, { signer: SOVEREIGN }))).toEqual(["the book's runtime hash (immutables blanked) is the pinned AssetBook's"]);
    const none = world({ codes: { [BOOK.toLowerCase()]: "0x" } });
    expect(bad(await bridgeManagerRows(none.pub, cfg, out(), arts, { signer: SOVEREIGN }))).toContain("the target has code");
    const other = world();
    const wrongHash = keccak256("0x1234");
    expect(bad(await bridgeManagerRows(other.pub, cfg, out(), arts, { signer: SOVEREIGN, expectCodeHash: wrongHash }))).toEqual(["the book's runtime hash (immutables blanked) is the hash the plan recorded (--expect-code-hash)"]);
    expect(bad(await bridgeManagerRows(other.pub, cfg, out(), arts, { signer: SOVEREIGN, expectCodeHash: bookBuildHash(PINNED, REFS) }))).toEqual([]);
  });

  it("refuses an artifact that carries no immutable slots (a build that cannot say what is blanked)", async () => {
    const { pub } = world();
    const noRefs = { ...arts, book: { ...arts.book, immutableReferences: undefined } } as unknown as AssetBookArtifacts;
    expect(bad(await bridgeManagerRows(pub, cfg, out(), noRefs, { signer: SOVEREIGN }))).toContain("the AssetBook artifact carries its immutable slots (forge build)");
  });

  it("refuses each wrong owner, refuser, home network, bridge, predecessor and writer", async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ "book.owner": STRANGER }, /book\.owner\(\) is the timelock/],
      [{ "book.refuser": STRANGER }, /book\.refuser\(\) is the fast Safe/],
      [{ "book.homeNetwork": 74 }, /book\.homeNetwork\(\) is the config's/],
      [{ "bridge.networkID": 74 }, /book\.homeNetwork\(\) is the bridge's networkID\(\)/],
      [{ "book.bridge": STRANGER }, /book\.bridge\(\) is the config's bridge/],
      [{ "book.predecessor": OTHER_BOOK }, /book\.predecessor\(\) is none/],
      [{ "book.isWriter": false }, /book\.isWriter\(factory\) is true/],
    ];
    for (const [answers, want] of cases) {
      const { pub } = world({ answers });
      const failing = bad(await bridgeManagerRows(pub, cfg, out(), arts, { signer: SOVEREIGN }));
      expect(failing.some((c) => want.test(c)), String(want)).toBe(true);
    }
  });

  it("a read that fails is a FAIL row, never a pass", async () => {
    const { pub } = world({ answers: { "book.owner": undefined } });
    (pub as unknown as { readContract: unknown }).readContract = async ({ address, functionName }: { address: Address; functionName: string }) => {
      if (functionName === "owner") throw new Error("the node answered nothing");
      return same(address, BRIDGE) && functionName === "bridgeManager" ? SOVEREIGN : functionName === "networkID" || functionName === "homeNetwork" ? NETWORK : functionName === "predecessor" ? A(0) : functionName === "isWriter" ? true : functionName === "bridge" ? BRIDGE : FAST_SAFE;
    };
    const rows = await bridgeManagerRows(pub, cfg, out(), arts, { signer: SOVEREIGN });
    expect(rows.find((r) => /book\.owner\(\)/.test(r.check))).toMatchObject({ ok: false, got: "not read" });
  });

  it("refuses a node of another chain, an output file of another bridge or Safe, and a successor book (its predecessor moves the role through the timelock)", async () => {
    expect(bad(await bridgeManagerRows(world({ chainId: 1 }).pub, cfg, out(), arts, { signer: SOVEREIGN }))).toContain("the node's chain is the output file's chain");
    expect(bad(await bridgeManagerRows(world().pub, cfg, out({ bridge: STRANGER }), arts, { signer: SOVEREIGN }))).toContain("the output file's bridge is the config's");
    expect(bad(await bridgeManagerRows(world().pub, cfg, out({ fastSafe: STRANGER }), arts, { signer: SOVEREIGN })).some((c) => /deployer, factory E1/.test(c))).toBe(true);
    const successor = { ...cfg, predecessor: OTHER_BOOK };
    expect(bad(await bridgeManagerRows(world().pub, successor, out({ predecessor: OTHER_BOOK }), arts, { signer: SOVEREIGN })).some((c) => /a first book/.test(c))).toBe(true);
  });

  it("refuses when the output file has no book, no factory or no timelock yet", async () => {
    const rows = await bridgeManagerRows(world().pub, cfg, ({ ...out(), book: undefined } as unknown as AssetBookOutput), arts, { signer: SOVEREIGN });
    expect(bad(rows)).toContain("the output file has the book, the factory and the timelock");
  });

  it("the caller must be the bridge's current manager: another key, a contract, or the book already holding the role are refused", async () => {
    expect(bad(await bridgeManagerRows(world().pub, cfg, out(), arts, { signer: STRANGER }))).toEqual(["the signer is the bridge's current manager (only it can call setBridgeManager)"]);
    expect(bad(await bridgeManagerRows(world({ manager: BOOK }).pub, cfg, out(), arts, { signer: BOOK }))).toContain("bridge.bridgeManager() is not the book already (nothing to move)");
    // A dry run that read no key: a manager that is a contract (Hadrian's live book) can never send.
    const contractManager = world({ manager: OTHER_BOOK, codes: { [OTHER_BOOK.toLowerCase()]: "0x6004" } });
    const failing = bad(await bridgeManagerRows(contractManager.pub, cfg, out(), arts, {}));
    expect(failing.some((c) => /is not a contract/.test(c))).toBe(true);
    expect(failing).toHaveLength(1);
    // A key manager with no key read: not refused (a send reads the key and checks it).
    expect(bad(await bridgeManagerRows(world().pub, cfg, out(), arts, {}))).toEqual([]);
  });
});

describe("runBridgeManagerMove", () => {
  const verifyAfter = { before: greenBefore, after: greenAfter };

  it("a dry run with no key prints every row and the exact call, sends nothing, and exits 0", async () => {
    const { pub, w } = world();
    const lines: string[] = [];
    expect(await runBridgeManagerMove(pub, undefined, cfg, out(), arts, logOpts(lines), { send: false, named: BOOK }, verifyAfter)).toBe(0);
    const text = lines.join("\n");
    expect(text).toContain(`the call (one way, no accept step): bridge.setBridgeManager(${getAddress(BOOK)})`);
    expect(text).toContain(`data ${bridgeManagerCall(BRIDGE, BOOK).data}`);
    expect(text).toMatch(/dry run: nothing sent, and no key was read/);
    expect(w.sent).toEqual([]);
  });

  it("a dry run with the manager's key prints its nonce and the --send line, and sends nothing", async () => {
    const { pub, w, wallet } = world();
    const lines: string[] = [];
    expect(await runBridgeManagerMove(pub, wallet(SOVEREIGN), cfg, out(), arts, logOpts(lines), { send: false }, verifyAfter)).toBe(0);
    expect(lines.join("\n")).toContain("dry run: nothing sent. To send this call, add --send --expect-nonce 4.");
    expect(w.sent).toEqual([]);
  });

  it("refuses, and signs nothing, when any row is red: a wrong named target, a wrong code, the wrong signer", async () => {
    for (const [over, run] of [
      [{}, { send: true, expectNonce: 4n, named: FACTORY }],
      [{ codes: { [BOOK.toLowerCase()]: "0x60806040" as Hex } }, { send: true, expectNonce: 4n }],
    ] as const) {
      const { pub, w, wallet } = world(over);
      const lines: string[] = [];
      expect(await runBridgeManagerMove(pub, wallet(SOVEREIGN), cfg, out(), arts, logOpts(lines), run, verifyAfter)).toBe(1);
      expect(lines.join("\n")).toMatch(/REFUSED/);
      expect(w.sent).toEqual([]);
    }
    const notManager = world();
    expect(await runBridgeManagerMove(notManager.pub, notManager.wallet(STRANGER), cfg, out(), arts, logOpts([]), { send: true, expectNonce: 4n }, verifyAfter)).toBe(1);
    expect(notManager.w.sent).toEqual([]);
  });

  it("--send needs --expect-nonce and a key, and a moved nonce stops it, all before anything is sent", async () => {
    const { pub, w, wallet } = world();
    await expect(runBridgeManagerMove(pub, wallet(SOVEREIGN), cfg, out(), arts, logOpts([]), { send: true }, verifyAfter)).rejects.toThrow(/--send needs --expect-nonce/);
    await expect(runBridgeManagerMove(pub, undefined, cfg, out(), arts, logOpts([]), { send: true, expectNonce: 4n }, verifyAfter)).rejects.toThrow(/needs the sovereign admin's key/);
    await expect(runBridgeManagerMove(pub, wallet(SOVEREIGN), cfg, out(), arts, logOpts([]), { send: true, expectNonce: 3n }, verifyAfter)).rejects.toThrow(/nonce is 4, --expect-nonce is 3/);
    expect(w.sent).toEqual([]);
  });

  it("a simulation that reverts, or a balance that cannot pay, signs nothing", async () => {
    const reverting = world({ reverts: true });
    expect(await runBridgeManagerMove(reverting.pub, reverting.wallet(SOVEREIGN), cfg, out(), arts, logOpts([]), { send: true, expectNonce: 4n }, verifyAfter)).toBe(1);
    const poor = world({ balance: 1n });
    expect(await runBridgeManagerMove(poor.pub, poor.wallet(SOVEREIGN), cfg, out(), arts, logOpts([]), { send: true, expectNonce: 4n }, verifyAfter)).toBe(1);
    expect(reverting.w.sent).toEqual([]);
    expect(poor.w.sent).toEqual([]);
  });

  it("a send sends the one call to the bridge, records the hash, reads bridgeManager() back and runs verify --role-moved: green except the cutover's rows", async () => {
    const { pub, w, wallet } = world();
    const lines: string[] = [];
    expect(await runBridgeManagerMove(pub, wallet(SOVEREIGN), cfg, out(), arts, logOpts(lines), { send: true, expectNonce: 4n, named: BOOK }, verifyAfter)).toBe(0);
    expect(w.sent).toEqual([{ to: BRIDGE, data: bridgeManagerCall(BRIDGE, BOOK).data }]);
    expect(w.manager).toBe(getAddress(BOOK));
    const text = lines.join("\n");
    expect(text).toContain(`bridge.bridgeManager() is now the book ${getAddress(BOOK)}`);
    expect(text).toMatch(/verify --role-moved: 3 checks, 1 green, 2 left for the cutover/);
  });

  it("a send whose receipt reverted, or whose read-back is not the book, or whose verify has a red row the cutover does not clear, exits 1", async () => {
    const reverted = world({ receiptStatus: "reverted" });
    expect(await runBridgeManagerMove(reverted.pub, reverted.wallet(SOVEREIGN), cfg, out(), arts, logOpts([]), { send: true, expectNonce: 4n }, verifyAfter)).toBe(1);
    const wrongAfter = world({ afterManager: STRANGER });
    expect(await runBridgeManagerMove(wrongAfter.pub, wrongAfter.wallet(SOVEREIGN), cfg, out(), arts, logOpts([]), { send: true, expectNonce: 4n }, verifyAfter)).toBe(1);
    const redRow = world();
    const lines: string[] = [];
    const red = { before: greenBefore, after: async (): Promise<Row[]> => [...(await greenAfter()), { check: "book.owner() is the timelock", got: "a", want: "b", ok: false }] };
    expect(await runBridgeManagerMove(redRow.pub, redRow.wallet(SOVEREIGN), cfg, out(), arts, logOpts(lines), { send: true, expectNonce: 4n }, red)).toBe(1);
    expect(lines.join("\n")).toMatch(/that the cutover does not clear: book\.owner\(\) is the timelock/);
    const noManagerRow = world();
    expect(await runBridgeManagerMove(noManagerRow.pub, noManagerRow.wallet(SOVEREIGN), cfg, out(), arts, logOpts([]), { send: true, expectNonce: 4n }, { before: greenBefore, after: async () => [] })).toBe(1);
  });

  it("refuses, and signs nothing, when verify on the output file has a FAIL row the cutover does not clear (a dropped complete deploy: wrong delay, rent, URI base, roles), or cannot run", async () => {
    for (const row of ["timelock.getMinDelay() is the config's delay", "book.uriBase() is the config's", "canonical adapters: they could not be read (boom)"]) {
      const { pub, w, wallet } = world();
      const lines: string[] = [];
      const dropped = { before: async (): Promise<Row[]> => [...(await greenBefore()), { check: row, got: "a", want: "b", ok: false }], after: greenAfter };
      expect(await runBridgeManagerMove(pub, wallet(SOVEREIGN), cfg, out(), arts, logOpts(lines), { send: true, expectNonce: 4n, named: BOOK }, dropped), row).toBe(1);
      expect(lines.join("\n")).toContain(`FAIL ${row}`);
      expect(lines.join("\n")).toMatch(/REFUSED: verify on the output file has 1 FAIL row/);
      expect(w.sent).toEqual([]);
    }
    const dry = world();
    expect(await runBridgeManagerMove(dry.pub, undefined, cfg, out(), arts, logOpts([]), { send: false }, { before: async () => [{ check: "book.owner() is the timelock", got: "a", want: "b", ok: false }], after: greenAfter })).toBe(1);
    const throwing = world();
    const lines: string[] = [];
    expect(await runBridgeManagerMove(throwing.pub, throwing.wallet(SOVEREIGN), cfg, out(), arts, logOpts(lines), { send: true, expectNonce: 4n }, { before: async () => { throw new Error("the output file has no mintReader"); }, after: greenAfter })).toBe(1);
    expect(lines.join("\n")).toMatch(/REFUSED: verify on the output file could not run \(the output file has no mintReader\)/);
    expect(throwing.w.sent).toEqual([]);
  });

  it("a verify --role-moved that cannot run after the move says so and exits 1; a recorded bridge-manager transaction stops a second send", async () => {
    const landed = world();
    const lines: string[] = [];
    expect(await runBridgeManagerMove(landed.pub, landed.wallet(SOVEREIGN), cfg, out(), arts, logOpts(lines), { send: true, expectNonce: 4n }, { before: greenBefore, after: async () => { throw new Error("boom"); } })).toBe(1);
    expect(lines.join("\n")).toMatch(/the move landed .* re-run verify --role-moved/);
    expect(landed.w.sent).toHaveLength(1);
    const twice = world();
    const again: string[] = [];
    expect(await runBridgeManagerMove(twice.pub, twice.wallet(SOVEREIGN), cfg, out({ txs: { bridgeManager: TX } }), arts, logOpts(again), { send: true, expectNonce: 4n }, verifyAfter)).toBe(1);
    expect(again.join("\n")).toMatch(/already records a bridge-manager transaction/);
    expect(twice.w.sent).toEqual([]);
  });

  it("which rows the cutover clears: the canonical adapters, the escrow and pass-through accounts, E1's wSOL escrow row, and nothing else", () => {
    for (const c of ["canonical adapter the WETH slot 0x1: x", "escrow account of the ETH adapter (the WETH slot) 0x1: could not be read", "pass-through account of the wSOL wrapper: x", "E1's wSOL wrapper has ensure_account(address)"]) expect(CUTOVER_ROWS.test(c), c).toBe(true);
    for (const c of ["book.owner() is the timelock", "canonical adapters: they could not be read (boom)", "timelock: the Admin Safe holds PROPOSER_ROLE", "bridge.bridgeManager() is the book (the cutover has moved the role)"]) expect(CUTOVER_ROWS.test(c), c).toBe(false);
  });
});

describe("Rubicon (chain 7531): the recorded code hash is required", () => {
  const HASH = bookBuildHash(PINNED, REFS);
  const MAINNET_OUT = () => out({ chainId: RUBICON });

  it("a Rubicon run without --expect-code-hash is a FAIL row, the send is refused and nothing is signed; with the hash it is green", async () => {
    const { pub } = world({ chainId: RUBICON });
    expect(bad(await bridgeManagerRows(pub, cfg, MAINNET_OUT(), arts, { signer: SOVEREIGN }))).toEqual([`--expect-code-hash is required on Rubicon (chain ${RUBICON}): the hash the plan recorded`]);
    expect(bad(await bridgeManagerRows(pub, cfg, MAINNET_OUT(), arts, { signer: SOVEREIGN, expectCodeHash: HASH }))).toEqual([]);
    const { pub: pub2, w, wallet } = world({ chainId: RUBICON });
    const lines: string[] = [];
    expect(await runBridgeManagerMove(pub2, wallet(SOVEREIGN), cfg, MAINNET_OUT(), arts, logOpts(lines), { send: true, expectNonce: 4n }, { before: greenBefore, after: greenAfter })).toBe(1);
    expect(lines.join("\n")).toMatch(/FAIL --expect-code-hash is required on Rubicon/);
    expect(lines.join("\n")).toMatch(/REFUSED/);
    expect(w.sent).toEqual([]);
    const ok = world({ chainId: RUBICON });
    expect(await runBridgeManagerMove(ok.pub, ok.wallet(SOVEREIGN), cfg, MAINNET_OUT(), arts, logOpts([]), { send: true, expectNonce: 4n, expectCodeHash: HASH }, { before: greenBefore, after: greenAfter })).toBe(0);
    expect(ok.w.sent).toHaveLength(1);
  });

  it("a test chain keeps the flag optional", async () => {
    expect(bad(await bridgeManagerRows(world().pub, cfg, out(), arts, { signer: SOVEREIGN }))).toEqual([]);
  });
});

describe("the send: the checked nonce is the nonce signed, and the balance gate is 1.2 x the price", () => {
  const verify = { before: greenBefore, after: greenAfter };
  it("passes the nonce the dry run read into sendTransaction", async () => {
    const { pub, w, wallet } = world({ nonce: 9 });
    expect(await runBridgeManagerMove(pub, wallet(SOVEREIGN), cfg, out(), arts, logOpts([]), { send: true, expectNonce: 9n }, verify)).toBe(0);
    expect(w.nonces).toEqual([9]);
  });

  it("the gate is the estimated gas x the gas price x 1.2: one wei under it is refused (nothing sent), the gate itself passes", async () => {
    const gate = (50_000n * 100n * 12n) / 10n;
    const under = world({ balance: gate - 1n });
    const lines: string[] = [];
    expect(await runBridgeManagerMove(under.pub, under.wallet(SOVEREIGN), cfg, out(), arts, logOpts(lines), { send: true, expectNonce: 4n }, verify)).toBe(1);
    expect(lines.join("\n")).toContain("(NOT ENOUGH)");
    expect(under.w.sent).toEqual([]);
    // the bare estimate (no 1.2 factor) used to pass
    const bare = world({ balance: 50_000n * 100n });
    expect(await runBridgeManagerMove(bare.pub, bare.wallet(SOVEREIGN), cfg, out(), arts, logOpts([]), { send: true, expectNonce: 4n }, verify)).toBe(1);
    const exact = world({ balance: gate });
    expect(await runBridgeManagerMove(exact.pub, exact.wallet(SOVEREIGN), cfg, out(), arts, logOpts([]), { send: true, expectNonce: 4n }, verify)).toBe(0);
    expect(exact.w.sent).toHaveLength(1);
  });

  it("a gas price that cannot be read counts as not enough: nothing is sent", async () => {
    const { pub, w, wallet } = world({ priceFails: true });
    const lines: string[] = [];
    expect(await runBridgeManagerMove(pub, wallet(SOVEREIGN), cfg, out(), arts, logOpts(lines), { send: true, expectNonce: 4n }, verify)).toBe(1);
    expect(lines.join("\n")).toContain("gas price NOT READ");
    expect(lines.join("\n")).toContain("(NOT ENOUGH)");
    expect(w.sent).toEqual([]);
  });
});
