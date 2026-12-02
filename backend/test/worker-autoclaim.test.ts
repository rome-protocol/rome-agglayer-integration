import { zeroAddress, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { createAutoClaim, worthClaiming } from "../src/worker/autoclaim.js";
import { ClaimPending, SendReverted } from "../src/worker/claimer.js";
import type { AutoClaimDepositSettings } from "../src/config.js";
import type { Transfer } from "../src/transfers/types.js";
import { harness, ROME, transfer } from "./worker-helpers.js";

// AGGLAYER_AUTOCLAIM_DEPOSITS: with Receive on, the worker claims a deposit from Ethereum to an EVM wallet that passes its guards, once, at settled; every other outcome is Ready to claim, where the person's own Claim is today's.

const USDC = "0x00000000000000000000000000000000000000c0";
const MEME = "0x00000000000000000000000000000000000000d0";
const GWEI = 10n ** 9n;
const SETTINGS: AutoClaimDepositSettings = {
  minUsd: "2.00", prices: [{ network: 0, address: zeroAddress, usd: "3000" }, { network: 0, address: USDC, usd: "1" }], unpriced: true, unpricedMinUnits: "1",
  maxPerHour: 10, maxPerDay: 60, maxPerRecipientPerDay: 5, maxGas: 3_000_000n, maxGasPrice: 150n * GWEI,
};
const ETH = 10n ** 18n;
/** An eligible deposit: ETH, 0.01 ETH = $30, posted, from Ethereum to an EVM wallet on Rome. */
const row = (over: Partial<Transfer> = {}) => transfer({ status: "settled", posted: true, amount: (ETH / 100n).toString(), ...over });

/** The stage markers the store counts: a claimed or ready_to_claim stage with `by: "worker"` and a time. */
const sendsOf = (rows: Transfer[]) => async (since: Date, recipient?: string): Promise<number> =>
  rows.reduce((n, r) => n + (["claimed", "ready_to_claim"] as const).filter((s) => (r.stages[s] as { by?: string; at: string } | undefined)?.by === "worker" && new Date(r.stages[s]!.at) >= since && (recipient === undefined || r.recipientAddress === recipient)).length, 0);

interface Opts { settings?: Partial<AutoClaimDepositSettings>; first?: boolean; stopped?: boolean; decimals?: number | undefined; balance?: bigint; gasPrice?: bigint; gas?: bigint | Error; enabled?: boolean; reserve?: bigint; more?: Transfer[]; sends?: (since: Date, recipient?: string) => Promise<number> }

function setup(rows: Transfer[], o: Opts = {}, deps: Parameters<typeof harness>[1] = {}) {
  const key = {
    balance: vi.fn(async () => o.balance ?? 10n * ETH),
    gasPrice: vi.fn(async () => o.gasPrice ?? 75n * GWEI),
    estimate: vi.fn(async () => {
      if (o.gas instanceof Error) throw o.gas;
      return o.gas ?? 2_500_000n;
    }),
  };
  const h = harness(rows, { receiveEnabled: () => true, ...deps });
  const auto = createAutoClaim({
    settings: { ...SETTINGS, ...o.settings }, enabled: () => o.enabled ?? true, romeNetworkId: ROME, sends: o.sends ?? sendsOf(h.rows), firstClaimIsSenders: async () => o.first === true,
    ...(o.stopped !== undefined && { stopped: async () => o.stopped === true }), decimals: async () => ("decimals" in o ? o.decimals : 18), key, reserveWei: o.reserve ?? 0n, now: h.deps.now as () => number, log: h.deps.log as never,
  });
  // The worker reads its dependencies on every use, so the auto-claim made after it is the one it asks.
  h.deps.depositClaims = auto;
  return { ...h, auto, key };
}
const skipsOf = (auto: { metrics(): string }, reason: string): number => Number(new RegExp(`autoclaim_skipped_total\\{reason="${reason}"\\} (\\d+)`).exec(auto.metrics())?.[1] ?? NaN);

describe("the dust floor's valuation", () => {
  const q = (amount: bigint, o: Partial<{ network: number; address: string; decimals: number }> = {}) => ({ network: 0, address: zeroAddress, amount, decimals: 18, ...o });
  it("values a priced token by its price and decimals, at or above the floor", () => {
    // ETH at $3000: the floor of $2.00 is 0.000666... ETH.
    expect(worthClaiming(SETTINGS, q(ETH / 100n))).toBe("ok");
    expect(worthClaiming(SETTINGS, q(666_666_666_666_666n))).toBe("below_min");
    expect(worthClaiming(SETTINGS, q(666_666_666_666_667n))).toBe("ok");
    // A stable coin at $1 with 6 places: exactly $2.00 is claimed, a unit less is not.
    expect(worthClaiming(SETTINGS, q(2_000_000n, { address: USDC, decimals: 6 }))).toBe("ok");
    expect(worthClaiming(SETTINGS, q(1_999_999n, { address: USDC, decimals: 6 }))).toBe("below_min");
  });
  it("matches a price row by network and address in any letter case", () => {
    expect(worthClaiming(SETTINGS, q(2_000_000n, { address: USDC.toUpperCase().replace("0X", "0x"), decimals: 6 }))).toBe("ok");
    expect(worthClaiming(SETTINGS, q(2_000_000n, { network: 3, address: USDC, decimals: 6 }))).toBe("ok"); // another origin network has no row: unpriced, one whole unit is 1_000_000
  });
  it("claims a token with no price row from one whole unit, by its own decimals; below that, or with the unpriced setting false, it is left", () => {
    expect(worthClaiming(SETTINGS, q(10n ** 18n, { address: MEME }))).toBe("ok");
    expect(worthClaiming(SETTINGS, q(10n ** 18n - 1n, { address: MEME }))).toBe("below_min");
    expect(worthClaiming(SETTINGS, q(10n ** 6n, { address: MEME, decimals: 6 }))).toBe("ok");
    expect(worthClaiming(SETTINGS, q(10n ** 6n - 1n, { address: MEME, decimals: 6 }))).toBe("below_min");
    expect(worthClaiming({ ...SETTINGS, unpriced: false }, q(10n ** 30n, { address: MEME }))).toBe("unpriced");
    expect(worthClaiming({ ...SETTINGS, unpricedMinUnits: "0.5" }, q(5n * 10n ** 17n, { address: MEME }))).toBe("ok");
  });
  it("is a price for the floor, never an allowlist: a token with no row is claimed", () => {
    expect(worthClaiming({ ...SETTINGS, prices: [] }, q(10n ** 18n, { address: MEME }))).toBe("ok");
  });
});

describe("the worker claims an eligible deposit, once, at settled", () => {
  it("sends one claim, records it as the worker's, and the row is claimed with no Ready to claim", async () => {
    const h = setup([row()]);
    await h.worker.tick();
    expect(h.sent).toHaveLength(1);
    expect(h.rows[0]!.status).toBe("received");
    const stages = h.rows[0]!.stages;
    expect(Object.keys(stages)).not.toContain("ready_to_claim");
    expect(stages.claimed).toMatchObject({ txHash: h.hash(0xc1), by: "worker" });
    expect(h.auto.metrics()).toContain("autoclaim_sent_total 1");
    expect(h.auto.tracked()).toBe(0); // the stage is written: the memory let go of the send
  });

  it("with the switch off it is today: ready_to_claim, no claim, nothing counted", async () => {
    const h = setup([row()], { enabled: false });
    await h.worker.tick();
    expect(h.sent).toHaveLength(0);
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.auto.metrics()).not.toMatch(/reason="\w+"\} [1-9]/);
  });

  it("with the In switch off it sends nothing", async () => {
    const h = setup([row()], {}, { inboundEnabled: () => false });
    await h.worker.tick();
    expect(h.sent).toHaveLength(0);
    expect(h.rows[0]!.status).toBe("ready_to_claim");
  });

  it("leaves what is not its business: a message, another chain's deposit, an outbound row, with nothing counted", async () => {
    const h = setup([row({ id: "00000000-0000-4000-8000-000000000011", leafType: 1 }), row({ id: "00000000-0000-4000-8000-000000000012", originNetwork: 3, depositCount: 5 })]);
    await h.worker.tick();
    expect(h.sent).toHaveLength(0);
    expect(h.rows.map((r) => r.status)).toEqual(["ready_to_claim", "ready_to_claim"]);
    expect(h.auto.metrics()).not.toMatch(/reason="\w+"\} [1-9]/);
  });

  it("tries a row once: a row at ready_to_claim is the person's and is never claimed by the worker", async () => {
    const h = setup([row({ status: "ready_to_claim" })]);
    for (let i = 0; i < 3; i++) await h.worker.tick();
    expect(h.sent).toHaveLength(0);
    expect(h.rows[0]!.status).toBe("ready_to_claim");
  });
});

describe("every guard sends the row to its person, counted by reason", () => {
  const cases: [string, Opts, Partial<Transfer>][] = [
    ["recorder_only", {}, { posted: false }],
        ["solana_wallet", {}, { toSolanaWallet: true }],
    ["first_claim", { first: true }, {}],
    ["stopped", { stopped: true }, {}],
    ["no_decimals", { decimals: undefined }, {}],
    ["below_min", {}, { amount: "1000" }],
    ["below_min", {}, { tokenAddress: "0x00000000000000000000000000000000000000d0", amount: (10n ** 18n - 1n).toString() }],
    ["unpriced", { settings: { unpriced: false } }, { tokenAddress: "0x00000000000000000000000000000000000000d0", amount: (10n ** 30n).toString() }],
    ["over_cap", { sends: async () => 10 }, {}],
    ["key_short", { balance: 1n }, {}],
    ["gas_price", { gasPrice: 151n * GWEI }, {}],
    ["over_gas", { gas: 3_000_001n }, {}],
    ["would_fail", { gas: new Error("execution reverted") }, {}],
  ];
  for (const [reason, opts, over] of cases) {
    it(`${reason}: ${JSON.stringify(over, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`, async () => {
      const h = setup([row(over)], opts);
      await h.worker.tick();
      expect(h.sent).toHaveLength(0);
      expect(h.claimer.claim).not.toHaveBeenCalled();
      expect(h.rows[0]!.status).toBe("ready_to_claim");
      expect(h.calls.attention).toEqual([]);
      expect(skipsOf(h.auto, reason)).toBe(1);
    });
  }

  it("a book or node that does not answer is a skip, never a claim", async () => {
    const h = setup([row()], {});
    const failing = createAutoClaim({
      settings: SETTINGS, enabled: () => true, romeNetworkId: ROME, sends: async () => 0, firstClaimIsSenders: async () => false, stopped: async () => { throw new Error("book unreachable"); }, decimals: async () => 18,
      key: { balance: async () => 10n ** 19n, gasPrice: async () => GWEI, estimate: async () => 1n }, reserveWei: 0n,
    });
    expect(await failing.eligible(h.rows[0]!)).toBe("unread");
    expect(skipsOf(failing, "unread")).toBe(1);
  });

  it("the key's balance covers the claim at the gas price now with a tenth on top, plus the finisher's reserve", async () => {
    // 2.5M gas at 75 gwei = 0.1875 ETH-units of Rome gas; with a tenth 0.20625.
    const need = (2_500_000n * 75n * GWEI * 11n + 9n) / 10n;
    expect(skipsOf((await run({ balance: need - 1n })).auto, "key_short")).toBe(1);
    expect((await run({ balance: need })).sent).toHaveLength(1);
    expect(skipsOf((await run({ balance: need, reserve: 5n })).auto, "key_short")).toBe(1);
    async function run(o: Opts) {
      const h = setup([row()], o);
      await h.worker.tick();
      return h;
    }
  });

  it("the key busy with another claim (or a finish): the row goes to its person", async () => {
    const h = setup([row()]);
    h.claimer.inFlight.mockResolvedValue(true);
    await h.worker.tick();
    expect(h.sent).toHaveLength(0);
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(skipsOf(h.auto, "key_busy")).toBe(1);
  });

  it("a refused send goes to ready_to_claim at once, with no failure flag and no count", async () => {
    const h = setup([row()]);
    h.claimer.claim.mockRejectedValue(new Error("the hot key signs no claim whose max fee is above its cap"));
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.calls.attention).toEqual([]);
    expect(skipsOf(h.auto, "send_failed")).toBe(1);
    expect(h.rows[0]!.stages.ready_to_claim).not.toHaveProperty("by");
  });

  it("a claim that mined and reverted goes to ready_to_claim carrying the worker's marker and the hash, not as the stage's transaction, and the caps count it, also for a worker that started later", async () => {
    const h = setup([row()]);
    h.claimer.claim.mockRejectedValue(new SendReverted(h.hash(0xdead), "claim"));
    await h.worker.tick();
    const stage = h.rows[0]!.stages.ready_to_claim as unknown as Record<string, unknown>;
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(stage).toMatchObject({ by: "worker", hash: h.hash(0xdead), txHash: null });
    expect(h.auto.tracked()).toBe(0);
    // A worker that starts afterwards counts it from the record: with the hour's cap at 1, the next deposit is over the cap.
    const again = createAutoClaim({
      settings: { ...SETTINGS, maxPerHour: 1 }, enabled: () => true, romeNetworkId: ROME, sends: sendsOf(h.rows), firstClaimIsSenders: async () => false, decimals: async () => 18, key: h.key, reserveWei: 0n, now: h.deps.now as () => number, log: () => {},
    });
    expect(await again.eligible(row({ id: "00000000-0000-4000-8000-000000000099", depositCount: 9 }))).toBe("over_cap");
  });
});

describe("the caps", () => {
  it("the hour, the day and one recipient's day each hold, and a send not yet written is counted from the worker's memory", async () => {
    const rows = [row()];
    const mk = (settings: Partial<AutoClaimDepositSettings>, sends: number) => setup(rows.map((r) => ({ ...r })), { settings, sends: async () => sends });
    for (const [settings, reason] of [[{ maxPerHour: 3 }, "hour"], [{ maxPerDay: 3 }, "day"], [{ maxPerRecipientPerDay: 3 }, "recipient"]] as const) {
      const h = mk(settings, 3);
      expect(await h.auto.eligible(h.rows[0]!), reason).toBe("over_cap");
      const ok = mk(settings, 2);
      expect(await ok.auto.eligible(ok.rows[0]!), reason).toBeNull();
    }
    const h = setup([row()], { sends: async () => 0, settings: { maxPerHour: 1 } });
    expect(await h.auto.eligible(h.rows[0]!)).toBeNull();
    h.auto.sent(h.rows[0]!); // sent a moment ago, the stage is not written yet
    expect(await h.auto.eligible(h.rows[0]!)).toBe("over_cap");
    h.auto.settled(h.rows[0]!.id);
    expect(await h.auto.eligible(h.rows[0]!)).toBeNull();
  });

  it("the hourly cap at 1: the first deposit is claimed and the second goes to its person", async () => {
    const h = setup([row(), row({ id: "00000000-0000-4000-8000-000000000002", depositCount: 5, recipientAddress: "0x00000000000000000000000000000000000000a2", userAddress: "0x00000000000000000000000000000000000000a2" })], { settings: { maxPerHour: 1 } });
    h.destination.isClaimed.mockImplementation(async (q) => h.claimed.has(`${q.networkId}/${q.sourceNetwork}/${q.depositCount}`));
    h.claimer.claim.mockImplementation(async (call) => {
      h.sent.push(call);
      h.claimed.add(`${ROME}/0/${h.sent.length === 1 ? 4 : 5}`);
      return h.hash(0xc1 + h.sent.length);
    });
    await h.worker.tick();
    expect(h.sent).toHaveLength(1);
    expect(h.rows.map((r) => r.status)).toEqual(["received", "ready_to_claim"]);
    expect(skipsOf(h.auto, "over_cap")).toBe(1);
  });

  it("hold in the path of every hot-key claim: with Receive off a row past a cap waits at settled and sends nothing; under it the claim is recorded as the worker's", async () => {
    const capped = setup([transfer({ status: "settled" })], { settings: { maxPerHour: 2 }, sends: async () => 2 }, { receiveEnabled: () => false });
    await capped.worker.tick();
    expect(capped.sent).toHaveLength(0);
    expect(capped.rows[0]!.status).toBe("settled");
    expect(skipsOf(capped.auto, "over_cap")).toBe(1);
    const open = setup([transfer({ status: "settled" })], { settings: { maxPerHour: 2 }, sends: async () => 1 }, { receiveEnabled: () => false });
    await open.worker.tick();
    expect(open.sent).toHaveLength(1);
    expect(open.rows[0]!.stages.claimed).toMatchObject({ by: "worker" });
  });

  it("no cap set: the Receive-off path is exactly as it was", async () => {
    const h = setup([transfer({ status: "settled" })], { settings: { maxPerHour: undefined, maxPerDay: undefined, maxPerRecipientPerDay: undefined } }, { receiveEnabled: () => false });
    await h.worker.tick();
    expect(h.sent).toHaveLength(1);
  });
});

describe("a claim of the worker's own still in the pool is read, not tried again", () => {
  const pending = (h: ReturnType<typeof setup>) => h.claimer.claim.mockImplementation(async (call) => {
    h.sent.push(call);
    throw new ClaimPending(h.hash(0xaa));
  });

  it("stays at settled while the claim is in the pool, then moves to claimed as the worker's when the chain shows it", async () => {
    const h = setup([row()]);
    pending(h);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
    expect(h.auto.tracked()).toBe(1); // counted from memory
    h.claimer.inFlight.mockResolvedValue(true);
    await h.worker.tick();
    await h.worker.tick();
    expect(h.sent).toHaveLength(1); // never sent again
    expect(h.rows[0]!.status).toBe("settled");
    h.claimed.add(`${ROME}/0/4`);
    await h.worker.tick();
    expect(h.rows[0]!.stages.claimed).toMatchObject({ by: "worker", txHash: h.hash(0xaa) });
    expect(h.sent).toHaveLength(1);
    expect(h.auto.tracked()).toBe(0);
  });

  it("gone from the pool and mined as a revert: ready_to_claim with the worker's marker and the hash, counted", async () => {
    const h = setup([row()]);
    pending(h);
    (h.claimer as { receipt?: unknown }).receipt = vi.fn(async () => ({ status: "0x0" as Hex }));
    await h.worker.tick();
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.rows[0]!.stages.ready_to_claim).toMatchObject({ by: "worker", hash: h.hash(0xaa) });
    expect(h.sent).toHaveLength(1);
  });

  it("gone from the pool with no receipt: ready_to_claim, nothing counted, no retry", async () => {
    const h = setup([row()]);
    pending(h);
    (h.claimer as { receipt?: unknown }).receipt = vi.fn(async () => null);
    await h.worker.tick();
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.rows[0]!.stages.ready_to_claim).not.toHaveProperty("by");
    expect(h.auto.tracked()).toBe(0);
    expect(h.sent).toHaveLength(1);
  });
});

describe("the person's own claim and a Solana wallet are untouched", () => {
  it("a claim someone else made before the worker acted moves the row on without a worker send or marker", async () => {
    const h = setup([row()]);
    h.claimed.add(`${ROME}/0/4`);
    await h.worker.tick();
    expect(h.sent).toHaveLength(0);
    expect(h.rows[0]!.stages.claimed).not.toHaveProperty("by");
  });

  it("with Receive on, a Solana wallet's deposit still reaches ready_to_claim with its count of the Rome account", async () => {
    const h = setup([row({ toSolanaWallet: true })]);
    await h.worker.tick();
    expect(h.sent).toHaveLength(0);
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.rows[0]!.stages.ready_to_claim).toMatchObject({ balance: "5000" });
  });
});
