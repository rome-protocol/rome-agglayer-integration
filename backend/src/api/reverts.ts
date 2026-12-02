import { decodeErrorResult, parseAbi, type Hex } from "viem";
import { ApiError } from "./errors.js";

/**
 * The contract errors a person can meet that the API words for them: the wrapper factory's Metaplex read (MintNameReader), the cached wrapper's reads and transfers (erc20spl_cached), the factory v8's verification gate, owner check and
 * metadata errors (SplAdapterFactory), the book's name gate (AssetBook) and the name and symbol checks of the metadata step (MplMetadata). The signatures are the contracts' own; `NameUnavailable`'s argument is the reader's NameSource enum (a uint8).
 */
export const revertAbi = parseAbi([
  "error MetaplexUnreadable()",
  "error SolanaAccountNotListed()",
  "error ERC20InvalidReceiver(address receiver)",
  "error RecipientRefused(address to)",
  "error NotVerified()",
  "error NameUnavailable(uint8 source)",
  "error OnlyOwner()",
  "error UriBaseEmpty()",
  "error RetiredForm()",
  "error BadName()",
  "error BadSymbol()",
]);

/**
 * What each error answers: the API's status and stable code. The page owns the words (web/src/errors/table.ts, keyed by the code); the answer's own message is the error's name, for Details.
 * A transient read (Metaplex, an account list) is retried by the page.
 */
export const REVERT_CODES = {
  MetaplexUnreadable: { status: 409, code: "metadata_unreadable" },
  SolanaAccountNotListed: { status: 409, code: "solana_account_not_listed" },
  ERC20InvalidReceiver: { status: 400, code: "invalid_receiver" },
  RecipientRefused: { status: 400, code: "invalid_receiver" },
  NotVerified: { status: 409, code: "origin_not_verified" },
  NameUnavailable: { status: 409, code: "name_unavailable" },
  OnlyOwner: { status: 403, code: "owner_only" },
  UriBaseEmpty: { status: 409, code: "uri_base_empty" },
  RetiredForm: { status: 409, code: "retired_form" },
  BadName: { status: 409, code: "name_not_allowed" },
  BadSymbol: { status: 409, code: "name_not_allowed" },
} as const satisfies Record<string, { status: number; code: string }>;

export type RevertName = keyof typeof REVERT_CODES;
const NAMES = new RegExp(`\\b(${Object.keys(REVERT_CODES).join("|")})\\b`);

/** The name of the error a revert carries: from its data when the node gives it, else from the words of its message (the Rome proxy puts a custom error's selector only in `error.data`, and its message holds the arguments without it: worker/env.ts). Undefined for any other revert, `Error(string)` and `Panic` included. */
export function revertNameOf(e: { data?: Hex | undefined; message: string }): RevertName | undefined {
  if (e.data) {
    try {
      // viem decodes `Error(string)` and `Panic(uint256)` too: only a name we word counts.
      const name = decodeErrorResult({ abi: revertAbi, data: e.data }).errorName;
      if (name in REVERT_CODES) return name as RevertName;
    } catch {
      // not one of ours
    }
  }
  return NAMES.exec(e.message)?.[1] as RevertName | undefined;
}

/** The API's answer for a revert of one of these errors, or undefined when the revert is none of them (its caller keeps its own handling). */
export function revertAnswer(e: { data?: Hex | undefined; message: string }): ApiError | undefined {
  const name = revertNameOf(e);
  if (!name) return undefined;
  const w = REVERT_CODES[name];
  return new ApiError(w.status, w.code, `Contract error ${name}.`, { revert: name });
}
