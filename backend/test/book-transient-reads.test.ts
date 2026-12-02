// The book's partition when Rome's node fails a read for a moment: the node answers an upstream (Solana RPC 503) failure with the revert's own error code; the book read it as "the route is closed" (legacy)
// or failed the whole partition. A read is tried again; one that stays unanswered fails the partition (the last list stands), and only a revert is an answer.
import { zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import { createBook } from "../src/api/book.js";
import { CallReverted, NodeTransient } from "../src/routes/reader.js";
import { BOOK, FACTORY } from "./api-helpers.js";
import { originKey } from "./routes-helpers.js";

const ORIGIN = "0x00000000000000000000000000000000000000d1";
const ADAPTER = "0x00000000000000000000000000000000000000d2";
const MINT = `0x${"11".repeat(32)}`;
const k = originKey(1, ORIGIN).toLowerCase();
const entry = { address: "0x00000000000000000000000000000000000000d3", mint: "11111111111111111111111111111111", symbol: "roD", name: "D (Rome)", decimals: 6, addedBy: "rome" as const, adapter: ADAPTER, originNetwork: 1, originToken: ORIGIN, splDecimals: 6 };
const transient = () => new NodeTransient("eth_call: the node could not answer just now (upstream request failed; details are in the proxy log)");

/** A book whose reads fail as `fail` says: `fail(fn, n)` (n = how many times this function was asked, from 1) may throw. */
function book(fail: (fn: string, n: number) => void) {
  const asked = new Map<string, number>();
  const read = async (_n: number, _to: string, _abi: unknown, fn: string, args: readonly unknown[]): Promise<unknown> => {
    const n = (asked.get(fn) ?? 0) + 1;
    asked.set(fn, n);
    fail(fn, n);
    if (fn === "canonical") return String(args[0]).toLowerCase() === k ? ADAPTER : zeroAddress;
    if (fn === "checkRoute" || fn === "mintBlocked") return fn === "mintBlocked" ? false : undefined;
    if (fn === "bridgeManager") return BOOK;
    if (fn === "isWriter") return true;
    throw new Error(`unexpected ${fn} ${MINT}`);
  };
  return createBook({ read: read as never, romeNetworkId: 7, bridge: async () => "0x00000000000000000000000000000000000000b1", record: async () => ({ book: BOOK, mintReader: null, factory: FACTORY, legacyFactories: [] }), verified: async () => [], openListing: true, log: () => undefined, retryMs: 0 });
}

describe("the book's partition when the node fails a read for a moment", () => {
  for (const fn of ["bridgeManager", "isWriter", "canonical", "checkRoute", "mintBlocked"]) {
    it(`${fn}: the first tries fail, the token is still carried (not legacy, not dropped)`, async () => {
      const b = book((f, n) => { if (f === fn && n <= 2) throw transient(); });
      const { carried, legacy } = await b.partitionForeign([entry]);
      expect(carried).toEqual([entry]);
      expect(legacy).toEqual([]);
    });
  }

  it("a route read that never answers fails the partition (the last list stands): it is not 'closed', so never legacy", async () => {
    const b = book((f) => { if (f === "checkRoute") throw transient(); });
    await expect(b.partitionForeign([entry])).rejects.toBeInstanceOf(NodeTransient);
  });

  it("a genuine revert of checkRoute is still the route being closed: legacy, with no new try", async () => {
    let asked = 0;
    const b = book((f) => { if (f === "checkRoute") { asked++; throw new CallReverted("execution reverted"); } });
    const { carried, legacy } = await b.partitionForeign([entry]);
    expect(carried).toEqual([]);
    expect(legacy.map((t) => t.symbol)).toEqual(["roD"]);
    expect(asked).toBe(1);
  });
});
