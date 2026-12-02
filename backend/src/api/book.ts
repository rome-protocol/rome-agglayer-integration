import { encodePacked, keccak256, zeroAddress, type Abi, type Hex } from "viem";
import { pubkeyToBytes32 } from "@rome-protocol/sdk";
import { assetBookAbi, bridgeAbi } from "../routes/abis.js";
import { pooled } from "../routes/foreign.js";
import { CallReverted, retried } from "../routes/reader.js";
import { RegistryRecordError, type RegistryAgglayer, type RegistryToken } from "./registry.js";
import { safeUrl } from "./refusals.js";
import type { TokenEntry } from "./tokens.js";
import { verifiedEntryOf, type VerifiedEntry } from "./verified.js";

// Book mode. The book is Rome's asset book (contracts/src/AssetBook.sol): which mints are recorded "copied out" with their one Rome token, and the canonical adapter of each
// EVM origin. The API lists and sends only what it records. The registry's AggLayer record names the book, MintReader and the factories by its own field names, so a deploy lists nothing in this repository.
//
// Reads are made by the background refresh, which keeps the lists in Redis (api/tokens.ts, services.ts); a request reads no book, except the one live read that checks a single mint (a pasted address, the record of an add).

/** What the registry's AggLayer record says of the book: its field names, on the Rome side. */
export interface BookRecord {
  book: Hex;
  /** The block the book was deployed at (`assetBook.deployBlock`): where its refusal events are read from. Null when the record names none. */
  bookBlock?: number | null;
  mintReader: Hex | null;
  /** Factory v2 (`splAdapterFactory.address`): the writer of the book. */
  factory: Hex | null;
  /** Earlier factory versions (`legacySplAdapterFactories[]`: the test chain's v1, Rubicon's earlier one): never a writer after the cutover. Their adapters are read for the exit and migration rows, from each factory's deploy block. */
  legacyFactories: { address: Hex; deployBlock: number }[];
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The book's record from the AggLayer record's Rome side (the section `chainSlug` names): `assetBook.address` is required; the rest is read when it is there. A record with no book never starts book mode on a guess. */
export function readBookRecord(record: RegistryAgglayer): BookRecord {
  const key = record.chainSlug;
  const side = typeof key === "string" ? record[key] : undefined;
  if (!isObject(side)) throw new RegistryRecordError("the registry AggLayer record has no Rome-side section (its chainSlug), so it has no assetBook");
  const book = isObject(side["assetBook"]) ? side["assetBook"]["address"] : undefined;
  if (typeof book !== "string" || !ADDRESS.test(book)) throw new RegistryRecordError("the registry AggLayer record has no assetBook address (the asset book of the Rome side): book mode needs it");
  const address = (v: unknown): Hex | null => (typeof v === "string" && ADDRESS.test(v) ? (v.toLowerCase() as Hex) : null);
  // The registry's shape (apps/agglayer schema): each factory is an object {address, deployBlock, note?}.
  const factoryAddress = (v: unknown): Hex | null => (isObject(v) ? address(v["address"]) : null);
  // A legacy factory names the block it was deployed at, where its SetUp events start; one that names none is read from the first block.
  const legacyFactory = (f: unknown): { address: Hex; deployBlock: number }[] => {
    const a = factoryAddress(f);
    const b = isObject(f) ? f["deployBlock"] : undefined;
    return a === null ? [] : [{ address: a, deployBlock: Number.isSafeInteger(b) && (b as number) >= 0 ? (b as number) : 0 }];
  };
  const legacy = Array.isArray(side["legacySplAdapterFactories"]) ? (side["legacySplAdapterFactories"] as unknown[]).flatMap(legacyFactory) : [];
  const block = isObject(side["assetBook"]) ? side["assetBook"]["deployBlock"] : undefined;
  return { book: book.toLowerCase() as Hex, bookBlock: Number.isSafeInteger(block) && (block as number) >= 0 ? (block as number) : null, mintReader: address(side["mintReader"]), factory: factoryAddress(side["splAdapterFactory"]), legacyFactories: legacy };
}

type Read = <T>(networkId: number, to: Hex, abi: Abi, functionName: string, args: readonly unknown[]) => Promise<T>;

const READS_AT_ONCE = 8;

export interface BookDeps {
  read: Read;
  romeNetworkId: number;
  /** Rome's bridge: its bridge-manager role must be the book (the cutover) before anything is listed. */
  bridge(): Promise<Hex>;
  record(): Promise<BookRecord>;
  /** The registry's verified list (api/verified.ts), kept in Redis by the caller. */
  verified(): Promise<VerifiedEntry[]>;
  /** The factory this service is configured with (AGGLAYER_SPL_ADAPTER_FACTORY). In book mode it is the record's factory v2; another one is logged once. Unset: nothing to compare. */
  factory?: Hex;
  /** Open listing: on, the verified condition is dropped and nothing else. */
  openListing: boolean;
  log: (event: string, fields?: Record<string, unknown>) => void;
  /** The url of a refusal that blocks a mint, read from the book's events in the background (api/refusals.ts); null when none is known. Absent: no link is ever given. `issuerRoute` says whether the latest event naming the mint is an issuer route (not a refusal). */
  refusals?: { urlOf(mint32: Hex): Promise<string | null>; issuerRoute?(mint32: Hex): Promise<boolean> };
  /** AGGLAYER_CLAIM_GUARDS: a legacy row whose route the book closed, or whose mint it blocked, carries the book's reason and link as `stopped` (/v1/tokens). Off: no row is marked. */
  markStopped?: boolean;
  /** Whether a failed `checkRoute` read is the book saying the route is not open (a revert), as opposed to an outage. Default: a revert. */
  isRouteClosed?: (e: unknown) => boolean;
  /** The wait before the first new try of a read the node failed for a moment (default READ_RETRY_MS, doubling); a test sets 0. */
  retryMs?: number;
}

/** What the book says of a route or a mint it does not carry: an issuer route (the issuer's own bridge carries it) or a refusal (the reason is the refuser's own words for users). */
export type BlockKind = "issuer" | "refused";

/** The key of an origin in the book: the keccak of the origin network and token (AssetBook.tokenKey). */
export const originKeyOf = (network: number, token: string): Hex => keccak256(encodePacked(["uint32", "address"], [network, token as Hex]));

export function createBook(deps: BookDeps) {
  const rome = deps.romeNetworkId;
  const closed = deps.isRouteClosed ?? ((e: unknown) => e instanceof CallReverted);
  // Every read of the book is tried again when the node fails it for a moment (anything but a revert: a revert is an answer, and a closed route reads as one). A read that stays unanswered fails the call: the last list stands, never a shorter one.
  const readOf = <T>(to: Hex, abi: Abi, fn: string, args: readonly unknown[]): Promise<T> => retried(() => deps.read<T>(rome, to, abi, fn, args), { waitMs: deps.retryMs });
  const view = async <T>(fn: string, args: readonly unknown[]): Promise<T> => readOf<T>((await deps.record()).book, assetBookAbi as Abi, fn, args);

  /** One log line per change, never per read: the mismatch is named once while it lasts. */
  let reported: string | null = null;
  /**
 * The bridge-manager role is the book's (the cutover moves it, one way): before that nothing is listed, and the mismatch is logged once, as the foreign factory's bridge mismatch is. The registry's factory v2 must be a
 * writer of the book; if it is not, that is logged once too , and the list is still the book's.
 */
  async function roleHeld(): Promise<boolean> {
    const rec = await deps.record();
    const manager = (await readOf<Hex>(await deps.bridge(), bridgeAbi as Abi, "bridgeManager", [])).toLowerCase();
    if (manager !== rec.book) {
      if (reported !== manager) deps.log("asset book mismatch: the bridge manager is not the book", { bridgeManager: manager, book: rec.book });
      reported = manager;
      return false;
    }
    reported = null;
    await factoryChecked(rec);
    return true;
  }

  /** What was said of the factory, so each thing is said once while it lasts. */
  const said = new Set<string>();
  const sayOnce = (key: string, event: string, fields: Record<string, unknown>): void => {
    if (said.has(key)) return;
    said.add(key);
    deps.log(event, fields);
  };
  /** The record's factory v2 must be a writer of the book , and the factory this service is configured with must be that one. Logged once each; the list is the book's either way. */
  async function factoryChecked(rec: BookRecord): Promise<void> {
    if (rec.factory === null) return;
    if (deps.factory !== undefined && deps.factory.toLowerCase() !== rec.factory) sayOnce(`config:${deps.factory.toLowerCase()}:${rec.factory}`, "asset book: the configured factory is not the registry record's factory", { configured: deps.factory.toLowerCase(), record: rec.factory });
    if (!(await view<boolean>("isWriter", [rec.factory]))) sayOnce(`writer:${rec.factory}`, "asset book: the registry record's factory is not a writer of the book", { factory: rec.factory, book: rec.book });
  }

  const verifiedMint = (list: VerifiedEntry[], mint: string): boolean => verifiedEntryOf({ mint }, list) !== undefined;

  /** The mint is recorded "copied out" and the book's one Rome token of it is `wrapper`. `copiedOut` is the test, never the class alone. */
  async function recorded(mint: string, wrapper: string): Promise<boolean> {
    const mint32 = pubkeyToBytes32(mint);
    if (!(await view<boolean>("copiedOut", [mint32]))) return false;
    const held = await view<Hex>("romeToken", [mint32]);
    return held !== zeroAddress && held.toLowerCase() === wrapper.toLowerCase();
  }

  /**
 * What the factories set up, in three. Carried: the book's canonical form of the origin key is the adapter, the route is open, the mint is not blocked and, with the list closed, the registry's verified list names the origin. Legacy: the
 * book does not carry it but the bridge still maps the origin to it (the caller only gives adapters the bridge maps), so its holders get the exit only, verified or not: the canonical form with the route no longer open or the mint blocked
 * (an issuer route or a refusal came after the setup), and an adapter of an EARLIER factory version with no canonical form at all (the book writes one only for an adapter a listed writer made, so v1 made none; the cutover refuses
 * their origins and mints). Neither: another adapter is canonical now, or the closed list does not name it. `earlier` is those earlier factories' adapters. Nothing while the bridge-manager role is not the book's.
 */
  async function partitionForeign(entries: TokenEntry[], earlier: TokenEntry[] = []): Promise<{ carried: TokenEntry[]; legacy: TokenEntry[] }> {
    if (!(await roleHeld())) return { carried: [], legacy: [] };
    const verified = deps.openListing ? null : await deps.verified();
    const wanted = (t: TokenEntry): boolean => t.originNetwork !== undefined && t.originToken !== undefined && t.adapter !== undefined;
    // An adapter listed by both is the earlier factory's.
    // An earlier factory that could not read a token hands back the cached row, which can be the same adapter from two factories: one candidate per adapter.
    const earlierRows = [...new Map(earlier.filter(wanted).map((t) => [(t.adapter as string).toLowerCase(), t] as const)).values()];
    const before = new Set(earlierRows.map((t) => (t.adapter as string).toLowerCase()));
    const candidates = [...earlierRows.map((t) => ({ t, earlier: true })), ...entries.filter(wanted).filter((t) => !before.has((t.adapter as string).toLowerCase())).map((t) => ({ t, earlier: false }))];
    // Legacy rows the book stopped (route closed, mint blocked), with its reason and link, when the rows are marked.
    const stops = new Map<string, NonNullable<TokenEntry["stopped"]>>();
    const sorted = await pooled(candidates, READS_AT_ONCE, async ({ t, earlier: old }): Promise<"carried" | "legacy" | null> => {
      const key = originKeyOf(t.originNetwork as number, t.originToken as string);
      const adapter = (t.adapter as string).toLowerCase();
      const canonical = (await view<Hex>("canonical", [key])).toLowerCase();
      if (canonical !== adapter) return canonical === zeroAddress && old ? "legacy" : null;
      try {
        await view<unknown>("checkRoute", [key]);
      } catch (e) {
        if (!closed(e)) throw e;
        if (deps.markStopped) {
          const route = await view<{ reason: string; url: string }>("routeOf", [key]);
          stops.set(adapter, { reason: route.reason, url: safeUrl(route.url) });
        }
        return "legacy";
      }
      const mint32 = pubkeyToBytes32(t.mint);
      if (await view<boolean>("mintBlocked", [mint32])) {
        if (deps.markStopped) stops.set(adapter, { reason: await view<string>("mintBlockReason", [mint32]), url: (await deps.refusals?.urlOf(mint32).catch(() => null)) ?? null });
        return "legacy";
      }
      return verified === null || verifiedEntryOf(t, verified) !== undefined ? "carried" : null;
    });
    const carried = candidates.filter((_, i) => sorted[i] === "carried").map(({ t }) => t);
    return {
      carried,
      legacy: candidates.filter((_, i) => sorted[i] === "legacy").map(({ t }) => {
        const stopped = stops.get((t.adapter as string).toLowerCase());
        return { ...t, legacy: true as const, ...(stopped && { stopped }) };
      }),
    };
  }

  return {
    openListing: deps.openListing,
    /** The book's address, from the registry's record. */
    address: async (): Promise<Hex> => (await deps.record()).book,
    verifiedMint: async (mint: string): Promise<boolean> => verifiedMint(await deps.verified(), mint),
    /** Whether the book records `wrapper` as the one Rome token of `mint` (live, one or two reads): the record of an add, and a pasted address. */
    recorded,

    /** The registry's Solana-born wrappers the book carries: not legacy, recorded, the book's one Rome token of the mint, and (list closed) verified. */
    async admitRegistry(rows: RegistryToken[]): Promise<RegistryToken[]> {
      if (!(await roleHeld())) return [];
      const verified = deps.openListing ? null : await deps.verified();
      const candidates = rows.filter((t) => !t.legacy && t.mintId !== undefined && t.address !== undefined && (verified === null || verifiedMint(verified, t.mintId)));
      const kept = await pooled(candidates, READS_AT_ONCE, async (t) => ((await recorded(t.mintId as string, t.address as string)) ? t : null));
      return kept.filter((t): t is RegistryToken => t !== null);
    },

    /** The tokens people added through the page, kept only when the book records them (and, list closed, the registry verifies them). */
    async admitAdded(entries: TokenEntry[]): Promise<TokenEntry[]> {
      if (!(await roleHeld())) return [];
      const verified = deps.openListing ? null : await deps.verified();
      const candidates = entries.filter((t) => verified === null || verifiedMint(verified, t.mint));
      const kept = await pooled(candidates, READS_AT_ONCE, async (t) => ((await recorded(t.mint, t.address)) ? t : null));
      return kept.filter((t): t is TokenEntry => t !== null);
    },

    partitionForeign,

    /** The EVM-born tokens set up as SPL that the book carries: the canonical adapter of the origin, the route open and (list closed) verified. */
    async admitForeign(entries: TokenEntry[]): Promise<TokenEntry[]> {
      return (await partitionForeign(entries)).carried;
    },

    /** Book mode, row: whether the book blocks a Solana mint (an issuer route or a refusal names it), with its reason and the link to the issuer's page. Read from the book at once, as `copiedOut` is. */
    async blockedMint(mint: string): Promise<{ reason: string; url: string | null; kind: BlockKind } | null> {
      const mint32 = pubkeyToBytes32(mint);
      if (!(await view<boolean>("mintBlocked", [mint32]))) return null;
      const [reason, url, issuer] = await Promise.all([view<string>("mintBlockReason", [mint32]), deps.refusals?.urlOf(mint32).catch(() => null) ?? Promise.resolve(null), deps.refusals?.issuerRoute?.(mint32).catch(() => false) ?? Promise.resolve(false)]);
      return { reason, url, kind: issuer ? "issuer" : "refused" };
    },

    /** Book mode, row on an EVM token's card: the book's route of an origin when it is an issuer's own or not carried (reason and link), else null (open). */
    async routeOf(network: number, token: string): Promise<{ reason: string; url: string | null; kind: BlockKind } | null> {
      const route = await view<{ kind: number; reason: string; url: string }>("routeOf", [originKeyOf(network, token)]);
      return route.kind === 0 ? null : { reason: route.reason, url: safeUrl(route.url), kind: route.kind === 1 ? "issuer" : "refused" };
    },

    /** The book's canonical adapter of an origin (zero when none). */
    async canonicalOf(network: number, token: string): Promise<Hex> {
      return view<Hex>("canonical", [originKeyOf(network, token)]);
    },

    /** Whether a setup the worker is about to finish may be: the route of the origin is open, and (list closed) the verified list names it. Asked by the worker before each setup. */
    async admitsOrigin(network: number, token: string): Promise<boolean> {
      if (!deps.openListing && verifiedEntryOf({ mint: "", originNetwork: network, originToken: token.toLowerCase() }, await deps.verified()) === undefined) return false;
      try {
        await view<unknown>("checkRoute", [originKeyOf(network, token)]);
      } catch (e) {
        if (closed(e)) return false;
        throw e;
      }
      return true;
    },
  };
}

export type BookService = ReturnType<typeof createBook>;
