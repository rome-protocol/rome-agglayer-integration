// the requester's setup steps and costs ("Setting up a token Rome has not curated: the requester pays"), served only with the foreign-in app half on and the factory's open setup on.
import { encodeFunctionData, parseAbi, zeroAddress, type Hex } from "viem";
import { describe, expect, it } from "vitest";
import { createSetupSteps } from "../src/api/setupsteps.js";
import { createCache } from "../src/db/cache.js";
import { relayGaveUpMarks } from "../src/db/relaygaveup.js";
import { CallReverted, NoNode } from "../src/routes/reader.js";
import { fakeRedis } from "./api-helpers.js";
import { chainWith, FACTORY, gasStub, memoryRequesterLogos, setupRequester, tok, type Chain, type Tok } from "./requester-helpers.js";

const NEW = tok(1, { state: "none", claimed: false });
const CLAIMED = tok(2, { state: "none", claimed: true });
const PENDING = tok(3, { state: "pending" });
const DONE = tok(4, { state: "mapped" });
const q = (t: Tok, wallet = "evm", over: Record<string, string> = {}) => `/v1/setup/steps?${new URLSearchParams({ originNetwork: String(t.network), originToken: t.origin, wallet, ...over })}`;
const build = (over: Partial<Chain> = {}, env: Record<string, string> = {}) => {
  const c = chainWith([NEW, CLAIMED, PENDING, DONE], [], over);
  return { c, ...setupRequester(c, { env }) };
};
const ids = (steps: { id: string }[]) => steps.map((s) => s.id);

describe("the requester's setup steps and costs", () => {
  it("lists begin, metadata and finish with no first claim, whether or not the bridge has a copy of the token yet (factory v8: the attester reads the origin chain)", async () => {
    const res = await build().get(q(NEW));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ open: true, wallet: "evm", state: "new" });
    expect(ids(res.body.steps)).toEqual(["begin", "metadata", "finish"]);
    expect(ids((await build().get(q(CLAIMED))).body.steps)).toEqual(["begin", "metadata", "finish"]);
  });

  it("names the factory the steps call (the page signs its calls, and the logo's signature binds it), in lower case, with every open answer", async () => {
    for (const t of [NEW, PENDING, DONE]) expect((await build().get(q(t))).body.factory).toBe(FACTORY.toLowerCase());
  });

  it("gives an EVM wallet no figure for a step the proxy has not estimated (a Rome call's gas is the proxy's estimate, never a fixed number): the step is listed, with no cost and no SOL figure", async () => {
    const { steps, costsAre } = (await build().get(q(NEW))).body;
    expect(costsAre).toMatch(/estimate of that call/);
    expect(costsAre).not.toMatch(/Hadrian|Rubicon|measured/i);
    expect(steps).toEqual([{ id: "begin" }, { id: "metadata" }, { id: "finish" }]);
  });

  it("gives a Solana wallet's costs in SOL only, never Rome gas, with the setup by Solgate on: begin is paid by the wallet (the whole outlay, the 5,000-lamport transaction fee included), the name and the finish are Solgate's: its worker sends them and the setup fee covers them", async () => {
    const { steps } = (await build({}, { SETUP_BY_SOLGATE: "true" }).get(q(NEW, "solana"))).body;
    expect(steps).toEqual([
      { id: "begin", romeGasUsdc: "0" },
      { id: "metadata", romeGasUsdc: "0", by: "solgate" },
      { id: "finish", romeGasUsdc: "0", by: "solgate" },
    ]);
  });

  it("offers a Solana wallet no setup that needs the finish when the setup by Solgate is off: no steps and the reason evm_wallet, never a finish it cannot send (it is iterative; its one atomic transaction is turned away) and no cost for one", async () => {
    for (const t of [NEW, CLAIMED, PENDING]) {
      const res = await build().get(q(t, "solana"));
      expect(res.body, String(t.network)).toMatchObject({ open: true, wallet: "solana", steps: [], reason: "evm_wallet" });
      expect(JSON.stringify(res.body)).not.toContain("41_908_498");
      expect(JSON.stringify(res.body)).not.toContain("41908498");
      expect(JSON.stringify(res.body)).not.toContain("solgate");
      // the EVM wallet is offered the same setup, finish included (the call is open to anyone)
      expect(ids((await build().get(q(t, "evm"))).body.steps)).toContain("finish");
    }
  });


  it("tells the page the largest logo the API takes (AGGLAYER_LOGO_MAX_BYTES, default 256 KiB), on every open answer", async () => {
    expect((await build().get(q(NEW))).body.logoMaxBytes).toBe(262_144);
    expect((await build({}, { AGGLAYER_LOGO_MAX_BYTES: "131072" }).get(q(NEW, "solana"))).body.logoMaxBytes).toBe(131_072);
  });

  it("tells the page whether the API takes a requester's logo (the logo store is there), on every open answer, so the page hides its logo field when it does not", async () => {
    expect((await build().get(q(NEW))).body.logoUpload).toBe(false);
    const withStore = setupRequester(chainWith([NEW], []), { requesterLogoStore: memoryRequesterLogos().store });
    expect((await withStore.get(q(NEW))).body.logoUpload).toBe(true);
    expect((await withStore.get(q(NEW, "solana"))).body.logoUpload).toBe(true);
  });

  it("offers no logo upload with token details off, though the token JSON is served then: the upload stays a token-details feature", async () => {
    const off = setupRequester(chainWith([NEW], []), { env: { AGGLAYER_TOKEN_DETAILS: "false" }, requesterLogoStore: memoryRequesterLogos().store });
    expect((await off.get(q(NEW))).body.logoUpload).toBe(false);
  });

  it("reads the setup fee from the factory: setupFeeUsdc for an EVM wallet, setupFeeLamports for a Solana wallet, on begin only, and none for a token that has paid it", async () => {
    const fees = { feeUsdc: 10_000_000_000_000_000n, feeLamports: 10_000n };
    const feeOf = (r: { body: { steps: { id: string; fee?: unknown }[] } }) => r.body.steps.find((s) => s.id === "begin")?.fee;
    expect(feeOf(await build(fees).get(q(NEW)))).toEqual({ coin: "USDC", amount: "10000000000000000" });
    expect(feeOf(await build(fees, { SETUP_BY_SOLGATE: "true" }).get(q(NEW, "solana")))).toEqual({ coin: "SOL", amount: "10000" });
    const all = (await build(fees).get(q(NEW))).body.steps as { id: string; fee?: unknown }[];
    expect(all.filter((s) => s.fee).map((s) => s.id)).toEqual(["begin"]);
    expect(feeOf(await build().get(q(NEW)))).toBeUndefined();
    const paid = chainWith([tok(1, { state: "none", claimed: true, paid: true })], [], fees);
    expect(feeOf(await setupRequester(paid).get(q(NEW)))).toBeUndefined();
  });

  it("says what is left for a setup pending: finish only once its metadata is made, nothing the requester can do for one the owner began", async () => {
    const made = tok(5, { state: "pending", metadataMade: true });
    const owned = tok(6, { state: "pending", override: true });
    const api = setupRequester(chainWith([made, owned], []));
    expect(ids((await api.get(q(made))).body.steps)).toEqual(["finish"]);
    const res = (await api.get(q(owned))).body;
    expect(res).toMatchObject({ open: true, state: "pending", adapter: owned.adapter, steps: [] });
  });

  it("says what is left for a token with a setup pending (metadata, finish; its adapter named) and nothing for one that is set up", async () => {
    const pending = (await build().get(q(PENDING))).body;
    expect(pending).toMatchObject({ open: true, state: "pending", adapter: PENDING.adapter });
    expect(ids(pending.steps)).toEqual(["metadata", "finish"]);
    const done = (await build().get(q(DONE))).body;
    expect(done).toMatchObject({ open: true, state: "set_up", adapter: DONE.adapter, steps: [] });
  });

  it("gives no steps while the factory's open setup is off (the testnet's factory today)", async () => {
    const res = await build({ open: false }).get(q(NEW));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ open: false, steps: [] });
  });

  it("a factory that does not answer is a 503 the page can retry, never 'closed' (and nothing is kept)", async () => {
    const res = await build({ factoryDown: true }).get(q(NEW));
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ error: "upstream_unavailable" });
  });

  it("is not served with the foreign-in app half off, or with no factory set", async () => {
    expect((await build({}, { AGGLAYER_FOREIGN_SPL_ENABLED: "false" }).raw(q(NEW))).statusCode).toBe(404);
    const none = setupRequester(chainWith([NEW], []), { env: { AGGLAYER_SPL_ADAPTER_FACTORY: "", AGGLAYER_SPL_ADAPTER_FACTORY_BLOCK: "", AGGLAYER_ASSET_BOOK: "true" } });
    expect((await none.raw(q(NEW))).statusCode).toBe(404);
    // It does not depend on token details: it is the foreign-in half's route.
    expect((await build({}, { AGGLAYER_TOKEN_DETAILS: "false" }).get(q(NEW))).status).toBe(200);
  });

  it("refuses a request that names no token or wallet, ETH (Rome sets it up itself) or a bad address", async () => {
    const api = build();
    for (const url of [q(NEW, "evm", { wallet: "ledger" }), q(NEW, "evm", { originToken: "0x12" }), q(NEW, "evm", { originToken: zeroAddress }), q(NEW, "evm", { originNetwork: "-1" }), q(NEW, "evm", { originNetwork: "x" }), "/v1/setup/steps"]) {
      const res = await api.get(url);
      expect(res.status, url).toBe(400);
    }
  });

  it("is not kept by a browser and is rate limited", async () => {
    const api = build();
    expect((await api.raw(q(NEW))).headers["cache-control"]).toBe("no-store");
    const codes: number[] = [];
    for (let i = 0; i < 62; i++) codes.push((await api.raw(q(NEW))).statusCode);
    expect(codes.slice(-2)).toEqual([429, 429]);
  });
});

// The same steps asked for by a token's address on Rome (`romeToken`): the page's Add a token, the tab for a token on a Rome chain. The API is asked by that Rome chain's network id (`romeNetwork`, one of the Rome chains the API serves; nothing here names a chain), resolves the address to its origin at the bridge, reads Rome's name, symbol and decimals itself, says whether the token can be set up, and leaves the first claim out (the token is already on Rome).
const NATIVE = "0x00000000000000000000000000000000000000c9";
const WETH = "0x00000000000000000000000000000000000000c8";
const GONE = "0x00000000000000000000000000000000000000c7";
const SPL_WRAPPER = "0x00000000000000000000000000000000000000c5";
const ODD = "0x00000000000000000000000000000000000000c4";
const OTHER_WRAPPER = "0x00000000000000000000000000000000000000c6";
// The Rome chain this API serves is network 7 in the test settings (AGGLAYER_ROME_NETWORK_ID); every ask names it.
const ROME_NET = 7;
const rome = (address: string, wallet = "evm", romeNetwork: string | null = String(ROME_NET)) => `/v1/setup/steps?${new URLSearchParams({ romeToken: address, wallet, ...(romeNetwork !== null && { romeNetwork }) })}`;
const roomy = (extra: Partial<Chain> = {}, env?: Record<string, string>) => {
  const OWNED = tok(5, { state: "pending", override: true });
  const MAPPED_ELSEWHERE = tok(7, { state: "none", claimed: true, other: OTHER_WRAPPER });
  const SIX = tok(8, { state: "none", claimed: true, decimals: 6, name: "Six Coin", symbol: "SIX" });
  // A token never claimed has no copy on Rome yet: the address its copy will have holds no token.
  const UNCLAIMED = tok(9, { state: "none", claimed: false });
  const WRONG_SYMBOL = tok("a", { state: "pending", begunWith: { symbol: "TKX" } });
  const WRONG_NAME = tok("b", { state: "pending", begunWith: { name: "Other name" } });
  const WRONG_DECIMALS = tok("c", { state: "pending", begunWith: { decimals: 6 } });
  const OWNED_WRONG = tok("d", { state: "pending", override: true, begunWith: { symbol: "TKX" } });
  const c = chainWith([NEW, CLAIMED, PENDING, DONE, OWNED, MAPPED_ELSEWHERE, SIX, UNCLAIMED, WRONG_SYMBOL, WRONG_NAME, WRONG_DECIMALS, OWNED_WRONG], [], { natives: [{ address: NATIVE, name: "Native Coin", symbol: "NAT", decimals: 9 }, { address: SPL_WRAPPER, name: "Wrapped Coin", symbol: "WRP", decimals: 9, mint: "So11111111111111111111111111111111111111112" }], notTokens: [GONE, UNCLAIMED.wrapper], weth: WETH, ...extra });
  return { c, OWNED, MAPPED_ELSEWHERE, SIX, UNCLAIMED, WRONG_SYMBOL, WRONG_NAME, WRONG_DECIMALS, OWNED_WRONG, ...setupRequester(c, env ? { env } : {}) };
};

describe("the setup steps asked for by a Rome token address", () => {
  it("answers eligible for a token the bridge copied and Rome has not set up: its origin, Rome's own name, symbol and decimals, and begin, metadata, finish with no first claim", async () => {
    const res = await roomy().get(rome(CLAIMED.wrapper));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      open: true, wallet: "evm", state: "eligible", factory: FACTORY.toLowerCase(), romeNetwork: ROME_NET, romeToken: CLAIMED.wrapper,
      origin: { network: CLAIMED.network, token: CLAIMED.origin }, meta: { name: "Token 2", symbol: "TK2", decimals: 18 },
    });
    expect(ids(res.body.steps)).toEqual(["begin", "metadata", "finish"]);
    expect(res.body.steps).toEqual((await build().get(q(CLAIMED))).body.steps);
  });

  it("reads the decimals and the names from Rome's token, not from anything the page sends", async () => {
    const { SIX, get } = roomy();
    const res = await get(rome(SIX.wrapper.toUpperCase().replace("0X", "0x")));
    expect(res.body).toMatchObject({ state: "eligible", romeToken: SIX.wrapper, origin: { token: SIX.origin }, meta: { name: "Six Coin", symbol: "SIX", decimals: 6 } });
  });

  it("gives a Solana wallet the SOL fee on begin and the Solana costs, and an EVM wallet the USDC fee", async () => {
    const fees = { feeUsdc: 10_000_000_000_000_000n, feeLamports: 10_000n };
    const api = roomy(fees, { SETUP_BY_SOLGATE: "true" });
    const evm = (await api.get(rome(CLAIMED.wrapper))).body.steps;
    const sol = (await api.get(rome(CLAIMED.wrapper, "solana"))).body;
    expect(evm.find((s: { id: string }) => s.id === "begin").fee).toEqual({ coin: "USDC", amount: "10000000000000000" });
    expect(sol).toMatchObject({ wallet: "solana", state: "eligible" });
    expect(sol.steps.find((s: { id: string }) => s.id === "begin")).toEqual({ id: "begin", romeGasUsdc: "0", fee: { coin: "SOL", amount: "10000" } });
    expect(ids(sol.steps)).toEqual(["begin", "metadata", "finish"]);
    // with the setup by Solgate off the same ask has no steps: a Solana wallet cannot send the finish
    expect((await roomy(fees).get(rome(CLAIMED.wrapper, "solana"))).body).toMatchObject({ state: "eligible", steps: [], reason: "evm_wallet" });
  });

  it("answers pending for a setup begun and not finished: what is left, and the adapter; nothing the requester can do for one the owner began", async () => {
    const api = roomy();
    const res = (await api.get(rome(PENDING.wrapper))).body;
    expect(res).toMatchObject({ open: true, state: "pending", adapter: PENDING.adapter, origin: { token: PENDING.origin }, meta: { symbol: "TK3" } });
    expect(ids(res.steps)).toEqual(["metadata", "finish"]);
    expect((await api.get(rome(api.OWNED.wrapper))).body).toMatchObject({ state: "pending", adapter: api.OWNED.adapter, steps: [] });
  });

  it("answers pending with no steps, and says why, for a setup begun with values other than the token's own (name, symbol or decimals): begin did not check them, finish would refuse, so no gas is spent on metadata and finish", async () => {
    const api = roomy();
    for (const t of [api.WRONG_SYMBOL, api.WRONG_NAME, api.WRONG_DECIMALS]) {
      expect((await api.get(rome(t.wrapper))).body, t.adapter).toMatchObject({ open: true, state: "pending", reason: "pending_mismatch", adapter: t.adapter, origin: { token: t.origin }, steps: [] });
    }
    // The owner's setup skips the check at finish: it stays the owner's, with no reason given.
    const owned = (await api.get(rome(api.OWNED_WRONG.wrapper))).body;
    expect(owned).toMatchObject({ state: "pending", adapter: api.OWNED_WRONG.adapter, steps: [] });
    expect(owned.reason).toBeUndefined();
  });

  it("answers set_up with the adapter and no steps, whether the address is the bridge's default copy or the adapter itself", async () => {
    const api = roomy();
    for (const a of [DONE.wrapper, DONE.adapter]) expect((await api.get(rome(a))).body).toMatchObject({ open: true, state: "set_up", adapter: DONE.adapter, origin: { token: DONE.origin }, steps: [] });
  });

  it("answers owner_only for a Rome-native token and for a token the bridge maps to another wrapper: Rome's help is needed, no steps", async () => {
    const api = roomy();
    const native = (await api.get(rome(NATIVE))).body;
    expect(native).toMatchObject({ open: true, state: "owner_only", reason: "rome_native", meta: { name: "Native Coin", symbol: "NAT", decimals: 9 }, steps: [] });
    expect(native.origin).toBeUndefined();
    const other = (await api.get(rome(api.MAPPED_ELSEWHERE.wrapper))).body;
    expect(other).toMatchObject({ open: true, state: "owner_only", reason: "other_wrapper", origin: { token: api.MAPPED_ELSEWHERE.origin }, steps: [] });
  });

  it("answers a token asked for by the Rome chain's own network id and its address (originNetwork = the Rome chain) as the romeNetwork form does: owner_only, rome_native, no steps, never open steps the factory refuses (InvalidOrigin)", async () => {
    const api = roomy();
    const asked = await api.get(`/v1/setup/steps?${new URLSearchParams({ originNetwork: String(ROME_NET), originToken: NATIVE, wallet: "evm" })}`);
    expect(asked.status).toBe(200);
    expect(asked.body).toMatchObject({ open: true, state: "owner_only", reason: "rome_native", romeNetwork: ROME_NET, romeToken: NATIVE, meta: { symbol: "NAT" }, steps: [] });
    expect(asked.body).toEqual((await api.get(rome(NATIVE))).body);
    const sol = await api.get(`/v1/setup/steps?${new URLSearchParams({ originNetwork: String(ROME_NET), originToken: NATIVE, wallet: "solana" })}`);
    expect(sol.body).toMatchObject({ state: "owner_only", reason: "rome_native", steps: [] });
    // A Rome chain's wrapper of an SPL mint stays what the romeNetwork form says: on Solana already.
    const wrapper = await api.get(`/v1/setup/steps?${new URLSearchParams({ originNetwork: String(ROME_NET), originToken: SPL_WRAPPER, wallet: "evm" })}`);
    expect(wrapper.body).toMatchObject({ state: "not_eligible", reason: "solana_token", steps: [] });
  });

  it("answers not_eligible for Rome's wrapper of an SPL mint (a token born on Solana, or the wrapper of a token already set up): it is on Solana already", async () => {
    const res = (await roomy().get(rome(SPL_WRAPPER))).body;
    expect(res).toMatchObject({ open: true, state: "not_eligible", reason: "solana_token", meta: { symbol: "WRP" }, steps: [] });
    expect(res.origin).toBeUndefined();
  });

  it("answers not_eligible, not an outage, for an address whose name does not read as text (an old token that answers a bytes32 name)", async () => {
    const api = roomy();
    api.c.natives.push({ address: ODD, name: "x", symbol: "X", decimals: 1, oddName: true });
    expect((await api.get(rome(ODD))).body).toMatchObject({ open: true, state: "not_eligible", reason: "not_a_token", steps: [] });
  });

  it("answers not_eligible for an address with no token behind it (including a copy the first claim has not made yet) and for Rome's ETH token", async () => {
    const api = roomy();
    for (const [a, reason] of [[GONE, "not_a_token"], [api.UNCLAIMED.wrapper, "not_a_token"], [WETH, "eth"]] as const) {
      const res = (await api.get(rome(a))).body;
      expect(res, a).toMatchObject({ open: true, state: "not_eligible", reason, steps: [] });
    }
  });

  it("says no copy is made yet when the bridge knows the address but maps its token to nothing (the factory's begin would refuse it too)", async () => {
    const odd = tok(6, { state: "none", claimed: true, other: zeroAddress });
    const api = setupRequester(chainWith([odd], []));
    expect((await api.get(rome(odd.wrapper))).body).toMatchObject({ open: true, state: "not_eligible", reason: "not_claimed", origin: { token: odd.origin }, steps: [] });
  });

  it("gives no steps while the factory's open setup is off, and a 503 when the factory does not answer", async () => {
    expect((await roomy({ open: false }).get(rome(CLAIMED.wrapper))).body).toEqual({ open: false, steps: [] });
    const down = await roomy({ factoryDown: true }).get(rome(CLAIMED.wrapper));
    expect([down.status, down.body.error]).toEqual([503, "upstream_unavailable"]);
  });

  it("refuses a bad address, the zero address, a missing wallet, and a request that gives both a Rome token and an origin pair", async () => {
    const api = roomy();
    for (const url of [rome("0x12"), rome(zeroAddress), rome(CLAIMED.wrapper, "ledger"), `/v1/setup/steps?romeNetwork=${ROME_NET}&romeToken=${CLAIMED.wrapper}`, rome(CLAIMED.wrapper, "evm", null), rome(CLAIMED.wrapper, "evm", "x"), rome(CLAIMED.wrapper, "evm", "-7"), rome(CLAIMED.wrapper, "evm", "4294967296"), `${rome(CLAIMED.wrapper)}&originNetwork=0&originToken=${CLAIMED.origin}`, `/v1/setup/steps?romeNetwork=${ROME_NET}&wallet=evm`, `/v1/setup/steps?romeNetwork=${ROME_NET + 5}&originNetwork=0&originToken=${CLAIMED.origin}&wallet=evm`]) {
      expect((await api.get(url)).status, url).toBe(400);
    }
  });

  it("is asked by a Rome chain's network id: it refuses a network that is not a Rome chain this API serves (Ethereum 0, another chain's id) before reading anything, and names no chain in any answer", async () => {
    const api = roomy();
    const calls = api.c.evmCalls;
    for (const net of ["0", "1", String(ROME_NET + 1)]) {
      const res = await api.get(rome(CLAIMED.wrapper, "evm", net));
      expect(res.status, net).toBe(400);
      expect(res.body.error, net).toBe("unknown_chain");
    }
    expect(api.c.evmCalls).toBe(calls);
    const all = JSON.stringify([(await api.get(rome(CLAIMED.wrapper))).body, (await api.get(rome(NATIVE, "solana"))).body, (await api.get(rome(WETH))).body]);
    expect(all).not.toMatch(/Hadrian|Rubicon/);
  });

  it("serves whichever Rome chain its config names: with two Rome chains, each API answers by its own network id, reads only that chain and refuses the other's", async () => {
    const SECOND = 12;
    const apis = [[roomy(), ROME_NET, SECOND], [roomy({}, { AGGLAYER_ROME_NETWORK_ID: String(SECOND), ROME_CHAIN_ID: "300001" }), SECOND, ROME_NET]] as const;
    for (const [api, mine, other] of apis) {
      expect((await api.get(rome(CLAIMED.wrapper, "evm", String(other)))).body.error, `${mine} asked for ${other}`).toBe("unknown_chain");
      api.c.evmNetworks.length = 0;
      for (const wallet of ["evm", "solana"]) {
        expect((await api.get(rome(CLAIMED.wrapper, wallet, String(mine)))).body, `${mine} ${wallet}`).toMatchObject({ open: true, state: "eligible", wallet, romeNetwork: mine, romeToken: CLAIMED.wrapper, origin: { network: CLAIMED.network, token: CLAIMED.origin }, meta: { symbol: "TK2" } });
      }
      expect(new Set(api.c.evmNetworks), `${mine}`).toEqual(new Set([mine]));
    }
  });

  it("keeps each answer for a short time: a second ask reads no chain and scans no log, and the origin-pair question still works beside it", async () => {
    const api = roomy();
    expect((await api.get(rome(CLAIMED.wrapper))).body).toMatchObject({ state: "eligible" });
    const [calls, logs] = [api.c.evmCalls, api.c.logCalls];
    await api.get(rome(CLAIMED.wrapper));
    expect([api.c.evmCalls, api.c.logCalls]).toEqual([calls, logs]);
    expect((await api.get(q(CLAIMED))).body).toMatchObject({ state: "new" });
  });
});

// The Rome gas of an EVM payer's steps is quoted live: the gas each call takes (Rome's gas is the lamports the proxy spends, so it holds while the price moves) times the Rome chain's gas price now. Finish's gas is the factory's
// finish estimated from the requester once a setup is begun, else as measured. A Solana payer pays in SOL only, so no Rome gas is ever quoted to one.
const GWEI = 1_000_000_000n;
const FINISH = parseAbi(["function finish(uint32 originNetwork, address originToken) returns (address)"]);
const REQUESTER = "0x00000000000000000000000000000000000000a9";
const costOf = (r: { body: { steps: { id: string; romeGasUsdc?: string }[] } }, id: string) => r.body.steps.find((x) => x.id === id)!.romeGasUsdc;
const live = (gas: ReturnType<typeof gasStub>, tokens: Tok[] = [NEW, CLAIMED, PENDING, DONE]) => ({ gas, ...setupRequester(chainWith(tokens, []), { gas }) });
const SOLANA_KEY = "11111111111111111111111111111112";

describe("a wallet's step costs are the proxy's estimate of that call", () => {
  it("prices Finish from the estimate of the factory's finish from the requester once a setup is begun (it needs only the pending adapter), at the gas price now, with no floor", async () => {
    const made = tok(5, { state: "pending", metadataMade: true });
    const begun = tok(6, { state: "pending" });
    const gas = gasStub({ price: 100n * GWEI, estimate: 50_000_000n });
    const api = live(gas, [made, begun]);
    const res = await api.get(q(made, "evm", { from: REQUESTER.toUpperCase().replace("0X", "0x") }));
    expect(ids(res.body.steps)).toEqual(["finish"]);
    expect(costOf(res, "finish")).toBe("5");
    expect(res.body.costsAre).toMatch(/estimate of that call/);
    expect(gas.estimates).toEqual([{ networkId: 7, to: FACTORY, data: encodeFunctionData({ abi: FINISH, functionName: "finish", args: [made.network, made.origin] }), from: REQUESTER }]);
    // Begun, metadata not yet made: both are estimated and priced from their own estimates.
    const next = await api.get(q(begun, "evm", { from: REQUESTER }));
    expect(ids(next.body.steps)).toEqual(["metadata", "finish"]);
    expect(costOf(next, "finish")).toBe("5");
    expect(costOf(next, "metadata")).toBe("5");
    expect(gas.estimates).toHaveLength(3);
  });

  it("follows the call: an estimate under the old measured gas is believed (a call that allocates nothing costs about 10,001), so there is no floor", async () => {
    const made = tok(5, { state: "pending", metadataMade: true });
    const api = live(gasStub({ price: 100n * GWEI, estimate: 1_000_000n }), [made]);
    expect(costOf(await api.get(q(made, "evm", { from: REQUESTER })), "finish")).toBe("0.1");
  });

  it("prices Rome's 21,000 answer like any estimate (the floor of an emulation that succeeded: it saw no new account), and gives no figure for an error answer", async () => {
    const made = tok(5, { state: "pending", metadataMade: true });
    const floor = await live(gasStub({ price: 100n * GWEI, estimate: 21_000n }), [made]).get(q(made, "evm", { from: REQUESTER }));
    expect(costOf(floor, "finish")).toBe("0.0021");
    const failed = await live(gasStub({ price: 100n * GWEI }), [made]).get(q(made, "evm", { from: REQUESTER }));
    expect(failed.body.steps).toEqual([{ id: "finish" }]);
  });

  it("asks for no estimate when there is nothing it can run on: no requester address, a setup the owner began, a Solana wallet with no public key; and never before a call can be built", async () => {
    const owned = tok(6, { state: "pending", override: true });
    const made = tok(7, { state: "pending", metadataMade: true });
    const gas = gasStub({ price: 100n * GWEI, estimate: 50_000_000n });
    const api = live(gas, [NEW, owned, made]);
    await api.get(q(NEW, "evm", { from: REQUESTER }));
    await api.get(q(owned, "evm", { from: REQUESTER }));
    await api.get(q(made));
    await api.get(q(made, "solana", { from: REQUESTER }));
    await api.get(q(made, "solana"));
    expect(gas.estimates).toEqual([]);
  });

  it("gives no figure when the chain's gas price cannot be read, and never fails the steps", async () => {
    const made = tok(5, { state: "pending", metadataMade: true });
    const res = await live(gasStub({ estimate: 50_000_000n }), [made]).get(q(made, "evm", { from: REQUESTER }));
    expect(res.status).toBe(200);
    expect(res.body.steps).toEqual([{ id: "finish" }]);
  });

  it("prices a Solana wallet's metadata in lamports from the estimate of its call (Rome's gas is the lamports its signer spends), from its derived Rome address, and quotes no Rome gas; the finish is Solgate's with the relay and has no figure of its own", async () => {
    const begun = tok(6, { state: "pending" });
    const gas = gasStub({ price: 109n * GWEI, estimate: 13_000_000n });
    const api = live(gas, [begun]);
    const res = await api.get(q(begun, "solana", { from: SOLANA_KEY }));
    expect(res.body).toMatchObject({ steps: [] });
    expect(gas.prices).toBe(0);
    const relayed = setupRequester(chainWith([begun], []), { gas, relayCovered: () => true, env: { AGGLAYER_SOLANA_SETUP_RELAY: "true" } });
    const sol = await relayed.get(q(begun, "solana", { from: SOLANA_KEY }));
    expect(sol.body.steps.find((s: { id: string }) => s.id === "metadata")).toEqual({ id: "metadata", romeGasUsdc: "0", sol: { lamports: 13_000_000, paidBy: "wallet" } });
    expect(sol.body.steps.find((s: { id: string }) => s.id === "finish")).toEqual({ id: "finish", romeGasUsdc: "0", by: "solgate" });
    expect(gas.prices).toBe(0);
    expect(gas.estimates.every((e) => e.from !== SOLANA_KEY && /^0x[0-9a-f]{40}$/.test(e.from ?? ""))).toBe(true);
    expect((await relayed.get(q(begun, "solana", { from: "not a key" }))).status).toBe(400);
  });

  it("keeps a quote for a short time: a second ask (any token) reads the gas price once, and the same token and requester are estimated once", async () => {
    const made = tok(5, { state: "pending", metadataMade: true });
    const gas = gasStub({ price: 100n * GWEI, estimate: 50_000_000n });
    const api = live(gas, [NEW, made]);
    await api.get(q(NEW));
    await api.get(q(made, "evm", { from: REQUESTER }));
    await api.get(q(made, "evm", { from: REQUESTER }));
    expect(gas.prices).toBe(1);
    expect(gas.estimates).toHaveLength(1);
  });

  it("refuses a requester address that is not an address, and answers the Rome-token question with no figure it cannot estimate", async () => {
    const api = live(gasStub({ price: 109n * GWEI }));
    expect((await api.get(q(NEW, "evm", { from: "0x12" }))).status).toBe(400);
    const byRome = await api.get(`/v1/setup/steps?${new URLSearchParams({ romeNetwork: "7", romeToken: CLAIMED.wrapper, wallet: "evm" })}`);
    expect(byRome.body.steps).toEqual([{ id: "begin" }, { id: "metadata" }, { id: "finish" }]);
  });
});

// SETUP_BY_SOLGATE on: Solgate's worker sends the name and the finish for either wallet kind, so the answer marks both `by: "solgate"` at no cost to the wallet; begin keeps its live cost and the factory's fee; the requester's finish
// estimate is not needed any more. Off, no answer carries a mark.
describe("with the setup by Solgate on", () => {
  const ON = { SETUP_BY_SOLGATE: "true" };
  const fees = { feeUsdc: 11n * 10n ** 18n, feeLamports: 120_000_000n };
  const onApi = (gas: ReturnType<typeof gasStub> | undefined, tokens: Tok[] = [NEW, CLAIMED, PENDING, DONE], over: Partial<Chain> = {}) => setupRequester(chainWith(tokens, [], { ...fees, ...over }), { env: ON, ...(gas && { gas }) });
  const marked = { by: "solgate", romeGasUsdc: "0" };

  it("marks the name and the finish Solgate's for an EVM wallet, with no Rome gas for the wallet; begin keeps the 11 USDC fee (and its Rome gas once the proxy has estimated it)", async () => {
    const res = await onApi(gasStub({ price: 128_948_000_000n })).get(q(CLAIMED));
    expect(res.body.steps).toEqual([
      { id: "begin", fee: { coin: "USDC", amount: "11000000000000000000" } },
      { id: "metadata", ...marked },
      { id: "finish", ...marked },
    ]);
  });

  it("marks them for a Solana wallet too: begin is the wallet's own outlay in SOL with the 0.12 SOL fee, and nothing else is the wallet's", async () => {
    const res = await onApi(undefined).get(q(CLAIMED, "solana"));
    expect(res.body.steps).toEqual([
      { id: "begin", romeGasUsdc: "0", fee: { coin: "SOL", amount: "120000000" } },
      { id: "metadata", ...marked },
      { id: "finish", ...marked },
    ]);
  });

  it("offers no first claim when the bridge has no copy", async () => {
    expect(ids((await onApi(undefined).get(q(NEW))).body.steps)).toEqual(["begin", "metadata", "finish"]);
  });

  it("marks what is left of a begun setup (the name and the finish, or the finish alone once named), and nothing for one the owner began or one that is done", async () => {
    const named = tok(5, { state: "pending", metadataMade: true });
    const owned = tok(6, { state: "pending", override: true });
    const api = onApi(undefined, [PENDING, named, owned, DONE]);
    const left = (await api.get(q(PENDING))).body.steps;
    expect(left.map((s: { id: string; by?: string }) => [s.id, s.by])).toEqual([["metadata", "solgate"], ["finish", "solgate"]]);
    expect((await api.get(q(named))).body.steps.map((s: { id: string; by?: string }) => [s.id, s.by])).toEqual([["finish", "solgate"]]);
    expect((await api.get(q(owned))).body.steps).toEqual([]);
    expect((await api.get(q(DONE))).body).toMatchObject({ state: "set_up", steps: [] });
  });

  it("estimates no finish for the requester any more (it is not the requester's): one price read for begin, no estimate", async () => {
    const gas = gasStub({ price: 100n * GWEI, estimate: 50_000_000n });
    const begun = tok(7, { state: "pending" });
    const api = onApi(gas, [begun]);
    await api.get(q(begun, "evm", { from: REQUESTER }));
    expect(gas.estimates).toEqual([]);
  });

  it("marks them the same way when asked by the token's address on a Rome chain", async () => {
    const res = await onApi(undefined, [CLAIMED]).get(`/v1/setup/steps?${new URLSearchParams({ romeNetwork: "7", romeToken: CLAIMED.wrapper, wallet: "solana" })}`);
    expect(res.body.steps.map((s: { id: string; by?: string }) => [s.id, s.by])).toEqual([["begin", undefined], ["metadata", "solgate"], ["finish", "solgate"]]);
  });

  it("is the same with the switch off but for the marks: no answer carries one, and the wallet's costs are as they were", async () => {
    const off = setupRequester(chainWith([CLAIMED], [], fees));
    for (const wallet of ["evm", "solana"]) expect(JSON.stringify((await off.get(q(CLAIMED, wallet))).body)).not.toContain('"by"');
  });

  it("is published with the switches", async () => {
    expect((await onApi(undefined).get("/v1/switches")).body.setupBySolgate).toBe(true);
    expect((await setupRequester(chainWith([CLAIMED], [])).get("/v1/switches")).body.setupBySolgate).toBe(false);
  });
});

describe("in book mode the factory is v2, which has no pendingOverride", () => {
  const A = (n: number): Hex => `0x${n.toString(16).padStart(40, "0")}` as Hex;
  const FACT = A(0xf2);
  const ORIGIN = A(0xe1);
  const PENDING_ADAPTER = A(0xd1);
  const make = (book: boolean, asked: string[] = []) => {
    const read = async <T,>(_network: number, to: string, _abi: unknown, fn: string): Promise<T> => {
      asked.push(`${to === FACT ? "factory" : "other"}:${fn}`);
      if (to === FACT) {
        if (fn === "openSetup") return true as T;
        if (fn === "adapterOf") return zeroAddress as T;
        if (fn === "pending") return PENDING_ADAPTER as T;
        if (fn === "setupFeePaid") return false as T;
        if (fn === "setupFeeUsdc" || fn === "setupFeeLamports") return 0n as T;
        // factory v2 has no other view: the chain reverts
        throw new CallReverted("execution reverted");
      }
      if (fn === "metadataCreated") return false as T;
      if (fn === "getTokenWrappedAddress" || fn === "computeTokenProxyAddress") return A(0xb2) as T;
      throw new Error(`unexpected ${fn}`);
    };
    return createSetupSteps({ factory: FACT, romeChainId: 200010, romeNetworkId: 7, cache: createCache(fakeRedis().redis as never), read: read as never, romeBridge: async () => A(0xb1), ...(book && { book: true }) });
  };

  it("answers a begun setup's steps without reading pendingOverride (a setup begun in v2 is anyone's to finish; the owner's goes through prepare and finish)", async () => {
    const asked: string[] = [];
    const res = await make(true, asked).steps("203.0.113.9", { originNetwork: "0", originToken: ORIGIN, wallet: "evm" });
    expect(res).toMatchObject({ open: true, state: "pending", adapter: PENDING_ADAPTER });
    expect(res.steps.length).toBeGreaterThan(0);
    expect(asked).not.toContain("factory:pendingOverride");
  });

  /** Factory v2's order : a setup's steps are begin, finish, then metadata, because v2 names only an adapter the book holds as canonical. `adapterOf` and `pending` say where the setup is; the adapter says whether it is named. */
  const v2World = (o: { mapped?: boolean; pending?: boolean; named?: boolean; setupBySolgate?: boolean; paid?: boolean; relay?: { covered(): boolean | null }; cache?: ReturnType<typeof createCache>; flaky?: boolean }) => {
    const MAPPED = A(0xd2);
    let flaked = false;
    const read = async <T,>(_network: number, to: string, _abi: unknown, fn: string): Promise<T> => {
      if (to === FACT) {
        if (o.flaky && !flaked && fn === "openSetup") {
          flaked = true;
          throw new Error("the node did not answer");
        }
        if (fn === "openSetup") return true as T;
        if (fn === "adapterOf") return (o.mapped ? MAPPED : zeroAddress) as T;
        if (fn === "pending") return (o.pending ? PENDING_ADAPTER : zeroAddress) as T;
        if (fn === "setupFeePaid") return (o.paid === true) as T;
        if (fn === "setupFeeUsdc" || fn === "setupFeeLamports") return 0n as T;
        throw new CallReverted("execution reverted");
      }
      if (fn === "metadataCreated") {
        // a pending adapter cannot have been named in v2 (the factory's metadata refuses it: NotMappedYet); a mapped one is named or not
        if (to.toLowerCase() === PENDING_ADAPTER.toLowerCase()) return false as T;
        return (o.named === true) as T;
      }
      if (fn === "getTokenWrappedAddress" || fn === "computeTokenProxyAddress") return A(0xb2) as T;
      throw new Error(`unexpected ${fn}`);
    };
    return createSetupSteps({ factory: FACT, romeChainId: 200010, romeNetworkId: 7, cache: o.cache ?? createCache(fakeRedis().redis as never), read: read as never, romeBridge: async () => A(0xb1), book: true, ...(o.setupBySolgate && { bySolgate: true }), ...(o.relay && { relay: o.relay }) });
  };
  it("a read that fails once is tried again before anything is said", async () => {
    const res = await stepsOf(v2World({ pending: true, flaky: true }), "evm");
    expect(res).toMatchObject({ open: true, state: "pending" });
  });

  const stepsOf = async (api: ReturnType<typeof v2World>, wallet: "evm" | "solana") => api.steps("203.0.113.9", { originNetwork: "0", originToken: ORIGIN, wallet });

  for (const bySolgate of [false, true]) {
    describe(`with SETUP_BY_SOLGATE ${bySolgate ? "ON" : "OFF"}`, () => {
      it("a pending setup's steps are finish, then metadata: the name comes after the mapping, because v2 names only a mapped adapter", async () => {
        for (const wallet of ["evm", "solana"] as const) {
          const res = await stepsOf(v2World({ pending: true, setupBySolgate: bySolgate }), wallet);
          expect(res).toMatchObject({ open: true, state: "pending", adapter: PENDING_ADAPTER });
          // a Solana wallet cannot send the finish: with the setup by Solgate off it is offered none, and an EVM wallet finishes the setup it began
          expect(res.steps.map((s) => s.id), wallet).toEqual(wallet === "solana" && !bySolgate ? [] : ["finish", "metadata"]);
          if (wallet === "solana" && !bySolgate) expect(res).toMatchObject({ reason: "evm_wallet" });
        }
      });

      it("a new setup's steps are begin, finish, metadata", async () => {
        const res = await stepsOf(v2World({ setupBySolgate: bySolgate }), "evm");
        expect(res.steps.map((s) => s.id)).toEqual(["begin", "finish", "metadata"]);
      });

      it("a setup someone else finished first still has its name to do: the adapter is mapped and not named, so metadata is the one step left", async () => {
        const res = await stepsOf(v2World({ mapped: true, named: false, setupBySolgate: bySolgate }), "evm");
        expect(res).toMatchObject({ open: true, state: "set_up" });
        expect(res.steps.map((s) => s.id)).toEqual(["metadata"]);
      });

      it("a mapped and named setup has no step left", async () => {
        const res = await stepsOf(v2World({ mapped: true, named: true, setupBySolgate: bySolgate }), "evm");
        expect(res).toMatchObject({ open: true, state: "set_up", steps: [] });
      });
    });
  }

  // AGGLAYER_SOLANA_SETUP_RELAY (SETUP_BY_SOLGATE off): Rome's relay sends the finish of a setup a Solana wallet began, so for a Solana wallet the finish is marked `by: "solgate"` and the name stays the wallet's. A fee known to be short, or the switch off, gives the answer it gave before.
  describe("with the Solana setup relay ON and SETUP_BY_SOLGATE OFF", () => {
    const by = (res: { steps: { id: string; by?: string }[] }) => res.steps.map((s) => [s.id, s.by]);
        it("a Solana wallet's steps for a new or pending setup: the finish is Solgate's, begin and the name are the wallet's", async () => {
      const relay = { covered: () => true };
      expect(by(await stepsOf(v2World({ relay }), "solana"))).toEqual([["begin", undefined], ["finish", "solgate"], ["metadata", undefined]]);
      expect(by(await stepsOf(v2World({ pending: true, relay }), "solana"))).toEqual([["finish", "solgate"], ["metadata", undefined]]);
    });

    it("with the cost not known (no SOL price) the worker would send nothing, so the answer is the relay-off one", async () => {
      for (const world of [{}, { pending: true }]) expect(await stepsOf(v2World({ ...world, relay: { covered: () => null } }), "solana")).toMatchObject({ open: true, steps: [], reason: "evm_wallet" });
    });

    it("a setup the relay gave up on (the worker keeps it in Redis) is no longer Solgate's: no by solgate, the answer the relay-off one; an EVM wallet is unaffected", async () => {
      const relay = { covered: () => true };
      const cache = createCache(fakeRedis().redis as never);
      await relayGaveUpMarks(cache, 7).mark(PENDING_ADAPTER);
      expect(await stepsOf(v2World({ pending: true, relay, cache }), "solana")).toMatchObject({ open: true, state: "pending", steps: [], reason: "evm_wallet" });
      expect(by(await stepsOf(v2World({ pending: true, relay, cache }), "evm"))).toEqual([["finish", undefined], ["metadata", undefined]]);
      // Another adapter's mark does not touch this one.
      const other = createCache(fakeRedis().redis as never);
      await relayGaveUpMarks(other, 7).mark(A(0x99));
      expect(by(await stepsOf(v2World({ pending: true, relay, cache: other }), "solana"))).toEqual([["finish", "solgate"], ["metadata", undefined]]);
    });

    it("marks the Solana wallet's finish with no Rome gas and Rome's own SOL, never the wallet's", async () => {
      const res = await stepsOf(v2World({ pending: true, relay: { covered: () => true } }), "solana");
      expect(res.steps[0]).toEqual({ id: "finish", by: "solgate", romeGasUsdc: "0" });
    });

    it("with the fee known to be short the relay would send nothing, so the answer is the relay-off one: no steps and the reason evm_wallet", async () => {
      for (const world of [{}, { pending: true }]) expect(await stepsOf(v2World({ ...world, relay: { covered: () => false } }), "solana")).toMatchObject({ open: true, steps: [], reason: "evm_wallet" });
    });

    it("a new begin of a token whose setup fee was paid before takes no fee, which the relay does not take: no steps, evm_wallet; a pending setup stays the relay's", async () => {
      const relay = { covered: () => true };
      expect(await stepsOf(v2World({ paid: true, relay }), "solana")).toMatchObject({ steps: [], reason: "evm_wallet" });
      expect(by(await stepsOf(v2World({ paid: true, pending: true, relay }), "solana"))).toEqual([["finish", "solgate"], ["metadata", undefined]]);
    });

    it("leaves an EVM wallet's steps as they were: its own finish, no mark", async () => {
      expect(by(await stepsOf(v2World({ pending: true, relay: { covered: () => true } }), "evm"))).toEqual([["finish", undefined], ["metadata", undefined]]);
    });

    it("with no relay given (the switch off) a Solana wallet still has no steps for a setup that needs the finish", async () => {
      expect(await stepsOf(v2World({ pending: true }), "solana")).toMatchObject({ steps: [], reason: "evm_wallet" });
    });

    it("with the setup by Solgate on as well, that switch decides as before: the name and the finish are Solgate's", async () => {
      expect(by(await stepsOf(v2World({ pending: true, setupBySolgate: true, relay: { covered: () => false } }), "solana"))).toEqual([["finish", "solgate"], ["metadata", "solgate"]]);
    });
  });

  it("with SETUP_BY_SOLGATE ON the finish and the name are Solgate's, in that order; with it OFF the wallet's metadata is the last step and Solgate's finish is before it", async () => {
    const on = await stepsOf(v2World({ pending: true, setupBySolgate: true }), "solana");
    expect(on.steps.map((s) => [s.id, s.by])).toEqual([["finish", "solgate"], ["metadata", "solgate"]]);
    // a Solana wallet cannot send the finish (iterative): with the setup by Solgate off it is told to use an EVM wallet; the EVM wallet gets both steps, unmarked
    const off = await stepsOf(v2World({ pending: true }), "solana");
    expect(off).toMatchObject({ state: "pending", adapter: PENDING_ADAPTER, steps: [], reason: "evm_wallet" });
    const evm = await stepsOf(v2World({ pending: true }), "evm");
    expect(evm.steps.map((s) => [s.id, s.by])).toEqual([["finish", undefined], ["metadata", undefined]]);
  });

  it("with the setup by Solgate off a Solana wallet still signs the name alone (not iterative) once the finish is behind: a setup an EVM wallet finished, with its name left, is the wallet's own paid metadata", async () => {
    const res = await stepsOf(v2World({ mapped: true, named: false }), "solana");
    expect(res).toMatchObject({ open: true, state: "set_up" });
    expect(res.steps).toEqual([{ id: "metadata", romeGasUsdc: "0" }]);
    expect((res as { reason?: string }).reason).toBeUndefined();
  });

  it("v1 mode keeps its order: metadata, then finish", async () => {
    const res = await build({}, {}).get(q(PENDING));
    expect(ids(res.body.steps)).toEqual(["metadata", "finish"]);
  });
});


/** The book's word on the origin, before any step (for a refused or issuer-routed origin the setup steps offer no Rome-copy path). */
describe("in book mode the steps ask the book's route and the closed list first", () => {
  const A = (n: number): Hex => `0x${n.toString(16).padStart(40, "0")}` as Hex;
  const FACT = A(0xf2);
  const ORIGIN = A(0xe1);
  const REASON = "Moves by its issuer's own bridge (CCTP)";
  const URL = "https://issuer.example/bridge";
  type Route = { reason: string; url: string | null; kind: "issuer" | "refused" } | null;
  const world = (o: { route?: Route; admits?: boolean; mapped?: boolean }) => {
    const asked: string[] = [];
    const read = async <T,>(_network: number, to: string, _abi: unknown, fn: string): Promise<T> => {
      if (to === FACT) {
        if (fn === "openSetup") return true as T;
        if (fn === "adapterOf") return (o.mapped ? A(0xd2) : zeroAddress) as T;
        if (fn === "pending") return zeroAddress as T;
        if (fn === "setupFeePaid") return false as T;
        if (fn === "setupFeeUsdc" || fn === "setupFeeLamports") return 0n as T;
        throw new CallReverted("execution reverted");
      }
      if (fn === "metadataCreated") return true as T;
      if (fn === "getTokenWrappedAddress" || fn === "computeTokenProxyAddress") return A(0xb2) as T;
      // a token named by its Rome address: the bridge made it from ORIGIN, and it answers its own name, symbol and decimals
      if (fn === "wrappedTokenToTokenInfo") return [0, ORIGIN] as T;
      if (fn === "WETHToken") return zeroAddress as T;
      if (fn === "name") return "Token" as T;
      if (fn === "symbol") return "TKN" as T;
      if (fn === "decimals") return 6 as T;
      throw new Error(`unexpected ${fn}`);
    };
    const api = createSetupSteps({
      factory: FACT, romeChainId: 200010, romeNetworkId: 7, cache: createCache(fakeRedis().redis as never), read: read as never, romeBridge: async () => A(0xb1), book: true,
      route: { routeOf: async () => { asked.push("routeOf"); return o.route ?? null; }, admits: async () => { asked.push("admits"); return o.admits !== false; } },
    });
    return { api, asked };
  };
  const ask = (api: ReturnType<typeof world>["api"], wallet: "evm" | "solana" = "evm") => api.steps("203.0.113.9", { originNetwork: "0", originToken: ORIGIN, wallet });

  it("a refused origin is not_eligible with the book's reason and link, and no step", async () => {
    for (const wallet of ["evm", "solana"] as const) {
      const res = await ask(world({ route: { reason: REASON, url: URL, kind: "refused" } }).api, wallet);
      expect(res, wallet).toMatchObject({ open: true, state: "not_eligible", reason: "route", steps: [], route: { reason: REASON, url: URL, kind: "refused" } });
    }
  });

  it("an issuer route is not_eligible the same way, with its kind", async () => {
    const res = await ask(world({ route: { reason: REASON, url: URL, kind: "issuer" } }).api);
    expect(res).toMatchObject({ state: "not_eligible", reason: "route", steps: [], route: { kind: "issuer" } });
  });

  it("an origin with an open route the closed list does not name is not_eligible (not_verified), and no step", async () => {
    const res = await ask(world({ admits: false }).api);
    expect(res).toMatchObject({ open: true, state: "not_eligible", reason: "not_verified", steps: [] });
  });

  it("an open and admitted origin has its steps as before", async () => {
    expect((await ask(world({}).api)).steps.map((s) => s.id)).toEqual(["begin", "finish", "metadata"]);
  });

  it("is asked for a token named by its Rome address too (the same row)", async () => {
    const api = world({ route: { reason: REASON, url: URL, kind: "refused" } }).api;
    const res = await api.steps("203.0.113.9", { romeNetwork: "7", romeToken: A(0xb2), wallet: "evm" });
    expect(res).toMatchObject({ open: true, state: "not_eligible", reason: "route", steps: [], route: { reason: REASON } });
    expect(await world({}).api.steps("203.0.113.9", { romeNetwork: "7", romeToken: A(0xb2), wallet: "evm" })).toMatchObject({ state: "eligible" });
    expect(await world({ admits: false }).api.steps("203.0.113.9", { romeNetwork: "7", romeToken: A(0xb2), wallet: "evm" })).toMatchObject({ state: "not_eligible", reason: "not_verified" });
  });

  it("a book that cannot be read is a 503 (never an offer made unchecked, never closed)", async () => {
    const down = createSetupSteps({
      factory: FACT, romeChainId: 200010, romeNetworkId: 7, cache: createCache(fakeRedis().redis as never), book: true,
      read: (async (_n: number, to: string, _a: unknown, fn: string) => { if (to === FACT && fn === "openSetup") return true; if (to === FACT) return zeroAddress; return A(0xb2); }) as never, romeBridge: async () => A(0xb1),
      route: { routeOf: async () => { throw new Error("the node did not answer"); }, admits: async () => true },
    });
    await expect(ask(down)).rejects.toMatchObject({ status: 503, code: "upstream_unavailable" });
  });

  it("a chain we have no node for is no steps, as before, never a 503 to try again (our config, not an outage), and is not read twice", async () => {
    let reads = 0;
    const noNode = createSetupSteps({
      factory: FACT, romeChainId: 200010, romeNetworkId: 7, cache: createCache(fakeRedis().redis as never), book: true,
      read: (async (_n: number, to: string, _a: unknown, fn: string) => { if (to === FACT && fn === "openSetup") return true; reads++; throw new NoNode("no node for network 5"); }) as never, romeBridge: async () => A(0xb1),
      route: { routeOf: async () => null, admits: async () => true },
    });
    expect(await ask(noNode)).toMatchObject({ open: false, steps: [] });
    expect(reads).toBeGreaterThan(0);
    expect(reads).toBeLessThanOrEqual(6);
  });

  it("a setup already made is still shown as made: the route gates a new copy, not a name left to do", async () => {
    const res = await ask(world({ mapped: true, route: { reason: REASON, url: URL, kind: "refused" } }).api);
    expect(res).toMatchObject({ state: "set_up" });
  });

  it("without a book the route is never asked (v1 mode: every answer is what it was)", async () => {
    const asked: string[] = [];
    const read = async <T,>(_n: number, to: string, _a: unknown, fn: string): Promise<T> => {
      if (to === FACT) { if (fn === "openSetup") return true as T; if (fn === "adapterOf" || fn === "pending") return zeroAddress as T; if (fn === "pendingOverride" || fn === "setupFeePaid") return false as T; return 0n as T; }
      return A(0xb2) as T;
    };
    const api = createSetupSteps({ factory: FACT, romeChainId: 200010, romeNetworkId: 7, cache: createCache(fakeRedis().redis as never), read: read as never, romeBridge: async () => A(0xb1), route: { routeOf: async () => { asked.push("routeOf"); return null; }, admits: async () => true } });
    expect((await ask(api)).steps.length).toBeGreaterThan(0);
    expect(asked).toEqual([]);
  });
});

// Book mode (both sites run it): the factory refuses the name until the setup is finished, so while it is pending the name has no price; once the finish has landed the name is the one step left and its call can be estimated, so it is priced at that step.
describe("in book mode a finished setup with its name left is priced from the estimate of the name", () => {
  const A = (n: number): Hex => `0x${n.toString(16).padStart(40, "0")}` as Hex;
  const FACT = A(0xf2);
  const ORIGIN = A(0xe1);
  const MAPPED = A(0xd2);
  const PROXY = A(0xb2);
  const BRIDGE = A(0xb1);
  const NAME = parseAbi(["function metadata(uint32 originNetwork, address originToken) returns (address)"]);
  const world = (gas: ReturnType<typeof gasStub>) => {
    const read = async <T,>(_network: number, to: string, _abi: unknown, fn: string): Promise<T> => {
      if (to === FACT) {
        if (fn === "openSetup") return true as T;
        if (fn === "adapterOf") return MAPPED as T;
        if (fn === "pending") return zeroAddress as T;
        if (fn === "setupFeePaid") return true as T;
        if (fn === "setupFeeUsdc" || fn === "setupFeeLamports") return 0n as T;
        throw new CallReverted("execution reverted");
      }
      if (fn === "metadataCreated") return false as T;
      if (fn === "getTokenWrappedAddress") return MAPPED as T;
      if (fn === "computeTokenProxyAddress") return PROXY as T;
      if (fn === "wrappedTokenToTokenInfo") return [0, ORIGIN] as T;
      if (fn === "WETHToken") return zeroAddress as T;
      if (fn === "name") return "Token" as T;
      if (fn === "symbol") return "TKN" as T;
      if (fn === "decimals") return 6 as T;
      throw new Error(`unexpected ${fn}`);
    };
    const g = { price: async () => { gas.prices += 1; return gas.price as bigint; }, estimate: async (networkId: number, call: { to: string; data: Hex; from?: string; value?: Hex }) => { gas.estimates.push({ networkId, ...call }); return gas.estimate as bigint; } };
    return createSetupSteps({ factory: FACT, romeChainId: 200010, romeNetworkId: 7, cache: createCache(fakeRedis().redis as never), read: read as never, romeBridge: async () => BRIDGE, book: true, gas: g });
  };
  const byOrigin = (api: ReturnType<typeof world>, wallet: "evm" | "solana", from: string) => api.steps("203.0.113.9", { originNetwork: "0", originToken: ORIGIN, wallet, from });
  const byRome = (api: ReturnType<typeof world>, wallet: "evm" | "solana", from: string) => api.steps("203.0.113.9", { romeNetwork: "7", romeToken: PROXY, wallet, from });
  const nameCall = { to: FACT, data: encodeFunctionData({ abi: NAME, functionName: "metadata", args: [0, ORIGIN] }) };

  for (const [route, ask] of [["the token's origin", byOrigin], ["its Rome address", byRome]] as const) {
    it(`asked by ${route}, an EVM wallet's name is estimated from the requester and priced in USDC at the gas price now`, async () => {
      const gas = gasStub({ price: 100n * GWEI, estimate: 50_000_000n });
      const res = await ask(world(gas), "evm", REQUESTER);
      expect(res).toMatchObject({ state: "set_up", steps: [{ id: "metadata", romeGasUsdc: "5" }] });
      expect(gas.estimates).toEqual([{ networkId: 7, ...nameCall, from: REQUESTER }]);
    });

    it(`asked by ${route}, a Solana wallet's name is priced in lamports from its derived Rome address, with no Rome gas`, async () => {
      const gas = gasStub({ price: 100n * GWEI, estimate: 13_000_000n });
      const res = await ask(world(gas), "solana", SOLANA_KEY);
      expect(res).toMatchObject({ state: "set_up", steps: [{ id: "metadata", romeGasUsdc: "0", sol: { lamports: 13_000_000, paidBy: "wallet" } }] });
      expect(gas.prices).toBe(0);
      expect(gas.estimates).toHaveLength(1);
      expect(gas.estimates[0]).toMatchObject({ to: FACT, data: nameCall.data });
      expect(gas.estimates[0]?.from).toMatch(/^0x[0-9a-f]{40}$/);
    });

    it(`asked by ${route}, a name priced at the proxy's 21,000 floor has its figure, a name the proxy cannot estimate (an error) has none, and a requester-less ask asks for no estimate`, async () => {
      const floor = gasStub({ price: 100n * GWEI, estimate: 21_000n });
      expect(await ask(world(floor), "evm", REQUESTER)).toMatchObject({ state: "set_up", steps: [{ id: "metadata", romeGasUsdc: "0.0021" }] });
      const failed = gasStub({ price: 100n * GWEI });
      expect((await ask(world(failed), "evm", REQUESTER)).steps).toEqual([{ id: "metadata" }]);
      const none = gasStub({ price: 100n * GWEI, estimate: 50_000_000n });
      const bare = await world(none).steps("203.0.113.9", route === "its Rome address" ? { romeNetwork: "7", romeToken: PROXY, wallet: "evm" } : { originNetwork: "0", originToken: ORIGIN, wallet: "evm" });
      expect(bare.steps).toEqual([{ id: "metadata" }]);
      expect(none.estimates).toEqual([]);
    });
  }
});
