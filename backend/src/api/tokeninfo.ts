import { BaseError, parseAbi, zeroAddress, type Abi, type Hex } from "viem";
import { EIP1967_IMPLEMENTATION_SLOT, tokenProbeAbi } from "../routes/abis.js";
import type { BookService } from "./book.js";
import type { OriginService } from "./origin.js";
import type { Cache } from "../db/cache.js";
import { CallReverted } from "../routes/reader.js";
import type { ChainService } from "./chains.js";
import { ApiError, viaUpstream } from "./errors.js";
import { cleanText } from "../text.js";
import { clientKey, createRateLimiter } from "./ratelimit.js";

/** Like where a token was born: a page asks once for each address a person pastes. */
export const TOKEN_INFO_LIMIT = { max: 120, windowMs: 60_000 };
/** What a token says of itself does not change: kept five minutes (an address that is no token yet is asked again after that), a day as the last good copy. */
const INFO_TTL_SECONDS = 300;
const INFO_LAST_GOOD_SECONDS = 86_400;
/** The book's word on an origin changes (a refusal is made at once, and lifted later): kept a minute. */
const NOTES_TTL_SECONDS = 60;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** The most places a token may have for the page to take it. */
const MAX_DECIMALS = 36;

const stringAbi = parseAbi(["function name() view returns (string)", "function symbol() view returns (string)", "function decimals() view returns (uint8)"]);
/** Old tokens (MKR and its kind) answer name and symbol as bytes32. */
const bytes32Abi = parseAbi(["function name() view returns (bytes32)", "function symbol() view returns (bytes32)"]);

export interface TokenInfoDeps {
  chains: ChainService;
  read<T>(networkId: number, to: string, abi: Abi, functionName: string, args: readonly unknown[]): Promise<T>;
  cache: Cache;
  /**
 * Book mode: the card also says what the book says of the token's origin (an issuer's own route or a refusal: "Moves by its issuer's own bridge", with the link) and two hints (a probe for ERC-3643 or DS Token only
 * feeds a "permissioned" hint; a token behind an EIP-1967 proxy is upgradeable). Absent: the answer is the token's name, symbol and decimals, as it was. The notes are read at the answer, kept a minute, never part of the facts' five.
 */
  notes?: { book: Pick<BookService, "routeOf">; origin: Pick<OriginService, "bornOn">; storageAt?: ((networkId: number, address: string, slot: Hex) => Promise<Hex>) | undefined };
  /** The Rome chain this service runs for: its kept answers are its own. */
  romeNetworkId: number;
  rateLimit?: { max: number; windowMs: number; now?: () => number };
}

/** What the card says beyond the token's own facts (book mode): the book's word on its origin, and two hints. Each is absent when there is nothing to say. */
export interface TokenNotes {
  route?: { reason: string; url: string | null };
  hints?: { permissioned?: true; upgradeable?: true };
}

/** What a token on an AggLayer chain says of itself. */
export interface TokenInfo extends TokenNotes { network: number; address: string; name: string; symbol: string; decimals: number }
type Kept = { token: Omit<TokenInfo, "network" | "address"> | null };

function bytes32Text(hex: Hex): string {
  const bytes = (hex.slice(2).match(/../g) ?? []).map((b) => parseInt(b, 16)).filter((b) => b !== 0);
  return new TextDecoder().decode(new Uint8Array(bytes));
}
/** An answer from the address (a revert, or bytes that do not decode as the call's result: an address with no code answers nothing) as against a node that did not answer. */
const isAnswer = (e: unknown): boolean => e instanceof CallReverted || e instanceof BaseError;

/**
 * The name, symbol and decimals of the token at an address on an AggLayer chain (GET /v1/tokens/info), read through the backend's own node for that chain and kept. The page shows a pasted token from this, so it
 * needs no wallet and no network of its own: only the holder's balance is the wallet's to read.
 */
export function createTokenInfoService(deps: TokenInfoDeps) {
  const limit = createRateLimiter(deps.rateLimit ?? TOKEN_INFO_LIMIT);
  /** The text a call answers, as a string or else as bytes32; "" when the address answers neither. A node that does not answer is thrown. */
  async function text(id: number, address: string, fn: "name" | "symbol"): Promise<string> {
    try {
      return cleanText(await deps.read<string>(id, address, stringAbi, fn, []));
    } catch (e) {
      if (!isAnswer(e)) throw e;
    }
    try {
      return cleanText(bytes32Text(await deps.read<Hex>(id, address, bytes32Abi, fn, [])));
    } catch (e) {
      if (!isAnswer(e)) throw e;
      return "";
    }
  }
  async function load(id: number, address: string): Promise<Kept> {
    if (address === zeroAddress) return { token: null };
    const [name, symbol, places] = await Promise.all([
      text(id, address, "name"),
      text(id, address, "symbol"),
      deps.read<number>(id, address, stringAbi, "decimals", []).catch((e: unknown) => (isAnswer(e) ? null : Promise.reject(e))),
    ]);
    if (!symbol || places === null || !Number.isInteger(places) || places < 0 || places > MAX_DECIMALS) return { token: null };
    return { token: { name: name || symbol, symbol, decimals: places } };
  }
  /** An answer that is an address other than zero: the contract has the function and has something set. A revert, a bad answer and a node that does not answer are no hint. */
  async function answersAddress(id: number, token: string, fn: "identityRegistry" | "getDSService", args: readonly unknown[]): Promise<boolean> {
    try {
      const a = await deps.read<Hex>(id, token, tokenProbeAbi as Abi, fn, args);
      return typeof a === "string" && a.toLowerCase() !== zeroAddress;
    } catch {
      return false;
    }
  }
  async function notesOf(id: number, token: string): Promise<TokenNotes> {
    const n = deps.notes;
    if (!n) return {};
    // The slot is named on its own line: this repository's credential-shape check reads a long hex word after a call that names a token as a secret.
    const implementationSlot = EIP1967_IMPLEMENTATION_SLOT as Hex;
    const [route, permissioned, upgradeable] = await Promise.all([
      // The book is asked by where the token was born: a bridge copy of a refused token is that token.
      n.origin.bornOn(id, token).then((born) => n.book.routeOf(born.network, born.token)).catch(() => null),
      Promise.all([answersAddress(id, token, "identityRegistry", []), answersAddress(id, token, "getDSService", [1n])]).then((r) => r.some(Boolean)),
      n.storageAt ? n.storageAt(id, token, implementationSlot).then((v) => /[1-9a-f]/i.test(v.slice(2)), () => false) : Promise.resolve(false),
    ]);
    return { ...(route && { route }), ...((permissioned || upgradeable) && { hints: { ...(permissioned && { permissioned: true as const }), ...(upgradeable && { upgradeable: true as const }) } }) };
  }
  return {
    allow: (ip: string): boolean => limit(clientKey(ip)),
    /** The symbol and decimals of a token on any chain, Rome's included (the answer GET /v1/tokens/info keeps, one read for both), or null when the token does not say or the node does not answer. Best effort: never throws. */
    async nameOf(networkId: number, address: string): Promise<{ symbol: string; decimals: number } | null> {
      try {
        const lower = address.toLowerCase();
        const { value } = await deps.cache.getOrLoadStale(`tokeninfo:${deps.romeNetworkId}:${networkId}:${lower}`, INFO_TTL_SECONDS, () => load(networkId, lower), INFO_LAST_GOOD_SECONDS);
        return value.token ? { symbol: value.token.symbol, decimals: value.token.decimals } : null;
      } catch {
        return null;
      }
    },
    async infoOf(network: string, address: string): Promise<TokenInfo> {
      if (!/^\d{1,9}$/.test(network ?? "")) throw new ApiError(400, "bad_network", "network must be an AggLayer network id.");
      if (!ADDRESS.test(address ?? "")) throw new ApiError(400, "bad_address", "address must be a 0x token address.");
      const id = Number(network);
      const { chain } = await viaUpstream(deps.chains.get(id));
      if (!chain || chain.kind === "rome") throw new ApiError(400, "unknown_chain", "That is not an AggLayer chain we serve.");
      const lower = address.toLowerCase();
      const { value } = await viaUpstream(deps.cache.getOrLoadStale(`tokeninfo:${deps.romeNetworkId}:${id}:${lower}`, INFO_TTL_SECONDS, () => load(id, lower), INFO_LAST_GOOD_SECONDS));
      if (!value.token) throw new ApiError(404, "not_a_token", "There is no token at that address on that chain.");
      const notes: TokenNotes = deps.notes ? ((await deps.cache.getOrLoad<TokenNotes>(`tokeninfo-notes:${deps.romeNetworkId}:${id}:${lower}`, NOTES_TTL_SECONDS, () => notesOf(id, lower))) ?? {}) : {};
      return { network: id, address: lower, ...value.token, ...notes };
    },
  };
}

export type TokenInfoService = ReturnType<typeof createTokenInfoService>;
