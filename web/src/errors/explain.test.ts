import { describe, expect, it } from "vitest";
import { ApiFailure, RowError, phaseError } from "./classes";
import { apiRow } from "./apiRow";
import { explain, solanaErrorRow } from "./explain";
import { setWalletNames } from "./context";
import { ROW_IDS } from "./rows";
import { REVERTS } from "./reverts";
import { TimedOut } from "../wallet/bounded";
import { WalletFailed, WalletRefused, WalletRewriteRefused } from "../wallet/errors";

describe("explaining an error", () => {
  it("reads the EIP-1193 codes the wallets give, each as its own cause", () => {
    const code = (c: number) => explain(Object.assign(new Error("whatever the wallet said"), { code: c }), { wallet: "MetaMask", chain: "Hadrian" });
    expect(code(4001)).toMatchObject({ row: "A1", message: "You cancelled in MetaMask. Nothing was sent." });
    expect(code(4100)).toMatchObject({ row: "A3", message: "MetaMask has not connected Solgate. Open MetaMask and approve the connection." });
    expect(code(4200)).toMatchObject({ row: "A4" });
    expect(code(4900)).toMatchObject({ row: "A5", retry: "manual" });
    expect(code(4901)).toMatchObject({ row: "A6", message: "MetaMask is not connected to Hadrian. Switch networks in MetaMask." });
    expect(code(-32002)).toMatchObject({ row: "A7", message: "MetaMask already has a request open. Approve or close it there." });
    expect(code(-32603)).toMatchObject({ row: "A8", retry: "manual" });
  });

  it("keeps the wallet's own words, and the code, in Details and never in the line", () => {
    const v = explain(Object.assign(new Error("Internal JSON-RPC error: nonce too low"), { code: -32603 }));
    expect(v.message).toBe("Your wallet could not complete this step. Try again.");
    expect(v.details).toContain("-32603");
    expect(v.details).toContain("nonce too low");
    const refused = explain(new WalletRefused("Transaction flagged by the wallet's own checks"));
    expect(refused.message).not.toContain("flagged");
    expect(refused.details).toContain("flagged");
  });

  it("names the connected wallet, by kind, and reads a cancel from the wallet's own phrase only when the error carries no other code", () => {
    setWalletNames({ evm: "MetaMask", solana: "Phantom" });
    try {
      expect(explain(new WalletFailed("User rejected the request."), { lane: "solana" }).message).toBe("You cancelled in Phantom. Nothing was sent.");
      expect(explain(new Error("User rejected the request."), { lane: "evm" }).message).toBe("You cancelled in MetaMask. Nothing was sent.");
      // With both connected and no kind given the page does not guess.
      expect(explain(new Error("User rejected the request.")).message).toBe("You cancelled in your wallet. Nothing was sent.");
      expect(explain(new Error("access denied by the proxy")).row).toBe("E1");
    } finally { setWalletNames({ evm: null, solana: null }); }
  });

  it("reads a wallet's refusal as a cancel, a refusal of its own, a failure, a missing feature or a format it cannot sign", () => {
    expect(explain(new WalletRefused("User denied transaction signature")).row).toBe("A33");
    expect(explain(new WalletRefused("Simulation failed")).row).toBe("A34");
    expect(explain(new WalletFailed("Simulation failed")).row).toBe("A35");
    expect(explain(new WalletFailed("does not support signTransaction")).row).toBe("A36");
    expect(explain(new WalletFailed("Unsupported transaction version")).row).toBe("A37");
    expect(explain(new WalletRewriteRefused("compute-unit limit lowered", "1350000 -> 240000"))).toMatchObject({ row: "A40", details: "compute-unit limit lowered · 1350000 -> 240000" });
  });

  it("keeps a row's own parameters, and the cause of a phase, in Details", () => {
    const v = explain(phaseError("solana", new Error("429 Too Many Requests")));
    expect(v).toMatchObject({ row: "C26", message: "Solana is not responding. Try again shortly.", retry: "manual" });
    expect(v.details).toContain("429");
    expect(explain(new RowError("A11", { chain: "Some Chain" })).message).toBe("Some Chain is not available from this page.");
  });

  it("tells a Rome refusal from an outage, and whose network timed out", () => {
    expect(explain(new Error("rome_emulateCallAccounts: too many accounts (code -32000)")).row).toBe("C27a");
    expect(explain(new Error("rome_composeExternalDepositV1: empty result")).row).toBe("C27b");
    expect(explain(new TimedOut("timed out: no answer in 20000 ms", 20_000)).row).toBe("D17b");
    expect(explain(new TimedOut("timed out: no answer in 15000 ms", 15_000)).row).toBe("D17a");
  });

  it("says offline when the browser is offline, a named chain when one is named, Solgate otherwise", () => {
    const err = new TypeError("Failed to fetch");
    expect(explain(err).row).toBe("D19");
    expect(explain(err).message).toBe("Solgate is unavailable. Try again in a minute.");
    expect(explain(err, { chain: "Rome Hadrian" }).message).toBe("Rome Hadrian is not responding. Try again shortly.");
    const nav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
    try {
      expect(explain(err)).toMatchObject({ row: "D1a", message: "You are offline. Reconnect, then try again." });
    } finally {
      if (nav) Object.defineProperty(globalThis, "navigator", nav); else delete (globalThis as { navigator?: unknown }).navigator;
    }
  });

  it("splits 'not enough' by what is short, and a Solana program error by what it says", () => {
    expect(explain(new Error("insufficient funds for gas * price + value"), { native: "ETH", chain: "Hadrian", wallet: "MetaMask", est: "0.01" }).message).toBe("Not enough ETH on Hadrian for gas. Add about 0.01 ETH to MetaMask.");
    expect(explain(new Error("Attempt to debit an account but found no record of a prior credit")).row).toBe("C19b");
    expect(explain(new Error("ERC20: transfer amount exceeds balance"), { sym: "ABC", wallet: "MetaMask" }).row).toBe("C19d");
    expect(solanaErrorRow({ InstructionError: [1, { Custom: 6001 }] }, ["Program Rome1111 failed: custom program error: 0x1771"])).toMatchObject({ row: "C23e", details: expect.arrayContaining(["program Rome1111", "error 6001"]) });
    expect(solanaErrorRow({ InstructionError: [0, "AccountInUse"] }).row).toBe("C23b");
    expect(solanaErrorRow({ InstructionError: [0, "ComputationalBudgetExceeded"] }).row).toBe("C23d");
    expect(solanaErrorRow("InsufficientFundsForRent").row).toBe("C23c");
  });

  it("words every contract error the page names, by name and by selector", () => {
    for (const r of REVERTS) {
      expect(explain(new Error(`execution reverted: ${r.name}()`)).row, r.name).toBe(r.row);
      expect(explain(Object.assign(new Error("execution reverted"), { data: `${r.selector}${"0".repeat(64)}` })).row, r.name).toBe(r.row);
    }
    expect(explain(new Error("execution reverted: MessageFailed()")).row).toBe("C18b");
  });

  it("never says 'Something went wrong': the last resort says where the flow stopped", () => {
    expect(explain(new Error("kaboom")).message).toBe("Unexpected error. Nothing was sent. Reload.");
    expect(explain(new Error("kaboom"), { afterSend: true, wallet: "MetaMask" }).message).toBe("Unexpected error. Check MetaMask before trying again.");
    expect(explain(new Error("kaboom")).reportable).toBe(true);
  });
});

describe("the API's codes", () => {
  const f = (code: string | null, status: number, fields: Record<string, unknown> = {}, retryAfter?: number) => new ApiFailure(status, code, "THE API'S OWN WORDS", fields, retryAfter);

  it("keeps the code, the status and the API's own words in Details, and none of them in the line", () => {
    const v = explain(f("token_not_carried", 409), { sym: "ABC", chain: "Ethereum Sepolia" });
    expect(v.message).toBe("Solgate does not carry ABC to Ethereum Sepolia.");
    expect(v.details).toBe("token_not_carried · status 409 · THE API'S OWN WORDS");
  });

  it("counts a rate limit down by itself, from the API's Retry-After or a minute", () => {
    expect(explain(f("rate_limited", 429, {}, 12))).toMatchObject({ row: "B1", retry: "auto", seconds: 12, message: "Solgate is busy. Try again in a minute." });
    expect(explain(f("rate_limited", 429)).seconds).toBe(60);
  });

  it("builds each line from the fields the API sends", () => {
    const say = (code: string, fields: Record<string, unknown>, ctx = {}) => explain(f(code, 409, fields), ctx).message;
    expect(say("bridge_paused", { chain: "X Layer" })).toBe("X Layer's bridge is paused. Your tokens are safe in the bridge. Claim when it resumes.");
    expect(say("not_in_account", { held: "1500000", decimals: 6, sym: "USDT" })).toBe("Only 1.5 USDT is available.");
    expect(say("not_in_account", { sym: "USDT" })).toBe("No USDT is waiting in your Rome account.");
    expect(say("bad_amount", { reason: "step", unit: "1000", decimals: 6, sym: "ABC" })).toBe("ABC moves in steps of 0.001.");
    expect(say("bad_amount", { reason: "too_small", min: "1000", decimals: 6, sym: "ABC" }, { chain: "Solana" })).toBe("Too small to arrive on Solana. Send at least 0.001 ABC.");
    expect(say("bad_amount", { reason: "zero" })).toBe("Enter an amount above 0.");
    expect(say("account_frozen", { account: "rome", sym: "ABC" })).toBe("ABC's issuer froze the Rome account. Ask the issuer to unfreeze it.");
    expect(say("cpi_guard_on", { account: "escrow", sym: "ABC" })).toBe("Solana blocked the bridge's ABC account. Your tokens are safe in the bridge.");
    expect(say("legacy_exit_only", { origin: "Ethereum Sepolia" }, { sym: "ABC" })).toBe("ABC is retired here. It can only return to Ethereum Sepolia.");
    expect(say("message_would_fail", { reason: "refused", chain: "Rome" })).toBe("Rome refuses this claim right now. Your tokens are safe in the bridge. Try again later.");
    expect(say("not_claimable", { reason: "complete" })).toBe("Arrived.");
    expect(say("token_not_supported", { reason: "armed_hook" }, { sym: "ABC" })).toBe("ABC runs code on each transfer, so Solgate cannot carry it.");
  });

  it("words the refusals of a mint the same on every screen, with one list for E1's reasons", () => {
    const say = (code: string) => explain(f(code, 400), { sym: "ABC" }).message;
    expect(say("no_name")).toBe("This token has no on-chain name, so Solgate cannot add it.");
    expect(say("external_pointer")).toBe("This token stores its name elsewhere, so Solgate cannot add it.");
    expect(say("bad_name")).toBe("ABC has a name Solgate cannot use.");
    expect(say("bad_symbol")).toBe("ABC has a symbol Solgate cannot use.");
    expect(say("grandfathered")).toBe("ABC already has a Rome token. Use the existing token.");
    expect(say("usdc_not_supported")).toBe("USDC uses Circle's bridge instead of Solgate.");
  });

  it("words the contract-revert codes of the API from the same table as the wallet's reverts", () => {
    for (const [code, row] of [["metadata_unreadable", "C1"], ["solana_account_not_listed", "C2"], ["invalid_receiver", "C3"], ["origin_not_verified", "C4"], ["name_unavailable", "C5"], ["owner_only", "C6"], ["uri_base_empty", "C11g"], ["retired_form", "C11h"], ["name_not_allowed", "C16a"]] as const) {
      expect(apiRow({ status: 409, code, fields: {} }).row, code).toBe(row);
    }
  });

  it("reads a code differently where the screen asks for it, and a body with no code by its status", () => {
    expect(apiRow({ status: 403, code: "outbound_disabled", fields: {} }, "add").row).toBe("B25c");
    expect(apiRow({ status: 403, code: "outbound_disabled", fields: {} }, "quote").row).toBe("B25a");
    expect(apiRow({ status: 400, code: "bad_wallet", fields: {} }, "claim").row).toBe("B11a");
    expect(apiRow({ status: 400, code: "bad_wallet", fields: {} }, "setup").row).toBe("B11b");
    expect(apiRow({ status: 500, code: null, fields: {} }).row).toBe("B38");
    expect(explain(f(null, 503)).message).toBe("Solgate is unavailable. Try again in a minute.");
    expect(explain(f(null, 418)).message).toBe("Solgate could not prepare this step. Nothing was sent. Reload.");
    expect(apiRow({ status: 500, code: null, fields: {} }, "quote").row).toBe("D1b");
  });

  it("only ever names a row of the table", () => {
    const codes = ["rate_limited", "token_stopped", "account_frozen", "memo_required", "cpi_guard_on", "bridge_paused", "proof_not_ready", "not_claimable", "not_in_account", "message_would_fail", "claim_token_first", "receiver_has_no_code", "messages_disabled", "bad_wallet", "account_repair_busy", "account_repair_failed", "upstream_unavailable", "token_not_carried", "legacy_exit_only", "token_not_set_up", "token_not_supported", "token_2022_not_carried", "moves_by_issuer", "wormhole_origin", "usdc_not_supported", "not_verified", "listing_closed", "no_wrapper", "not_recorded", "outbound_disabled", "inbound_disabled", "unknown_token", "unknown_chain", "chain_not_set_up", "bad_mint", "invalid_mint", "bad_amount", "bad_address", "bad_recipient", "bad_request", "bad_kind", "logo_too_large", "bad_image", "expired", "bad_signature", "nonce_used", "not_the_requester", "logo_removed", "logo_exists", "unknown_setup", "no_logo", "no_token", "not_current", "uploads_off", "not_found", "name_taken", "tx_not_found", "not_a_token", "something_new"];
    for (const code of codes) for (const where of ["quote", "claim", "add", "setup", "logo", "mint", "read"] as const) expect(ROW_IDS, `${code}/${where}`).toContain(apiRow({ status: 409, code, fields: {} }, where).row);
  });
});
