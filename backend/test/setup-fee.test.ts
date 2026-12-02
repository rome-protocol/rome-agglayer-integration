import { decodeFunctionData, encodeAbiParameters, parseAbi, type Abi, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { FINISH_GAS_UNITS, MAX_PRICE_AGE_SECONDS, NAME_GAS_EXTRA, RELAY_FINISH_GAS_UNITS, STEPS_FINISH_GAS_UNITS, createSetupFeeWatch, parseSolUsd, solUsdFeedsOf } from "../src/api/setupfee.js";
import { testConfig } from "./net-env.js";

const FACTORY = "0x00000000000000000000000000000000000000f5" as Hex;
const FEED = "0x00000000000000000000000000000000000000fd" as Hex;
const FEED2 = "0x00000000000000000000000000000000000000fe" as Hex;
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function decimals() view returns (uint8)"]);
void encodeAbiParameters;

/** 1,000,000 gas at 10 gwei is 0.01 USDC; with SOL at 100 USD that is 0.0001 SOL, 100,000 lamports. */
function watch(over: { fee?: bigint; gasPrice?: () => Promise<bigint>; feeds?: () => Promise<Hex[]>; feedRead?: (fn: string, feed: Hex) => unknown; setting?: string; gas?: bigint } = {}) {
  const events: { event: string; fields?: Record<string, unknown> }[] = [];
  const read = vi.fn(async (_net: number, to: Hex, _abi: Abi, fn: string): Promise<unknown> => {
    if (to === FACTORY && fn === "setupFeeLamports") return over.fee ?? 150_000n;
    if (to === FEED || to === FEED2) {
      if (over.feedRead) return over.feedRead(fn, to);
      if (fn === "decimals") return 8;
      if (fn === "latestRoundData") return [1n, 100n * 10n ** 8n, 0n, 1_800_000_000n, 1n];
    }
    throw new Error(`unexpected read ${fn}`);
  });
  const w = createSetupFeeWatch({
    read: read as never, romeNetworkId: 7, factory: FACTORY, gasPrice: over.gasPrice ?? (async () => 10n * 10n ** 9n), solUsdFeeds: over.feeds ?? (async () => [FEED]),
    ...(over.setting !== undefined && { solUsdSetting: over.setting }), finishGas: over.gas ?? 1_000_000n, now: () => 1_800_000_100_000, log: (event, fields) => events.push({ event, ...(fields && { fields }) }),
  });
  return { w, read, events };
}

describe("the setup fee against the live cost of Finish", () => {
  it("prices Finish as its gas times the Rome chain's gas price, in SOL by the chain's own on-chain SOL/USD feed, and compares it with the factory's fee in lamports", async () => {
    const { w, read } = watch();
    const facts = await w.check();
    expect(facts).toMatchObject({ finishGas: "1000000", gasPriceWei: "10000000000", finishCostLamports: "100000", feeLamports: "150000", priceSource: "oracle", below: false });
    const calls = read.mock.calls.filter((c) => c[1] === FEED).map((c) => c[3]);
    expect(calls.sort()).toEqual(["decimals", "latestRoundData"]);
  });

  it("says the fee is below the cost only when it is: equal is not below, one lamport short is", async () => {
    expect((await watch({ fee: 100_000n }).w.check())?.below).toBe(false);
    expect((await watch({ fee: 99_999n }).w.check())?.below).toBe(true);
    expect((await watch({ fee: 0n }).w.check())?.below).toBe(true);
  });

  it("rounds the cost up, so a fee that is a lamport short of it is below", async () => {
    // 1,000,001 gas at 10 gwei = 0.01000001 USDC = 100,000.1 lamports at 100 USD per SOL.
    const facts = await watch({ gas: 1_000_001n, fee: 100_000n }).w.check();
    expect(facts).toMatchObject({ finishCostLamports: "100001", below: true });
  });

  it("logs a warning when the fee is below the cost, with both numbers, and says nothing when it is not", async () => {
    const low = watch({ fee: 50_000n });
    await low.w.check();
    expect(low.events.find((e) => e.event === "setup fee below the cost of Finish")?.fields).toMatchObject({ feeLamports: "50000", finishCostLamports: "100000" });
    const ok = watch();
    await ok.w.check();
    expect(ok.events.map((e) => e.event)).not.toContain("setup fee below the cost of Finish");
  });

  it("uses the measured gas of a real Finish (44.8 million on Hadrian) unless the setting gives another", () => {
    expect(FINISH_GAS_UNITS).toBe(44_845_291n);
  });

  it("with no feed in the registry and no price setting, says the cost is not known: no verdict, a warning, and nothing thrown", async () => {
    const { w, events } = watch({ feeds: async () => [] });
    const facts = await w.check();
    expect(facts).toMatchObject({ priceSource: null, finishCostLamports: null, below: null, feeLamports: "150000" });
    expect(events.map((e) => e.event)).toContain("setup fee cost not known");
  });

  it("uses the named SOL price setting when the chain has no feed, and says the price came from the setting", async () => {
    const facts = await watch({ feeds: async () => [], setting: "100" }).w.check();
    expect(facts).toMatchObject({ priceSource: "setting", solUsd: "100", finishCostLamports: "100000", below: false });
  });

  it("falls back to the setting when the feed cannot be read, and to nothing when there is no setting", async () => {
    const broken = (fn: string) => { throw new Error(`${fn} reverted`); };
    expect(await watch({ feedRead: broken, setting: "50" }).w.check()).toMatchObject({ priceSource: "setting", finishCostLamports: "200000" });
    expect(await watch({ feedRead: broken }).w.check()).toMatchObject({ priceSource: null, below: null });
  });

  it("refuses a feed that answers zero or less, as no price", async () => {
    const zero = (fn: string) => (fn === "decimals" ? 8 : [1n, 0n, 0n, 1n, 1n]);
    expect(await watch({ feedRead: zero }).w.check()).toMatchObject({ priceSource: null, below: null });
  });

  it("tries the chain's next feed when the first cannot be read (Hadrian's SOL/USD reverts on every read and its price book answers), and says where the price came from", async () => {
    const reverting = (fn: string, feed: Hex) => {
      if (feed === FEED) throw new Error(`${fn} reverted`);
      return fn === "decimals" ? 8 : [1n, 100n * 10n ** 8n, 0n, 1_800_000_000n, 1n];
    };
    const { w, events } = watch({ feeds: async () => [FEED, FEED2], feedRead: reverting });
    expect(await w.check()).toMatchObject({ priceSource: "oracle", finishCostLamports: "100000", below: false });
    expect(events.map((e) => e.event)).toContain("setup fee check: a SOL price feed could not be read");
  });

  it("does not use a price that is older than an hour (a feed that stopped): it is skipped for the next feed, then the setting, then no verdict", async () => {
    const age = (seconds: bigint) => (fn: string) => (fn === "decimals" ? 8 : [1n, 100n * 10n ** 8n, 0n, 1_800_000_100n - seconds, 1n]);
    expect(MAX_PRICE_AGE_SECONDS).toBe(3600n);
    expect(await watch({ feedRead: age(3600n) }).w.check()).toMatchObject({ priceSource: "oracle" });
    const stale = watch({ feedRead: age(3601n) });
    expect(await stale.w.check()).toMatchObject({ priceSource: null, below: null });
    expect(stale.events.map((e) => e.event)).toContain("setup fee check: a SOL price feed is stale or empty");
    expect(await watch({ feedRead: age(3601n), setting: "50" }).w.check()).toMatchObject({ priceSource: "setting", finishCostLamports: "200000" });
    const mixed = (fn: string, feed: Hex) => (fn === "decimals" ? 8 : [1n, 100n * 10n ** 8n, 0n, feed === FEED ? 1_800_000_100n - 7200n : 1_800_000_090n, 1n]);
    expect(await watch({ feeds: async () => [FEED, FEED2], feedRead: mixed }).w.check()).toMatchObject({ priceSource: "oracle", finishCostLamports: "100000" });
  });

  it("keeps the last answer when a read fails, logs it, and never throws", async () => {
    let fail = false;
    const { w, events } = watch({ gasPrice: async () => { if (fail) throw new Error("the node did not answer https://node.example/key"); return 10n * 10n ** 9n; } });
    await w.check();
    fail = true;
    expect(await w.check()).toMatchObject({ below: false });
    const e = events.find((x) => x.event === "setup fee check failed");
    expect(String(e?.fields?.["reason"])).not.toContain("https://");
    expect(w.details()?.below).toBe(false);
  });

  it("has no details before the first check", () => {
    expect(watch().w.details()).toBeNull();
  });

  it("serves the verdict and both numbers as a metric, and no verdict while the cost is not known", async () => {
    const low = watch({ fee: 50_000n });
    await low.w.check();
    const text = low.w.metrics();
    expect(text).toContain("agglayer_setup_fee_below_cost 1");
    expect(text).toContain("agglayer_setup_fee_lamports 50000");
    expect(text).toContain("agglayer_setup_finish_cost_lamports 100000");
    const ok = watch();
    await ok.w.check();
    expect(ok.w.metrics()).toContain("agglayer_setup_fee_below_cost 0");
    const unknown = watch({ feeds: async () => [] });
    await unknown.w.check();
    expect(unknown.w.metrics()).not.toContain("agglayer_setup_fee_below_cost ");
    expect(unknown.w.metrics()).toContain("agglayer_setup_fee_lamports 150000");
    expect(watch().w.metrics()).not.toContain("agglayer_setup_fee_below_cost ");
  });

  it("reads the factory's fee, the gas price and the feed on each check, and nothing else", async () => {
    const { w, read } = watch();
    await w.check();
    await w.check();
    const fns = read.mock.calls.map((c) => c[3]);
    expect(fns.filter((f) => f === "setupFeeLamports")).toHaveLength(2);
    expect(new Set(fns)).toEqual(new Set(["setupFeeLamports", "decimals", "latestRoundData"]));
    void decodeFunctionData;
    void feedAbi;
  });
});

// SETUP_BY_SOLGATE on: Solgate pays the name and the finish for every setup, at 1.1 times the gas price (the worker's key pays that), so both fees are checked against both steps: the SOL fee in lamports at the oracle's price and the USDC
// fee in wei (the chain's coin is a dollar: no price needed). Nothing here stops a setup: Rome pays a shortfall and the alert says the owner should raise the fee.
describe("the setup fees against the cost of the name and the finish (the setup by Solgate on)", () => {
  const RENT = 13_733_800n;
  /** 10,000,000 gas of name and 30,000,000 of finish at 10 gwei x 1.1 = 11 gwei: 0.44 USDC; at 100 USD per SOL, 0.0044 SOL, 4,400,000 lamports. */
  function on(over: { feeLamports?: bigint; feeUsdc?: bigint; rent?: bigint | "fails"; gas?: bigint; feeds?: () => Promise<Hex[]> } = {}) {
    const events: { event: string; fields?: Record<string, unknown> }[] = [];
    const read = vi.fn(async (_net: number, to: Hex, _abi: Abi, fn: string): Promise<unknown> => {
      if (to === FACTORY && fn === "setupFeeLamports") return over.feeLamports ?? 5_000_000n;
      if (to === FACTORY && fn === "setupFeeUsdc") return over.feeUsdc ?? 500_000_000_000_000_000n;
      if (to === FACTORY && fn === "metadataRentLamports") { if (over.rent === "fails") throw new Error("reverted"); return over.rent ?? 9_822_358n; }
      if (to === FEED && fn === "decimals") return 8;
      if (to === FEED && fn === "latestRoundData") return [1n, 100n * 10n ** 8n, 0n, 1_800_000_000n, 1n];
      throw new Error(`unexpected read ${fn}`);
    });
    const w = createSetupFeeWatch({ read: read as never, romeNetworkId: 7, factory: FACTORY, gasPrice: async () => 10n * 10n ** 9n, solUsdFeeds: over.feeds ?? (async () => [FEED]), finishGas: over.gas ?? 30_000_000n, bySolgate: true, now: () => 1_800_000_100_000, log: (event, fields) => events.push({ event, ...(fields && { fields }) }) });
    return { w, read, events };
  }

  it("prices the name (the mint rent plus 177,642) and the finish at 1.1 times the gas price, in wei and in lamports", async () => {
    expect(NAME_GAS_EXTRA).toBe(177_642n);
    const facts = await on().w.check();
    // (9,822,358 + 177,642 = 10,000,000) + 30,000,000 gas at 11 gwei = 0.44 USDC = 4,400,000 lamports at 100 USD.
    expect(facts).toMatchObject({ feeLamports: "5000000", finishGas: "30000000", gasPriceWei: "10000000000", finishCostLamports: "4400000", below: false, priceSource: "oracle" });
    expect(facts?.steps).toMatchObject({ nameGas: "10000000", costWei: "440000000000000000", feeUsdcWei: "500000000000000000", belowUsdc: false });
  });

  it("uses the highest measured finish, 44,880,316 gas, unless the setting gives another; the old figure is the switch-off one", () => {
    expect(STEPS_FINISH_GAS_UNITS).toBe(44_880_316n);
    expect(FINISH_GAS_UNITS).toBe(44_845_291n);
  });

  it("checks each fee on its own: the SOL fee one lamport short is below, the USDC fee one wei short is below, and equal is not", async () => {
    expect(await on({ feeLamports: 4_400_000n, feeUsdc: 440_000_000_000_000_000n }).w.check()).toMatchObject({ below: false, steps: { belowUsdc: false } });
    expect(await on({ feeLamports: 4_399_999n }).w.check()).toMatchObject({ below: true, steps: { belowUsdc: false } });
    expect(await on({ feeUsdc: 439_999_999_999_999_999n }).w.check()).toMatchObject({ below: false, steps: { belowUsdc: true } });
  });

  it("checks the USDC fee with no SOL price at all", async () => {
    const { w } = on({ feeUsdc: 1n, feeds: async () => [] });
    expect(await w.check()).toMatchObject({ below: null, finishCostLamports: null, steps: { belowUsdc: true, costLamports: null } });
  });

  it("logs one warning for each coin that is short, naming it and saying the owner raises it and Rome pays the shortfall meanwhile, and nothing when both cover", async () => {
    const both = on({ feeLamports: 1n, feeUsdc: 1n });
    await both.w.check();
    const warned = both.events.filter((e) => e.event === "setup fee below the cost of the steps Solgate sends");
    expect(warned.map((e) => e.fields?.["coin"]).sort()).toEqual(["SOL", "USDC"]);
    expect(String(warned[0]!.fields?.["action"])).toMatch(/raise/);
    expect(String(warned[0]!.fields?.["action"])).toMatch(/Rome pays/);
    const ok = on();
    await ok.w.check();
    expect(ok.events.map((e) => e.event)).not.toContain("setup fee below the cost of the steps Solgate sends");
    expect(ok.events.map((e) => e.event)).not.toContain("setup fee below the cost of Finish");
  });

  it("reads the mint rent from the factory, and falls back to the measured 13,733,800 when it cannot", async () => {
    expect((await on({ rent: "fails" }).w.check())?.steps?.nameGas).toBe(String(RENT + 177_642n));
  });

  it("serves a gauge for each coin, and the cost of the steps", async () => {
    const low = on({ feeLamports: 1n, feeUsdc: 500_000_000_000_000_000n });
    await low.w.check();
    const text = low.w.metrics();
    expect(text).toContain("agglayer_setup_fee_below_cost 1");
    expect(text).toContain("agglayer_setup_fee_usdc_below_cost 0");
    expect(text).toContain("agglayer_setup_steps_cost_lamports 4400000");
    expect(text).toContain("agglayer_setup_steps_cost_usdc 0.44");
    expect(text).toContain("agglayer_setup_fee_usdc 0.5");
    const usdc = on({ feeUsdc: 1n });
    await usdc.w.check();
    expect(usdc.w.metrics()).toContain("agglayer_setup_fee_usdc_below_cost 1");
    expect(usdc.w.metrics()).toContain("agglayer_setup_fee_below_cost 0");
  });

  it("is the design's check at today's prices: 11 USDC and 0.12 SOL cover the 8.3 USDC and 0.093 SOL the two steps cost at 128.95 gwei and SOL 89.86", async () => {
    const events: unknown[] = [];
    const read = async (_n: number, to: Hex, _a: Abi, fn: string): Promise<unknown> => {
      if (fn === "setupFeeLamports") return 120_000_000n;
      if (fn === "setupFeeUsdc") return 11n * 10n ** 18n;
      if (fn === "metadataRentLamports") return 13_733_800n;
      if (fn === "decimals") return 8;
      if (fn === "latestRoundData") return [1n, 8_986_000_000n, 0n, 1_800_000_000n, 1n];
      void to;
      throw new Error(fn);
    };
    const w = createSetupFeeWatch({ read: read as never, romeNetworkId: 7, factory: FACTORY, gasPrice: async () => 128_950_000_000n, solUsdFeeds: async () => [FEED], bySolgate: true, now: () => 1_800_000_100_000, log: (e) => events.push(e) });
    const facts = await w.check();
    expect(facts).toMatchObject({ below: false, steps: { belowUsdc: false } });
    expect(Number(facts!.steps!.costWei) / 1e18).toBeCloseTo(8.34, 1);
    expect(Number(facts!.finishCostLamports) / 1e9).toBeCloseTo(0.0928, 3);
  });

  it("reads the USDC fee and the rent only with the switch on: the switch-off check reads what it read", async () => {
    const { w, read } = watch();
    await w.check();
    expect(read.mock.calls.map((c) => c[3])).not.toContain("setupFeeUsdc");
    expect(read.mock.calls.map((c) => c[3])).not.toContain("metadataRentLamports");
    expect((await w.check())?.steps).toBeUndefined();
  });
});

describe("the price setting", () => {
  it("is a plain decimal above zero, scaled to the feed's eight places; anything else is refused", () => {
    expect(parseSolUsd("93.4")).toBe(9_340_000_000n);
    expect(parseSolUsd("100")).toBe(10_000_000_000n);
    for (const bad of ["", "0", "0.0", "-1", "abc", "1e2", "93.123456789"]) expect(() => parseSolUsd(bad), bad).toThrow(/AGGLAYER_SOL_USD_PRICE/);
  });
  it("is read from the environment with the gas figure, both optional", () => {
    expect(testConfig({}).setupFee).toEqual({ finishGas: undefined, solUsd: undefined });
    expect(testConfig({ AGGLAYER_SETUP_FINISH_GAS: "50000000", AGGLAYER_SOL_USD_PRICE: "93.4" }).setupFee).toEqual({ finishGas: 50_000_000n, solUsd: "93.4" });
    expect(() => testConfig({ AGGLAYER_SETUP_FINISH_GAS: "lots" })).toThrow(/AGGLAYER_SETUP_FINISH_GAS/);
    expect(() => testConfig({ AGGLAYER_SETUP_FINISH_GAS: "0" })).toThrow(/AGGLAYER_SETUP_FINISH_GAS/);
    expect(() => testConfig({ AGGLAYER_SOL_USD_PRICE: "free" })).toThrow(/AGGLAYER_SOL_USD_PRICE/);
  });
});

describe("the chain's SOL/USD feeds, from the registry's oracle record", () => {
  const feed = "0x00000000000000000000000000000000000000fd";
  const book = "0x00000000000000000000000000000000000000fe";
  it("are the addresses the record names for SOL/USD first, then its other live forms (Rome's price book), none retired", () => {
    expect(solUsdFeedsOf({ feeds: { "SOL/USD-BOOK": { address: book }, "SOL/USD": { address: feed }, "ETH/USD": { address: "0x00000000000000000000000000000000000000ee" } } })).toEqual([feed, book]);
  });
  it("leave out a retired feed, another pair, a pair that only starts like it, a bad address, or no record at all", () => {
    expect(solUsdFeedsOf(null)).toEqual([]);
    expect(solUsdFeedsOf({})).toEqual([]);
    expect(solUsdFeedsOf({ feeds: { "ETH/USD": { address: feed } } })).toEqual([]);
    expect(solUsdFeedsOf({ feeds: { "SOL/USD": { address: feed, status: "retired" }, "SOLX/USD": { address: book }, "SOL/USD-BAD": { address: "0x12" } } })).toEqual([]);
    expect(solUsdFeedsOf({ feeds: { "SOL/USD": { address: feed, status: "retired" }, "SOL/USD-BOOK": { address: book } } })).toEqual([book]);
  });
});

// AGGLAYER_SOLANA_SETUP_RELAY: the worker's key pays the finish at 1.1 times the gas price (by default the v6 finish measured on the relay's own call, 47.5 million) from what the wallet paid; `covers` is the relay's gate.
describe("the Solana setup relay's gate on the fee", () => {
  /** A reference of 40,000,000 gas, padded by 1.3 (52,000,000) at 10 gwei x 1.1 = 11 gwei: 0.572 USDC; at 100 USD per SOL, 5,720,000 lamports (the gate's price of an estimate of 40,000,000). */
  function relay(over: { fee?: bigint; feeds?: () => Promise<Hex[]>; clock?: { t: number } } = {}) {
    const clock = over.clock ?? { t: 1_800_000_100_000 };
    const read = vi.fn(async (_net: number, to: Hex, _abi: Abi, fn: string): Promise<unknown> => {
      if (to === FACTORY && fn === "setupFeeLamports") return over.fee ?? 5_000_000n;
      if (to === FEED && fn === "decimals") return 8;
      if (to === FEED && fn === "latestRoundData") return [1n, 100n * 10n ** 8n, 0n, 1_800_000_000n + BigInt(Math.floor((clock.t - 1_800_000_100_000) / 1000)), 1n];
      throw new Error(`unexpected read ${fn}`);
    });
    const w = createSetupFeeWatch({ read: read as never, romeNetworkId: 7, factory: FACTORY, gasPrice: async () => 10n * 10n ** 9n, solUsdFeeds: over.feeds ?? (async () => [FEED]), finishGas: 40_000_000n, relay: true, now: () => clock.t, log: () => undefined });
    return { w, read, clock };
  }

  it("prices the reference finish padded by 1.3 at 1.1 times the gas price (as the gate prices an estimate), by default at the v6 relay finish gas, above every earlier measure", async () => {
    expect(await relay({ fee: 6_000_000n }).w.check()).toMatchObject({ finishGas: "40000000", finishCostLamports: "5720000", below: false });
    const bare = createSetupFeeWatch({ read: (async (_n: number, _t: Hex, _a: Abi, fn: string) => (fn === "setupFeeLamports" ? 1n : fn === "decimals" ? 8 : [1n, 100n * 10n ** 8n, 0n, 1_800_000_000n, 1n])) as never, romeNetworkId: 7, factory: FACTORY, gasPrice: async () => 10n * 10n ** 9n, solUsdFeeds: async () => [FEED], relay: true, now: () => 1_800_000_100_000, log: () => undefined });
    expect((await bare.check())?.finishGas).toBe(RELAY_FINISH_GAS_UNITS.toString());
    expect(RELAY_FINISH_GAS_UNITS).toBe(47_500_000n);
    expect(RELAY_FINISH_GAS_UNITS).toBeGreaterThan(STEPS_FINISH_GAS_UNITS);
  });

  /** The cost of a finish the proxy estimated at 40,000,000: padded by 1.3 (the SDK) at 1.1 times the gas price: 52,000,000 x 11 gwei = 0.572 USDC, 5,720,000 lamports at 100 USD per SOL. */
  const EST = 40_000_000n;
  it("covers a setup when the fee now and what the wallet paid both reach the cost of THIS setup's own finish estimate (padded by 1.3, at 1.1 times the gas price), equal included", async () => {
    const { w } = relay({ fee: 5_720_000n });
    expect(await w.covers(5_720_000n, EST)).toMatchObject({ ok: true, cost: "5720000", fee: "5720000", paid: "5720000" });
  });

  it("prices each setup from its own estimate, not from the reference: a finish that costs more than the reference is refused for a fee that covered the reference, and a cheaper one is covered", async () => {
    const { w } = relay({ fee: 6_000_000n });
    // the reference finish gas is 40,000,000 (cost 5,720,000 at the gate and in the watch): this setup's estimate of 60,000,000 costs 8,580,000
    expect(await w.covers(9_000_000n, 60_000_000n)).toMatchObject({ ok: false, why: "fee_below_cost", cost: "8580000" });
    // an estimate of 10,000,001 (a call that allocates nothing, about 10,001, would be cheaper still) costs 1,430,000.11 lamports, rounded up
    expect(await w.covers(9_000_000n, 10_000_001n)).toMatchObject({ ok: true, cost: "1430001" });
  });

  it("prices an estimate of 21,000 like any estimate (the proxy's floor of an emulation that succeeded): the cost is known and covered when the fee is; a zero is no figure", async () => {
    const { w } = relay({ fee: 9_000_000n });
    // 21,000 gas padded by 1.3 at the same gas price and SOL price as the 40,000,000 reference (5,720,000 lamports): 3,003 lamports
    expect(await w.covers(9_000_000n, 21_000n)).toMatchObject({ ok: true, cost: "3003" });
    expect(await w.covers(9_000_000n, 0n)).toMatchObject({ ok: false, why: "cost_unknown", cost: null });
  });

  it("keeps the finish gas of the latest estimated setup as the watch's reference, and says it is one", async () => {
    const { w } = relay({ fee: 9_000_000n });
    expect((await w.check())?.finishGas).toBe("40000000");
    await w.covers(9_000_000n, 55_000_000n);
    expect((await w.check())?.finishGas).toBe("55000000");
  });

  it("a 21,000 answer is an estimate like any other, so it becomes the watch's reference (the latest estimated setup's); a zero leaves the reference alone", async () => {
    const { w } = relay({ fee: 9_000_000n });
    await w.covers(9_000_000n, 55_000_000n);
    await w.covers(9_000_000n, 0n);
    expect((await w.check())?.finishGas).toBe("55000000");
    await w.covers(9_000_000n, 21_000n);
    expect((await w.check())?.finishGas).toBe("21000");
  });

  it("refuses when the fee now is below the cost, or what the wallet paid was", async () => {
    expect(await relay({ fee: 5_719_999n }).w.covers(9_000_000n, EST)).toMatchObject({ ok: false, why: "fee_below_cost" });
    expect(await relay({ fee: 9_000_000n }).w.covers(5_719_999n, EST)).toMatchObject({ ok: false, why: "paid_below_cost" });
  });

  it("has one threshold for the fee: the API's fee check (watch) and the worker's gate give the same verdict for a setup whose estimate is the reference, so the page never offers a relay the gate refuses", async () => {
    for (const [fee, ok] of [[5_719_999n, false], [5_720_000n, true], [6_600_000n, true], [8_800_000n, true]] as const) {
      const { w } = relay({ fee });
      expect((await w.check())?.below).toBe(!ok);
      expect(w.feeCovers()).toBe(ok);
      expect(await w.covers(fee, EST)).toMatchObject({ ok, cost: "5720000" });
    }
  });

  it("refuses when the cost is not known (no price), and when the last check is too old to trust", async () => {
    expect(await relay({ feeds: async () => [] }).w.covers(9_000_000n, EST)).toMatchObject({ ok: false, why: "cost_unknown", cost: null });
    const { w, clock, read } = relay({ fee: 9_000_000n });
    await w.check();
    expect(await w.covers(9_000_000n, EST)).toMatchObject({ ok: true });
    const before = read.mock.calls.length;
    // a check older than a minute is made again first; if that fails the old answer is not trusted past twice the interval
    read.mockImplementation(async () => { throw new Error("node down"); });
    clock.t += 21 * 60_000;
    expect(await w.covers(9_000_000n, EST)).toMatchObject({ ok: false, why: "cost_unknown" });
    expect(read.mock.calls.length).toBeGreaterThan(before);
  });

  it("offers the page the fee only while its check is one the worker would accept", async () => {
    const { w, clock } = relay({ fee: 6_000_000n });
    expect(w.feeCovers()).toBeNull();
    await w.check();
    expect(w.feeCovers()).toBe(true);
    clock.t += 21 * 60_000;
    expect(w.feeCovers()).toBeNull();
    expect(relay({ fee: 1_000n }).w.feeCovers()).toBeNull();
    const short = relay({ fee: 1_000n });
    await short.w.check();
    expect(short.w.feeCovers()).toBe(false);
    const unknown = relay({ feeds: async () => [] });
    await unknown.w.check();
    expect(unknown.w.feeCovers()).toBeNull();
  });
});
