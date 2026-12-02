import type { TokenEntry } from "../app/api";
import type { MySetup } from "./api";
import type { RomeRun } from "../addtoken/romeFlow";
import type { MineItem } from "./useMySetups";

/** A token whose setup is done: set up, with no step left. */
export const isFinished = (m: MySetup): boolean => m.state === "set_up" && m.left.length === 0;

const keyOf = (m: MySetup): string => `${m.romeNetwork}:${m.romeToken.toLowerCase()}`;

/**
 * The wallets' tokens as two lists: the setups still to finish, and the tokens set up (newest first). `now` are the tokens finished in this visit: the API learns of a setup on its refresh, so they are shown at once
 * and win over what it still says of the same token.
 */
export function splitMine(items: readonly MineItem[], now: readonly MineItem[]): { unfinished: MineItem[]; finished: MineItem[] } {
  const here = new Set(now.map((x) => keyOf(x.setup)));
  const finished = [...now, ...items.filter((x) => isFinished(x.setup) && !here.has(keyOf(x.setup)))];
  return { unfinished: items.filter((x) => !isFinished(x.setup) && !here.has(keyOf(x.setup))), finished };
}

/** The page's own copy of a set-up token as Solgate lists it (by its adapter when known, else by where it was born), or undefined. */
export function listedToken(list: readonly TokenEntry[] | null, m: MySetup): TokenEntry | undefined {
  return list?.find((t) => (m.adapter ? t.adapter?.toLowerCase() === m.adapter.toLowerCase() : t.originNetwork === m.origin.network && t.originToken?.toLowerCase() === m.origin.token.toLowerCase()));
}

/** A setup finished in this visit, as the page lists it at once: a token that had no copy on Rome (its steps were asked by the origin) stays a no-copy row, so picking it asks by the origin again. */
export function madeNowItem(r: Pick<RomeRun, "lane" | "chain" | "found" | "origin" | "byOrigin">, adapter: string | undefined): MineItem {
  return { lane: r.lane, setup: { romeNetwork: r.chain.networkId, romeToken: r.found.address, adapter, origin: r.origin, name: r.found.name, symbol: r.found.symbol, decimals: r.found.decimals, state: "set_up", left: [], ...(r.byOrigin && { noCopy: true as const }) } };
}
