// The Bridge tab filled from a link: ?from=, ?to=, ?token=, ?amount= and ?to_address=, read once at load and only with the bridgeLinks switch on.
// Pure helpers: what a link names is matched against the live chain list and token list, so no chain or token is written here. Nothing in this file connects a wallet, asks for a signature or calls the API.
import type { ChainView, TokenEntry } from "./api";
import { checkAddress, isSolanaAddress } from "./address";
import type { CustomRecipient, Direction, RomeSide, Side } from "./bridgeModel";
import { romeChainOf } from "./rome";
import { placesOf, unitLimit } from "../bridge/precision";
import { symbolOn } from "../newscreens/model";

/** The parameters of a link. All of them leave the address bar once the link is read. */
export const LINK_PARAMS = ["from", "to", "token", "amount", "to_address"] as const;
/** A value longer than this is not read. */
const MAX_VALUE = 100;

/** What a link fills in. Only what the link named and the lists confirm is here; every other field of the form keeps what it had. */
export interface LinkFill {
  direction?: Direction;
  romeSide?: RomeSide;
  /** The Rome chain, when the link named one. */
  romeId?: number;
  /** The AggLayer chain on the other side. */
  otherId?: number;
  /** The token's mint (the form picks its token by mint). */
  mint?: string;
  amount?: string;
  /** The address that gets the tokens, tied to the receiving side it was named for. */
  recipient?: CustomRecipient;
}

/** Whether an address is a link to the Bridge tab: no tab, or the Bridge's own, no ?transfer=, and at least one link parameter. Anything else (an Activity filter link included) is never read as a link. */
export function isBridgeLink(search: string): boolean {
  const q = new URLSearchParams(search);
  const tab = q.get("tab");
  if ((tab !== null && tab !== "bridge") || q.has("transfer")) return false;
  return LINK_PARAMS.some((p) => q.has(p));
}

/** The first value of a parameter, as URLSearchParams.get gives it; none for an absent one and for one over 100 characters. */
const valueOf = (q: URLSearchParams, name: string): string | null => {
  const v = q.get(name);
  return v === null || v.length > MAX_VALUE ? null : v;
};

const asciiLower = (s: string): string => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const asciiUpper = (s: string): string => s.replace(/[a-z]/g, (c) => c.toUpperCase());
/** The slug of a name: lower case, every run of other characters one hyphen, none at the ends ("Ethereum Sepolia" is "ethereum-sepolia"). */
export const slugOf = (name: string): string => asciiLower(name).replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
/** The short form of a name: its slug without the first word ("Rome Hadrian" is "hadrian"). None for a one-word name. */
export const shortFormOf = (name: string): string | null => {
  const rest = name.trim().split(/\s+/).slice(1).join(" ");
  const s = slugOf(rest);
  return s === "" ? null : s;
};

/** A chain a link names: a chain of the list, or Solana (with the cluster its form named, when it named one). */
type End = { kind: "chain"; chain: ChainView } | { kind: "solana"; cluster: "devnet" | "mainnet" | null };

const SOLANA_FORMS: Record<string, "devnet" | "mainnet" | null> = { solana: null, "solana-devnet": "devnet", "solana-mainnet": "mainnet" };

/**
 * The chain a value names, by the first rule that names exactly one: the network id as the list gives it, the slug of the name, the short form (only where no other chain has the same slug or short form), then the forms of Solana.
 * Null for a value that names none, or several, and for one with a character a name or an id cannot hold.
 */
export function chainOf(raw: string, chains: readonly ChainView[]): End | null {
  const v = asciiLower(raw);
  if (!/^[a-z0-9-]+$/.test(v)) return null;
  const one = (hits: ChainView[]): End | null => (hits.length === 1 ? { kind: "chain", chain: hits[0]! } : null);
  const byId = one(chains.filter((c) => String(c.networkId) === v));
  if (byId) return byId;
  const bySlug = one(chains.filter((c) => slugOf(c.name) === v));
  if (bySlug) return bySlug;
  const taken = chains.filter((c) => slugOf(c.name) === v || shortFormOf(c.name) === v);
  if (taken.length === 1 && shortFormOf(taken[0]!.name) === v) return { kind: "chain", chain: taken[0]! };
  return v in SOLANA_FORMS ? { kind: "solana", cluster: SOLANA_FORMS[v]! } : null;
}

const isHome = (e: End): boolean => e.kind === "solana" || e.chain.kind === "rome";
const isOther = (e: End): boolean => e.kind === "chain" && e.chain.kind !== "rome";

/** The cluster a Rome chain's registry record names, as the two forms of a link say it. */
const clusterOf = (c: ChainView | null): "devnet" | "mainnet" | null => (c?.solana?.cluster === "devnet" ? "devnet" : c?.solana?.cluster === "mainnet" || c?.solana?.cluster === "mainnet-beta" ? "mainnet" : null);

/**
 * The two ends of a link as a route. Both named: they must be one home side (Solana or a Rome chain) and one AggLayer chain, else neither is applied. One named: it is applied alone. A cluster form of Solana is applied only where the Rome chain's cluster is that one:
 * the same link must not mean something else on another deployment.
 */
function routeOf(from: End | null, to: End | null, chains: readonly ChainView[]): { from: End | null; to: End | null } {
  if (from && to && !((isHome(from) && isOther(to)) || (isOther(from) && isHome(to)))) return { from: null, to: null };
  const named = [from, to].find((e): e is Extract<End, { kind: "chain" }> => e !== null && e.kind === "chain" && e.chain.kind === "rome")?.chain ?? null;
  const cluster = clusterOf(named ?? romeChainOf([...chains]));
  const fits = (e: End | null): End | null => (e && e.kind === "solana" && e.cluster !== null && e.cluster !== cluster ? null : e);
  return { from: fits(from), to: fits(to) };
}

const sideOf = (e: End): Side => (e.kind === "solana" ? { kind: "solana" } : e.chain.kind === "rome" ? { kind: "rome", chain: e.chain } : { kind: "other", chain: e.chain });

/** The one listed, verified, non-legacy token whose symbol on the From side is the link's. None when there is no such token, or two. On an AggLayer From chain the token must have an address there. */
function tokenOf(symbol: string, from: End, listed: readonly TokenEntry[]): TokenEntry | null {
  if (!/^[A-Za-z0-9]{1,12}$/.test(symbol)) return null;
  const want = asciiUpper(symbol);
  const side = sideOf(from);
  const hits = listed.filter((t) => t.legacy !== true && t.verified === true && asciiUpper(symbolOn(t, side)) === want && (side.kind !== "other" || typeof t.evm?.[String(side.chain?.networkId)] === "string"));
  return hits.length === 1 ? hits[0]! : null;
}

/** The amount as the box takes it, or null: a plain decimal in the token's places, above zero and within the token's limit. Never cut or rounded. */
function amountOf(text: string, entry: TokenEntry): string | null {
  if (!/^[0-9]{1,30}(\.[0-9]{1,30})?$/.test(text)) return null;
  const [whole = "", fraction = ""] = text.split(".");
  if (fraction.length > placesOf(entry)) return null;
  const units = BigInt(whole) * 10n ** BigInt(entry.decimals) + BigInt(fraction.padEnd(entry.decimals, "0") || "0");
  if (units === 0n || units > unitLimit(entry)) return null;
  return `${whole.replace(/^0+(?=\d)/, "")}${fraction === "" ? "" : `.${fraction}`}`;
}

const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** The 32 bytes of a Solana address, or null. */
function solanaBytes(text: string): Uint8Array | null {
  if (!isSolanaAddress(text)) return null;
  let n = 0n;
  for (const ch of text) n = n * 58n + BigInt(BASE58.indexOf(ch));
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--) { out[i] = Number(n & 0xffn); n >>= 8n; }
  return out;
}

/**
 * Whether a Solana address is a point of the ed25519 curve, so a key can sign for it. A token account or another program address is off the curve and can never sign: a deposit sent there could never be claimed and moved to it.
 * The curve code is loaded here, when a link with a Solana address is read, so the first page stays light.
 */
async function onCurve(address: string): Promise<boolean> {
  const bytes = solanaBytes(address);
  // The zero address is a point of the curve that no key holds, as the EVM zero address is refused.
  if (!bytes || bytes.every((b) => b === 0)) return false;
  try {
    const { ed25519 } = await import("@noble/curves/ed25519");
    ed25519.ExtendedPoint.fromHex(bytes);
    return true;
  } catch {
    return false;
  }
}

/** The recipient the link names for its To end: a checked address of that end's kind, tied to the receiving side by the key the form compares (bridgeModel sideKey). A Solana address that is the mint of a listed token is refused (no key holds a mint). Null for any other. */
async function recipientFor(to: End, text: string, listed: readonly TokenEntry[]): Promise<CustomRecipient | null> {
  if (to.kind === "solana") {
    const address = checkAddress("solana", text);
    return address !== null && !listed.some((t) => t.mint === address) && (await onCurve(address)) ? { lane: "solana", address, side: "solana" } : null;
  }
  const address = checkAddress("evm", text);
  return address === null ? null : { lane: "evm", address, side: `${to.chain.kind === "rome" ? "rome" : "other"}:${to.chain.networkId}` };
}

/**
 * What the address's link fills in, from the live chain list and token list. Pure apart from the curve check of a Solana address, and it sets state nowhere: the caller applies it.
 * The pair of chains must be a route; a token is read only with a From chain that was applied; an amount only with a token; a recipient only with a To chain that was applied.
 */
export async function readBridgeLink(search: string, chains: readonly ChainView[], listed: readonly TokenEntry[]): Promise<LinkFill> {
  const q = new URLSearchParams(search);
  const named = (name: string): End | null => { const v = valueOf(q, name); return v === null ? null : chainOf(v, chains); };
  const { from, to } = routeOf(named("from"), named("to"), chains);
  const fill: LinkFill = {};
  for (const end of [from, to]) {
    if (!end) continue;
    const sends = end === from;
    if (isHome(end)) {
      fill.direction = sends ? "fromRome" : "toRome";
      fill.romeSide = end.kind === "solana" ? "solana" : "rome";
      if (end.kind === "chain") fill.romeId = end.chain.networkId;
    } else if (end.kind === "chain") {
      fill.direction = sends ? "toRome" : "fromRome";
      fill.otherId = end.chain.networkId;
    }
  }
  const symbol = valueOf(q, "token");
  const picked = from && symbol !== null ? tokenOf(symbol, from, listed) : null;
  if (picked) {
    fill.mint = picked.mint;
    const amount = valueOf(q, "amount");
    const units = amount === null ? null : amountOf(amount, picked);
    if (units !== null) fill.amount = units;
  }
  const address = valueOf(q, "to_address");
  if (to && address !== null) {
    const recipient = await recipientFor(to, address, listed);
    if (recipient) fill.recipient = recipient;
  }
  return fill;
}

/** The address without the link: every link parameter, and ?tab=bridge, gone; every other part kept. */
export function withoutLink(href: string): string {
  const url = new URL(href, "https://solgate.invalid");
  for (const p of LINK_PARAMS) url.searchParams.delete(p);
  if (url.searchParams.get("tab") === "bridge") url.searchParams.delete("tab");
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Takes the link out of the address bar in place of the entry now there (no new history step): a reload must not apply it again over the person's edits, and the recipient must not travel in a copied link or an explorer's referrer. */
export function removeLinkFromAddressBar(): void {
  try {
    const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const next = withoutLink(here);
    if (next !== here) window.history.replaceState(null, "", next);
  } catch { /* an address bar that cannot be changed is not a failure of the page */ }
}
