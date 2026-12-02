import { pubkeyToBytes32 } from "@rome-protocol/sdk";
import {
  ExtensionType, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, getExtensionData, getMetadataPointerState, getPermanentDelegate, getTransferFeeConfig, getTransferHook, unpackMint,
} from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import type { Hex } from "viem";
import { ApiError, viaUpstream } from "../api/errors.js";
import type { BookService } from "../api/book.js";
import { cardsOf, type FeeFacts, type MintCards } from "../api/cards.js";
import type { WormholeOrigins } from "../api/wormhole.js";
import { shownText } from "../api/namerules.js";
import { isSolanaAddress, USDC_MINTS } from "../api/solana.js";
import type { TokenEntry, TokenService } from "../api/tokens.js";
import type { Cache } from "../db/cache.js";
import type { SolanaReads } from "./reader.js";
import { METAPLEX_PROGRAM } from "./metaplex.js";

/** A mint's facts are a snapshot: a minute (the chain moves slowly for these, and a person adding a token reads them once). */
export const MINT_FACTS_TTL_SECONDS = 60;

export type MintStatus = "listed" | "added" | "can_add" | "refused";
/**
 * Why a mint is refused: the app's own checks (USDC, an armed hook, a non-transferable mint, not a mint), the wrapper factory's reasons (its `preview` reverted with the error of the same name), and the closed list (book mode:
 * the mint is not on the registry's verified list, so Add a token is not open to it), the book's refusal or issuer route (`moves_by_issuer`: "Moves by its issuer's own bridge", with the link) and a Wormhole copy of a token whose origin AggLayer
 * reaches (`wormhole_origin`: not carried out) and a Token-2022 mint while AGGLAYER_TOKEN2022_OUT is off (`token_2022_not_carried`: the switch is the gate of Token-2022 out).
 */
export type MintRefusal = "usdc" | "armed_hook" | "non_transferable" | "not_a_mint" | "no_name" | "external_pointer" | "bad_name" | "bad_symbol" | "grandfathered" | "not_verified" | "moves_by_issuer" | "wormhole_origin" | "token_2022_not_carried";

/** The factory call an add takes: the wrapper factory's metadata path, which reads the mint's own name and symbol. There is no other: nothing in a request names a token. */
export type AddCall = { call: "with_metadata" };

/** What the wrapper factory's `preview(mint)` said: the two strings the add would give, one of the wrapper factory's refusals, or "registered" (the wrapper factory already holds a wrapper). Anything else is not a verdict and is thrown. */
export type PreviewVerdict = { ok: true; name: string; symbol: string } | { ok: false; reason: "no_name" | "external_pointer" | "bad_name" | "bad_symbol" | "grandfathered" } | { registered: true };

export interface MintExtensions {
  permanentDelegate: string | null;
  transferFee: { basisPoints: number; maximumFee: string } | null;
  /** The hook program, and whether it is armed (a hook with no program set does nothing). */
  transferHook: { programId: string | null; armed: boolean } | null;
  nonTransferable: boolean;
  metadataPointer: { address: string | null } | null;
}

/** What a pasted mint is, read from Solana, and what Rome can do with it. */
export interface MintFacts {
  mint: string;
  status: MintStatus;
  reason: MintRefusal | null;
  /** "rome" for a token on Rome's list, "user" for a wrapper someone added through the page. */
  addedBy: "rome" | "user" | null;
  /** The wrapper's address on Rome, when one exists. */
  wrapper: string | null;
  /** The list entry, when the list carries the mint. */
  token: TokenEntry | null;
  add: AddCall | null;
  tokenProgram: "token" | "token-2022" | null;
  decimals: number | null;
  /** The supply in base units, a decimal string. */
  supply: string | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  extensions: MintExtensions | null;
  /** The name and symbol as the mint declares them. */
  name: string | null;
  symbol: string | null;
  metadataSource: "mint" | "metaplex" | null;
  /** Book mode, `moves_by_issuer`: the book's reason and the link to the issuer's page (null when the book's events name none or it is not an http or https address). */
  issuer?: { reason: string; url: string | null; /** An issuer route ("Moves by its issuer's own bridge") or a refusal (the refuser's own reason is the line). */ kind: "issuer" | "refused" };
  /** Book mode: the mint is Wormhole's wrapped copy (read from its meta): shown labelled, under its own name. */
  wormhole?: true;
  /** Book mode: the freeze card (the risk is the same for any mint with a freeze authority); the fee card only with AGGLAYER_TOKEN2022_OUT on. Absent outside book mode. */
  cards?: MintCards;
}

interface ParsedMint {
  tokenProgram: "token" | "token-2022";
  decimals: number;
  supply: string;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  extensions: MintExtensions;
  /** The transfer-fee extension in full, for the fee card: who can change it and its two settings. Null: none. */
  fee: FeeFacts | null;
  /** The Token-2022 metadata held in the mint itself, only when the metadata pointer points at the mint (the factory reads it no other way). */
  metadata: Declared | null;
}

/** A name and symbol as a mint declares them, shown by the display parse (api/namerules.ts): decoded fatally, padding stripped, nothing from the table. `uri` is the address of the token's JSON ("" when it names none). */
interface Declared {
  name: string;
  symbol: string;
  uri: string;
}

/** What the factory stores is the raw string; a person sees it without the padding. */
export const clean = (s: string): string => s.replace(/\0/g, "").trim();

/** Reads `count` length-prefixed strings (u32 little-endian length) from `buf` at `at`, as stored, as bytes; null when the bytes run out. */
function readStrings(buf: Buffer, at: number, count: number): Buffer[] | null {
  const out: Buffer[] = [];
  let pos = at;
  for (let i = 0; i < count; i++) {
    if (pos + 4 > buf.length) return null;
    const len = buf.readUInt32LE(pos);
    pos += 4;
    if (pos + len > buf.length) return null;
    out.push(buf.subarray(pos, pos + len));
    pos += len;
  }
  return out;
}

/** The name, symbol and uri of strings read as bytes: the name and symbol must be showable (api/namerules.ts), else the mint shows no name at all. */
function declaredOf(strings: Buffer[] | null, limits?: { name: number; symbol: number }): Declared | null {
  if (!strings) return null;
  const [name, symbol, uri] = strings as [Buffer, Buffer, Buffer | undefined];
  if (limits && (name.length > limits.name || symbol.length > limits.symbol)) return null;
  const n = shownText(name);
  const y = shownText(symbol);
  return n !== null && y !== null ? { name: n.trim(), symbol: y.trim(), uri: clean(uri?.toString("utf8") ?? "") } : null;
}

/** The three strings, else the first two (an account whose bytes end after the symbol still gives its name and symbol, as it always did). */
const readDeclared = (buf: Buffer, at: number, limits?: { name: number; symbol: number }): Declared | null => declaredOf(readStrings(buf, at, 3) ?? readStrings(buf, at, 2), limits);

/** The Token-2022 token-metadata extension: update authority (32), mint (32), then name, symbol, uri. Only an entry that names this mint is read (the wrapper factory's rule: an entry for another mint names nothing here). */
function tokenMetadataOf(tlv: Buffer, mint: PublicKey): Declared | null {
  const data = getExtensionData(ExtensionType.TokenMetadata, tlv);
  if (!data || data.length < 64 || !data.subarray(32, 64).equals(mint.toBuffer())) return null;
  return readDeclared(data, 64);
}

/** A Metaplex metadata account: key 4 (1), update authority (32), mint (32), then name (at most 32 bytes), symbol (at most 10), uri. Accepted only with the Token Metadata program's owner, key byte 4 and this mint (the wrapper factory's rule). */
function metaplexOf(account: { owner: string; data: Buffer }, mint: string): Declared | null {
  const { data } = account;
  if (account.owner !== METAPLEX_PROGRAM.toBase58() || data.length < 65 || data[0] !== 4 || !data.subarray(33, 65).equals(new PublicKey(mint).toBuffer())) return null;
  return readDeclared(data, 65, { name: 32, symbol: 10 });
}

/** The mint account's facts, or null when the account is not a token mint. */
export function parseMint(address: string, account: { owner: string; data: Buffer } | null): ParsedMint | null {
  if (!account) return null;
  const programId = account.owner === TOKEN_PROGRAM_ID.toBase58() ? TOKEN_PROGRAM_ID : account.owner === TOKEN_2022_PROGRAM_ID.toBase58() ? TOKEN_2022_PROGRAM_ID : null;
  if (!programId) return null;
  let mint;
  try {
    mint = unpackMint(new PublicKey(address), { data: account.data, owner: programId, executable: false, lamports: 0 }, programId);
  } catch {
    return null;
  }
  if (!mint.isInitialized) return null;
  const token2022 = programId.equals(TOKEN_2022_PROGRAM_ID);
  const fee = token2022 ? getTransferFeeConfig(mint) : null;
  const hook = token2022 ? getTransferHook(mint) : null;
  const pointer = token2022 ? getMetadataPointerState(mint) : null;
  const delegate = token2022 ? getPermanentDelegate(mint) : null;
  const optional = (k: PublicKey): string | null => (k.equals(PublicKey.default) ? null : k.toBase58());
  return {
    fee: fee ? { authority: optional(fee.transferFeeConfigAuthority), older: { basisPoints: fee.olderTransferFee.transferFeeBasisPoints, maximumFee: fee.olderTransferFee.maximumFee }, newer: { basisPoints: fee.newerTransferFee.transferFeeBasisPoints, maximumFee: fee.newerTransferFee.maximumFee } } : null,
    tokenProgram: token2022 ? "token-2022" : "token",
    decimals: mint.decimals,
    supply: mint.supply.toString(),
    mintAuthority: mint.mintAuthority?.toBase58() ?? null,
    freezeAuthority: mint.freezeAuthority?.toBase58() ?? null,
    extensions: {
      permanentDelegate: delegate?.delegate.toBase58() ?? null,
      transferFee: fee ? { basisPoints: fee.newerTransferFee.transferFeeBasisPoints, maximumFee: fee.newerTransferFee.maximumFee.toString() } : null,
      transferHook: hook ? { programId: hook.programId.equals(PublicKey.default) ? null : hook.programId.toBase58(), armed: !hook.programId.equals(PublicKey.default) } : null,
      nonTransferable: token2022 && getExtensionData(ExtensionType.NonTransferable, mint.tlvData) !== null,
      metadataPointer: pointer ? { address: pointer.metadataAddress && !pointer.metadataAddress.equals(PublicKey.default) ? pointer.metadataAddress.toBase58() : null } : null,
    },
    // The wrapper factory reads the mint's own entry only when the pointer names the mint itself, and only an entry that names this mint.
    metadata: token2022 && pointer?.metadataAddress?.toBase58() === address ? tokenMetadataOf(mint.tlvData, new PublicKey(address)) : null,
  };
}

export interface MintFactsDeps {
  /** Solana reads on the SOLANA_RPC_URL node only. */
  solana: SolanaReads;
  /** The factory's wrapper for a mint (token_by_mint); null when none. */
  wrapperOf(mint32: Hex): Promise<Hex | null>;
  /** The wrapper factory's verdict on the mint (`preview`, by eth_call on the live factory): what Add a token acts on. A revert that is none of the wrapper factory's, and no answer, throw. */
  preview(mint32: Hex): Promise<PreviewVerdict>;
  tokens: TokenService;
  /** Book mode: with the list closed (AGGLAYER_OPEN_LISTING off) a mint the list does not carry and the registry does not verify is refused (`not_verified`), and no verdict is asked. */
  book?: Pick<BookService, "openListing" | "verifiedMint" | "blockedMint">;
  /** AGGLAYER_TOKEN2022_OUT: the facts carry the fee card, and (book mode) a Token-2022 mint is carried: with it off a Token-2022 mint is refused (`token_2022_not_carried`). */
  cards?: boolean;
  /** Book mode: a Wormhole copy is read from its meta: one whose origin AggLayer reaches is refused (`wormhole_origin`), any other is labelled. */
  wormhole?: Pick<WormholeOrigins, "originOf">;
  cache: Cache;
  romeChainId: number;
}

const empty = (mint: string): Omit<MintFacts, "status" | "reason"> => ({
  mint, addedBy: null, wrapper: null, token: null, add: null, tokenProgram: null, decimals: null, supply: null, mintAuthority: null, freezeAuthority: null,
  extensions: null, name: null, symbol: null, metadataSource: null,
});

export function createMintFacts(deps: MintFactsDeps) {
  const key = (mint: string) => `mint-facts:${deps.romeChainId}:${mint}`;

  /**
 * The name, symbol and uri the mint declares, as the wrapper factory reads them: the mint's own entry when the pointer names the mint (and the entry names this mint, never Metaplex then); Metaplex when there is no pointer or the pointer names the mint's own
 * Metaplex account; nothing behind any other pointer.
 */
  async function declare(mint: string, parsed: ParsedMint): Promise<{ declared: Declared | null; metadataSource: MintFacts["metadataSource"] }> {
    const pointer = parsed.extensions.metadataPointer?.address ?? null;
    if (pointer === mint) return parsed.metadata ? { declared: parsed.metadata, metadataSource: "mint" } : { declared: null, metadataSource: null };
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("metadata"), METAPLEX_PROGRAM.toBuffer(), new PublicKey(mint).toBuffer()], METAPLEX_PROGRAM);
    if (pointer !== null && pointer !== pda.toBase58()) return { declared: null, metadataSource: null };
    const account = await deps.solana.account(pda.toBase58());
    const declared = account ? metaplexOf(account, mint) : null;
    return { declared, metadataSource: declared ? "metaplex" : null };
  }

  async function load(mint: string): Promise<MintFacts> {
    // USDC is refused without a Solana read: the answer does not depend on the chain.
    if (USDC_MINTS.has(mint)) return { ...empty(mint), status: "refused", reason: "usdc" };
    const parsed = parseMint(mint, await deps.solana.account(mint));
    if (!parsed) return { ...empty(mint), status: "refused", reason: "not_a_mint" };
    const { declared, metadataSource } = await declare(mint, parsed);
    const facts: Omit<MintFacts, "status" | "reason"> = {
      ...empty(mint),
      tokenProgram: parsed.tokenProgram, decimals: parsed.decimals, supply: parsed.supply, mintAuthority: parsed.mintAuthority, freezeAuthority: parsed.freezeAuthority,
      extensions: parsed.extensions, name: declared?.name || null, symbol: declared?.symbol || null, metadataSource,
      ...(deps.book && { cards: cardsOf({ decimals: parsed.decimals, freezeAuthority: parsed.freezeAuthority, fee: deps.cards ? parsed.fee : null }) }),
    };
    // Book mode: a mint the book blocks (an issuer route or a refusal names it) moves by its issuer's own bridge, and is refused whatever the list says.
    if (deps.book) {
      const blocked = await deps.book.blockedMint(mint);
      if (blocked) return { ...facts, status: "refused", reason: "moves_by_issuer", issuer: blocked };
    }
    // Book mode: a Wormhole copy is known by its meta. One whose origin AggLayer reaches is not carried out; any other is allowed and labelled.
    if (deps.wormhole) {
      const origin = await deps.wormhole.originOf(mint);
      if (origin?.reached) return { ...facts, status: "refused", reason: "wormhole_origin", wormhole: true };
      if (origin) facts.wormhole = true;
    }
    // Book mode with AGGLAYER_TOKEN2022_OUT off: Solgate does not carry a Token-2022 mint (it is not listed, quoted or added), whatever the list or the factory says.
    if (deps.book && !deps.cards && parsed.tokenProgram === "token-2022") return { ...facts, status: "refused", reason: "token_2022_not_carried" };
    const { tokens } = await deps.tokens.list();
    const token = tokens.find((t) => t.mint === mint) ?? null;
    // Rome's own list first; then the refusals, which hold for a wrapper someone already made (the factory does not refuse them, the send does).
    if (token?.addedBy === "rome") return { ...facts, status: "listed", reason: null, addedBy: "rome", wrapper: token.address, token };
    const refusal: MintRefusal | null = parsed.extensions.transferHook?.armed ? "armed_hook" : parsed.extensions.nonTransferable ? "non_transferable" : null;
    if (refusal) {
      // Still refused, but the answer says what Rome holds for the mint: the list entry, else the factory's wrapper.
      const held = token ? token.address : await deps.wrapperOf(pubkeyToBytes32(mint));
      return { ...facts, status: "refused", reason: refusal, addedBy: token ? token.addedBy : held ? "user" : null, wrapper: held ? held.toLowerCase() : null, token };
    }
    if (token) return { ...facts, status: "added", reason: null, addedBy: token.addedBy, wrapper: token.address, token };
    // Book mode with the list closed: Add a token is not open to a mint the registry does not verify.
    if (deps.book && !deps.book.openListing && !(await deps.book.verifiedMint(mint))) return { ...facts, status: "refused", reason: "not_verified", add: null };
    // A wrapper the factory made that the list does not carry yet: a user add.
    const mint32 = pubkeyToBytes32(mint);
    const wrapper = await deps.wrapperOf(mint32);
    if (wrapper) return { ...facts, status: "added", reason: null, addedBy: "user", wrapper: wrapper.toLowerCase() };
    // The wrapper factory decides what can be added, from its own read of the mint; this app keeps no copy of its checks.
    const verdict = await deps.preview(mint32);
    if ("registered" in verdict) {
      // The wrapper factory says it holds a wrapper: token_by_mint says which. No wrapper there is an answer that contradicts itself, which is not a verdict.
      const held = await deps.wrapperOf(mint32);
      if (!held) throw new Error("E1 says the mint is registered but token_by_mint has none");
      return { ...facts, status: "added", reason: null, addedBy: "user", wrapper: held.toLowerCase() };
    }
    if (!verdict.ok) return { ...facts, status: "refused", reason: verdict.reason, add: null };
    return { ...facts, status: "can_add", reason: null, add: { call: "with_metadata" } };
  }

  return {
    /** The mint's facts, kept a minute in Redis. 400 invalid_mint for text that is not a mint address; 503 when Solana does not answer. */
    async get(mint: string): Promise<MintFacts> {
      if (!isSolanaAddress(mint)) throw new ApiError(400, "invalid_mint", "That is not a Solana mint address.");
      return (await viaUpstream(deps.cache.getOrLoad(key(mint), MINT_FACTS_TTL_SECONDS, () => load(mint)))) as MintFacts;
    },
    /** The address of the JSON the mint's own metadata names (Metaplex, or Token-2022 metadata in the mint), read from Solana now; null when the mint declares none. Not cached: it runs once, when a mint is added. */
    async uriOf(mint: string): Promise<string | null> {
      if (!isSolanaAddress(mint)) return null;
      const parsed = parseMint(mint, await deps.solana.account(mint));
      return (parsed && (await declare(mint, parsed)).declared?.uri) || null;
    },
    /** Forgets a mint's facts, after an add. */
    invalidate: (mint: string): Promise<void> => deps.cache.del(key(mint)),
  };
}

export type MintFactsService = ReturnType<typeof createMintFacts>;
