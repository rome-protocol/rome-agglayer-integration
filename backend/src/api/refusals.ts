// The link of "Moves by its issuer's own bridge" (shown as an issuer route or a refusal, with the link). The book keeps a refusal's url in its events, not by mint: OriginRefused and MintRefused carry
// it, and an issuer route keeps it on the route of its origin (IssuerRouteSet names the mint and the origin). The background refresh reads those events from the book's deploy block, in windows like every other event read here, and keeps
// what it read in Redis; a request reads only that copy. A refusal's truth is the book's own view (mintBlocked, routeOf), read when it is asked: this index only gives the link, so a lifted refusal is never shown for the copy's age.
import { decodeEventLog, encodeEventTopics, encodePacked, keccak256, type Hex } from "viem";
import type { Cache } from "../db/cache.js";
import { assetBookAbi } from "../routes/abis.js";
import { scanLogs } from "../routes/foreign.js";
import type { RouteReads } from "../routes/reader.js";

/** A url the page may show as a link: http or https, nothing else (a `javascript:` or `data:` address from the book's text is never a link). */
export function safeUrl(url: string | null | undefined): string | null {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

/** What the events said of a mint last: a url, or the origin key of the issuer route that names it (the route keeps the url). */
type Said = { url: string } | { route: Hex };
interface State { next: number; mints: Record<string, Said> }

export function createRefusals(deps: {
  cache: Cache; key: string;
  reads: () => Pick<RouteReads, "logs" | "blockNumber">;
  romeNetworkId: number;
  /** The book's address and deploy block, from the registry's record. No block: nothing is read. */
  book: () => Promise<{ book: Hex; fromBlock: number | null }>;
  /** The book's own view of a route, for the url an issuer route keeps. */
  routeUrl: (key: Hex) => Promise<string>;
  log: (event: string, fields?: Record<string, unknown>) => void;
}) {
  const sigs = {
    OriginRefused: encodeEventTopics({ abi: assetBookAbi, eventName: "OriginRefused" })[0] as Hex,
    MintRefused: encodeEventTopics({ abi: assetBookAbi, eventName: "MintRefused" })[0] as Hex,
    IssuerRouteSet: encodeEventTopics({ abi: assetBookAbi, eventName: "IssuerRouteSet" })[0] as Hex,
  };
  const load = async (): Promise<State | null> => (await deps.cache.peek<State>(deps.key))?.value ?? null;

  return {
    /** Reads the book's events since the last read (all of them from its deploy block the first time). A node that serves no logs, or fails, leaves the copy as it was: the row then has no link, and nothing waits on it. */
    async refresh(): Promise<void> {
      const reads = deps.reads();
      if (!reads.logs || !reads.blockNumber) return;
      try {
        const { book, fromBlock } = await deps.book();
        if (fromBlock === null) return;
        const state: State = (await load()) ?? { next: fromBlock, mints: {} };
        const head = await reads.blockNumber.call(reads, deps.romeNetworkId);
        if (head < state.next) return;
        const found: { block: number; index: number; mint: string; said: Said }[] = [];
        for (const name of ["OriginRefused", "MintRefused", "IssuerRouteSet"] as const) {
          await scanLogs({ reads, romeNetworkId: deps.romeNetworkId, address: book, topics: [sigs[name]], from: state.next, head }, async (logs) => {
            for (const l of logs) {
              if (l.topics[0] !== sigs[name]) continue; // a node that ignores the topic filter
              try {
                const e = decodeEventLog({ abi: assetBookAbi, eventName: name, data: l.data, topics: l.topics as [Hex, ...Hex[]] });
                const at = { block: l.block ?? 0, index: l.index ?? 0 };
                if (name === "MintRefused") found.push({ ...at, mint: (e.args as { mint: Hex }).mint.toLowerCase(), said: { url: (e.args as { url: string }).url } });
                else if (name === "OriginRefused") {
                  const a = e.args as { solanaMint: Hex; url: string };
                  if (a.solanaMint !== `0x${"0".repeat(64)}`) found.push({ ...at, mint: a.solanaMint.toLowerCase(), said: { url: a.url } });
                } else {
                  const a = e.args as { originNetwork: number; originToken: Hex; solanaMint: Hex };
                  found.push({ ...at, mint: a.solanaMint.toLowerCase(), said: { route: tokenKey(a.originNetwork, a.originToken) } });
                }
              } catch {
                // an event of another shape, or a log that is not the book's: nothing to read
              }
            }
          });
        }
        found.sort((x, y) => x.block - y.block || x.index - y.index);
        const mints = { ...state.mints };
        for (const f of found) mints[f.mint] = f.said;
        await deps.cache.refresh(deps.key, async () => ({ next: head + 1, mints }));
      } catch (e) {
        deps.log("asset book refusal events not read", { reason: e instanceof Error ? e.message : String(e) });
      }
    },

    /** Whether the latest event that names the mint is an issuer route (not a refusal): the page words an issuer route as "Moves by its issuer's own bridge" and a refusal by its recorded reason. */
    async issuerRoute(mint32: Hex): Promise<boolean> {
      const said = (await load())?.mints[mint32.toLowerCase()];
      return said !== undefined && "route" in said;
    },

    /** The link of the refusal that blocks a mint (32 bytes), or null: none is known, or it is not an http or https address. */
    async urlOf(mint32: Hex): Promise<string | null> {
      const said = (await load())?.mints[mint32.toLowerCase()];
      if (!said) return null;
      return safeUrl("url" in said ? said.url : await deps.routeUrl(said.route));
    },
  };
}

export type Refusals = ReturnType<typeof createRefusals>;

/** The book's key of an origin: the keccak of its network and token (AssetBook.tokenKey). */
function tokenKey(network: number, token: string): Hex {
  return keccak256(encodePacked(["uint32", "address"], [network, token as Hex]));
}
