import type { Hex } from "viem";
import type { Cache } from "../db/cache.js";
import { bridgeAbi } from "../routes/abis.js";
import { evmLinkOn } from "./evmlink.js";
import { pooled } from "../routes/foreign.js";
import type { ChainService } from "./chains.js";
import type { CoinService } from "./coins.js";
import { logoOf } from "./logos.js";
import { mintLogoPath, type MintLogos } from "./mintlogos.js";
import type { RegistrySource } from "./registry.js";
import type { TokenEntry, TokenService } from "./tokens.js";
import type { Begun } from "../routes/begun.js";
import { parseRemovedLogos, removedLogoOf, requesterLogoPath, type RemovedLogo } from "./requester.js";
import { parseVerifiedList, provenanceOf, verifiedEntryOf, type VerifiedEntry } from "./verified.js";

// Token presentation. A token's logo is part of its identity, so the token lists carry it whatever AGGLAYER_TOKEN_DETAILS says: the registry's logo, the verified entry's, the mint's own (stored here) or the one a requester gave.
// With the switch on (`logosOnly` off) the lists carry the details on top: the verified mark, how each token came and its EVM links. Requests only read copies:
// the registry record's verified list and removed logos, who began each setup and the EVM links (all read by the background refresh) and the mints with a stored logo (kept 30 s).

const READS_AT_ONCE = 8;
type Verified = (VerifiedEntry & { logo?: string })[];
type Evm = Record<string, Record<string, string | null>>;

/** Where a token was born, as the bridges know it: a foreign token by its origin, any other token on Rome at its wrapper. */
export const bornOf = (t: Pick<TokenEntry, "address" | "originNetwork" | "originToken">, romeNetworkId: number): { network: number; token: string } =>
  t.originNetwork !== undefined ? { network: t.originNetwork, token: (t.originToken as string).toLowerCase() } : { network: romeNetworkId, token: t.address };

export function createPresentation(deps: {
  registry: RegistrySource; tokens: TokenService; chains: ChainService; cache: Cache; romeChainId: number; romeNetworkId: number;
  /** A chain's bridge contract, null when not known. */
  bridgeAddress(networkId: number): Promise<Hex | null>;
  read<T>(networkId: number, to: string, abi: typeof bridgeAbi, functionName: string, args: readonly unknown[]): Promise<T>;
  /** Each chain's own coin and WETH token, read from its bridge (api/coins.ts). */
  coins: Pick<CoinService, "coinOf">;
  mintLogos?: MintLogos | undefined;
  /** The adapters that have a stored requester logo, so the token list offers one only where there is one. A failed read lists none. */
  requesterLogos?: { adapters(): Promise<string[]> } | undefined;
  /** Who began each setup; without the factory there is none. */
  begun?: Begun | undefined;
  /** Token details off: the lists carry each token's logo and nothing else of the details (no verified mark, provenance or EVM links, which are not read). */
  logosOnly?: boolean | undefined;
}) {
  const recordKey = `record:${deps.romeChainId}`;
  const evmKey = `tokens-evm:${deps.romeChainId}`;

  /** The registry record's verified list, each entry with its logo path (the registry asset it names, when that has a logo), and its list of removed logos. One read of the record. */
  async function loadRecord(): Promise<{ verified: Verified; removed: RemovedLogo[] }> {
    const record = await deps.registry.agglayer();
    const verified = await Promise.all(parseVerifiedList(record.verifiedTokens).map(async (e): Promise<Verified[number]> => {
      const logo = await logoOf(deps.registry, e.assetRef);
      return logo ? { ...e, logo } : e;
    }));
    return { verified, removed: parseRemovedLogos(record.removedLogos) };
  }
  /** Requests read the copy the background refresh keeps; only a cold start waits. A record that cannot be read, with no copy at all, verifies nobody and removes nothing the page is told of: null here, which `removed` reads as "every requester logo is removed", the safe side. */
  const record = async (): Promise<{ verified: Verified; removed: RemovedLogo[] } | null> => {
    try {
      return (await deps.cache.copy(recordKey, loadRecord)).value;
    } catch {
      return null;
    }
  };
  const verifiedList = async (): Promise<Verified> => (await record())?.verified ?? [];

  /** The EVM links of every listed token: one read of each chain's bridge per token and chain, and only the "not there yet" answers are read again (a copy, once made, stays). */
  async function loadEvm(): Promise<Evm> {
    const prev = (await deps.cache.peek<Evm>(evmKey))?.value ?? {};
    const [{ tokens }, { chains }] = await Promise.all([deps.tokens.list(), deps.chains.list()]);
    const bridges = await Promise.all(chains.filter((c) => c.kind !== "rome").map(async (c) => ({ id: c.networkId, bridge: await deps.bridgeAddress(c.networkId).catch(() => null) })));
    // Each chain's own coin, as its bridge says. A chain whose bridge does not answer is left out, like a chain that does not answer a copy read.
    const targets = (await Promise.all(bridges.filter((b) => b.bridge).map(async (b) => ({ ...b, coin: await deps.coins.coinOf(b.id).then((c) => c, () => null) })))).flatMap((t) => (t.coin ? [{ ...t, coin: t.coin }] : []));
    const out: Evm = {};
    await pooled(tokens, READS_AT_ONCE, async (t) => {
      const born = bornOf(t, deps.romeNetworkId);
      const links: Record<string, string | null> = {};
      for (const c of targets) {
        const id = String(c.id);
        // The one rule for a token's address on a chain (api/evmlink.ts): the chain's own coin, ETH as WETH, the chain it was born on, the bridge's copy. A chain that does not answer is left out, and the others are listed.
        try {
          const link = await evmLinkOn({ read: deps.read, born, chain: { id: c.id, bridge: c.bridge as Hex, coin: c.coin }, known: prev[t.address]?.[id] });
          if (link !== undefined) links[id] = link;
        } catch {
          // This chain does not answer: it is left out, and the others are listed.
        }
      }
      out[t.address] = links;
    });
    return out;
  }

  const requesterKey = `requester-logos:${deps.romeChainId}`;
  /** The adapters with a stored requester logo, kept 30 s. */
  async function requesterLogos(): Promise<Set<string>> {
    if (!deps.requesterLogos) return new Set();
    try {
      return new Set((await deps.cache.getOrLoadStale(requesterKey, 30, async () => (await deps.requesterLogos!.adapters()).map((a) => a.toLowerCase()))).value);
    } catch {
      return new Set();
    }
  }

  async function context() {
    const [verified, stored, evm, setups, requester] = await Promise.all([
      verifiedList(),
      deps.mintLogos?.stored() ?? Promise.resolve(new Set<string>()),
      deps.logosOnly ? Promise.resolve(null) : deps.cache.peek<Evm>(evmKey).then((c) => c?.value ?? null, () => null),
      deps.logosOnly ? Promise.resolve(null) : deps.begun?.snapshot() ?? Promise.resolve(null),
      requesterLogos(),
    ]);
    return { verified, stored, evm, setups, requester };
  }
  type Context = Awaited<ReturnType<typeof context>>;

  const decorate = (t: TokenEntry, c: Context): TokenEntry => {
    const entry = verifiedEntryOf(t, c.verified);
    // The guide's order, one answer for every screen: the registry's logo for the token, the verified entry's, the mint's own (Jupiter's icon or its metadata image, stored here), then the logo a requester gave a token they set up.
    const logo = t.logo ?? (entry as Verified[number] | undefined)?.logo ?? (c.stored.has(t.mint) ? mintLogoPath(t.mint) : undefined) ?? (t.adapter && c.requester.has(t.adapter.toLowerCase()) ? requesterLogoPath(t.adapter) : undefined);
    if (deps.logosOnly) return { ...t, ...(logo && { logo }) };
    const setup = t.adapter ? c.setups?.get(t.adapter.toLowerCase()) : undefined;
    const provenance = entry ? undefined : provenanceOf(t, setup);
    const evm = c.evm?.[t.address];
    return { ...t, ...(logo && { logo }), verified: Boolean(entry), ...(provenance && { provenance }), ...(evm && { evm }) };
  };

  /** The mints whose logo has been asked for since the process started: a listed mint with no logo is read once (the miss cache keeps one that gave nothing from being read again for an hour), never per request. */
  const asked = new Set<string>();
  const startReads = (tokens: TokenEntry[]): void => {
    for (const t of tokens) {
      if (t.logo || !t.mint || asked.has(t.mint)) continue;
      // The queue of outside reads is full: this mint and the rest are asked by a later list, not now.
      if (deps.mintLogos?.full()) break;
      asked.add(t.mint);
      void deps.mintLogos?.ingest(t.mint).catch(() => undefined);
    }
  };

  return {
    /** The token list with the details on each token. A listed mint that has no logo yet starts one read of its logo, which a later list carries; the list never waits for it. */
    async list(): ReturnType<TokenService["list"]> {
      const [found, c] = await Promise.all([deps.tokens.list(), context()]);
      const out = found.tokens.map((t) => decorate(t, c));
      startReads(out);
      const { legacy, stale } = found;
      return { ["tokens"]: out, ...(legacy && { legacy: legacy.map((t) => decorate(t, c)) }), stale };
    },

    /** One token (a pasted mint's answer, a record of an add) with the same details. */
    async present(token: TokenEntry): Promise<TokenEntry> {
      return decorate(token, await context());
    },
    /** The logo paths of the verified list's entries: the API serves a registry logo only under a path it lists. */
    async verifiedLogos(): Promise<Set<string>> {
      return new Set((await verifiedList()).flatMap((e) => (e.logo ? [e.logo] : [])));
    },
    /** The verified entry (with its logo path) that names a token by its mint or where it was born. */
    async verifiedOf(t: Pick<TokenEntry, "mint" | "originNetwork" | "originToken">): Promise<Verified[number] | undefined> {
      return verifiedEntryOf(t, await verifiedList()) as Verified[number] | undefined;
    },
    /** Where a listed token's adapter was born, from the token list (the SetUp scan), for an adapter the Begun copy and the logo store do not name. */
    async originOf(adapter: string): Promise<{ network: number; token: Hex } | undefined> {
      const t = (await deps.tokens.list()).tokens.find((x) => x.adapter?.toLowerCase() === adapter.toLowerCase());
      return t?.originNetwork !== undefined && t.originToken ? { network: t.originNetwork, token: t.originToken.toLowerCase() as Hex } : undefined;
    },
    /** Whether the registry's record removes this adapter's requester logo. A record that cannot be read at all removes every one: nothing is served on a guess. */
    async removed(t: { adapter: string; network?: number; token?: Hex }): Promise<boolean> {
      const r = await record();
      return r === null || removedLogoOf(r.removed, t);
    },
    /** Reads the registry record, who began each setup and the EVM links of every token into the copies requests read. Called by the background refresh, never by a request. */
    async refresh(): Promise<void> {
      await Promise.all([deps.cache.refresh(recordKey, loadRecord), deps.cache.refresh(evmKey, loadEvm), deps.begun?.refresh()]);
    },
    /** The registry record and who began each setup, without the EVM links: all the token JSON reads, kept fresh when token details are off. */
    async refreshRequesterFacts(): Promise<void> {
      await Promise.all([deps.cache.refresh(recordKey, loadRecord), deps.begun?.refresh()]);
    },
  };
}

export type Presentation = ReturnType<typeof createPresentation>;
