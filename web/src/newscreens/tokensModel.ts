// The Tokens tab as plain functions of what the API tells (no React, no fetch): a token's names, the route it crosses, its address on each chain, the search, the verified filter and what Bridge does.
import { isForeign, type ChainView, type TokenEntry } from "../app/api";
import type { Direction } from "../app/bridgeModel";
import type { SolanaNetwork } from "../app/network";
import { romeChainOf, romeNameOf } from "../app/rome";
import { isChainCoin, lookOf, type Look } from "./lookalike";
import { chainRefOf, explorerOf, nameOn, solanaAddressUrl, symbolOn } from "./model";
import type { ChainRef } from "./Marks";
import { tokenMatches } from "./tokenSearch";

/** A token's symbol and name as the list says them: a token born on another chain by its origin's own (DAI, "Dai Stablecoin"), any other as it is on Solana (wrapped SOL is SOL). */
export function namesOf(t: TokenEntry): { symbol: string; name: string } {
  const side = isForeign(t) ? { kind: "other" as const, chain: null } : { kind: "solana" as const };
  return { symbol: symbolOn(t, side), name: nameOn(t, side) };
}

/** What a chain holds of the token (its address, the chain's own coin (no contract), or nothing yet: the first claim there creates it). */
export type Held = "address" | "coin" | "none";

/** The token on one chain: where it is, its address there and the explorer's page for it. */
export interface Place { chain: ChainRef; name: string; held: Held; address: string | null; href: string | null }

/**
 * The token on every chain the API names it on, in the order of the route: the AggLayer chains (the one it was born on first), the Rome chain, Solana. A chain the API has read and found no copy on is a place with `none`;
 * a chain it has not read is left out. Every name, address and explorer comes from the chain list.
 */
export function placesOf(t: TokenEntry, chains: ChainView[] | null | undefined, romeId: number | null | undefined, solana: SolanaNetwork | null | undefined): Place[] {
  const rome = romeChainOf(chains, romeId);
  const others = (chains ?? []).filter((c) => c.kind !== "rome");
  const bornFirst = [...others.filter((c) => c.networkId === t.originNetwork), ...others.filter((c) => c.networkId !== t.originNetwork)];
  const places: Place[] = [];
  for (const c of bornFirst) {
    const at = t.evm && String(c.networkId) in t.evm ? t.evm[String(c.networkId)] : c.networkId === t.originNetwork ? t.originToken : undefined;
    if (at === undefined) continue;
    const base = explorerOf(c);
    if (at === null) places.push({ chain: chainRefOf(c), name: c.name, held: "none", address: null, href: null });
    else if (isChainCoin(at)) places.push({ chain: chainRefOf(c), name: c.name, held: "coin", address: null, href: null });
    else places.push({ chain: chainRefOf(c), name: c.name, held: "address", address: at, href: base ? `${base}/address/${at}` : null });
  }
  const base = explorerOf(rome);
  places.push({ chain: chainRefOf(rome, "Rome"), name: romeNameOf(rome), held: "address", address: t.address, href: base ? `${base}/address/${t.address}` : null });
  places.push({ chain: { kind: "solana", name: "Solana" }, name: "Solana", held: "address", address: t.mint, href: solana ? solanaAddressUrl(t.mint, solana) : null });
  return places;
}

/** The chains the token crosses, by name: "Ethereum Sepolia · Rome Hadrian · Solana". A chain with no copy yet is not on the route. */
export const routeOf = (places: readonly Place[]): string => places.filter((p) => p.held !== "none").map((p) => p.name).join(" · ");

/** Whether the text finds the token: by name or symbol (either side's), or by an address in full or its first 4 or more characters: Solana mint, Rome address, origin address and the address on each AggLayer chain. */
export function tokenFinds(t: TokenEntry, text: string): boolean {
  if (tokenMatches(t, text)) return true;
  return Object.values(t.evm ?? {}).some((a) => a !== null && tokenMatches({ symbol: "", name: "", mint: "", address: a }, text));
}

/** One row of the list: the token, how it is named and what the list says of it (unverified, look-alike). */
export interface Entry { t: TokenEntry; symbol: string; name: string; look: Look }

/**
 * The rows for what is typed: every token the text finds, the verified ones before the unverified, with the unverified left out (and counted) while `verifiedOnly`. Without token details nothing is known to be
 * unverified (the API sends no verified mark), so nothing is hidden. A legacy row is never listed: the page reads no balances, so it is the picker's case of a wallet that holds none.
 */
export function listOf(all: readonly TokenEntry[], details: boolean, text: string, verifiedOnly: boolean): { shown: Entry[]; hidden: number } {
  const found: Entry[] = all.filter((t) => t.legacy !== true && tokenFinds(t, text)).map((t) => {
    const names = namesOf(t);
    return { t, ...names, look: lookOf(all, details, t, names.symbol) };
  });
  const sure = found.filter((e) => !e.look.unverified);
  const unsure = found.filter((e) => e.look.unverified);
  return verifiedOnly ? { shown: sure, hidden: unsure.length } : { shown: [...sure, ...unsure], hidden: 0 };
}

/**
 * What Bridge does for a token. The Bridge tab opens with the token picked, sending out of the token's home chain when the list has it (the same as after Add a token), in the direction it can go: a legacy token only goes out,
 * so the card opens on the exit direction; any other keeps the direction the form is on.
 */
export function bridgeChoice(t: Pick<TokenEntry, "legacy" | "originNetwork">, chains: ChainView[] | null | undefined, current: Direction): { direction: Direction; otherId: number | null } {
  const home = t.originNetwork !== undefined && chains?.some((c) => c.networkId === t.originNetwork && c.kind !== "rome") ? t.originNetwork : null;
  return { direction: t.legacy === true ? "fromRome" : current, otherId: home };
}
