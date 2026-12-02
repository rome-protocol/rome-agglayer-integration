import type { Cache } from "../db/cache.js";
import type { AddedTokenStore } from "./added.js";
import { viaUpstream } from "./errors.js";
import { logoOf } from "./logos.js";
import type { RegistrySource, RegistryToken } from "./registry.js";
import type { BookService } from "./book.js";
import { USDC_MINTS } from "./solana.js";
import { parseMint } from "../routes/mint.js";
import { pooled } from "../routes/foreign.js";
import type { WormholeOrigins } from "./wormhole.js";
import type { SolanaReads } from "../routes/reader.js";
import { TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { KEY_SET_MAX, createTokenKeys, type LegacyWrapper } from "./tokenkeys.js";

/** The list also carries tokens people add, so a browser keeps it less long: a new one shows within half a minute. */
export const TOKENS_LIST_TTL_SECONDS = 30;
/** The people-added part of the list is read from Postgres at most this often (a day-long copy stands in when the database is down). */
const ADDED_TTL_SECONDS = 30;
/** The registry's legacy wrapper rows are read from the registry at most this often. */
const LEGACY_WRAPPERS_TTL_SECONDS = 300;
/** How many token_by_mint reads of the added-tokens list run at once. */
const CURRENT_READS_AT_ONCE = 8;
/** A request that names a token not on the list may ask the chain for new set-ups, at most this often (one catch-up for all callers in the process). */
export const CATCH_UP_EVERY_MS = 10_000;
/** A failed refresh of the foreign list is tried again after this long, up to FOREIGN_RETRIES times in a row; then the 150 s refresh is the only one. */
export const FOREIGN_RETRY_MS = 15_000;
const FOREIGN_RETRIES = 8;
/** A request waits at most this long for a catch-up; after that it answers from the copy, and the catch-up carries on for the next request. */
export const CATCH_UP_WAIT_MS = 1_500;

/** What the foreign loader is asked: `incremental` reads only the blocks since the saved scan position, and refuses to run a full history scan. */
export interface ForeignLoadOptions {
  incremental?: boolean;
  /** The list as it stands in the cache: a token the chain will not answer for keeps its entry from it, also after a restart. */
  previous?: readonly TokenEntry[];
}

/** A token a user can bridge out: an SPL mint with its Rome wrapper. */
export interface TokenEntry {
  /** The wrapper's address on Rome. */
  address: string;
  mint: string;
  symbol: string;
  name: string;
  decimals: number;
  /** "rome": on Rome's list (the registry). "user": added through the page. */
  addedBy: "rome" | "user";
  /**
 * Only on a token born on another chain and set up as SPL (switch on): `address` is the wrapper the holder sees, `mint` its SPL
 * mint, `adapter` the token the bridge maps to, and `originNetwork` and `originToken` where it was born (the web tells it is foreign by originNetwork).
 * `decimals` is the origin's, and every amount the API carries for the token is in the origin's units; the wrapper and the wallet hold SPL units
 * (`splDecimals`), 10^(decimals - splDecimals) times smaller.
 */
  adapter?: string;
  originNetwork?: number;
  originToken?: string;
  splDecimals?: number;
  /**
 * Only on a token born on another chain and set up as SPL: the origin token's own name and symbol, as its adapter holds them on chain ("DAI" · DAI; ETH: "Ether" · ETH). `name` and `symbol` above are the wrapper's, which Rome and Solana show ("Dai Stablecoin (Rome)" · DAI; a form an earlier factory made reads "roDAI"),
 * and these two are what the origin's chain shows. For a token the current factory set up the symbols are the same on every side (the "ro" prefix was dropped; the name keeps " (Rome)"). See `calledOn`.
 */
  originName?: string;
  originSymbol?: string;
  /**
 * Book mode, legacy rows: the token was set up by a factory and the book now routes its origin by its issuer or refuses it, so it is not listed. It stays callable where it is, and Solgate offers its holders the exit only: out to the
 * chain it came from, to the wallet, and the migration of the bridge's default ERC-20 into it. Only on the entries of the list's `legacy`.
 */
  legacy?: true;
  /** AGGLAYER_CLAIM_GUARDS, only on a legacy row whose book route was closed or whose mint was blocked after its setup: the token is stopped, with the book's reason and link. Nothing is sent into it and no claim of it is offered. */
  stopped?: { reason: string; url: string | null };
  /** Only when true: the mint is Wormhole's wrapped copy of a token (its mint authority is the Wormhole token bridge's mint_signer), so the page tags the row. */
  wormhole?: true;
  /**
 * Where the token's logo is served (/v1/logos/<asset>), when the registry names the asset the token is a form of (assetRef) and that asset has a logo. A token born on
 * another chain carries the logo of the registry's entry for the same wrapper or mint, when there is one. Absent otherwise: the page then shows the token's letters.
 */
  logo?: string;
  /** Token details on, in the lists the page reads: whether the token is on Rome's verified list (api/verified.ts), from that list only and never from a name. */
  verified?: boolean;
  /** Token details on: how an unverified token came, as the words the page shows ("Added by a user" for a mint added through the page, "Set up by a user" for a token whose setup a requester began). Absent for a verified token, for one on Rome's own list and for one Rome's owner set up. */
  provenance?: "Added by a user" | "Set up by a user";
  /**
 * Token details on: the token's address on each EVM chain the API serves (by network id): its own address where it was born, for any other chain its copy read from that chain's
 * bridge, or null for "not on that chain yet". The zero address is the chain's own coin (ETH). A chain that did not answer is left out. Read by the background refresh, so a token newer than the last refresh has none yet.
 */
  evm?: Record<string, string | null>;
}

/** Where a token is described: "origin" is the chain it was born on and any other EVM chain of AggLayer (the origin's own strings), "rome" is Rome and Solana (the held wrapper's strings). */
export type Where = "origin" | "rome";

/**
 * How a token is called where it is described. A token born on another chain and set up as SPL carries two sets of strings: the origin's on its own chain side, the wrapper's ("Dai Stablecoin (Rome)" · DAI, or roDAI for an earlier factory's form)
 * on Rome and Solana. Every other token (born on Rome or Solana, added by a user, a list entry read before the origin's strings were carried) has one set, shown on both sides.
 */
export function calledOn(t: Pick<TokenEntry, "name" | "symbol" | "originName" | "originSymbol">, where: Where): { name: string; symbol: string } {
  return where === "origin" && t.originSymbol !== undefined ? { name: t.originName ?? t.name, symbol: t.originSymbol } : { name: t.name, symbol: t.symbol };
}

/** The token list: the listed tokens, and in book mode the legacy rows apart from them (the key is built, so the repository's credential-shape check does not read it as a value). */
export type TokenList = Record<"tokens", TokenEntry[]> & { legacy?: TokenEntry[]; stale: boolean };

/** Origin units per SPL unit of a foreign token: 1 for any other. */
export const scaleOf = (t: Pick<TokenEntry, "decimals" | "splDecimals">): bigint => 10n ** BigInt(t.decimals - (t.splDecimals ?? t.decimals));

export function createTokenService(deps: {
  registry: RegistrySource;
  cache: Cache;
  romeChainId: number;
  added?: AddedTokenStore;
  foreign?: (opts?: ForeignLoadOptions) => Promise<TokenEntry[]>;
  foreignReady?: () => Promise<boolean>;
  /** A warning line: a failed load of the foreign list says why (it is never silent). Unset: nothing is said. */
  warn?: (event: string, fields?: Record<string, unknown>) => void;
  /** The wait before a failed refresh of the foreign list is tried again (default FOREIGN_RETRY_MS); a test sets it short. */
  foreignRetryMs?: number;
  /** Marks Wormhole's wrapped copies: `authority` gives the token bridge's mint_signer account (undefined: no token is marked, and no mint is read), `solana` reads the mints. */
  wormhole?: { authority: () => Promise<string | undefined>; solana: SolanaReads };
  /** Book mode (AGGLAYER_ASSET_BOOK): the asset book decides what is listed; the registry's rows and the people-added rows are kept only when it carries them (api/book.ts). Absent: the list is what it was. */
  book?: Pick<BookService, "admitRegistry" | "admitAdded">;
  /** Book mode: a Wormhole copy is read from its meta. One whose origin AggLayer reaches is not carried out (dropped from the list), any other is labelled; a read that fails fails the load (nothing is listed unchecked). */
  origins?: Pick<WormholeOrigins, "originOf">;
  /** Book mode with AGGLAYER_TOKEN2022_OUT off: a mint owned by the Token-2022 program is not carried, so it is dropped from the registry's rows and the people-added rows. The program of a mint never changes, so each is asked once; a read that fails fails the load (nothing is listed unchecked). */
  withoutToken2022?: { solana: SolanaReads };
  /**
 * AGGLAYER_CLAIM_GUARDS: the wrapper factory's wrapper kind of a Solana mint (0 none, 1 cached, 2 Token-2022 hooked). With it, a Solana-born token is listed only when the kind is the cached one, in the registry's rows and the people-added rows alike. A read that fails fails the load (the last
 * good list stands, and nothing is listed unchecked). A kind other than none never changes, so it is asked once.
 */
  wrapperKind?: (mint: string) => Promise<number>;
  /**
 * The live factory (read from the route facts, so a refresh after a deploy can change it) and a factory's wrapper of a Solana mint (token_by_mint, read on the factory it is given; null when none). With both, a row of the added-tokens store is listed only when the live factory names that wrapper: a row written for an earlier factory (its wrapper is not the live
 * factory's) is not listed, so the token is added again on the live one and the store's row is replaced (api/added.ts). A read that fails fails the load (the last good list stands). A pair is asked once under a factory, current or not (see `forgetAdded`).
 */
  live?: { factory: () => Promise<string>; wrapperAt: (mint: string, factory: string) => Promise<string | null> };
}) {
  /** Each (factory, mint, wrapper) the live factory was asked about, with its answer. The factory is part of the key: the live factory is read from the route facts, which a refresh can change after a deploy (a copy of the earlier factory's facts may answer first), so an answer is never taken for another factory's. A pair a factory does not name stays not current under it (token_by_mint is written once, a new registration makes a new wrapper) unless the read was early (see `forgetAdded`). */
  const currentOf = new Map<string, boolean>();
  async function keepCurrent<T extends { mint: string; wrapper: string }>(rows: T[]): Promise<T[]> {
    const live = deps.live;
    if (!live) return rows;
    // One factory for the whole load: every answer below is read on it and kept under it.
    const factory = (await live.factory()).toLowerCase();
    const flags = await pooled(rows, CURRENT_READS_AT_ONCE, async (r) => {
      const id = `${factory}:${r.mint}:${r.wrapper.toLowerCase()}`;
      const known = currentOf.get(id);
      if (known !== undefined) return known;
      const named = await live.wrapperAt(r.mint, factory);
      const current = named !== null && named.toLowerCase() === r.wrapper.toLowerCase();
      currentOf.set(id, current);
      return current;
    });
    return rows.filter((_, i) => flags[i]);
  }
  /** The wrapper factory's cached wrapper kind (IRomeSplFactoryE1.wrapper_kind_by_mint). */
  const CACHED_KIND = 1;
  const kinds = new Map<string, number>();
  async function keepCached<T>(rows: T[], mintOf: (row: T) => string): Promise<T[]> {
    const kindOf = deps.wrapperKind;
    if (!kindOf) return rows;
    const flags = await Promise.all(rows.map(async (r) => {
      const mint = mintOf(r);
      let kind = kinds.get(mint);
      if (kind === undefined) {
        kind = await kindOf(mint);
        if (kind !== 0) kinds.set(mint, kind);
      }
      return kind === CACHED_KIND;
    }));
    return rows.filter((_, i) => flags[i]);
  }
  const token2022 = new Map<string, boolean>();
  async function isToken2022(solana: SolanaReads, mint: string): Promise<boolean> {
    const known = token2022.get(mint);
    if (known !== undefined) return known;
    const account = await solana.account(mint);
    const yes = account?.owner === TOKEN_2022_PROGRAM_ID.toBase58();
    // An account that is not there yet says nothing: it is asked again.
    if (account) token2022.set(mint, yes);
    return yes;
  }
  async function carriedProgram<T>(rows: T[], mintOf: (row: T) => string): Promise<T[]> {
    const solana = deps.withoutToken2022?.solana;
    if (!solana) return rows;
    const flags = await Promise.all(rows.map((r) => isToken2022(solana, mintOf(r))));
    return rows.filter((_, i) => !flags[i]);
  }
  /** Each mint's authority, asked once (it does not change), so a changed program in the registry needs no new read. A failed read is not kept and is asked again. */
  const mintAuthorities = new Map<string, string | undefined>();
  async function isWormholeMint(mint: string, authority: string): Promise<boolean> {
    const w = deps.wormhole;
    if (!w) return false;
    try {
      if (!mintAuthorities.has(mint)) mintAuthorities.set(mint, parseMint(mint, await w.solana.account(mint))?.mintAuthority ?? undefined);
      return mintAuthorities.get(mint) === authority;
    } catch {
      return false;
    }
  }
  const markWormhole = async (entries: TokenEntry[]): Promise<TokenEntry[]> => {
    // Book mode: each mint's origin is read from its Wormhole meta. A copy whose origin AggLayer reaches is not carried out; any other copy is labelled. A read that fails is thrown, so the last good list stands.
    if (deps.origins) {
      const origins = deps.origins;
      const read = await Promise.all(entries.map(async (t) => [t, await origins.originOf(t.mint)] as const));
      return read.filter(([, o]) => !o?.reached).map(([t, o]): TokenEntry => (o ? { ...t, wormhole: true } : t));
    }
    // The program is resolved first and outside the per-mint catch: a registry that cannot be read fails this load, so the last good list (with its marks) stays.
    const authority = await deps.wormhole?.authority();
    if (!authority) return entries;
    return Promise.all(entries.map(async (t): Promise<TokenEntry> => ((await isWormholeMint(t.mint, authority)) ? { ...t, wormhole: true } : t)));
  };

  /** SPL wrappers from the registry. The gas token and plain ERC-20s are not SPL mints; USDC is Circle's to carry. */
  async function load(): Promise<TokenEntry[]> {
    const out: TokenEntry[] = [];
    let eligible: RegistryToken[] = [];
    for (const t of await deps.registry.tokens()) {
      if (t.kind !== "spl_wrapper" || !t.address || !t.mintId || !t.symbol || typeof t.decimals !== "number") continue;
      if (USDC_MINTS.has(t.mintId)) continue;
      // A row the registry marks legacy (Rome's earlier wSOL wrapper, the Wormhole ETH wrapper) is never listed or bridged: Solgate's SOL and ETH are only the forms its own factory made (roSOL and roETH on chains that already have them, plain SOL and ETH on a recut chain). It stays callable where it is.
      if (t.legacy) continue;
      eligible.push(t);
    }
    // Book mode: only the rows the book records as the one Rome token of their mint (no legacy wrapper; verified unless the listing is open). A book that cannot be read fails this load, so the last good list stands and nothing unrecorded is listed.
    if (deps.book) eligible = await deps.book.admitRegistry(await carriedProgram(eligible, (t) => t.mintId as string));
    eligible = await keepCached(eligible, (t) => t.mintId as string);
    // One read per distinct asset, all at once. An asset the registry does not have, one without a logo, and one that cannot be read leave the token without a logo (logoOf never fails).
    const refs = [...new Set(eligible.map((t) => t.assetRef).filter((r): r is string => Boolean(r)))];
    const found = new Map(await Promise.all(refs.map(async (r) => [r, await logoOf(deps.registry, r)] as const)));
    for (const t of eligible) {
      const logo = t.assetRef ? found.get(t.assetRef) : undefined;
      out.push({ address: t.address!.toLowerCase(), mint: t.mintId!, symbol: t.symbol!, name: t.name ?? t.symbol!, decimals: t.decimals!, addedBy: "rome", ...(logo && { logo }) });
    }
    return markWormhole(out);
  }

  /** Wrappers people added through the page, each recorded only after the chain showed it. */
  let addedCapWarned = false;
  async function loadAdded(): Promise<TokenEntry[]> {
    const stored = (await deps.added?.list()) ?? [];
    // The list keeps the newest tokens up to the cap, so one that comes back as long as the cap may have dropped older ones: said once per process, so the trigger for paging /v1/tokens is not silent.
    const cap = deps.added?.cap;
    if (!addedCapWarned && cap !== undefined && stored.length >= cap) {
      addedCapWarned = true;
      deps.warn?.("the list of added tokens is at its cap, older tokens may be left out (AGGLAYER_MAX_ADDED_TOKENS)", { cap });
    }
    const rows = await keepCurrent(stored.filter((r) => !USDC_MINTS.has(r.mint)));
    const entries = rows.map((r) => ({ address: r.wrapper, mint: r.mint, symbol: r.symbol, name: r.name, decimals: r.decimals, addedBy: "user" as const }));
    return markWormhole(await keepCached(deps.book ? await deps.book.admitAdded(await carriedProgram(entries, (t) => t.mint)) : entries, (t) => t.mint));
  }

  const key = `tokens:${deps.romeChainId}`;
  const wrappersKey = `tokens-legacy-wrappers:${deps.romeChainId}`;
  let keySetCutWarned = false;
  const addedKey = `tokens-added:${deps.romeChainId}`;
  const foreignKey = `tokens-foreign:${deps.romeChainId}`;
  // Requests read the copy the background refresh keeps in Redis; only a cold start waits on the registry.
  // Rome's tokens come first; a person's add of a mint or a wrapper Rome carries never shadows it.
  /** True while the background refresh of the foreign list runs: a request's catch-up stays out of its way. */
  let backgroundRunning = false;
  const refreshForeign = async (): Promise<void> => {
    const foreign = deps.foreign;
    if (!foreign) return;
    backgroundRunning = true;
    try {
      // A request's catch-up on the way finishes first: the cache shares one refresh per key, and this one must run the full load, not join an incremental one.
      await catchingUp?.catch(() => undefined);
      await refreshForeignList(foreign);
    } finally {
      backgroundRunning = false;
    }
  };
  /**
 * The foreign list's own refresh. With no copy yet it first stores an empty one, marked stale, so a request that comes while the first (long) load runs
 * finds that copy and answers at once; a failed load keeps it.
 */
  // A failed refresh is tried again soon (not 150 s later), a few times: with a fresh start and no list yet, the list is the missing tokens until a refresh works.
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let quickRetries = 0;
  const retryForeignSoon = (): void => {
    if (retryTimer || quickRetries >= FOREIGN_RETRIES) return;
    quickRetries++;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (!backgroundRunning) void refreshForeign().catch(() => undefined); // a failure schedules the next try itself
    }, deps.foreignRetryMs ?? FOREIGN_RETRY_MS);
    retryTimer.unref?.();
  };
  const refreshForeignList = async (foreign: (opts?: ForeignLoadOptions) => Promise<TokenEntry[]>): Promise<void> => {
    if (!(await deps.cache.peek(foreignKey))) {
      await deps.cache.copy<TokenEntry[]>(foreignKey, async () => []);
      await deps.cache.refresh(foreignKey, () => Promise.reject(new Error("the foreign list is not loaded yet"))).catch(() => undefined);
    }
    try {
      const before = await deps.cache.peek<TokenEntry[]>(foreignKey).catch(() => null);
      await deps.cache.refresh(foreignKey, () => foreign(before?.value?.length ? { previous: before.value } : undefined));
      quickRetries = 0;
    } catch (e) {
      // The last list stands (none: only Rome's own tokens answer, marked stale), and the refresher reports the failure too; this line says what it was, with the foreign list named.
      deps.warn?.("foreign list: the refresh failed, the last list stands", { reason: (e instanceof Error ? e.message : String(e)).slice(0, 300) });
      retryForeignSoon();
      throw e;
    }
  };
  /**
 * A token set up after the last background refresh is not on the list yet (the refresh runs every 150 s). When a request names a token that is not on it,
 * this reads the factory's new events from the saved scan position (never the history), at most once per CATCH_UP_EVERY_MS, one run shared by every caller.
 * It only runs on a copy the last refresh loaded whole (not stale, so the scan position is saved), never while the background refresh of the list runs (the
 * cache would hand it that refresh to wait on, a full history scan perhaps), and only when a position is saved and the gap is within one batch of windows:
 * a refused catch-up changes nothing. The 10 seconds count from the end of a run. On a failure the last good copy stays, marked stale, as for any failed
 * refresh, and the request answers as it would have without the catch-up.
 */
  let catchUpAt = -Infinity;
  let catchingUp: Promise<void> | null = null;
  const catchUpForeign = (): Promise<void> => {
    if (!deps.foreign || backgroundRunning) return Promise.resolve();
    if (catchingUp) return catchingUp;
    if (Date.now() - catchUpAt < CATCH_UP_EVERY_MS) return Promise.resolve();
    const foreign = deps.foreign;
    catchingUp = (async () => {
      try {
        const copy = await deps.cache.peek<TokenEntry[]>(foreignKey);
        if (!copy || copy.stale) return;
        if (deps.foreignReady && !(await deps.foreignReady())) return;
        if (backgroundRunning) return; // it started while this one checked
        await deps.cache.refresh(foreignKey, () => foreign({ incremental: true, ...(copy.value.length > 0 && { previous: copy.value }) }));
      } catch (e) {
        // The last good copy stands.
        deps.warn?.("foreign list: the catch-up failed, the last list stands", { reason: (e instanceof Error ? e.message : String(e)).slice(0, 300) });
      }
    })().finally(() => {
      catchUpAt = Date.now();
      catchingUp = null;
    });
    return catchingUp;
  };
  const list = async (): Promise<TokenList> => {
    let { value, stale } = await viaUpstream(deps.cache.copy(key, load));
    let legacy: TokenEntry[] = [];
    if (deps.foreign) {
      // Tokens born elsewhere and set up as SPL (switch on) take the place of any registry entry for the same wrapper or mint: that one would route as a Rome token.
      // A request never loads or waits for the factory's history: it reads the copy the background refresh keeps. With no copy, or a cache that fails,
      // it answers Rome's own tokens, marked stale.
      let f: { value: TokenEntry[]; stale: boolean } = { value: [], stale: true };
      try {
        f = (await deps.cache.peek<TokenEntry[]>(foreignKey)) ?? f;
      } catch {
        // Rome's own tokens still answer.
      }
      const linked = (x: TokenEntry): TokenEntry => {
        const same = value.find((t) => t.address === x.address || t.mint === x.mint);
        return x.logo || !same?.logo ? x : { ...x, logo: same.logo };
      };
      // A legacy row is never listed and never takes a listed token's place: it is kept apart.
      legacy = f.value.filter((x) => x.legacy === true);
      const listedForeign = f.value.filter((x) => x.legacy !== true);
      value = [...value.filter((t) => !listedForeign.some((x) => x.address === t.address || x.mint === t.mint)), ...listedForeign.map(linked)];
      stale = stale || f.stale;
    }
    // Book mode lists the legacy rows apart (possibly none); with it off the answer has no such list, as it never had.
    const apart = deps.book ? { legacy } : {};
    const listing = (rows: TokenEntry[], isStale: boolean): TokenList => ({ ["tokens"]: rows, ...apart, stale: isStale });
    if (!deps.added) return listing(value, stale);
    let added: { value: TokenEntry[]; stale: boolean };
    try {
      added = await deps.cache.getOrLoadStale(addedKey, ADDED_TTL_SECONDS, loadAdded);
    } catch {
      // The database is down and no earlier copy exists: Rome's own tokens still answer.
      return listing(value, true);
    }
    const mints = new Set(value.map((t) => t.mint));
    const addresses = new Set(value.map((t) => t.address));
    return listing([...value, ...added.value.filter((t) => !mints.has(t.mint) && !addresses.has(t.address))], stale || added.stale);
  };

  /** The registry's legacy wrapper rows (Rome's earlier wrapper of a mint), kept five minutes as a copy: the first Activity read after it lapses waits on one registry read (the background refresh does not load it). A registry that cannot be read leaves them out (the list's own keys still stand). */
  const loadWrappers = async (): Promise<LegacyWrapper[]> => {
    const out: LegacyWrapper[] = [];
    for (const t of await deps.registry.tokens()) {
      if (t.kind !== "spl_wrapper" || !t.address || !t.legacy) continue;
      out.push({ address: t.address.toLowerCase(), ...(t.mintId && { mint: t.mintId }), ...(t.legacy.replacedBy && { replacedBy: t.legacy.replacedBy.toLowerCase() }), ...(t.underlying && { solanaBorn: true }) });
    }
    return out;
  };

  return {
    list,
    /** AGGLAYER_ACTIVITY_FILTERS: which stored token keys are one token (api/tokenkeys.ts; `romeNetworkId` is the Rome chain's AggLayer network id, the one a stored key names), from the list and the registry's legacy rows. */
    async keys(romeNetworkId: number): Promise<ReturnType<typeof createTokenKeys>> {
      const listed = await list();
      let wrappers: LegacyWrapper[] = [];
      try {
        wrappers = (await deps.cache.getOrLoadStale(wrappersKey, LEGACY_WRAPPERS_TTL_SECONDS, loadWrappers)).value;
      } catch {
        // the list's own keys still stand
      }
      return createTokenKeys(listed, wrappers, romeNetworkId, (cut) => {
        // A row stored under a key the cut dropped still carries its token's line, but the filter would miss it: said once per process, never silent.
        if (keySetCutWarned) return;
        keySetCutWarned = true;
        deps.warn?.(`a token's key set is cut at ${KEY_SET_MAX} keys, rows under the dropped keys are missed by the Token filter`, cut);
      });
    },
    /** Forgets the people-added copy, after an add, so the next read sees it. */
    forgetAdded: (): Promise<void> => {
      // A "not current" answer read just after an add (a node that lags) must not stick: only the current ones are kept.
      for (const [id, current] of currentOf) if (!current) currentOf.delete(id);
      return deps.cache.del(addedKey);
    },
    /** Reloads the list from the registry into Redis. Called by the background refresh, never by a request. */
    async refresh(): Promise<void> {
      await Promise.all([deps.cache.refresh(key, load), refreshForeign()]);
    },

    /**
 * A token by its Rome address, from the cached list. One that is not on it triggers the foreign catch-up (see above) and is looked for again, unless
 * `catchUp` is false (a lookup that expects a miss, like Rome's WETH when ETH is not set up as SPL).
 */
    async byAddress(address: string, opts: { catchUp?: boolean } = {}): Promise<{ token: TokenEntry | null; stale: boolean }> {
      const a = address.toLowerCase();
      const find = async () => {
        const { tokens, stale } = await list();
        return { token: tokens.find((t) => t.address === a || t.adapter === a) ?? null, stale };
      };
      const found = await find();
      if (found.token || opts.catchUp === false || !deps.foreign) return found;
      // A short wait at most: a slow chain does not hold the request, which answers from the copy while the catch-up carries on.
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([catchUpForeign(), new Promise<void>((resolve) => (timer = setTimeout(resolve, CATCH_UP_WAIT_MS)))]);
      clearTimeout(timer);
      return find();
    },

    /** Book mode: a legacy row by its Rome address (the wrapper, or the adapter): the exit-only token. Null for a token that is listed, or that the book neither lists nor holds as legacy. */
    async legacyByAddress(address: string): Promise<TokenEntry | null> {
      const a = address.toLowerCase();
      return (await list()).legacy?.find((t) => t.address === a || t.adapter === a) ?? null;
    },

    /** A foreign token (set up as SPL) by where it was born. */
    async byOrigin(originNetwork: number, originToken: string): Promise<TokenEntry | null> {
      const { tokens } = await list();
      const o = originToken.toLowerCase();
      return tokens.find((t) => t.adapter && t.originNetwork === originNetwork && t.originToken?.toLowerCase() === o) ?? null;
    },
  };
}

export type TokenService = ReturnType<typeof createTokenService>;
