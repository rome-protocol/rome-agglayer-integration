// My tokens in pages (GET /v1/setup/mine?wallet=&after=, AGGLAYER_LIST_PAGING): the position counts candidates before any chain read, the wallet's Begun entries one per origin newest first, then the earlier factories'; a page is the next 10 and reads only those.
import { zeroAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { createSetupSteps } from "../src/api/setupsteps.js";
import { createCache } from "../src/db/cache.js";
import type { BegunEntry } from "../src/routes/begun.js";
import { tokenKeyOf } from "../src/routes/foreign.js";
import { fakeRedis } from "./api-helpers.js";
import { chainWith, setupRequester, tok } from "./requester-helpers.js";
import { EVM_WALLET } from "./routes-helpers.js";

const A = (n: number, tag = 0) => `0x${tag.toString(16)}${n.toString(16).padStart(39, "0")}` as Hex;
const many = (count: number) => Array.from({ length: count }, (_, i) => tok(i + 1, { origin: A(i + 1, 0xe), adapter: A(i + 1, 0xd), wrapper: A(i + 1, 0xb), symbol: `T${i + 1}`, name: `Token ${i + 1}`, state: "pending" }));
const mine = (wallet: string, extra: Record<string, string> = {}) => `/v1/setup/mine?${new URLSearchParams({ wallet, ...extra })}`;
const symbols = (body: { setups: { symbol: string }[] }) => body.setups.map((s) => s.symbol);
const build = async (count: number, env: Record<string, string>) => {
  const tokens = many(count);
  const api = setupRequester(chainWith(tokens, tokens.map((t, i) => ({ block: 100 + i, tok: t, caller: EVM_WALLET }))), { env });
  await api.warm();
  return api;
};

describe("GET /v1/setup/mine with listPaging on", () => {
  const env = { AGGLAYER_LIST_PAGING: "true" };

  it("a wallet with 25 setups sees all of them, newest first, 10 a page, with the position of the next page and null at the end", async () => {
    const api = await build(25, env);
    const first = (await api.get(mine(EVM_WALLET))).body;
    expect(symbols(first)).toEqual(Array.from({ length: 10 }, (_, i) => `T${25 - i}`));
    expect(first.next).toBe(10);
    const second = (await api.get(mine(EVM_WALLET, { after: "10" }))).body;
    expect(symbols(second)).toEqual(Array.from({ length: 10 }, (_, i) => `T${15 - i}`));
    expect(second.next).toBe(20);
    const third = (await api.get(mine(EVM_WALLET, { after: "20" }))).body;
    expect(symbols(third)).toEqual(["T5", "T4", "T3", "T2", "T1"]);
    expect(third.next).toBeNull();
    expect(symbols((await api.get(mine(EVM_WALLET, { after: "30" }))).body)).toEqual([]);
  });

  it("a wallet with 11 setups sees the 11th on the second page, and one with 10 has no next page", async () => {
    const eleven = await build(11, env);
    expect((await eleven.get(mine(EVM_WALLET))).body.next).toBe(10);
    expect(symbols((await eleven.get(mine(EVM_WALLET, { after: "10" }))).body)).toEqual(["T1"]);
    expect((await (await build(10, env)).get(mine(EVM_WALLET))).body.next).toBeNull();
  });

  it("a page makes only its own candidates' chain reads", async () => {
    const tokens = many(25);
    const c = chainWith(tokens, tokens.map((t, i) => ({ block: 100 + i, tok: t, caller: EVM_WALLET })));
    const api = setupRequester(c, { env });
    await api.warm();
    await api.get(mine(EVM_WALLET));
    const one = c.evmCalls;
    await api.get(mine(EVM_WALLET, { after: "20" }));
    expect(c.evmCalls - one).toBeLessThan(one / 1.5);
  });

  it("refuses an after that is not a whole position, or is absurd", async () => {
    const api = await build(3, env);
    for (const after of ["-1", "1.5", "x", "", "1000001"]) expect((await api.get(mine(EVM_WALLET, { after }))).status, after).toBe(400);
    expect((await api.get(mine(EVM_WALLET, { after: "0" }))).status).toBe(200);
  });
});

describe("GET /v1/setup/mine with listPaging off", () => {
  it("is as it was: the newest 10 only, no next, and after is a 400", async () => {
    const api = await build(25, {});
    const body = (await api.get(mine(EVM_WALLET))).body;
    expect(symbols(body)).toEqual(Array.from({ length: 10 }, (_, i) => `T${25 - i}`));
    expect(body).not.toHaveProperty("next");
    expect((await api.get(mine(EVM_WALLET, { after: "10" }))).status).toBe(400);
  });
});

describe("with an earlier factory", () => {
  const FACT = A(0xf5);
  const OLD = A(0xf2);
  const BRIDGE = A(0xb1);
  const entry = (n: number, block: number): BegunEntry => ({ adapter: A(n, 0xd), network: 0, token: A(n, 0xe), caller: EVM_WALLET as Hex, block, index: 0 });
  /** The configured factory knows no adapter but those of `current` (its own entries read as left out unless named there); the earlier factory has bound every adapter. A token read from an adapter answers "Current", one read from its Rome token "Old". */
  const make = (own: BegunEntry[], earlierEntries: BegunEntry[], paging = true, current: BegunEntry[] = []) => {
    const bound = new Map(earlierEntries.map((e) => [tokenKeyOf(e.network, e.token), e.adapter]));
    const mapped = new Map(current.map((e) => [tokenKeyOf(e.network, e.token), e.adapter]));
    const read = async (_n: number, to: string, _abi: unknown, fn: string, args: readonly unknown[] = []): Promise<unknown> => {
      if (fn === "isAdapter") return to.toLowerCase() === OLD;
      if (fn === "adapterOf") return to.toLowerCase() === OLD ? (bound.get(args[0] as Hex) ?? zeroAddress) : to.toLowerCase() === FACT ? (mapped.get(args[0] as Hex) ?? zeroAddress) : zeroAddress;
      if (fn === "pending") return zeroAddress;
      if (fn === "pendingOverride" || fn === "setupFeePaid") return false;
      if (fn === "setupFeeUsdc") return 0n;
      if (fn === "computeTokenProxyAddress") return A(Number(BigInt(String(args[1])) & 0xffffn), 0xb);
      if (fn === "name") return to.startsWith("0xd") ? "Current" : "Old";
      if (fn === "symbol") return to.startsWith("0xd") ? "CUR" : "OLD";
      if (fn === "decimals") return 6;
      if (fn === "openSetup") return true;
      throw new Error(`unexpected ${fn}`);
    };
    return createSetupSteps({
      factory: FACT, romeChainId: 200010, romeNetworkId: 7, cache: createCache(fakeRedis().redis as never), read: read as never, romeBridge: async () => BRIDGE, paging,
      begun: { byCaller: async () => own },
      earlier: { byCaller: async () => earlierEntries.map((e) => ({ ...e, factory: OLD })) },
    });
  };
  const run = (api: ReturnType<typeof make>, after?: number) => api.mine("203.0.113.9", { wallet: EVM_WALLET, ...(after !== undefined && { after: String(after) }) });

  it("the position runs over the wallet's own entries first, then the earlier factory's: a page can end in the earlier ones, and each is listed once", async () => {
    // Four own entries (none readable: the configured factory knows nothing), then 8 earlier ones: with a page of 10 the first page holds 4 + 6, the second the last 2.
    const own = [1, 2, 3, 4].map((n) => entry(n, 200 - n));
    const earlier = [11, 12, 13, 14, 15, 16, 17, 18].map((n) => entry(n, 100 - n));
    const api = make(own, earlier);
    const first = await run(api);
    expect(first.setups).toHaveLength(6);
    expect(first.next).toBe(10);
    const second = await run(api, 10);
    expect(second.setups).toHaveLength(2);
    expect(second.next).toBeNull();
  });

  it("an origin begun twice on one factory is one candidate (the newest begin)", async () => {
    // The earlier factory binds the older begin's adapter A(99): only the newest begin (A(11)) is read, and it is left out; with no cut by origin the older begin would show as a row.
    const api = make([], [entry(11, 90), { ...entry(11, 80), adapter: A(99, 0xd) }]);
    const page = await run(api);
    expect(page.setups).toEqual([]);
    expect(page.next).toBeNull();
  });

  it("the wallet's own repeats of an origin do not count as positions: 11 Begun entries over 10 origins are 10 candidates, so there is no next page", async () => {
    const own = [...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => entry(n, 200 - n)), { ...entry(1, 50), adapter: A(99, 0xd) }];
    const api = make(own, []);
    const first = await run(api);
    expect(first.setups).toEqual([]);
    expect(first.next).toBeNull();
    expect((await run(api, 10)).next).toBeNull();
  });

  it("an origin begun on both factories shows once, as the configured factory's row, when it is readable there and bound on the earlier one on the same page", async () => {
    const X = entry(11, 200);
    // The configured factory has set X up with A(11); the earlier factory has also bound X, to A(77).
    const api = make([X], [{ ...entry(11, 100), adapter: A(77, 0xd) }, entry(12, 99)], true, [X]);
    const page = await run(api);
    const ofX = page.setups.filter((s) => s.origin.token === X.token);
    expect(ofX).toHaveLength(1);
    expect(ofX[0]).toMatchObject({ adapter: X.adapter, name: "Current", symbol: "CUR", state: "set_up" });
    // The other earlier origin is still listed (the filter drops only the repeat).
    expect(page.setups).toHaveLength(2);
    expect(page.next).toBeNull();
  });

  it("answers an empty page when the earlier factories cannot be read", async () => {
    const api = createSetupSteps({
      factory: FACT, romeChainId: 200010, romeNetworkId: 7, cache: createCache(fakeRedis().redis as never), read: (async () => { throw new Error("down"); }) as never, romeBridge: async () => BRIDGE, paging: true,
      begun: { byCaller: async () => [] }, earlier: { byCaller: async () => { throw new Error("the registry did not answer"); } },
    });
    expect(await run(api as never)).toEqual({ setups: [], next: null });
  });
});
