import type { TokenEntry, TokenList } from "./tokens.js";

// Which stored token keys are ONE token (AGGLAYER_ACTIVITY_FILTERS). A row names its token by the stored pair (origin network, address), and the same token is stored under several pairs: a Solana-born token under Rome's earlier wrapper
// and under the wrapper the wrapper factory has cached for its mint (token_by_mint), and a token born elsewhere under its origin and under its Rome copy (a send out of Rome is stored under the Rome-side token). Only the listed token is bridgeable: its key is
// the token's one canonical key, and every other key that is the same token (its legacy wrappers, its Rome copy) is a member of its set. The identity comes from the token list and the registry's legacy rows, by mint, by origin and by `replacedBy`, never by symbol.

/** A stored token key as a pair: the network the token was born on (Rome's for a Solana-born token) and its lowercase address. */
export interface KeyRef { network: number; address: string }

/**
 * A registry row of Rome's earlier wrapper of a mint (kind spl_wrapper, `legacy` set): kept where it is, never listed. `solanaBorn` is a row the registry gives an `underlying` Solana asset (the Wormhole wETH, Rome's wrapper of SOL): its mint is its identity,
 * so it is only ever the token of that mint. A wrapper Rome minted for a token born elsewhere (ETH) has no `underlying` and gets a new mint at each recut, so its predecessors are told by `replacedBy`.
 */
export interface LegacyWrapper { address: string; mint?: string | undefined; replacedBy?: string | undefined; solanaBorn?: boolean | undefined }

/** What a stored key is: the listed token's canonical key when it is that token (`listed`), whether it is a legacy wrapper no listed token replaces (`legacy`), and every stored key of the same token (`keys`, the asked key among them). */
export interface TokenIdentity { listed: string | null; legacy: boolean; keys: KeyRef[] }

/** A token's set is cut to this many keys: a few wrappers per token, never an open list. The canonical key and the asked key always stay in a cut set; a cut is reported (`onCut`). */
export const KEY_SET_MAX = 16;

const textOf = (n: number, address: string): string => `${n}:${address.toLowerCase()}`;
const refOf = (text: string): KeyRef => {
  const at = text.indexOf(":");
  return { network: Number(text.slice(0, at)), address: text.slice(at + 1) };
};

/** The key a listed token is filtered by: where it was born when that is another chain, else its wrapper on Rome. The web builds the same key from the same list entry. */
export function canonicalKeyOf(e: Pick<TokenEntry, "address" | "originNetwork" | "originToken">, romeNetworkId: number): string {
  return e.originNetwork !== undefined && e.originToken ? textOf(e.originNetwork, e.originToken) : textOf(romeNetworkId, e.address);
}

interface Group { canonical: string; members: Set<string> }

export function createTokenKeys(list: Pick<TokenList, "tokens" | "legacy">, wrappers: readonly LegacyWrapper[], romeNetworkId: number, onCut?: (cut: { canonical: string; size: number }) => void): { of(network: number, address: string): TokenIdentity } {
  const byKey = new Map<string, Group>();
  const byMint = new Map<string, Group>();
  const legacyOnly = new Set<string>();
  const join = (g: Group, key: string): void => {
    g.members.add(key);
    if (!byKey.has(key)) byKey.set(key, g);
  };
  // One group per listed token. Two list entries of one mint are one token (the first is its line; the other is a member), so the menu never has two lines for a mint.
  for (const e of list.tokens) {
    if (e.legacy === true) continue;
    const canonical = canonicalKeyOf(e, romeNetworkId);
    const g = (e.mint ? byMint.get(e.mint) : undefined) ?? byKey.get(canonical) ?? { canonical, members: new Set<string>() };
    join(g, canonical);
    join(g, textOf(romeNetworkId, e.address));
    if (e.adapter) join(g, textOf(romeNetworkId, e.adapter));
    if (e.mint && !byMint.has(e.mint)) byMint.set(e.mint, g);
  }
  // A legacy wrapper is the listed token's when it has its mint or its origin, or a registry row names the listed wrapper as its replacement; otherwise it is a legacy wrapper alone (no line, and its own key filters it).
  for (const l of list.legacy ?? []) {
    const own = [textOf(romeNetworkId, l.address), ...(l.adapter ? [textOf(romeNetworkId, l.adapter)] : [])];
    const g = (l.mint ? byMint.get(l.mint) : undefined) ?? (l.originNetwork !== undefined && l.originToken ? byKey.get(textOf(l.originNetwork, l.originToken)) : undefined);
    for (const k of own) {
      if (g) join(g, k);
      else legacyOnly.add(k);
    }
    // The list marks it legacy, so no menu line: its origin key (which its rows may carry) is a legacy key too, unless that key is a listed token's (then it is that token's, found first).
    if (!g && l.originNetwork !== undefined && l.originToken) legacyOnly.add(textOf(l.originNetwork, l.originToken));
  }
  // A registry row names the wrapper that replaced it, and that one may itself be a legacy row (ETH on the Rome test chain is a chain of seven): follow `replacedBy` row by row, whatever order the file lists them, until a step has a listed token's mint
  // or names a listed key. A Solana-born row (`solanaBorn`) is the token of its mint and nothing else: a successor of another mint is another asset (the Wormhole wETH is replaced by roETH, and is not ETH). A cycle or a chain that ends at no listed token leaves the row a legacy wrapper alone. Every row is resolved before any is joined, so the result never depends on the order.
  const byAddress = new Map<string, LegacyWrapper>();
  for (const w of wrappers) byAddress.set(w.address.toLowerCase(), w);
  const resolve = (w: LegacyWrapper): Group | undefined => {
    const seen = new Set<string>();
    for (let c: LegacyWrapper | undefined = w; c && !seen.has(c.address.toLowerCase()); c = c.replacedBy ? byAddress.get(c.replacedBy.toLowerCase()) : undefined) {
      seen.add(c.address.toLowerCase());
      const byThisMint = c.mint ? byMint.get(c.mint) : undefined;
      if (c.solanaBorn) return byThisMint;
      const g = byThisMint ?? (c.replacedBy ? byKey.get(textOf(romeNetworkId, c.replacedBy)) : undefined);
      if (g) return g;
    }
    return undefined;
  };
  const resolved = wrappers.map((w) => ({ k: textOf(romeNetworkId, w.address), g: resolve(w) }));
  for (const { k, g } of resolved) {
    if (g) join(g, k);
    else if (!byKey.has(k)) legacyOnly.add(k);
  }
  return {
    of(network, address) {
      const key = textOf(network, address);
      const g = byKey.get(key);
      if (g) {
        const all = [...g.members];
        if (all.length <= KEY_SET_MAX) return { listed: g.canonical, legacy: false, keys: all.map(refOf) };
        // Cut: the canonical key and the asked key stay, then the rest in the order they joined.
        const first = [...new Set([g.canonical, key])];
        onCut?.({ canonical: g.canonical, size: all.length });
        return { listed: g.canonical, legacy: false, keys: [...first, ...all.filter((k) => !first.includes(k))].slice(0, KEY_SET_MAX).map(refOf) };
      }
      return { listed: null, legacy: legacyOnly.has(key), keys: [refOf(key)] };
    },
  };
}
