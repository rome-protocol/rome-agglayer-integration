// A token address pasted for an AggLayer chain: is it one Solgate already lists (then it is a plain row), or one it has not seen
// (then the "New to Solana" card shows what the chain says of it: name, symbol, decimals and what the wallet holds).
import { isEvmAddress } from "../app/address";
import type { ChainView, TokenEntry, TokenOrigin } from "../app/api";
import { config } from "../app/config";
import type { OriginNotesData } from "../addtoken/model";

/** What the origin chain says of a token. `balance` is the connected EVM wallet's: null from the API's facts, and set by the picker while a wallet on that chain has read it. */
export interface OriginToken { address: string; name: string; symbol: string; decimals: number; balance: bigint | null; /** Book mode: the book's word on the token's origin and its hints, from the API's facts. */ notes?: OriginNotesData | undefined }

/** A token pasted from an AggLayer chain that Solgate has not seen, which the form is on: what its chain says of it, that chain, and where the API says the token was born (a chain's bridge copy of a token born elsewhere is that token). */
export interface PastedToken { found: OriginToken; chain: ChainView; origin?: TokenOrigin | undefined }

/** What a token with no path into Solana says when Solana is picked: it goes to a Rome chain first (named as the chain list names it), and the path is made from there. */
export const romeFirst = (rome: string): string => `Bridge it to ${rome} first, then make it bridgeable to Solana.`;

/** The form's token entry for a pasted token: `mint` is empty (Solgate has made no Solana version yet), and amounts are in the token's own places. */
export const entryOfPasted = (p: PastedToken): TokenEntry => ({ address: p.found.address, mint: "", symbol: p.found.symbol, name: p.found.name, decimals: p.found.decimals, addedBy: "user" });

/** What the API read of the pasted address on its chain: the token as that chain shows it (name, symbol, decimals), or why it could not: `token` there is none at that address, `origin` the chain could not be asked just now. */
export type TokenRead = { kind: "new"; found: OriginToken } | { kind: "unreadable"; why: "token" | "origin" };

export type Lookup =
  | { kind: "idle" }
  | { kind: "reading" }
  | { kind: "listed"; token: TokenEntry }
  /** Solgate has no Solana version yet. `found` is what the pasted chain shows of the address; `origin` is where the API says the token was born (the pasted chain itself, or another one when the address is the bridge's copy). */
  | { kind: "new"; found: OriginToken; origin: TokenOrigin }
  /** The address is the bridge's copy of a Rome token that Solgate does not list (a Rome token is never set up as one born elsewhere). `origin` is where the API says it was born; `found` is what the pasted chain shows of it, when the wallet could read it: with it the token can still be sent to a Rome chain. */
  | { kind: "copy"; origin: TokenOrigin; found?: OriginToken }
  /** The chain could not be asked or the address is not a token there. `why` says which: `token` there is none at that address, `origin` the API could not check just now. */
  | { kind: "unreadable"; why: "token" | "origin" };

/** The home chain's name for the one line "Comes from <chain>", when the pasted chain is not where the token was born. The chain is named from the API's chain list; "another chain" when the list does not have it. Null when the pasted chain is the home. */
export function comesFrom(origin: TokenOrigin, chain: ChainView, chains: ChainView[] | null | undefined): string | null {
  if (origin.network === chain.networkId) return null;
  return chains?.find((c) => c.networkId === origin.network)?.name ?? "another chain";
}

/** What a token on an AggLayer chain says of itself, and (book mode) what the API adds: the book's route of its origin and the hints. */
export interface TokenFacts { name: string; symbol: string; decimals: number; notes?: OriginNotesData }

/** The API found no token at the address on that chain (a 404), as against not being able to ask. */
export class NotAToken extends Error {
  override name = "NotAToken";
}

/** The name, symbol and decimals of the token at `address` on the AggLayer chain `network`, as the API read them through its own node for that chain (GET /v1/tokens/info): no wallet and no network of the wallet's own. */
export async function loadTokenInfo(network: number, address: string, f: typeof fetch = fetch): Promise<TokenFacts> {
  const res = await f(`${config.apiBase}/v1/tokens/info?${new URLSearchParams({ network: String(network), address })}`);
  if (res.status === 404) throw new NotAToken("There is no token at that address.");
  if (!res.ok) throw new Error(`The token facts answered ${res.status}.`);
  const b = (await res.json()) as (Partial<TokenFacts> & { route?: { reason?: unknown; url?: unknown; kind?: unknown }; hints?: { permissioned?: unknown; upgradeable?: unknown } }) | null;
  if (typeof b?.name !== "string" || typeof b.symbol !== "string" || typeof b.decimals !== "number" || !Number.isInteger(b.decimals)) throw new Error("The token facts answer is not a name, a symbol and decimals.");
  // The notes are read only in the shape the API sends them: a route with its reason, a hint only when it is true.
  const notes: OriginNotesData = {
    ...(b.route && typeof b.route.reason === "string" && { route: { reason: b.route.reason, url: typeof b.route.url === "string" ? b.route.url : null, ...((b.route.kind === "issuer" || b.route.kind === "refused") && { kind: b.route.kind }) } }),
    ...((b.hints?.permissioned === true || b.hints?.upgradeable === true) && { hints: { ...(b.hints.permissioned === true && { permissioned: true as const }), ...(b.hints.upgradeable === true && { upgradeable: true as const }) } }),
  };
  return { name: b.name, symbol: b.symbol, decimals: b.decimals, ...(Object.keys(notes).length > 0 && { notes }) };
}

/** The pasted text as an EVM address, or null. */
export const pastedAddress = (text: string): string | null => (isEvmAddress(text.trim()) ? text.trim() : null);

/** The address the paste flow reads for the search box text: only on an AggLayer chain's picker (not the home side). Any token can go to a Rome chain, so the foreign switch does not gate it (it gates only the Solana setup card). */
export const pasteTarget = (home: boolean, text: string): string | null => (!home ? pastedAddress(text) : null);

/** The listed token born on that chain at that address, if there is one. */
export const listedOrigin = (tokens: TokenEntry[] | null, networkId: number, address: string): TokenEntry | undefined =>
  tokens?.find((t) => t.originNetwork === networkId && t.originToken?.toLowerCase() === address.toLowerCase());

/** The pasted token as the API reads it on its chain; the card shows it with no balance. */
export async function readToken(address: string, network: number, ask: typeof loadTokenInfo = loadTokenInfo): Promise<TokenRead> {
  try {
    return { kind: "new", found: { address, ...(await ask(network, address)), balance: null } };
  } catch (e) {
    return { kind: "unreadable", why: e instanceof NotAToken ? "token" : "origin" };
  }
}

/** What a holder has of a token, read through the connected wallet on the network it is on now: the caller reads only while that is the token's own chain. Throws when the wallet cannot answer. */
export async function readHolderBalance(address: string, holder: string, call?: (to: string, data: string) => Promise<string>): Promise<bigint> {
  const ask = call ?? (await import("../wallet/evm")).readEvmCallRaw;
  return BigInt(await ask(address, `0x70a08231${holder.toLowerCase().replace(/^0x/, "").padStart(64, "0")}`));
}

/** The listed token that is the token born on `network` at `token`: a foreign one by its origin, a Rome-born one by its wrapper on Rome. */
export const listedBorn = (tokens: TokenEntry[] | null, network: number, token: string, romeNetworkId: number | null): TokenEntry | undefined =>
  tokens?.find((t) => (t.originNetwork !== undefined ? t.originNetwork === network && t.originToken?.toLowerCase() === token.toLowerCase() : network === romeNetworkId && t.address.toLowerCase() === token.toLowerCase()));

/**
 * What a pasted address on an AggLayer chain is. The chain's own bridge is asked first where the token was born. A token born on that chain is new to Solana when Solgate does not
 * list it. An address that is the bridge's copy of a token born elsewhere is that token: the listed row when Solgate lists it; a Rome token that is not listed is a line saying so;
 * a token of a third chain is new too, and carries the origin the API read (`read` asks the API for the name, symbol and decimals the pasted chain shows, only to draw the card).
 */
export async function lookupPasted(o: {
  address: string; chain: ChainView; tokens: TokenEntry[] | null; romeNetworkId: number | null;
  /** Every Rome chain's network id on the list: a copy of a token born on any of them is a copy of a Rome token. Absent: only `romeNetworkId`. */
  romeNetworkIds?: number[];
  ask: (network: number, address: string) => Promise<TokenOrigin>; read: () => Promise<TokenRead>;
}): Promise<Lookup> {
  let born: TokenOrigin;
  try { born = await o.ask(o.chain.networkId, o.address); } catch { return { kind: "unreadable", why: "origin" }; }
  const here = born.network === o.chain.networkId;
  if (!here) {
    const token = listedBorn(o.tokens, born.network, born.token, o.romeNetworkId);
    if (token) return { kind: "listed", token };
    if (born.network === o.romeNetworkId || o.romeNetworkIds?.includes(born.network)) {
      const seen = await o.read();
      return seen.kind === "new" ? { kind: "copy", origin: born, found: seen.found } : { kind: "copy", origin: born };
    }
  }
  const read = await o.read();
  return read.kind === "new" ? { ...read, origin: born } : read;
}
