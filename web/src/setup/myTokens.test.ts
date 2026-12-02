import { describe, expect, it } from "vitest";
import type { TokenEntry } from "../app/api";
import type { MySetup } from "./api";
import { isFinished, listedToken, madeNowItem, splitMine } from "./myTokens";
import type { MineItem } from "./useMySetups";

const setup = (n: number, over: Partial<MySetup> = {}): MySetup => ({ romeNetwork: 7, romeToken: `0x${n.toString(16).padStart(40, "0")}`, adapter: `0x${(n + 100).toString(16).padStart(40, "0")}`, origin: { network: 0, token: `0x${(n + 200).toString(16).padStart(40, "0")}` }, name: `T${n}`, symbol: `T${n}`, decimals: 18, state: "pending", left: ["finish"], ...over });
const item = (s: MySetup, lane: "evm" | "solana" = "evm"): MineItem => ({ lane, setup: s });
const done: Partial<MySetup> = { state: "set_up", left: [] };

describe("the wallets' tokens", () => {
  it("a token is finished when it is set up with nothing left; a set-up one with its name left, and a begun one, are not", () => {
    expect(isFinished(setup(1, done))).toBe(true);
    expect(isFinished(setup(1, { state: "set_up", left: ["metadata"] }))).toBe(false);
    expect(isFinished(setup(1, { state: "pending", left: [] }))).toBe(false);
    expect(isFinished(setup(1))).toBe(false);
  });
  it("splits into the setups to finish and the tokens set up, each in the order the API gave", () => {
    const a = item(setup(1)), b = item(setup(2, done)), c = item(setup(3, { state: "set_up", left: ["metadata"] })), d = item(setup(4, done), "solana");
    const { unfinished, finished } = splitMine([a, b, c, d], []);
    expect(unfinished.map((x) => x.setup.symbol)).toEqual(["T1", "T3"]);
    expect(finished.map((x) => x.setup.symbol)).toEqual(["T2", "T4"]);
  });
  it("a token finished in this visit comes first and wins over what the API still says of it (pending, or not yet listed)", () => {
    const stale = item(setup(1));
    const other = item(setup(2, done));
    const now = item(setup(1, done));
    const { unfinished, finished } = splitMine([stale, other], [now]);
    expect(unfinished).toEqual([]);
    expect(finished).toEqual([now, other]);
    expect(splitMine([item(setup(1, done))], [now]).finished).toEqual([now]);
  });
  it("finds the token in the page's list by its adapter, else by where it was born", () => {
    const m = setup(5);
    const byAdapter = { adapter: m.adapter, originNetwork: 9, originToken: "0x1" } as TokenEntry;
    const byOrigin = { originNetwork: 0, originToken: m.origin.token.toUpperCase().replace("0X", "0x") } as TokenEntry;
    expect(listedToken([byOrigin, byAdapter], m)).toBe(byAdapter);
    expect(listedToken([byOrigin], { ...m, adapter: undefined })).toBe(byOrigin);
    expect(listedToken([byOrigin], m)).toBeUndefined();
    expect(listedToken(null, m)).toBeUndefined();
  });
});

describe("a token set up in this visit", () => {
  const run = (over: object = {}) => ({ lane: "evm" as const, chain: { networkId: 7 }, found: { address: "0xaa", name: "Token", symbol: "TKN", decimals: 18 }, origin: { network: 0, token: "0xbb" }, ...over }) as Parameters<typeof madeNowItem>[0];
  it("stays a no-copy row when its steps were asked by the origin, so the row is asked by the origin again, and wins over the API's row", () => {
    const made = madeNowItem(run({ byOrigin: true }), "0xcc");
    expect(made).toEqual({ lane: "evm", setup: { romeNetwork: 7, romeToken: "0xaa", adapter: "0xcc", origin: { network: 0, token: "0xbb" }, name: "Token", symbol: "TKN", decimals: 18, state: "set_up", left: [], noCopy: true } });
    const api = item(setup(1, { romeNetwork: 7, romeToken: "0xaa", noCopy: true }));
    expect(splitMine([api], [made]).finished).toEqual([made]);
  });
  it("is a plain row when the token had a copy on Rome", () => {
    expect(madeNowItem(run(), "0xcc").setup).not.toHaveProperty("noCopy");
  });
});
