import { pubkeyToBytes32, syntheticAddress } from "@rome-protocol/sdk";
import { zeroAddress, type Hex } from "viem";
import type { Cache } from "../db/cache.js";
import { bridgeAbi, erc20Abi } from "../routes/abis.js";
import type { RouteService } from "../routes/index.js";
import type { BalanceReads } from "../routes/reader.js";
import { tokenAccountOf } from "../routes/steps.js";
import type { ChainService, ChainView } from "./chains.js";
import { ApiError, viaUpstream } from "./errors.js";
import { clientKey, createRateLimiter } from "./ratelimit.js";
import { isSolanaAddress } from "./solana.js";
import { calledOn, scaleOf, type TokenService } from "./tokens.js";

/** Each (chain, holder, token) read is kept this long: a balance is a snapshot, and the page polls. */
export const BALANCE_TTL_SECONDS = 10;
/** Balance reads accepted per client address per minute (the page polls while it is open). */
export const BALANCE_LIMIT = { max: 120, windowMs: 60_000 };
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export interface BalanceEntry {
  /** The AggLayer network id; null for Solana, which is not an AggLayer network. */
  networkId: number | null;
  chain: string;
  /** Whose balance: the EVM address, the Solana wallet's own token account, or the Solana wallet's Rome address. */
  holder: "evm" | "solana" | "solana-rome";
  address: string;
  /** The token as this chain calls it: Rome and Solana show the held wrapper's ("DAI", "ETH"; "roDAI" for an earlier factory's form), the origin's chain and any other AggLayer chain the origin's own ("DAI", "ETH"). */
  symbol: string;
  /** Base units; null when the chain's node did not answer. */
  amount: string | null;
  asOf: string;
  error?: "unavailable";
}

export interface BalancesResult {
  /** The token as Rome and Solana call it (the held wrapper's); each balance carries the symbol its own chain shows. */
  token: { symbol: string; decimals: number };
  balances: BalanceEntry[];
}

export function createBalanceService(deps: {
  chains: ChainService; tokens: TokenService; routes: RouteService; reads: BalanceReads; cache: Cache;
  romeChainId: number; romeNetworkId: number; /** Foreign tokens as SPL are on (the switch). */ foreign?: boolean; rateLimit?: { max: number; windowMs: number; now?: () => number };
}) {
  const limit = createRateLimiter(deps.rateLimit ?? BALANCE_LIMIT);
  const { routes } = deps;
  const balanceOf = (networkId: number, token: string, owner: string) => routes.read<bigint>(networkId, token, erc20Abi, "balanceOf", [owner]);

  /** One read, kept 10 s under the Rome chain, the chain, the holder, the token and the address. A failed read is not kept: the entry says so and the others still answer. */
  async function read(networkKey: string, holder: BalanceEntry["holder"], token: string, address: string, load: () => Promise<bigint>, charge: () => void): Promise<Pick<BalanceEntry, "amount" | "asOf" | "error">> {
    try {
      // `charge` runs only on a miss: an answer kept 10 s costs nothing upstream, so it never uses up the client's budget.
      const hit = await deps.cache.getOrLoad(`balance:${deps.romeChainId}:${networkKey}:${holder}:${token}:${address}`, BALANCE_TTL_SECONDS, async () => { charge(); return { amount: (await load()).toString(), asOf: new Date().toISOString() }; });
      return hit as { amount: string; asOf: string };
    } catch {
      return { amount: null, asOf: new Date().toISOString(), error: "unavailable" };
    }
  }

  return {
    /**
 * The token on every chain it can be held on, for the addresses given. `token` is the Rome-side address as /v1/tokens lists it, or the zero address
 * for ETH (the quote's own name for it): the chain's own coin where that is ETH, its bridge's WETH token where the coin is something else, and Rome's WETH token on Rome.
 */
    async balances(query: { token?: unknown; evm?: unknown; solana?: unknown }, ip?: string): Promise<BalancesResult> {
      // A repeated query key arrives as an array: only a single string counts, so it is refused like any other bad input.
      const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
      const q = { token: str(query.token), evm: str(query.evm), solana: str(query.solana) };
      if (query.evm !== undefined && (q.evm === undefined || !ADDRESS.test(q.evm))) throw new ApiError(400, "bad_wallet", "evm must be a 0x address.");
      if (query.solana !== undefined && (q.solana === undefined || !isSolanaAddress(q.solana))) throw new ApiError(400, "bad_wallet", "solana must be a Solana address.");
      const given = (q.token ?? "").toLowerCase();
      if (!ADDRESS.test(given)) throw new ApiError(400, "unknown_token", "That token is not on the list.");
      const eth = given === zeroAddress;
      // Book mode: a legacy row is held and exited though it is not listed, so the page reads its balances here too (the list answers null with book mode off).
      const listed = eth ? null : (await viaUpstream(deps.tokens.byAddress(given))).token ?? (await viaUpstream(deps.tokens.legacyByAddress(given)));
      if (!eth && !listed) throw new ApiError(400, "unknown_token", "That token is not on the list.");
      // ETH set up as SPL is named like any other token born elsewhere: the held wrapper's symbol on Rome and Solana, the origin's ("ETH") on the chains. Without the setup it is ETH everywhere.
      const ethEntry = eth && deps.foreign ? await viaUpstream(deps.tokens.byOrigin(0, zeroAddress)) : null;
      const token = listed ?? { symbol: "ETH", decimals: 18, address: given, mint: null };
      const called = { rome: ethEntry?.symbol ?? token.symbol, origin: listed ? calledOn(listed, "origin").symbol : ethEntry ? calledOn(ethEntry, "origin").symbol : "ETH" };
      // A foreign token's wrapper and the wallet's token account hold SPL units; the page counts the origin's, so those two balances are scaled up to them.
      const scale = listed ? scaleOf(listed) : 1n;
      const evm = q.evm?.toLowerCase();
      const romeAddress = q.solana ? (syntheticAddress(q.solana).toLowerCase() as Hex) : undefined;
      const { chains } = await viaUpstream(deps.chains.list());

      // ETH on Rome is the token Rome's bridge made for it.
      let weth: Promise<Hex> | undefined;
      const romeToken = (): Promise<Hex> => (weth ??= routes.romeBridge().then((b) => routes.read<Hex>(deps.romeNetworkId, b, bridgeAbi, "WETHToken", [])));
      const onRome = async (owner: string) => {
        if (!eth) return (await balanceOf(deps.romeNetworkId, token.address, owner)) * scale;
        const weth = await romeToken();
        // ETH set up as SPL: Rome's WETH is the adapter, which holds nothing; the balance is in its wrapper, in SPL units.
        const adapted = deps.foreign ? (await viaUpstream(deps.tokens.byAddress(weth, { catchUp: false }))).token : null;
        return adapted?.adapter ? (await balanceOf(deps.romeNetworkId, adapted.address, owner)) * scaleOf(adapted) : balanceOf(deps.romeNetworkId, weth, owner);
      };

      // One count per request, taken at the first read that misses the cache; past the limit every read of the request stops and the request is refused.
      let charged = false;
      let limited = false;
      const charge = (): void => {
        if (ip === undefined) return;
        if (!charged) {
          charged = true;
          limited = !limit(clientKey(ip));
        }
        if (limited) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      };
      const jobs: Promise<BalanceEntry>[] = [];
      const add = (chain: { networkId: number | null; name: string }, holder: BalanceEntry["holder"], address: string, load: () => Promise<bigint>) =>
        jobs.push(read(String(chain.networkId ?? "solana"), holder, given, address, load, charge).then((r) => ({ networkId: chain.networkId, chain: chain.name, holder, address, symbol: chain.networkId === null || chain.networkId === deps.romeNetworkId ? called.rome : called.origin, ...r })));

      const rome = chains.find((c) => c.networkId === deps.romeNetworkId);
      const romeChain = { networkId: deps.romeNetworkId, name: rome?.name ?? "Rome" };
      if (evm) add(romeChain, "evm", evm, () => onRome(evm));
      if (romeAddress) add(romeChain, "solana-rome", romeAddress, () => onRome(romeAddress));
      if (q.solana && token.mint) {
        const { mint, wallet } = { mint: token.mint, wallet: q.solana };
        // The wallet's token account lives under the mint's own token program (classic SPL or Token-2022).
        add({ networkId: null, name: "Solana" }, "solana", wallet, async () => (await deps.reads.solanaTokenBalance(tokenAccountOf(wallet, mint, (await routes.mintInfo(pubkeyToBytes32(mint))).tokenProgram))) * scale);
      }
      if (evm) {
        // Each chain's coin, read side by side (kept after the first good read): a slow chain never holds back the others. A chain whose bridge cannot be read is null here.
        const coinOf = new Map(eth ? await Promise.all(chains.filter((c: ChainView) => c.networkId !== deps.romeNetworkId).map(async (c) => [c.networkId, await routes.coins.coinOf(c.networkId).then((x) => x, () => null)] as const)) : []);
        for (const chain of chains.filter((c: ChainView) => c.networkId !== deps.romeNetworkId)) {
          if (eth) {
            // ETH is the chain's coin where its bridge says so, else the bridge's WETH token; a chain with neither has no ETH to show. A chain whose bridge cannot be read is shown as unavailable.
            const coin = coinOf.get(chain.networkId) ?? null;
            if (coin && !coin.isEth && !coin.weth) continue;
            add(chain, "evm", evm, async () => {
              const own = await routes.coins.coinOf(chain.networkId);
              return own.isEth ? deps.reads.nativeBalance(chain.networkId, evm) : balanceOf(chain.networkId, own.weth as Hex, evm);
            });
            continue;
          }
          // The token's copy on this chain: the origin itself if it was born here, else the bridge's wrapped copy. Not bridged there yet holds nothing.
          add(chain, "evm", evm, async () => {
            const copy = await routes.resolveInbound(token.address as Hex, chain).catch((e: unknown) => (e instanceof ApiError && e.code === "token_not_supported" ? null : Promise.reject(e)));
            // ETH set up as SPL resolves to the chain's own coin.
            if (copy?.token === zeroAddress) return deps.reads.nativeBalance(chain.networkId, evm);
            return copy ? balanceOf(chain.networkId, copy.token, evm) : 0n;
          });
        }
      }
      const balances = await Promise.all(jobs);
      if (limited) throw new ApiError(429, "rate_limited", "Too many requests. Try again in a minute.");
      return { token: { symbol: called.rome, decimals: token.decimals }, balances };
    },
  };
}

export type BalanceService = ReturnType<typeof createBalanceService>;
