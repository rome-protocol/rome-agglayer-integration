import { parseAbi, parseUnits, type Abi, type Hex } from "viem";
import type { Config } from "../config.js";
import { createRouteReads, readContract } from "../routes/reader.js";
import { scrub } from "../text.js";
import { romeRpc } from "../worker/env.js";
import type { RegistrySource } from "./registry.js";

// With SETUP_BY_SOLGATE on, Solgate's worker sends the name and the finish of every setup, whichever wallet began it, so BOTH fees are checked against both steps at 1.1 times the gas price (what the worker's key pays):
// the SOL fee in lamports at the chain's SOL/USD price, and the USDC fee in wei (the chain's coin is a dollar: no price needed). A fee that falls below the cost never stops a setup (Rome pays the shortfall as its own pricing
// miss); the alert says the owner should raise it. Off, the check is what it was (the finish alone, at the gas price).
//
// Is the setup fee in SOL still enough for Solgate to finish a Solana wallet's setup? A Solana wallet pays the factory's one owner-set `setupFeeLamports` at `begin`; Solgate's worker then
// pays the Rome gas of the factory's `finish` from its own Rome account (worker/finisher.ts). Rome gas follows the Rome chain's gas price, which moves, so the fee can fall below the cost. This compares the two, from the
// Rome chain's own reads only: the gas a Finish takes times `eth_gasPrice`, turned into lamports by the chain's on-chain SOL/USD feeds (the registry's oracle record names them; never an outside price API). Below: a
// warning in the log, a flag in the health details, a metric. The owner then resets the fee (setSetupFeeLamports); nothing here writes to the chain.

// a Rome call's gas is the proxy's estimate of that call, never a fixed number (whether the call allocates storage changes it). The Solana setup relay's gate (`covers`) therefore prices the one pending setup it is asked
// about from that setup's own finish estimate. The figures below are only the REFERENCE of the periodic watch (the log, /readyz, the metric and the page's `feeCovers`), which prices a setup that does not exist yet: a forecast, never a gate.

/**
 * A reference figure for the watch only: the gas of Finish as measured, 44,845,291 gas used by an EVM finish of a real token (4 Nov 2026). A Finish of another token may differ
 * (one that allocates a new account costs more); the setting AGGLAYER_SETUP_FINISH_GAS replaces it, and in the worker, a finish its gate has estimated replaces both (its log and metric); the API's /readyz and the page's fee check keep the setting or the measured figure. The proxy's estimate cannot be asked for a setup that is not pending.
 */
export const FINISH_GAS_UNITS = 44_845_291n;
/** With the setup by Solgate on: the finish's highest measured gas, the worker's own finish of a token on a Rome test chain (0x4f73af84755f…, 44,880,316 gas, 5 Nov 2026). */
export const STEPS_FINISH_GAS_UNITS = 44_880_316n;
/** The watch's reference for the relay's finish (a v6 finish of a setup begun with `beginFromSolana`): 47.5 million gas, a finish of 14 Nov 2026 on a Rome test chain (tx 0x33e9..a812). */
export const RELAY_FINISH_GAS_UNITS = 47_500_000n;
/** The name's gas is the mint rent (the factory's `metadataRentLamports`) plus this: 13,733,800 + 177,642 = 13,911,442, the owner's `metadata` as measured. */
export const NAME_GAS_EXTRA = 177_642n;
/** The rent when the factory cannot be asked. */
const MEASURED_RENT = 13_733_800n;
/** The SDK sends each call with its estimate padded by 1.3 (the same pad as the worker's up-front check). */
const padded = (gas: bigint): bigint => (gas * 13n) / 10n;
/** The chain's coin is USDC, taken as one US dollar (the oracle is read for SOL only). */
const WEI_PER_DOLLAR = 10n ** 18n;
const LAMPORTS_PER_SOL = 10n ** 9n;
/** The setting's price is kept to the places a feed answers. */
const PRICE_PLACES = 8;
const feedAbi = parseAbi(["function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)", "function decimals() view returns (uint8)"]);
const factoryAbi = parseAbi(["function setupFeeLamports() view returns (uint64)", "function setupFeeUsdc() view returns (uint256)", "function metadataRentLamports() view returns (uint64)"]);

/** An answer older than this is not a live price (a feed that stopped). */
export const MAX_PRICE_AGE_SECONDS = 3600n;

/** The chain's live SOL/USD feeds in the registry's oracle record: "SOL/USD" first, then its other forms ("SOL/USD-BOOK",...), none retired, each a real address. Empty when the record names none. */
export function solUsdFeedsOf(oracle: { feeds?: Record<string, { address?: string; status?: string }> } | null): Hex[] {
  const live = Object.entries(oracle?.feeds ?? {}).filter(([pair, f]) => (pair === "SOL/USD" || pair.startsWith("SOL/USD-")) && f.status !== "retired" && typeof f.address === "string" && /^0x[0-9a-fA-F]{40}$/.test(f.address));
  live.sort(([a], [b]) => Number(b === "SOL/USD") - Number(a === "SOL/USD"));
  return live.map(([, f]) => (f.address as string).toLowerCase() as Hex);
}

type Read = <T>(networkId: number, to: Hex, abi: Abi, functionName: string, args: readonly unknown[]) => Promise<T>;

/** AGGLAYER_SOL_USD_PRICE as an integer of eight places. Refused unless it is a plain decimal above zero. */
export function parseSolUsd(text: string): bigint {
  if (!/^\d+(\.\d{1,8})?$/.test(text) || Number(text) === 0) throw new Error("AGGLAYER_SOL_USD_PRICE must be a plain decimal above 0, such as 93.4, with at most eight places");
  return parseUnits(text, PRICE_PLACES);
}

interface StepsFacts { nameGas: bigint; feeUsdc: bigint }

export interface SetupFeeFacts {
  /** When this was checked (ISO, UTC). */
  checkedAt: string;
  /** The factory's `setupFeeLamports` now. */
  feeLamports: string;
  /** The reference gas of a Finish (in the worker the latest finish the gate priced, else, and always in the API, the setting or the measured figure: a forecast, not a gate; with the relay on, priced padded by 1.3 as the gate prices an estimate), the Rome chain's gas price (wei) and the cost of the two in lamports; null when no SOL price is known. */
  finishGas: string;
  gasPriceWei: string;
  finishCostLamports: string | null;
  /** The SOL price in USD used, as a decimal, and where it came from: the chain's feed, the setting, or none. */
  solUsd: string | null;
  priceSource: "oracle" | "setting" | null;
  /** True when the fee is under the cost, false when it covers it, null when the cost is not known. With the setup by Solgate on, `finishCostLamports` is the cost of the name and the finish together. */
  below: boolean | null;
  /** With the setup by Solgate on only: the name's gas, what the two steps cost Solgate in wei (at 1.1 times the gas price) and in lamports, the USDC fee in wei, and whether it is under the cost. */
  steps?: { nameGas: string; costWei: string; costLamports: string | null; feeUsdcWei: string; belowUsdc: boolean };
}

export function createSetupFeeWatch(o: {
  read: Read;
  romeNetworkId: number;
  factory: Hex;
  /** `eth_gasPrice` on the Rome chain, in wei. */
  gasPrice(): Promise<bigint>;
  /** The chain's SOL/USD feeds (the registry's oracle record), in the order to try; empty when it names none. */
  solUsdFeeds(): Promise<Hex[]>;
  /** AGGLAYER_SOL_USD_PRICE: used only when the feed cannot be read. */
  solUsdSetting?: string;
  finishGas?: bigint;
  /** SETUP_BY_SOLGATE: check both fees against the name and the finish at 1.1 times the gas price. Off: the finish alone, as before. */
  bySolgate?: boolean;
  /** AGGLAYER_SOLANA_SETUP_RELAY (and SETUP_BY_SOLGATE off): the reference is priced as the relay's gate prices an estimate: the finish gas padded by 1.3 (the SDK's pad) at 1.1 times the gas price (what the worker's key pays), by default the v6 finish measured on the relay's own call (RELAY_FINISH_GAS_UNITS). So the API never offers a relay the gate would refuse for that gas. */
  relay?: boolean;
  now?: () => number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
}) {
  const now = o.now ?? Date.now;
  const log = o.log ?? ((event: string, fields?: Record<string, unknown>) => console.log(JSON.stringify({ level: "info", time: now(), event, ...fields })));
  const by = o.bySolgate === true;
  const relay = o.relay === true && !by;
  const reference = o.finishGas ?? (by ? STEPS_FINISH_GAS_UNITS : relay ? RELAY_FINISH_GAS_UNITS : FINISH_GAS_UNITS);
  /** The gas of the latest finish the relay's gate was given an estimate for: the watch's reference once there is one. Set in the worker process only (the gate runs there); the API's watch keeps the setting or the measured figure. */
  let seen: bigint | undefined;
  let lastPrice: { answer: bigint; places: number } | null = null;
  let last: SetupFeeFacts | null = null;

  /** The SOL price as [answer, places, source]: the first of the chain's feeds that answers a positive price updated within MAX_PRICE_AGE_SECONDS, then the setting. Null when neither gives one. */
  async function solPrice(): Promise<{ answer: bigint; places: number; source: "oracle" | "setting" } | null> {
    let feeds: Hex[] = [];
    try {
      feeds = await o.solUsdFeeds();
    } catch (e) {
      log("setup fee check: the registry's oracle record could not be read", { reason: scrub(e) });
    }
    for (const feed of feeds) {
      try {
        const [round, places] = await Promise.all([o.read<readonly [bigint, bigint, bigint, bigint, bigint]>(o.romeNetworkId, feed, feedAbi, "latestRoundData", []), o.read<number>(o.romeNetworkId, feed, feedAbi, "decimals", [])]);
        if (round[1] > 0n && BigInt(Math.floor(now() / 1000)) - round[3] <= MAX_PRICE_AGE_SECONDS) return { answer: round[1], places: Number(places), source: "oracle" };
        log("setup fee check: a SOL price feed is stale or empty", { feed, updatedAt: round[3].toString() });
      } catch (e) {
        log("setup fee check: a SOL price feed could not be read", { feed, reason: scrub(e) });
      }
    }
    return o.solUsdSetting ? { answer: parseSolUsd(o.solUsdSetting), places: PRICE_PLACES, source: "setting" } : null;
  }

  /** With the setup by Solgate on: the name's gas (the factory's mint rent plus 177,642; the measured rent when it cannot be read) and the USDC fee. */
  async function stepsFacts(): Promise<StepsFacts> {
    const [rent, feeUsdc] = await Promise.all([o.read<bigint>(o.romeNetworkId, o.factory, factoryAbi, "metadataRentLamports", []).then((r) => BigInt(r), () => MEASURED_RENT), o.read<bigint>(o.romeNetworkId, o.factory, factoryAbi, "setupFeeUsdc", [])]);
    return { nameGas: rent + NAME_GAS_EXTRA, feeUsdc: BigInt(feeUsdc) };
  }

  return {
    /** One check. Never throws: a failed read is logged and the last answer stays. */
    async check(): Promise<SetupFeeFacts | null> {
      try {
        const gas = seen ?? reference;
        const [fee, gasPrice, price, extra] = await Promise.all([o.read<bigint>(o.romeNetworkId, o.factory, factoryAbi, "setupFeeLamports", []), o.gasPrice(), solPrice(), by ? stepsFacts() : Promise.resolve(null)]);
        // The cost in wei (the coin is a dollar) -> lamports at the SOL price, rounded up. With the setup by Solgate on it is the name and the finish at 1.1 times the gas price, the worker's price.
        const costWei = by ? (gas + (extra as StepsFacts).nameGas) * ((gasPrice * 11n) / 10n) : relay ? padded(gas) * ((gasPrice * 11n) / 10n) : gas * gasPrice;
        const cost = price ? ceilDiv(costWei * 10n ** BigInt(price.places) * LAMPORTS_PER_SOL, price.answer * WEI_PER_DOLLAR) : null;
        const below = cost === null ? null : BigInt(fee) < cost;
        lastPrice = price ? { answer: price.answer, places: price.places } : null;
        last = {
          checkedAt: new Date(now()).toISOString(), feeLamports: BigInt(fee).toString(), finishGas: gas.toString(), gasPriceWei: gasPrice.toString(), finishCostLamports: cost === null ? null : cost.toString(),
          solUsd: price ? decimal(price.answer, price.places) : null, priceSource: price?.source ?? null, below,
          ...(by && { steps: { nameGas: (extra as StepsFacts).nameGas.toString(), costWei: costWei.toString(), costLamports: cost === null ? null : cost.toString(), feeUsdcWei: (extra as StepsFacts).feeUsdc.toString(), belowUsdc: (extra as StepsFacts).feeUsdc < costWei } }),
        };
        if (by) {
          const shared = { gasPriceWei: last.gasPriceWei, nameGas: last.steps!.nameGas, finishGas: last.finishGas };
          const action = (coin: string) => `the owner raises setupFee${coin === "SOL" ? "Lamports" : "Usdc"}; until then Rome pays the shortfall`;
          if (below) log("setup fee below the cost of the steps Solgate sends", { coin: "SOL", fee: last.feeLamports, cost: last.finishCostLamports, ...shared, solUsd: last.solUsd, priceSource: last.priceSource, action: action("SOL") });
          if (last.steps!.belowUsdc) log("setup fee below the cost of the steps Solgate sends", { coin: "USDC", fee: last.steps!.feeUsdcWei, cost: last.steps!.costWei, ...shared, action: action("USDC") });
        } else if (below) log("setup fee below the cost of Finish", { feeLamports: last.feeLamports, finishCostLamports: last.finishCostLamports, gasPriceWei: last.gasPriceWei, solUsd: last.solUsd, priceSource: last.priceSource, action: "the owner resets setupFeeLamports" });
        if (cost === null) log("setup fee cost not known", { feeLamports: last.feeLamports, why: "no SOL price: the chain's feed could not be read and AGGLAYER_SOL_USD_PRICE is not set" });
      } catch (e) {
        log("setup fee check failed", { reason: scrub(e) });
      }
      return last;
    },
    /** The last check, for the health details; null before the first one. */
    details: (): SetupFeeFacts | null => last,
    /** What the API offers the page: the factory's fee covers the cost (true), is below it (false), or is not known (null: no check yet, the cost unknown, or a check older than the worker accepts, so the page never promises a finish the worker refuses). */
    feeCovers(): boolean | null {
      if (!last || last.below === null || now() - Date.parse(last.checkedAt) > 2 * SETUP_FEE_CHECK_EVERY_MS) return null;
      return !last.below;
    },
    /**
 * The Solana setup relay's gate: may the worker's key pay for the finish of THIS setup, whose wallet paid `paidLamports`, and whose finish the proxy estimated at `finishGas`? The cost is that estimate padded by 1.3 (the SDK's pad)
 * at 1.1 times the gas price, as the worker pays, in lamports at the SOL price. Yes only when the SOL price and the gas price are known from a check no older than twice the check interval (a stale or failed check refuses), and the
 * factory's `setupFeeLamports` now covers the cost, and so did what the wallet paid. An estimate of 21,000 is priced like any other (the proxy's floor of an emulation that succeeded); the cost is unknown only when the estimate failed, so a zero stands for that here. Checks again first when the last check is older than a minute. Never throws.
 */
    async covers(paidLamports: bigint, finishGas: bigint): Promise<{ ok: boolean; why?: "cost_unknown" | "fee_below_cost" | "paid_below_cost"; cost: string | null; fee: string | null; paid: string }> {
      if (!last || now() - Date.parse(last.checkedAt) > 60_000) await this.check();
      const facts = last;
      const paid = paidLamports.toString();
      if (finishGas > 0n) seen = finishGas;
      const price = lastPrice;
      if (!facts || !price || finishGas <= 0n || now() - Date.parse(facts.checkedAt) > 2 * SETUP_FEE_CHECK_EVERY_MS) return { ok: false, why: "cost_unknown", cost: null, fee: facts?.feeLamports ?? null, paid };
      const costWei = padded(finishGas) * ((BigInt(facts.gasPriceWei) * 11n) / 10n);
      const cost = ceilDiv(costWei * 10n ** BigInt(price.places) * LAMPORTS_PER_SOL, price.answer * WEI_PER_DOLLAR);
      const fee = BigInt(facts.feeLamports);
      const shown = { cost: cost.toString(), fee: facts.feeLamports, paid };
      if (fee < cost) return { ok: false, why: "fee_below_cost", ...shown };
      if (paidLamports < cost) return { ok: false, why: "paid_below_cost", ...shown };
      return { ok: true, ...shown };
    },
    /** Checks now and then every `everyMs`, until `stop` is aborted. */
    async run(stop: AbortSignal, everyMs = SETUP_FEE_CHECK_EVERY_MS, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
      while (!stop.aborted) {
        await this.check();
        await sleep(everyMs);
      }
    },
    /** Prometheus text: the fee and the cost in lamports, and 1 when the fee is below the cost (left out while the cost is not known). */
    metrics(): string {
      const g = (name: string, help: string, v: string) => `# HELP ${name} ${help}\n# TYPE ${name} gauge\n${name} ${v}\n`;
      if (!last) return "";
      if (last.steps) {
        return (
          g("agglayer_setup_fee_lamports", "The factory's setup fee for a Solana wallet, in lamports.", last.feeLamports) +
          g("agglayer_setup_fee_usdc", "The factory's setup fee for an EVM wallet, in USDC.", decimal(BigInt(last.steps.feeUsdcWei), 18)) +
          (last.steps.costLamports !== null ? g("agglayer_setup_steps_cost_lamports", "What Solgate pays for the name and the finish of a setup now, in lamports (gas times 1.1 times the gas price, at the SOL price).", last.steps.costLamports) : "") +
          g("agglayer_setup_steps_cost_usdc", "What Solgate pays for the name and the finish of a setup now, in USDC (gas times 1.1 times the gas price).", decimal(BigInt(last.steps.costWei), 18)) +
          (last.below !== null ? g("agglayer_setup_fee_below_cost", "1 when the setup fee in SOL is below the cost of the name and the finish.", last.below ? "1" : "0") : "") +
          g("agglayer_setup_fee_usdc_below_cost", "1 when the setup fee in USDC is below the cost of the name and the finish.", last.steps.belowUsdc ? "1" : "0")
        );
      }
      return (
        g("agglayer_setup_fee_lamports", "The factory's setup fee for a Solana wallet, in lamports.", last.feeLamports) +
        (last.finishCostLamports !== null ? g("agglayer_setup_finish_cost_lamports", "What Solgate pays to finish a Solana wallet's setup now, in lamports (a reference finish gas, padded by 1.3 for the relay, times the gas price, at the SOL price; the gate prices each setup from its own estimate).", last.finishCostLamports) : "") +
        (last.below !== null ? g("agglayer_setup_fee_below_cost", "1 when the setup fee in SOL is below the cost of Finish.", last.below ? "1" : "0") : "")
      );
    },
  };
}

export const SETUP_FEE_CHECK_EVERY_MS = 10 * 60_000;

const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;
/** An integer of `places` decimals as plain text without trailing zeros. */
function decimal(v: bigint, places: number): string {
  const s = v.toString().padStart(places + 1, "0");
  const whole = s.slice(0, s.length - places);
  const frac = s.slice(s.length - places).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}
/**
 * The check for the Rome chain this deployment serves: its factory (AGGLAYER_SPL_ADAPTER_FACTORY), its node (ROME_RPC_URL, else the registry chain record's) and its oracle record. Undefined without the factory or the
 * Rome network id (nothing to check). Read-only: eth_call, eth_gasPrice and the registry. A deployment for another Rome chain checks that chain's own, with no code change.
 */
export function createSetupFeeWatchFor(config: Config, registry: Pick<RegistrySource, "chain" | "oracle">, log?: (event: string, fields?: Record<string, unknown>) => void): ReturnType<typeof createSetupFeeWatch> | undefined {
  const factory = config.foreignSpl.factory as Hex | undefined;
  const network = config.romeNetworkId;
  if (!factory || network === undefined) return undefined;
  let url: Promise<string> | undefined;
  const nodeUrl = (): Promise<string> =>
    (url ??= (config.rpc.rome ? Promise.resolve(config.rpc.rome) : registry.chain().then((c) => c.rpcUrl ?? Promise.reject(new Error("the registry chain record has no node URL")))).catch((e: unknown) => {
      url = undefined;
      throw e;
    }));
  const reads = createRouteReads({ rpcFor: async (id) => (id === network ? nodeUrl() : null), solanaRpc: () => Promise.reject(new Error("the setup fee check reads no Solana node")) });
  const read: Read = <T>(networkId: number, to: Hex, abi: Abi, functionName: string, args: readonly unknown[]) => readContract<T>(reads, networkId, { to, abi, functionName, args });
  return createSetupFeeWatch({
    read, romeNetworkId: network, factory, gasPrice: async () => BigInt(await romeRpc(await nodeUrl())<Hex>("eth_gasPrice")), solUsdFeeds: async () => solUsdFeedsOf(await registry.oracle()),
    ...(config.switches.setupBySolgate && { bySolgate: true }), ...(config.switches.solanaSetupRelay && !config.switches.setupBySolgate && { relay: true }), ...(config.setupFee.solUsd && { solUsdSetting: config.setupFee.solUsd }), ...(config.setupFee.finishGas && { finishGas: config.setupFee.finishGas }), ...(log && { log }),
  });
}
