import { describe, expect, it } from "vitest";
import { setupFeeRow, type AssetBookOutput, type Pub } from "../../src/assetbook.ts";
import { siblingRows, siblingTargets } from "../../src/sibling.ts";

const ETH = "0x00000000000000000000000000000000000000a1";
const TKN = "0x00000000000000000000000000000000000000a2";
const WRAPPER = "0x00000000000000000000000000000000000000b1";
const P = "0x00000000000000000000000000000000000000b2";
const ZERO = "0x0000000000000000000000000000000000000000";

describe("setupFeeRow", () => {
  it("passes both zero and both set, fails one set", () => {
    expect(setupFeeRow(0n, 0n).ok).toBe(true);
    expect(setupFeeRow(5n, 7n).ok).toBe(true);
    expect(setupFeeRow(5n, 0n).ok).toBe(false);
    expect(setupFeeRow(0n, 7n).ok).toBe(false);
  });
});

describe("sibling rows", () => {
  const out = { ethPrepare: { salt: "0x", adapter: ETH }, erc20: { tkn: { salt: "0x", adapter: TKN } } } as unknown as AssetBookOutput;
  const pub = {
    readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
      if (address === ETH) return functionName === "wrapper" ? WRAPPER : ZERO;
      return P;
    },
  } as unknown as Pub;

  it("names every adapter and the wrapper and pass-through account each one answers", async () => {
    const t = await siblingTargets(pub, out);
    expect(t.map((x) => x.address)).toEqual([ETH, WRAPPER, TKN, P, P]);
  });

  it("is ok when a sibling has no code anywhere, FAIL for an address with code, and FAIL for Rubicon's own chain", async () => {
    const t = await siblingTargets(pub, out);
    const clean = await siblingRows(t, [{ name: "sibling chain 1", chainId: 5, getCode: async () => "0x" }], 1);
    expect(clean.every((r) => r.ok)).toBe(true);
    const dirty = await siblingRows(t, [{ name: "sibling chain 1", chainId: 5, getCode: async (a) => (a === TKN ? "0x60" : undefined) }], 1);
    expect(dirty.filter((r) => !r.ok).map((r) => r.check)).toEqual([expect.stringContaining(TKN)]);
    const own = await siblingRows(t, [{ name: "sibling chain 1", chainId: 1, getCode: async () => "0x" }], 1);
    expect(own.map((r) => r.ok)).toEqual([false]);
  });

  it("adds the book, the timelock, the MintReader and the factory when the file names them, and leaves out a missing or zero one", async () => {
    const BOOK = "0x00000000000000000000000000000000000000c1";
    const TL = "0x00000000000000000000000000000000000000c2";
    const MR = "0x00000000000000000000000000000000000000c3";
    const FAC = "0x00000000000000000000000000000000000000c4";
    const full = { ...out, book: BOOK, timelock: TL, mintReader: MR, factory: FAC } as unknown as AssetBookOutput;
    const t = await siblingTargets(pub, full);
    expect(t.map((x) => x.address)).toEqual([ETH, WRAPPER, TKN, P, P, BOOK, TL, MR, FAC]);
    expect(t.slice(5).map((x) => x.label)).toEqual(["book", "timelock", "MintReader", "factory"]);
    const part = await siblingTargets(pub, { ...out, book: BOOK, timelock: ZERO } as unknown as AssetBookOutput);
    expect(part.map((x) => x.address)).toEqual([ETH, WRAPPER, TKN, P, P, BOOK]);
  });

  it("FAILs a sibling that has code at the book, the timelock, the MintReader or the factory", async () => {
    const BOOK = "0x00000000000000000000000000000000000000c1";
    const FAC = "0x00000000000000000000000000000000000000c4";
    const t = await siblingTargets(pub, { ...out, book: BOOK, factory: FAC } as unknown as AssetBookOutput);
    const rows = await siblingRows(t, [{ name: "sibling chain 1", chainId: 5, getCode: async (a) => (a === BOOK || a === FAC ? "0x60" : "0x") }], 1);
    expect(rows.filter((r) => !r.ok).map((r) => r.check)).toEqual([expect.stringContaining(`the book ${BOOK}`), expect.stringContaining(`the factory ${FAC}`)]);
  });
});
