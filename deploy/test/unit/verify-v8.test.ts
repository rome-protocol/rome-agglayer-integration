// The verify rows of the factory v8 recut: the expectations `expect.originAttester`, `expect.openSetup` and
// `expect.olderFactories` (v7 and v6 closed), the pinned MintReader build, the open-path legacy adapters (counted), and the config that carries them.
// A fake `readContract` stands in for the node: it answers per address and function name, or throws like a contract that has no such function.
import { describe, expect, it } from "vitest";
import {
  canonicalAdapterRows, mintReaderBuildRow, openSetupRows, parseAssetBookConfig,
  type AdapterProbe, type AssetBookConfig, type ReadContract,
} from "../../src/assetbook.ts";
import type { Abi, Address } from "viem";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const ZERO = A(0);
const FACTORY = A(0xf8);
const V7 = A(0xf7);
const V6 = A(0xf6);
const KEY = A(0x4b);
const OTHER_KEY = A(0x4c);
const abi = [] as unknown as Abi;

interface Chain { [address: string]: Record<string, unknown> | "no-contract" }

/** A node over `chain`: a value is returned, an Error value is thrown, a missing function or address throws like a call to a contract without it. */
const node = (chain: Chain): ReadContract => (async (address: Address, _abi: Abi, fn: string) => {
  const c = chain[address.toLowerCase()];
  if (c === undefined || c === "no-contract") throw new Error(`the contract function "${fn}" returned no data ("0x")`);
  const v = c[fn];
  if (v === undefined) throw new Error(`the contract function "${fn}" reverted`);
  if (v instanceof Error) throw v;
  return v;
}) as ReadContract;
const at = (a: Address) => a.toLowerCase();
const bad = (rows: { ok: boolean; check: string }[]) => rows.filter((r) => !r.ok).map((r) => r.check);
const find = (rows: { check: string }[], re: RegExp) => rows.find((r) => re.test(r.check));

describe("expect.openSetup and expect.originAttester on the live factory", () => {
  it("no expectation: open setup off and no attester read ok, with the rows' day-one wording", () => {
    return openSetupRows(node({ [at(FACTORY)]: { openSetup: false, originAttester: ZERO } }), FACTORY, abi, undefined).then((rows) => {
      expect(bad(rows)).toEqual([]);
      expect(rows.map((r) => r.check)).toEqual([
        "factory.openSetup() is off",
        expect.stringContaining("factory.originAttester() is 0"),
        expect.stringContaining("open setup is on only with an origin attester set"),
      ]);
    });
  });

  it("no expectation: open setup on is a FAIL row (Rubicon's day one: it ships off), and so is a set attester", async () => {
    const rows = await openSetupRows(node({ [at(FACTORY)]: { openSetup: true, originAttester: KEY } }), FACTORY, abi, undefined);
    expect(bad(rows)).toEqual(["factory.openSetup() is off", expect.stringContaining("factory.originAttester() is 0")]);
  });

  it("Hadrian after the switch step: expect.openSetup true and expect.originAttester the key's address: every row ok", async () => {
    const rows = await openSetupRows(node({ [at(FACTORY)]: { openSetup: true, originAttester: KEY } }), FACTORY, abi, { openSetup: true, originAttester: KEY });
    expect(bad(rows)).toEqual([]);
    expect(find(rows, /openSetup\(\) is on/)).toMatchObject({ ok: true, got: "true", want: "true" });
    expect(find(rows, /expect\.originAttester/)).toMatchObject({ ok: true });
  });

  it("the attester compares as an address, whatever the case", async () => {
    const live = A(0xabcdef);
    const rows = await openSetupRows(node({ [at(FACTORY)]: { openSetup: true, originAttester: live } }), FACTORY, abi, { openSetup: true, originAttester: live.toUpperCase().replace("0X", "0x") as Address });
    expect(bad(rows)).toEqual([]);
  });

  it("expect.openSetup true while the factory reads off is a FAIL row (the switch step did not land), and the reverse too", async () => {
    const off = await openSetupRows(node({ [at(FACTORY)]: { openSetup: false, originAttester: KEY } }), FACTORY, abi, { openSetup: true, originAttester: KEY });
    expect(bad(off)).toEqual([expect.stringContaining("factory.openSetup() is on")]);
    expect(find(off, /openSetup\(\) is on/)).toMatchObject({ got: "false", want: "true" });
    const on = await openSetupRows(node({ [at(FACTORY)]: { openSetup: true, originAttester: KEY } }), FACTORY, abi, { openSetup: false, originAttester: KEY });
    expect(bad(on)).toEqual(["factory.openSetup() is off"]);
  });

  it("a live attester that is not the expected one, or none where one is expected, is a FAIL row", async () => {
    const wrong = await openSetupRows(node({ [at(FACTORY)]: { openSetup: true, originAttester: OTHER_KEY } }), FACTORY, abi, { openSetup: true, originAttester: KEY });
    expect(bad(wrong)).toEqual([expect.stringContaining("expect.originAttester")]);
    expect(find(wrong, /expect\.originAttester/)).toMatchObject({ got: OTHER_KEY, want: KEY });
    const none = await openSetupRows(node({ [at(FACTORY)]: { openSetup: false, originAttester: ZERO } }), FACTORY, abi, { originAttester: KEY });
    expect(bad(none)).toEqual([expect.stringContaining("expect.originAttester")]);
  });

  it("Rubicon's day one: expect.originAttester 0 (stated) holds, and a set attester fails", async () => {
    const ok = await openSetupRows(node({ [at(FACTORY)]: { openSetup: false, originAttester: ZERO } }), FACTORY, abi, { originAttester: ZERO, openSetup: false });
    expect(bad(ok)).toEqual([]);
    const set = await openSetupRows(node({ [at(FACTORY)]: { openSetup: false, originAttester: KEY } }), FACTORY, abi, { originAttester: ZERO, openSetup: false });
    expect(bad(set)).toEqual([expect.stringContaining("factory.originAttester() is 0")]);
  });

  it("open setup on with no attester set is its own FAIL row, whatever the config expects (the attester comes first)", async () => {
    const rows = await openSetupRows(node({ [at(FACTORY)]: { openSetup: true, originAttester: ZERO } }), FACTORY, abi, { openSetup: true, originAttester: ZERO });
    expect(bad(rows)).toEqual([expect.stringContaining("open setup is on only with an origin attester set")]);
    expect(find(rows, /only with an origin attester/)).toMatchObject({ got: "openSetup true, attester none" });
  });

  it("a factory that is not version 8 (no originAttester()) is a FAIL row naming it, and the order row is left out", async () => {
    const rows = await openSetupRows(node({ [at(FACTORY)]: { openSetup: false } }), FACTORY, abi, undefined);
    expect(bad(rows)).toEqual([expect.stringContaining("factory.originAttester() could not be read (this is not factory version 8")]);
    expect(find(rows, /only with an origin attester/)).toBeUndefined();
  });

  it("the factory's own openSetup() is read strictly: a node error stops the verify, it is not a row", async () => {
    await expect(openSetupRows(node({ [at(FACTORY)]: { openSetup: new Error("node down") } }), FACTORY, abi, undefined)).rejects.toThrow("node down");
  });
});

describe("expect.olderFactories: the factories before v8 stay closed", () => {
  const live = { openSetup: true, originAttester: KEY };

  it("v7 and v6 both off: one row each, named apart, ok", async () => {
    const rows = await openSetupRows(
      node({ [at(FACTORY)]: live, [at(V7)]: { openSetup: false }, [at(V6)]: { openSetup: false } }), FACTORY, abi,
      { openSetup: true, originAttester: KEY, olderFactories: [{ address: V7, label: "v7" }, { address: V6, label: "v6" }] },
    );
    expect(bad(rows)).toEqual([]);
    expect(find(rows, /older factory v7/)).toMatchObject({ ok: true, check: `older factory v7 ${V7}: openSetup() is off` });
    expect(find(rows, /older factory v6/)).toMatchObject({ ok: true, check: `older factory v6 ${V6}: openSetup() is off` });
  });

  it("v7's open setup still on (the close step did not run) is a FAIL row for v7 alone", async () => {
    const rows = await openSetupRows(
      node({ [at(FACTORY)]: live, [at(V7)]: { openSetup: true }, [at(V6)]: { openSetup: false } }), FACTORY, abi,
      { openSetup: true, originAttester: KEY, olderFactories: [{ address: V7, label: "v7" }, { address: V6, label: "v6" }] },
    );
    expect(bad(rows)).toEqual([`older factory v7 ${V7}: openSetup() is off`]);
    expect(find(rows, /older factory v7/)).toMatchObject({ got: "true", want: "false" });
  });

  it("an entry may expect open setup on; an entry without a label is numbered", async () => {
    const rows = await openSetupRows(
      node({ [at(FACTORY)]: live, [at(V7)]: { openSetup: true }, [at(V6)]: { openSetup: true } }), FACTORY, abi,
      { openSetup: true, originAttester: KEY, olderFactories: [{ address: V7, openSetup: true }, { address: V6, label: "v6", openSetup: false }] },
    );
    expect(bad(rows)).toEqual([`older factory v6 ${V6}: openSetup() is off`]);
    expect(find(rows, /older factory #1/)).toMatchObject({ ok: true, check: `older factory #1 ${V7}: openSetup() is on` });
  });

  it("an older factory that cannot be read (no code, or no openSetup()) is a FAIL row, never skipped", async () => {
    const rows = await openSetupRows(
      node({ [at(FACTORY)]: live, [at(V7)]: "no-contract", [at(V6)]: { owner: A(1) } }), FACTORY, abi,
      { openSetup: true, originAttester: KEY, olderFactories: [{ address: V7, label: "v7" }, { address: V6, label: "v6" }] },
    );
    expect(bad(rows)).toEqual([expect.stringContaining(`older factory v7 ${V7}: openSetup() could not be read`), expect.stringContaining(`older factory v6 ${V6}: openSetup() could not be read`)]);
  });

  it("naming the live factory as an older one is a FAIL row (a copy-paste of the wrong address would read the live factory twice)", async () => {
    const rows = await openSetupRows(node({ [at(FACTORY)]: live }), FACTORY, abi, { openSetup: true, originAttester: KEY, olderFactories: [{ address: FACTORY.toUpperCase().replace("0X", "0x") as Address, label: "v7" }] });
    expect(bad(rows)).toEqual([expect.stringContaining("expect.olderFactories names the live factory")]);
  });

  it("no list, no older rows", async () => {
    const rows = await openSetupRows(node({ [at(FACTORY)]: live }), FACTORY, abi, { openSetup: true, originAttester: KEY });
    expect(find(rows, /older factory/)).toBeUndefined();
  });
});

describe("the pinned MintReader build", () => {
  const PINNED = "0x6080604052600080fd";
  it("the live runtime code equal to the artifact's reads ok, whatever the case", () => {
    expect(mintReaderBuildRow(PINNED.toUpperCase().replace("0X", "0x"), PINNED)).toMatchObject({ ok: true, got: "the pinned build" });
  });
  it("other code (the old reader, or another contract) is a FAIL row", () => {
    expect(mintReaderBuildRow("0x6080604052600080fe", PINNED)).toMatchObject({ ok: false, got: "other code", want: "the pinned build" });
    // The same length with other bytes, and a prefix, are both other code.
    expect(mintReaderBuildRow(`${PINNED}00`, PINNED).ok).toBe(false);
  });
  it("no code at the reader is a FAIL row", () => {
    expect(mintReaderBuildRow(undefined, PINNED)).toMatchObject({ ok: false, got: "no code" });
  });
  it("the row names the pinned build", () => {
    expect(mintReaderBuildRow(PINNED, PINNED).check).toContain("pinned MintReader build");
  });
});

describe("the open-path legacy adapters (counted, exit-only on a predecessor book)", () => {
  const BOOK = A(0xb3);
  const PREV = A(0xb2);
  const OLDER = A(0xb1);
  const STRANGER_BOOK = A(0xee);
  const ADAPTER = (n: number) => A(0xad00 + n);
  const probe = (n: number, book: Address | undefined, extra: Partial<AdapterProbe> = {}): AdapterProbe => ({ label: `(origin 1/${A(n)})`, adapter: ADAPTER(n), hasCode: true, book, isSplAdapter: book !== undefined, isBridgeDefault: false, ...extra });
  const seven = [1, 2, 3, 4, 5, 6, 7].map((n) => probe(n, PREV));
  const here = [probe(20, BOOK), probe(21, BOOK), probe(22, BOOK, { weth: true, label: "(the WETH slot)" })];
  const open = (n: number) => ({ predecessors: [PREV, OLDER], expected: n });

  it("seven adapters answer book'' and seven are expected: every adapter row ok, the count row ok", () => {
    const rows = canonicalAdapterRows([...here, ...seven], BOOK, "r", open(7));
    expect(bad(rows)).toEqual([]);
    expect(rows.filter((r) => /open-path legacy adapter, still answers the predecessor book/.test(r.check))).toHaveLength(7);
    expect(find(rows, /open-path legacy adapter\(s\) still answer/)).toMatchObject({ ok: true, got: "7", want: "7" });
  });

  it("a different count GATES: six where seven are expected, eight where seven are expected", () => {
    const six = canonicalAdapterRows([...here, ...seven.slice(1)], BOOK, "r", open(7));
    expect(bad(six)).toEqual([expect.stringContaining("open-path legacy adapter(s) still answer")]);
    expect(find(six, /open-path legacy adapter\(s\)/)).toMatchObject({ got: "6", want: "7" });
    const eight = canonicalAdapterRows([...here, ...seven, probe(8, OLDER)], BOOK, "r", open(7));
    expect(find(eight, /open-path legacy adapter\(s\)/)).toMatchObject({ ok: false, got: "8", want: "7" });
  });

  it("an adapter of the older predecessor counts too; an adapter of a book that is none of the predecessors stays a FAIL row and is not counted", () => {
    const rows = canonicalAdapterRows([...here, probe(1, OLDER), probe(2, STRANGER_BOOK)], BOOK, "r", open(1));
    expect(bad(rows)).toEqual([expect.stringContaining(`it answers ${STRANGER_BOOK}`)]);
    expect(find(rows, /open-path legacy adapter\(s\)/)).toMatchObject({ ok: true, got: "1" });
  });

  it("the WETH slot is never an open-path adapter: on a predecessor book it stays a FAIL row (finishEth cuts it over)", () => {
    const rows = canonicalAdapterRows([probe(1, BOOK), probe(9, PREV, { weth: true, label: "(the WETH slot)" })], BOOK, "r", open(0));
    expect(bad(rows)).toEqual([expect.stringContaining(`(the WETH slot) ${ADAPTER(9)}: book() is this book (it answers ${PREV}`)]);
    expect(find(rows, /open-path legacy adapter\(s\)/)).toMatchObject({ ok: true, got: "0" });
  });

  it("the other classes keep failing under the expectation: a pre-v5 adapter, no code, an unknown contract", () => {
    const rows = canonicalAdapterRows(
      [probe(1, undefined, { isSplAdapter: true }), probe(2, undefined, { hasCode: false, isSplAdapter: false }), probe(3, undefined, { isSplAdapter: false })], BOOK, "r", open(0),
    );
    expect(bad(rows)).toEqual([
      expect.stringContaining("pre-v5 adapter still canonical"), expect.stringContaining("has no code"), expect.stringContaining("neither a v5 adapter nor the bridge's own default wrapper"),
    ]);
  });

  it("without the expectation nothing changes: every adapter answering a predecessor book is a FAIL row, and there is no count row", () => {
    const rows = canonicalAdapterRows([...here, ...seven], BOOK, "r");
    expect(bad(rows)).toHaveLength(7);
    expect(find(rows, /open-path legacy/)).toBeUndefined();
  });

  it("expecting none (0) holds the first-book and Rubicon case: an adapter on a predecessor book fails the count", () => {
    const rows = canonicalAdapterRows([...here, probe(1, PREV)], BOOK, "r", open(0));
    expect(find(rows, /open-path legacy adapter\(s\)/)).toMatchObject({ ok: false, got: "1", want: "0" });
  });
});

describe("the config's expect block", () => {
  const base = {
    bridge: A(0xc3), romeSplFactory: A(0xd4), legacySplFactory: A(0xd9), homeNetwork: 74, deployer: A(0xa1), adminSafe: A(0xaa), fastSafe: A(0xff), timelockDelaySeconds: 3600,
  };
  const parse = (expectBlock: unknown): AssetBookConfig => parseAssetBookConfig({ ...base, expect: expectBlock });

  it("reads all of the factory v8 expectations", () => {
    const c = parse({
      minOpenSplDecimals: 9, mintReader: A(0x10), originAttester: KEY, openSetup: true,
      olderFactories: [{ address: V7, label: "v7", openSetup: false }, { address: V6 }], openPathLegacy: 7,
    });
    expect(c.expect).toEqual({
      minOpenSplDecimals: 9, mintReader: A(0x10), originAttester: KEY, openSetup: true,
      olderFactories: [{ address: V7, label: "v7", openSetup: false }, { address: V6 }], openPathLegacy: 7,
    });
  });

  it("none of them is required: no expect block is no expectation", () => {
    expect(parseAssetBookConfig(base).expect).toBeUndefined();
    expect(parse({}).expect).toBeUndefined();
  });

  it("the attester may be the zero address (none, on Rubicon) but must be an address", () => {
    expect(parse({ originAttester: ZERO }).expect?.originAttester).toBe(ZERO);
    for (const bad of ["0x12", 5, "nope", null]) expect(() => parse({ originAttester: bad })).toThrow(/expect\.originAttester/);
  });

  it("openSetup is true or false, nothing else", () => {
    expect(parse({ openSetup: false }).expect?.openSetup).toBe(false);
    for (const bad of ["true", 1, null]) expect(() => parse({ openSetup: bad })).toThrow(/expect\.openSetup must be true or false/);
  });

  it("olderFactories: a list of non-zero addresses, each once, with a short label and a boolean", () => {
    expect(() => parse({ olderFactories: V7 })).toThrow(/expect\.olderFactories must be a list/);
    expect(() => parse({ olderFactories: [{ address: ZERO }] })).toThrow(/olderFactories\[0\]\.address/);
    expect(() => parse({ olderFactories: [{}] })).toThrow(/olderFactories\[0\]\.address/);
    expect(() => parse({ olderFactories: [{ address: V7 }, { address: V7.toUpperCase().replace("0X", "0x") }] })).toThrow(/listed twice/);
    expect(() => parse({ olderFactories: [{ address: V7, label: "x".repeat(41) }] })).toThrow(/label/);
    expect(() => parse({ olderFactories: [{ address: V7, openSetup: "no" }] })).toThrow(/openSetup must be true or false/);
    expect(parse({ olderFactories: [] }).expect?.olderFactories).toEqual([]);
  });

  it("openPathLegacy is a whole number, 0 or more", () => {
    expect(parse({ openPathLegacy: 0 }).expect?.openPathLegacy).toBe(0);
    for (const bad of [-1, 1.5, "7", null]) expect(() => parse({ openPathLegacy: bad })).toThrow(/expect\.openPathLegacy/);
  });

  it("a misspelt key is an error, not a default that reads as a pass", () => {
    expect(() => parse({ originAttestor: KEY })).toThrow(/expect\.originAttestor is not a setting/);
    expect(() => parse({ openSetUp: true })).toThrow(/expect\.openSetUp is not a setting/);
  });

  it("the existing expectations are unchanged", () => {
    expect(parse({ minOpenSplDecimals: 6, mintReader: A(0x10) }).expect).toEqual({ minOpenSplDecimals: 6, mintReader: A(0x10) });
    expect(() => parse({ minOpenSplDecimals: 256 })).toThrow(/minOpenSplDecimals/);
  });
});
