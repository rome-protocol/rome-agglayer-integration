// A token that is not on Rome's verified list is tagged wherever its symbol shows, and when its symbol is a verified token's after folding it says so. Pure: no fetch, no React.
import type { TokenEntry, TransferView } from "../app/api";

/** A symbol as compared for look-alikes: compatibility-folded (NFKC: full-width letters, ligatures, circled forms) and case-folded. */
export const foldSymbol = (s: string): string => s.normalize("NFKC").toLowerCase().trim();

export interface Look {
  /** The token is not on the verified list: the row carries the Unverified tag. */
  unverified: boolean;
  /** The verified token's symbol this one matches after folding, or null. */
  lookalike: string | null;
}
export const NO_LOOK: Look = { unverified: false, lookalike: null };

const ZERO_ADDRESS = /^0x0+$/i;
/** The zero address: a chain's own coin (ETH, POL...) has no token contract, and the list and the records name it 0x0. */
export const isChainCoin = (address: string | null | undefined): boolean => address !== undefined && address !== null && ZERO_ADDRESS.test(address);

/** What stands for a chain coin the list does not hold: a chain coin is Rome's own to name, never unverified. */
const CHAIN_COIN: TokenEntry = { mint: "", symbol: "", name: "", decimals: 0, address: "0x0000000000000000000000000000000000000000", verified: true };

/** One list's verified, non-legacy tokens by folded symbol (either side's), each in list order: one pass over the list, then a look-up costs the size of its answer, not of the list. */
type SymbolIndex = Map<string, TokenEntry[]>;
const symbolIndexes = new WeakMap<readonly TokenEntry[], SymbolIndex>();
function symbolIndexOf(list: readonly TokenEntry[]): SymbolIndex {
  let index = symbolIndexes.get(list);
  if (index) return index;
  index = new Map();
  for (const t of list) {
    if (t.verified !== true || t.legacy === true) continue;
    for (const f of new Set([t.symbol, t.originSymbol].flatMap((s) => (s === undefined ? [] : [foldSymbol(s)])))) {
      if (f === "") continue;
      const at = index.get(f);
      if (at) at.push(t); else index.set(f, [t]);
    }
  }
  symbolIndexes.set(list, index);
  return index;
}

/** The verified token whose symbol (on any side) folds to the same as `symbol`; never the token itself. */
function verifiedLike(list: readonly TokenEntry[], symbol: string, self: TokenEntry | undefined): string | null {
  const f = foldSymbol(symbol);
  if (f === "") return null;
  const hit = symbolIndexOf(list).get(f)?.find((t) => t !== self && t.mint !== self?.mint);
  return hit ? (hit.originSymbol ?? hit.symbol) : null;
}

/**
 * What a symbol shown for `entry` (the token as the list holds it, or undefined when the list does not hold it) must say. Not known (details off, or the list not read): nothing.
 * A token the list does not hold is unverified. A legacy row carries its own tag and is left alone.
 */
export function lookOf(list: readonly TokenEntry[] | null | undefined, details: boolean, entry: TokenEntry | undefined, symbol: string | null | undefined): Look {
  if (!details || !list || !symbol || entry?.legacy === true || entry?.verified === true) return NO_LOOK;
  // A chain coin (token address or origin token 0x0) is never tagged Unverified.
  if (entry && (isChainCoin(entry.address) || isChainCoin(entry.originToken))) return NO_LOOK;
  return { unverified: true, lookalike: verifiedLike(list, symbol, entry) };
}

/** The look of a token pasted by address that the list does not hold: a chain coin is never tagged. */
export const lookOfPasted = (list: readonly TokenEntry[] | null | undefined, details: boolean, address: string, symbol: string | null | undefined): Look => (isChainCoin(address) ? NO_LOOK : lookOf(list, details, undefined, symbol));

/** One list's tokens by where they were born ("network:origin token") and by their address on the Rome chain, each with its place in the list, so a transfer's token is found without a walk of the list. */
interface TokenIndex { byOrigin: Map<string, { e: TokenEntry; at: number }>; byAddress: Map<string, { e: TokenEntry; at: number }> }
const indexByList = new WeakMap<readonly TokenEntry[], TokenIndex>();
function tokenIndexOf(list: readonly TokenEntry[]): TokenIndex {
  let index = indexByList.get(list);
  if (index) return index;
  index = { byOrigin: new Map(), byAddress: new Map() };
  list.forEach((e, at) => {
    // The first token in the list wins a key, as the first match of a walk did.
    if (e.originNetwork !== undefined && e.originToken !== undefined) { const k = `${e.originNetwork}:${e.originToken.toLowerCase()}`; if (!index!.byOrigin.has(k)) index!.byOrigin.set(k, { e, at }); }
    const a = e.address.toLowerCase();
    if (!index!.byAddress.has(a)) index!.byAddress.set(a, { e, at });
  });
  indexByList.set(list, index);
  return index;
}

/**
 * The listed token a transfer's token is: found by where it was born, or by its address on the Rome chain (as the logo is). The earlier of the two in the list when both find one.
 * When neither finds one, the key the record names it by (`token.listedKey`: where it was born, or its Rome address) does; a chain coin the list does not hold is the CHAIN_COIN stub.
 */
export function entryOfTransfer(list: readonly TokenEntry[] | null | undefined, t: TransferView): TokenEntry | undefined {
  const a = t.token?.address?.toLowerCase();
  const found = list && a ? listedOf(list, t, a) : undefined;
  if (found) return found;
  return isChainCoin(a) ? CHAIN_COIN : undefined;
}

function listedOf(list: readonly TokenEntry[], t: TransferView, a: string): TokenEntry | undefined {
  const n = t.token?.originNetwork;
  const index = tokenIndexOf(list);
  const born = n !== undefined ? index.byOrigin.get(`${n}:${a}`) : undefined;
  const there = index.byAddress.get(a);
  if (born || there) return born && (!there || born.at <= there.at) ? born.e : there?.e;
  const key = t.token?.listedKey?.toLowerCase();
  if (!key) return undefined;
  return index.byOrigin.get(key)?.e ?? index.byAddress.get(key.slice(key.indexOf(":") + 1))?.e;
}

/**
 * A transfer whose record does not know its token (symbol or decimals null) with what the page's own token list says of it, so a row writes its amount ("0.5 DAI") instead of "Your tokens".
 * A token the list does not hold, and a chain coin (the list has no places for it), stay as the record has them. The decimals are the origin's, as the record's amount is.
 */
export function withListedToken(list: readonly TokenEntry[] | null | undefined, t: TransferView): TransferView {
  if (!t.token || (t.token.symbol !== null && t.token.decimals !== null)) return t;
  const e = isChainCoin(t.token.address) ? undefined : entryOfTransfer(list, t);
  if (!e) return t;
  return { ...t, token: { ...t.token, symbol: t.token.symbol ?? e.originSymbol ?? e.symbol, decimals: t.token.decimals ?? e.decimals } };
}

/** The look of a transfer's token, by the symbol the row shows (where it lands). */
export function lookOfTransfer(list: readonly TokenEntry[] | null | undefined, details: boolean, t: TransferView): Look {
  if (isChainCoin(t.token?.address)) return NO_LOOK;
  const symbol = t.receives?.symbol ?? t.token?.symbol;
  return lookOf(list, details, entryOfTransfer(list, t), symbol);
}
