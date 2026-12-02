// What the Add a token page and the About card say, as plain functions.
import { sayRow } from "../errors/classes";
import type { RowId } from "../errors/rows";
import { formatUnits } from "../app/units";
import { shortAddress } from "../app/bridgeModel";
import type { SolanaNetwork } from "../app/network";
import type { FeeCard, MintExtensions, MintFacts, MintRefusal } from "./api";

/** What adding a Solana token costs a Solana wallet, in SOL: one signature. */
export const ADD_COST_SOL = "0.04";
export const COST_LINE = `Adding costs ≈ ${ADD_COST_SOL} SOL, from your wallet.`;
export const NOT_OPEN = "Adding tokens is not open yet.";

/** Each refusal of a mint is a row of the table (errors/table.ts), the same words on every screen: Add a token, the About card, the quote and the setup say one thing. */
const REFUSAL_ROWS: Record<MintRefusal, readonly [RowId, string?]> = {
  usdc: ["B21"], armed_hook: ["B17a"], non_transferable: ["B17d"], not_a_mint: ["B29b"],
  no_name: ["B20", "no_name"], external_pointer: ["B20", "external_pointer"], bad_name: ["B20", "bad_name"], bad_symbol: ["B20", "bad_symbol"], grandfathered: ["B20", "grandfathered"],
  not_verified: ["B22"], moves_by_issuer: ["B19a"], wormhole_origin: ["B19b"], token_2022_not_carried: ["B18"],
};

/** The line of a refusal, from the table. `sym`: the token's symbol, when it has one. */
export function refusalLine(reason: MintRefusal | null | undefined, sym?: string | null): string {
  const [row, variant] = REFUSAL_ROWS[reason ?? "not_a_mint"];
  return sayRow(row, { ...(sym ? { sym } : {}), ...(variant ? { variant } : {}) }) ?? "";
}

/** Word for word: what a freeze authority can do to a token Solgate carries. */
export const FREEZE_TEXT = "Its issuer can freeze Rome's account for this token. That stops every copy on other chains from coming back, and every Rome app balance of it, until the issuer unfreezes it. If the issuer gives up its freeze power while that account is frozen, the freeze is permanent.";
/** The row of a token the book routes by its issuer or refuses: a fact, naming where it moves. */
export const MOVES_BY_ISSUER = "Moves by its issuer's own bridge";

/** A link the page may draw: an http or https address and nothing else (the book's text is shown as a link, so a `javascript:` or `data:` address is never one). */
export function safeLink(url: string | null | undefined): string | null {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

/** A row of the fee card; `address` marks a value that is a Solana address (shown short, with its full form on hover). */
export interface CardRow { label: string; value: string; address?: true }
const U64_MAX = 2n ** 64n - 1n;
/** A rate in basis points as a percentage: 100 is "1%", 25 is "0.25%". */
const percent = (bps: number): string => `${bps / 100}%`;

/** The fee card in words: the fee, the cap, who can change them, the 100% ceiling, and what a sample comes to after the fee in and out. All from the API's numbers. */
export function feeRows(fee: FeeCard, decimals: number, symbol: string): CardRow[] {
  const units = (base: string): string => supplyText(base, decimals);
  const rows: CardRow[] = [
    { label: "Transfer fee", value: `${percent(fee.basisPoints)} of each move` },
    { label: "Fee cap", value: BigInt(fee.maximumFee) >= U64_MAX ? "None" : `${units(fee.maximumFee)} ${symbol} per move` },
    fee.authority ? { label: "Fee set by", value: fee.authority, address: true } : { label: "Fee set by", value: "No one: it cannot change" },
  ];
  if (fee.authority) rows.push({ label: "It can be raised to", value: `${percent(fee.ceilingBps)} of each move` });
  rows.push({ label: `${units(fee.net.sample)} ${symbol} in and back out`, value: `${units(fee.net.afterExit)} ${symbol}` });
  return rows;
}

/** What the book says of a token or an origin it does not carry (book mode): `issuer` is an issuer route, `refused` a refusal whose recorded reason is the refuser's own words for users. */
export interface BookRoute { reason: string; url: string | null; kind?: "issuer" | "refused" | undefined }
/** The most of a recorded reason the page shows. */
const MAX_REASON = 200;

/**
 * The line of a route the book does not carry : an issuer route is "Moves by its issuer's own bridge"; any other refusal shows the reason the refuser recorded (WETH9's "Bridge ETH itself: it arrives as Ether (Rome)",
 * the CCTP refusal's "Moves by its issuer's own bridge (CCTP)"), and the fixed line when it recorded none. An API that does not say the kind gets the fixed line.
 */
export function routeLine(r: Pick<BookRoute, "reason" | "kind">): string {
  const said = r.kind === "refused" ? r.reason.replace(/\s+/g, " ").trim().slice(0, MAX_REASON) : "";
  return said || MOVES_BY_ISSUER;
}

/** The plain line of a refused mint, from the table. A mint the book refused with a reason of its own is "blocked on Solgate"; the refuser's recorded words are the Details (refusalDetails). */
export function refusalText(f: Pick<MintFacts, "reason" | "issuer"> & { symbol?: string | null }): string {
  if (f.reason === "moves_by_issuer" && f.issuer?.kind === "refused") return sayRow("C15b", f.symbol ? { sym: f.symbol } : {}) ?? "";
  return refusalLine(f.reason, f.symbol);
}

/** What the book recorded for a refused mint, in its own words: for Details, never the line. */
export function refusalDetails(f: Pick<MintFacts, "reason" | "issuer">): string | null {
  return f.reason === "moves_by_issuer" && f.issuer?.kind === "refused" ? routeLine(f.issuer) : null;
}

/** What the API says of a token on an AggLayer chain beyond its facts (book mode): the book's route of its origin, and its hints. */
export interface OriginNotesData { route?: BookRoute; hints?: { permissioned?: true; upgradeable?: true } }

/** The lines of an EVM token's card, in order: the issuer row with its link, the permissioned hint (a hint and nothing more), the upgradeable line. */
export function originLines(notes: OriginNotesData | undefined): { text: string; href: string | null }[] {
  const out: { text: string; href: string | null }[] = [];
  if (notes?.route) out.push({ text: routeLine(notes.route), href: safeLink(notes.route.url) });
  if (notes?.hints?.permissioned) out.push({ text: "Its contract has an identity registry, so it may be a permissioned token.", href: null });
  if (notes?.hints?.upgradeable) out.push({ text: "Its contract is upgradeable. Its issuer can add controls later.", href: null });
  return out;
}

export const labelOf = (addedBy: "rome" | "user" | null | undefined): string | null =>
  addedBy === "user" ? "Added by a user" : addedBy === "rome" ? "Added by Rome" : null;

/** The explorer's page for an address on the registry's cluster (the main network, "mainnet-beta" or "mainnet", has no cluster query). */
export function explorerUrl(address: string, solana: SolanaNetwork): string {
  const main = solana.cluster === "mainnet-beta" || solana.cluster === "mainnet";
  return `${solana.explorerUrl}/address/${encodeURIComponent(address)}${main ? "" : `?cluster=${encodeURIComponent(solana.cluster)}`}`;
}

/** Token-2022 features the mint carries, each as a plain fact. */
export function featureLines(ext: MintExtensions | null): string[] {
  if (!ext) return [];
  const out: string[] = [];
  if (ext.permanentDelegate) out.push(`Permanent delegate ${shortAddress(ext.permanentDelegate)}`);
  if (ext.transferFee) out.push(`Transfer fee ${ext.transferFee.basisPoints / 100}%`);
  if (ext.transferHook) out.push(ext.transferHook.armed ? "Transfer hook, active" : "Transfer hook, none set");
  if (ext.nonTransferable) out.push("Non-transferable");
  return out;
}

/** The supply in the token's units, with thousands separators. */
export function supplyText(supply: string, decimals: number): string {
  const [whole = "0", frac] = formatUnits(BigInt(supply), decimals, decimals).split(".");
  return `${whole.replace(/\B(?=(\d{3})+$)/g, ",")}${frac ? `.${frac}` : ""}`;
}
