// The ONE map from an API answer (its code, its status, the fields beside the code) to a row of the table. Every screen that meets an API code uses it; the API's own words are never the line (they go to Details).
import { formatUnits } from "../app/units";
import type { ApiFailure } from "./classes";
import type { RowId } from "./rows";
import type { Params } from "./table";

export interface ApiRow { row: RowId; params: Params; /** Seconds an automatic retry waits (a rate limit's Retry-After). */ seconds?: number }

/** Where the code was met: some codes read differently on a claim, while adding a token, or when a quote is asked. */
export type Where = "quote" | "claim" | "add" | "setup" | "logo" | "mint" | "read";

const str = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : typeof v === "number" ? String(v) : undefined);

/** An amount in base units (a decimal string) as the person reads it: with the token's places when the API gave them. */
function amount(v: unknown, decimals: unknown): string | undefined {
  const s = str(v);
  if (s === undefined) return undefined;
  const d = typeof decimals === "number" ? decimals : Number(decimals);
  if (!/^\d+$/.test(s) || !Number.isInteger(d) || d < 0 || d > 36) return s;
  return formatUnits(BigInt(s), d);
}

/** What the API's fields say, as the table's parameters. */
export function paramsOf(fields: Record<string, unknown>): Params {
  const p: Params = {};
  const set = (k: keyof Params, v: string | undefined): void => { if (v !== undefined) p[k] = v; };
  set("sym", str(fields["sym"]));
  set("chain", str(fields["chain"]));
  set("origin", str(fields["origin"]));
  set("listed", str(fields["listed"]));
  set("step", str(fields["step"]));
  set("reason", str(fields["reason"]));
  set("rome", str(fields["rome"]));
  set("short", str(fields["receiver"]));
  set("size", str(fields["sizeKb"]));
  set("min", amount(fields["min"], fields["decimals"]));
  set("max", amount(fields["max"], fields["decimals"]));
  set("unit", amount(fields["unit"], fields["decimals"]));
  set("rounded", amount(fields["rounded"], fields["decimals"]));
  set("held", amount(fields["held"], fields["decimals"]));
  const a = str(fields["account"]);
  if (a !== undefined) p.account = a === "wallet" ? "wallet" : a === "rome" ? "Rome" : a === "escrow" ? "bridge" : a;
  return p;
}

const REVERT_CODES: Record<string, RowId> = {
  metadata_unreadable: "C1", solana_account_not_listed: "C2", invalid_receiver: "C3", origin_not_verified: "C4", name_unavailable: "C5", owner_only: "C6",
  uri_base_empty: "C11g", retired_form: "C11h", name_not_allowed: "C16a",
};
const E1_CODES = new Set(["no_name", "external_pointer", "bad_name", "bad_symbol", "grandfathered"]);
const LOGO_CHANGED = new Set(["not_current"]);

/** The row for an API answer. `where` tells the few codes that read differently by screen. */
export function apiRow(f: Pick<ApiFailure, "status" | "code" | "fields" | "retryAfter">, where: Where = "read"): ApiRow {
  const params = paramsOf(f.fields);
  const reason = str(f.fields["reason"]);
  const code = f.code;
  const ok = (row: RowId, extra: Params = {}, seconds?: number): ApiRow => ({ row, params: { ...params, ...extra }, ...(seconds !== undefined ? { seconds } : {}) });
  if (code === null && f.status === 429) return ok("B1", {}, f.retryAfter ?? 60);
  if (code === null) return f.status >= 500 ? (where === "quote" ? ok("D1b") : ok("B38", { variant: "server" })) : where === "quote" ? ok("E4") : ok("B38", { variant: "page" });
  const revert = REVERT_CODES[code];
  if (revert) return ok(revert);
  if (E1_CODES.has(code)) return ok("B20", { variant: code });
  switch (code) {
    case "rate_limited": return ok("B1", {}, f.retryAfter ?? 60);
    case "token_stopped":
      return ok("B2a");
    case "account_frozen": return ok("B2b");
    case "memo_required": return ok("B2c");
    case "cpi_guard_on": return str(f.fields["account"]) === "escrow" ? ok("B2e") : ok("B2d");
    case "bridge_paused": return ok("B3", where === "quote" ? { variant: "quote" } : {});
    case "proof_not_ready": return ok("B4");
    case "not_claimable":
      if (reason === "route_paused") return ok("B5a");
      if (reason === "not_loaded") return ok("B5a", { variant: "starting" });
      if (reason === "already_claimed" || reason === "complete") return ok("B5b", { variant: reason === "complete" ? "complete" : "claimed" });
      if (reason === "not_ready") return ok("B5c");
      return ok("B5d");
    case "not_in_account": return ok("B6");
    case "message_would_fail":
      return ok(reason === "receiver_rejects" || reason === "receiver_call_failed" ? "B7a" : reason === "refused" ? "B7c" : reason === "too_large" ? "B7d" : "B7b");
    case "claim_token_first":
      return ok("B8");
    case "receiver_has_no_code": return ok("B9");
    case "messages_disabled": return ok("B10");
    case "bad_wallet": return where === "claim" ? ok("B11a") : ok("B11b");
    case "account_repair_busy": return ok("B12a");
    case "account_repair_failed": return ok("B12b");
    case "upstream_unavailable": return where === "quote" ? ok("D1b") : ok("B13");
    case "token_not_carried":
      return ok("B14");
    case "legacy_exit_only": return ok("B15");
    case "token_not_set_up":
      return ok("B16");
    case "token_not_supported":
      if (reason === "moves_by_issuer") return ok("B19a");
      if (reason === "wormhole_origin") return ok("B19b");
      if (reason === "token_2022_not_carried") return ok("B18");
      if (reason === "armed_hook") return ok("B17a");
      if (reason === "eth_not_on_chain") return ok("B17b");
      if (reason === "unmapped") return ok("B17c");
      if (reason === "recorded") return ok("B17d", { variant: "recorded" });
      return ok("B17d");
    case "token_2022_not_carried": return ok("B18");
    case "moves_by_issuer": return ok("B19a");
    case "wormhole_origin": return ok("B19b");
    case "usdc_not_supported": return ok("B21");
    case "not_verified":
    case "listing_closed": return ok("B22");
    case "no_wrapper": return ok("B24a");
    case "not_recorded": return ok("B24b");
    case "outbound_disabled": return where === "add" || where === "mint" ? ok("B25c") : ok("B25a");
    case "inbound_disabled": return ok("B25b");
    case "unknown_token":
      return ok("B26");
    case "unknown_chain": return ok("B27");
    case "chain_not_set_up": return ok("B28");
    case "bad_mint": return ok("B29a");
    case "invalid_mint": return ok("B29b");
    case "bad_amount":
      if (reason === "step") return ok("B30b");
      if (reason === "too_small") return ok("B30c");
      if (reason === "too_large") return ok("B30d");
      return ok("B30a");
    case "bad_address":
    case "bad_recipient": return ok("B31a");
    case "logo_too_large":
    case "bad_image": return ok("B32a");
    case "expired":
    case "bad_signature":
    case "nonce_used": return ok("B32b");
    case "not_the_requester": return ok("B32c");
    case "logo_removed": return ok("B32d");
    case "logo_exists": return ok("B32e");
    case "uploads_off":
      return ok("B32f", { variant: "missing" });
    case "not_current":
    case "unknown_setup":
    case "no_token":
    case "no_logo":
    case "not_found":
      return where === "logo" || where === "setup" ? ok("B32f", { variant: LOGO_CHANGED.has(code) ? "changed" : "missing" }) : ok("B35");
    case "name_taken": return ok("B33");
    case "tx_not_found": return ok("B34");
    case "not_a_token":
      return ok("B36");
    default:
      if (where === "quote") return f.status >= 500 ? ok("D1b") : ok(code.startsWith("bad_") || code === "network_required" ? "B31b" : "E4");
      if (code.startsWith("bad_") || code === "network_required") return ok("B31b");
      return f.status >= 500 ? ok("B38", { variant: "server" }) : ok("B38", { variant: "page" });
  }
}
