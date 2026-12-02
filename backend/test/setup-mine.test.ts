// The setups a wallet began and did not finish (GET /v1/setup/mine), for the setup page to resume: read from the saved Begun events and the factory, for an EVM wallet and for a Solana wallet (its Rome address).
import { describe, expect, it } from "vitest";
import { createCache } from "../src/db/cache.js";
import { relayGaveUpMarks } from "../src/db/relaygaveup.js";
import { fakeRedis } from "./api-helpers.js";
import { chainWith, setupRequester, tok } from "./requester-helpers.js";
import { EVM_WALLET, SOLANA_ROME_ADDRESS, SOLANA_WALLET } from "./routes-helpers.js";

const OTHER_WALLET = "0x00000000000000000000000000000000000000c2" as const;
const PENDING = tok(3, { state: "pending" });
const NAMED = tok(4, { state: "pending", metadataMade: true });
const DONE = tok(5, { state: "mapped" });
const OWNER_BEGUN = tok(6, { state: "pending", override: true });
const OTHER_ONES = tok(7, { state: "pending" });
const NEW = tok(8, { state: "none", claimed: true });
const mine = (wallet: string, extra: Record<string, string> = {}) => `/v1/setup/mine?${new URLSearchParams({ wallet, ...extra })}`;
const build = (env: Record<string, string> = {}) => {
  const c = chainWith([PENDING, NAMED, DONE, OWNER_BEGUN, OTHER_ONES, NEW], [
    { block: 100, tok: PENDING, caller: EVM_WALLET },
    { block: 110, tok: NAMED, caller: EVM_WALLET },
    { block: 120, tok: DONE, caller: EVM_WALLET },
    { block: 130, tok: OWNER_BEGUN, caller: EVM_WALLET },
    { block: 140, tok: OTHER_ONES, caller: OTHER_WALLET },
  ]);
  return setupRequester(c, { env });
};
const ready = async (env: Record<string, string> = {}) => { const api = build(env); await api.warm(); return api; };

describe("GET /v1/setup/mine", () => {
  it("lists the tokens an EVM wallet set up, newest first: the finished one (nothing left), the unfinished with what is left, and leaves out one the owner began and another wallet's", async () => {
    const res = await (await ready()).get(mine(EVM_WALLET));
    expect(res.status).toBe(200);
    expect(res.body.setups.map((s: { symbol: string }) => s.symbol)).toEqual(["TK5", "TK4", "TK3"]);
    expect(res.body.setups[0]).toEqual({ romeNetwork: 7, romeToken: DONE.wrapper, adapter: DONE.adapter, origin: expect.objectContaining({ network: 0 }), name: "Token 5", symbol: "TK5", decimals: 18, state: "set_up", left: [] });
    expect(res.body.setups[1]).toEqual({ romeNetwork: 7, romeToken: NAMED.wrapper, adapter: NAMED.adapter, origin: expect.objectContaining({ network: 0 }), name: "Token 4", symbol: "TK4", decimals: 18, state: "pending", left: ["finish"] });
    expect(res.body.setups[1].origin.token).toBe(NAMED.origin);
    expect(res.body.setups[2].left).toEqual(["metadata", "finish"]);
  });

  it("lists a setup begun from the origin with no copy on Rome (factory v8: no first claim), resolved by the Begun event's origin: the proxy address, the adapter's name, symbol and decimals, the steps left, and finished once the factory maps it", async () => {
    const begun = tok(1, { state: "pending", claimed: false });
    const named = tok(2, { state: "pending", claimed: false, metadataMade: true });
    const done = tok("b", { state: "mapped", claimed: false });
    const c = chainWith([begun, named, done], [
      { block: 100, tok: begun, caller: EVM_WALLET },
      { block: 110, tok: named, caller: EVM_WALLET },
      { block: 120, tok: done, caller: EVM_WALLET },
    ]);
    const api = setupRequester(c);
    await api.warm();
    const got = (await api.get(mine(EVM_WALLET))).body.setups;
    expect(got.map((s: { symbol: string }) => s.symbol)).toEqual(["TKb", "TK2", "TK1"]);
    expect(got[0]).toEqual({ romeNetwork: 7, romeToken: done.wrapper, adapter: done.adapter, origin: got[0].origin, name: "Token b", symbol: "TKb", decimals: 18, state: "set_up", left: [], noCopy: true });
    expect(got[0].origin).toEqual(expect.objectContaining({ network: 0 }));
    expect(got[0].origin.token).toBe(done.origin);
    expect(got[1]).toMatchObject({ romeToken: named.wrapper, adapter: named.adapter, state: "pending", left: ["finish"] });
    expect(got[2]).toMatchObject({ romeToken: begun.wrapper, adapter: begun.adapter, state: "pending", left: ["metadata", "finish"] });
    expect(got[2].origin.token).toBe(begun.origin);
  });

  it("lists a finished token only while the factory's mapped adapter is the one the wallet began: a token set up through another adapter is not the wallet's", async () => {
    const mine10 = tok("a", { state: "mapped" });
    const other = tok("c", { state: "mapped" });
    const c = chainWith([mine10, other], [
      { block: 100, tok: mine10, caller: EVM_WALLET },
      { block: 110, tok: { ...other, adapter: "0x00000000000000000000000000000000000000d0" }, caller: EVM_WALLET },
    ]);
    const api = setupRequester(c);
    await api.warm();
    const got = (await api.get(mine(EVM_WALLET))).body.setups;
    expect(got.map((s: { symbol: string }) => s.symbol)).toEqual(["TKa"]);
    expect(got[0]).toMatchObject({ state: "set_up", left: [] });
  });

  it("is each wallet's own: another wallet sees only what it began, and a wallet that began none gets an empty list", async () => {
    const api = await ready();
    expect((await api.get(mine(OTHER_WALLET))).body.setups.map((s: { symbol: string }) => s.symbol)).toEqual(["TK7"]);
    expect((await api.get(mine("0x00000000000000000000000000000000000000c3"))).body).toEqual({ setups: [] });
  });

  it("lists a setup only for the wallet that began the adapter now pending: when that one is gone and another wallet began another adapter for the token, the first wallet's list is empty and the second's has it", async () => {
    const pending = tok(9, { state: "pending" });
    const goneAdapter = "0x00000000000000000000000000000000000000d0" as const;
    const c = chainWith([pending], [
      { block: 100, tok: { ...pending, adapter: goneAdapter }, caller: EVM_WALLET },
      { block: 110, tok: pending, caller: OTHER_WALLET },
    ]);
    const api = setupRequester(c);
    await api.warm();
    expect((await api.get(mine(EVM_WALLET))).body).toEqual({ setups: [] });
    expect((await api.get(mine(OTHER_WALLET))).body.setups.map((s: { symbol: string }) => s.symbol)).toEqual(["TK9"]);
  });

  it("finds a Solana wallet's setups by its Rome address; with the setup by Solgate off a begun setup is listed for it with no steps and the reason evm_wallet (only an EVM wallet can finish it)", async () => {
    const c = chainWith([PENDING], [{ block: 100, tok: PENDING, caller: SOLANA_ROME_ADDRESS }]);
    const api = setupRequester(c);
    await api.warm();
    const off = await api.get(mine(SOLANA_WALLET));
    expect(off.body.setups).toEqual([expect.objectContaining({ symbol: "TK3", state: "pending", left: [], reason: "evm_wallet" })]);
    const on = setupRequester(c, { env: { SETUP_BY_SOLGATE: "true" } });
    await on.warm();
    expect((await on.get(mine(SOLANA_WALLET))).body.setups).toEqual([expect.objectContaining({ symbol: "TK3", left: ["metadata", "finish"] })]);
    expect(JSON.stringify((await on.get(mine(SOLANA_WALLET))).body)).not.toContain("evm_wallet");
  });

  it("lists a token a Solana wallet finished setting up (begun by its Rome address) as set_up with nothing left, with the setup by Solgate off", async () => {
    const c = chainWith([DONE], [{ block: 100, tok: DONE, caller: SOLANA_ROME_ADDRESS }]);
    const api = setupRequester(c);
    await api.warm();
    expect((await api.get(mine(SOLANA_WALLET))).body.setups).toEqual([expect.objectContaining({ symbol: "TK5", state: "set_up", left: [] })]);
    expect((await api.get(mine(EVM_WALLET))).body).toEqual({ setups: [] });
  });

  it("with the Solana setup relay on (SETUP_BY_SOLGATE off) a Solana wallet's begun setup is listed with the finish (Solgate's) and the name left, no reason; off, or with the fee not covering the finish, it is evm_wallet as before", async () => {
    const c = chainWith([PENDING], [{ block: 100, tok: PENDING, caller: SOLANA_ROME_ADDRESS }]);
    const relay = setupRequester(c, { env: { AGGLAYER_SOLANA_SETUP_RELAY: "true" }, relayCovered: () => true });
    await relay.warm();
    const on = (await relay.get(mine(SOLANA_WALLET))).body.setups;
    expect(on).toEqual([expect.objectContaining({ symbol: "TK3", state: "pending", left: ["metadata", "finish"] })]);
    expect(JSON.stringify(on)).not.toContain("evm_wallet");
    for (const [env, covered] of [[{}, () => true], [{ AGGLAYER_SOLANA_SETUP_RELAY: "true" }, () => false]] as const) {
      const api = setupRequester(c, { env, relayCovered: covered });
      await api.warm();
      expect((await api.get(mine(SOLANA_WALLET))).body.setups).toEqual([expect.objectContaining({ symbol: "TK3", left: [], reason: "evm_wallet" })]);
    }
  });

  describe("with the Solana setup relay on and the worker's give-up kept", () => {
    const romeSteps = (wallet: "evm" | "solana") => `/v1/setup/steps?${new URLSearchParams({ romeNetwork: "7", romeToken: PENDING.wrapper, wallet })}`;
    const withMark = async (mark: boolean, caller: string = SOLANA_ROME_ADDRESS) => {
      const c = chainWith([PENDING], [{ block: 100, tok: PENDING, caller: caller as typeof EVM_WALLET }]);
      const cache = createCache(fakeRedis().redis as never);
      if (mark) await relayGaveUpMarks(cache, 7).mark(PENDING.adapter);
      const api = setupRequester(c, { env: { AGGLAYER_SOLANA_SETUP_RELAY: "true" }, relayCovered: () => true, cache });
      await api.warm();
      return api;
    };

    it("the steps asked by romeNetwork and romeToken: a Solana wallet has no steps and the reason evm_wallet, an EVM wallet is unchanged", async () => {
      const marked = await withMark(true);
      expect((await marked.get(romeSteps("solana"))).body).toMatchObject({ state: "pending", steps: [], reason: "evm_wallet" });
      expect((await marked.get(romeSteps("evm"))).body.steps.map((s: { id: string; by?: string }) => [s.id, s.by])).toEqual([["metadata", undefined], ["finish", undefined]]);
      // Without the mark the relay is still the finish's sender.
      const open = await withMark(false);
      expect((await open.get(romeSteps("solana"))).body.steps.map((s: { id: string; by?: string }) => [s.id, s.by])).toEqual([["metadata", undefined], ["finish", "solgate"]]);
    });

    it("the wallet's list (mine): a Solana wallet's setup has left [] and the reason evm_wallet, an EVM wallet's is unchanged", async () => {
      const marked = await withMark(true);
      expect((await marked.get(mine(SOLANA_WALLET))).body.setups).toEqual([expect.objectContaining({ symbol: "TK3", state: "pending", left: [], reason: "evm_wallet" })]);
      expect((await (await withMark(true, EVM_WALLET)).get(mine(EVM_WALLET))).body.setups).toEqual([expect.objectContaining({ symbol: "TK3", state: "pending", left: ["metadata", "finish"] })]);
      const open = await withMark(false);
      expect((await open.get(mine(SOLANA_WALLET))).body.setups).toEqual([expect.objectContaining({ symbol: "TK3", left: ["metadata", "finish"] })]);
    });
  });

  it("refuses a wallet that is neither an EVM address nor a Solana public key, and a Rome chain the API does not serve", async () => {
    const api = await ready();
    for (const wallet of ["", "0x12", "not a key", "0x00000000000000000000000000000000000000c1zz"]) expect((await api.get(mine(wallet))).status, wallet).toBe(400);
    expect((await api.get(`/v1/setup/mine`)).status).toBe(400);
    expect((await api.get(mine(EVM_WALLET, { romeNetwork: "99" }))).status).toBe(400);
    expect((await api.get(mine(EVM_WALLET, { romeNetwork: "7" }))).status).toBe(200);
  });
});
