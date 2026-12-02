// The Add a token calls (backend/src/routes/mint.ts, api/addtoken.ts, the wrapper-create route). Shapes copied, not imported.
import type { StepView, TokenEntry } from "../app/api";
import { config } from "../app/config";
import { ApiFailure, readApiBody, retryAfterOf } from "../errors/classes";

export type MintStatus = "listed" | "added" | "can_add" | "refused";
/** Why a mint is refused: the app's own checks, the wrapper factory's reasons (its `preview` reverted with the error of that name) and the closed list (not_verified: book mode, the list is not open to it). */
export type MintRefusal = "usdc" | "armed_hook" | "non_transferable" | "not_a_mint" | "no_name" | "external_pointer" | "bad_name" | "bad_symbol" | "grandfathered" | "not_verified" | "moves_by_issuer" | "wormhole_origin" | "token_2022_not_carried";
/** The add is the wrapper factory's metadata path only: it reads the mint's own name and symbol, and nothing a person types reaches it. */
export type AddCall = { call: "with_metadata" };

export interface MintExtensions {
  permanentDelegate: string | null;
  transferFee: { basisPoints: number; maximumFee: string } | null;
  transferHook: { programId: string | null; armed: boolean } | null;
  nonTransferable: boolean;
}

/** The fee card (AGGLAYER_TOKEN2022_OUT on): the rate in basis points, the cap on one move (base units), who can change them (null: nobody), the 100% ceiling, and what 100 whole tokens come to after the fee in and again out (base units). */
export interface FeeCard { basisPoints: number; maximumFee: string; authority: string | null; ceilingBps: number; net: { sample: string; afterEntry: string; afterExit: string } }
/** The cards the API sends in book mode: the freeze card (the freeze authority, for any mint that has one) and, only with AGGLAYER_TOKEN2022_OUT on, the fee card. */
export interface MintCards { freeze: { authority: string } | null; fee: FeeCard | null }

/** GET /v1/tokens/mint: what a pasted mint is, read from Solana, and what can be done with it. */
export interface MintFacts {
  mint: string;
  status: MintStatus;
  reason: MintRefusal | null;
  addedBy: "rome" | "user" | null;
  token: TokenEntry | null;
  add: AddCall | null;
  tokenProgram: "token" | "token-2022" | null;
  decimals: number | null;
  /** Base units, a decimal string. */
  supply: string | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  extensions: MintExtensions | null;
  /** The name and symbol as the mint declares them. */
  name: string | null;
  symbol: string | null;
  /** Book mode: the freeze and fee cards. Absent outside book mode. */
  cards?: MintCards;
  /** Book mode, `moves_by_issuer`: the book's reason and the link to the issuer's page (null: none, or not an http or https address). */
  issuer?: { reason: string; url: string | null; /** An issuer route (the fixed line) or a refusal (its recorded reason is the line). Absent from an older API: the fixed line. */ kind?: "issuer" | "refused" };
  /** Book mode: the mint is Wormhole's wrapped copy (read from its meta). */
  wormhole?: true;
}

/** The API's codes for a read that did not work for a moment (the mint's Metaplex name, a Solana account list): its own words say to try again, and the page shows them. */
export const RETRY_CODES: readonly string[] = ["metadata_unreadable", "solana_account_not_listed"];

/** The API's code for "the chain does not show the token yet" (POST /v1/tokens/added, 409). */
export const NOT_ON_CHAIN_YET = "no_wrapper";

/** The API answered with an error: its status, its stable code and its own plain words. */
export class AddError extends ApiFailure {}

type Fetch = typeof fetch;

async function call(path: string, f: Fetch, init?: RequestInit): Promise<Record<string, unknown>> {
  const res = await f(`${config.apiBase}${path}`, { cache: "no-store", ...init });
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    const said = readApiBody(body);
    throw new AddError(res.status, said.code, said.message, said.fields, retryAfterOf(res));
  }
  if (!body) throw new Error(`${path} answered with no body`);
  return body;
}

// A mint's facts are asked once per mint for the life of the page; a failure is not remembered, and an add forgets its mint.
const facts = new Map<string, Promise<MintFacts>>();

export function loadMintFacts(mint: string, f: Fetch = fetch): Promise<MintFacts> {
  const seen = facts.get(mint);
  if (seen) return seen;
  const p = call(`/v1/tokens/mint?mint=${encodeURIComponent(mint)}`, f).then((b) => {
    if (typeof b["status"] !== "string" || typeof b["mint"] !== "string") throw new Error("The mint answer is not a mint.");
    return b as unknown as MintFacts;
  });
  facts.set(mint, p);
  p.catch(() => { if (facts.get(mint) === p) facts.delete(mint); });
  return p;
}

export const forgetMintFacts = (mint: string): void => { facts.delete(mint); };
export const resetMintFacts = (): void => facts.clear();

/** POST /v1/tokens/added: the API checks on chain that the token was added, then lists it. A 409 no_wrapper says the chain does not show it yet. */
export async function recordAdded(mint: string, f: Fetch = fetch): Promise<TokenEntry> {
  const body = await call("/v1/tokens/added", f, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mint }) });
  const token = body["token"] as TokenEntry | undefined;
  if (!token || typeof token.mint !== "string") throw new Error("The added answer has no token.");
  return token;
}

export interface CreateInput { lane: "evm" | "solana"; address: string; mint: string }

/** GET /v1/route?kind=wrapper-create: the step that adds the token (and, with the list open, the book's record step), for the wallet that is connected. Empty when the token is already there. */
export async function loadCreateSteps(i: CreateInput, f: Fetch = fetch): Promise<StepView[]> {
  const q = new URLSearchParams({ kind: "wrapper-create", mint: i.mint, [i.lane === "solana" ? "solanaWallet" : "account"]: i.address });
  const body = await call(`/v1/route?${q.toString()}`, f);
  if (!Array.isArray(body["steps"])) throw new Error("The route answer has no steps.");
  return body["steps"] as StepView[];
}
