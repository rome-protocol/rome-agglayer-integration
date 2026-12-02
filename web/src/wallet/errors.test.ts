import { describe, expect, it, vi } from "vitest";
import { within } from "./bounded";
import { maybeLanded, PossiblySent, RowError, WALLET_SLOW, WalletFailed, WalletRefused, explain, friendlyError, isRejected, UserFacingError } from "./errors";

const TECHNICAL = /\b(PDA|ATA|ERC-?20|synthetic|wrapper|lookup|v1|SPL|create_pda|lamports|Wallet Standard|rome_\w+|0x[0-9a-f]+|JSON|RPC)\b|[{}]/i;

describe("friendlyError", () => {
  const cases: [string, unknown, string][] = [
    ["a wallet refusal by code", Object.assign(new Error("User rejected the request."), { code: 4001 }), "You cancelled in your wallet. Nothing was sent."],
    ["a closed prompt", new Error("The wallet closed the request."), "You cancelled in your wallet. Nothing was sent."],
    ["a wallet that cannot sign a v1 transaction", new WalletFailed("Unsupported transaction version"), "Your wallet does not support Solgate's transaction format. Use Phantom or Solflare."],
    ["a wallet without transaction signing", new Error("This wallet cannot sign a Solana transaction over Wallet Standard."), "Your wallet cannot sign this step. Use Phantom or Solflare."],
    ["a wallet that failed its own check of the transaction", new WalletFailed("Transaction simulation failed: not enough SOL for the fee"), "Your wallet could not sign this step. Nothing was sent. Retry or choose another wallet."],
    ["a wallet that gave no reason", new WalletFailed(""), "Your wallet could not sign this step. Nothing was sent. Retry or choose another wallet."],
    ["a wallet that refused for its own reasons", new WalletRefused("Transaction flagged as unsafe"), "Your wallet refused this transaction. Nothing was sent. Retry or choose another wallet."],
    ["a wallet that returned a signed transaction of another length", new Error("The wallet returned a signed transaction of an unexpected length."), "Your wallet returned an unreadable transaction. Nothing was sent. Retry or choose another wallet."],
    ["a short signature", new Error("The wallet did not return a 64-byte signature for the authorization message."), "Your wallet returned an unreadable signature. Nothing was sent. Retry or choose another wallet."],
    ["a wallet that altered the message", new Error("The wallet altered the transaction message while signing; refusing to send it."), "Your wallet changed this transaction, so nothing was sent. Use another wallet."],
    ["a wallet that signed another transaction, as the SDK says it", new Error("the wallet signed a different transaction than the one composed"), "Your wallet changed this transaction, so nothing was sent. Use another wallet."],
    ["the page's rate limit, seen as a 429 on the Solana path", new Error("429 Too Many Requests: rate limit exceeded"), "Solgate is busy. Try again in a minute."],
    ["Solana not confirming in time", new Error("Solana transaction 5xSig not confirmed within 90000 ms"), "Solana has not confirmed this step. Check your wallet before trying again."],
    ["a send whose answer was lost", new Error("Solana transaction 5xSig may not have been sent: fetch failed"), "Solana may not have accepted the transaction. Check your wallet before sending again."],
    ["a Rome node that answered nothing", new Error("rome_composeExternalDepositV1: empty result"), "Rome is not responding. Try again shortly."],
    ["a Rome node that refused to prepare", new Error("rome_emulateCallAccounts: not enough accounts (code -32000)"), "Rome refused to prepare this step. Nothing was sent. Try again."],
    ["a failed fetch", new TypeError("Failed to fetch"), "Solgate is unavailable. Try again in a minute."],
    ["a failed Solana send", new Error('Solana transaction 5Kx failed: {"InstructionError":[0,"Custom"]}'), "Solana rejected this step. Your tokens did not move; only the network fee was spent."],
    ["a bad amount", new Error("amountWei must be a positive multiple of 10^12"), "This token moves in steps of its unit."],
    ["too little gas", new Error("insufficient funds for gas * price + value"), "Not enough gas coin on the network for gas. Add some gas coin to your wallet."],
    ["anything else", new Error("kaboom: 0xdeadbeef"), "Unexpected error. Nothing was sent. Reload."],
    ["a thrown string", "boom", "Unexpected error. Nothing was sent. Reload."],
  ];
  for (const [name, input, expected] of cases) {
    it(`${name}: a short plain sentence`, () => {
      const out = friendlyError(input, () => {});
      expect(out).toBe(expected);
      expect(out).not.toMatch(TECHNICAL);
    });
  }
  it("a wallet's refusal inside a wallet failure is still a cancel", () => {
    expect(friendlyError(new WalletFailed("User rejected the request."), () => {})).toBe("You cancelled in your wallet. Nothing was sent.");
    expect(isRejected(new WalletFailed("User rejected the request."))).toBe(true);
  });
  it("says what to do when the wallet has not opened the request", () => {
    expect(WALLET_SLOW).toBe("Your wallet has not opened the request. Open your wallet, or retry.");
  });
  it("a read that timed out is the network's line, by whose network it was", async () => {
    vi.useFakeTimers();
    try {
      const run = within(new Promise<never>(() => {}), 5_000).catch((x: unknown) => x);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(friendlyError(await run, () => {}, { side: "solana" })).toBe("Solana is not responding. Try again shortly.");
      expect(friendlyError(await run, () => {}, { side: "rome" })).toBe("Rome is not responding. Try again shortly.");
    } finally { vi.useRealTimers(); }
  });
  it("words a contract's own errors by name, in the table's lines", () => {
    const say = (name: string) => friendlyError(new Error(`execution reverted: ${name}()`), () => {}, { sym: "ABC" });
    expect(say("MetaplexUnreadable")).toBe("Solgate could not read ABC's name on Solana. Try again.");
    expect(say("SolanaAccountNotListed")).toBe("A required Solana account is not ready. Try again shortly.");
    expect(say("ERC20InvalidReceiver")).toBe("That address cannot receive ABC. Use another address.");
    expect(say("NotVerified")).toBe("ABC's name and symbol are not verified, so it cannot be set up.");
    expect(say("NameUnavailable")).toBe("Solgate could not read ABC's name, so it cannot be added.");
    expect(say("OnlyOwner")).toBe("This action is available only to Rome.");
    // The setup errors that had no line at all.
    expect(say("WrongSetupFee")).toMatch(/setup fee changed/);
    expect(say("SetupPending")).toMatch(/Another wallet is setting up ABC/);
    expect(say("NotMappedYet")).toMatch(/has not reached/);
    expect(say("NotAMultiple")).toMatch(/moves in steps of/);
    expect(say("MessageFailed")).toMatch(/claim on .* failed\./);
    expect(say("MessageFailed")).not.toMatch(/safe in the bridge|receiving contract/i);
    for (const name of ["MetaplexUnreadable", "SolanaAccountNotListed", "NotVerified", "NameUnavailable", "OnlyOwner", "WrongSetupFee"]) expect(say(name)).not.toMatch(TECHNICAL);
  });
  it("words a revert by the selector in the data it carries, the shapes the wallet and the Rome proxy give (the message holds no name)", () => {
    const say = (e: unknown) => friendlyError(e, () => {});
    const SELECTORS: Record<string, string> = { MetaplexUnreadable: "0xd9245377", SolanaAccountNotListed: "0x8bebe41e", ERC20InvalidReceiver: "0xec442f05", RecipientRefused: "0x5659e029", NotVerified: "0xa95362b5", NameUnavailable: "0xa58312d8", OnlyOwner: "0x5fc483c5", WrongSetupFee: "0x" };
    const arg = "0000000000000000000000000000000000000000000000000000000000000001";
    for (const [name, sel] of Object.entries(SELECTORS)) {
      if (sel === "0x") continue;
      const data = `${sel}${/Receiver|Refused|Unavailable/.test(name) ? arg : ""}`;
      const expected = say(new Error(`execution reverted: ${name}()`));
      expect(expected).not.toMatch(/^Unexpected error/);
      // EIP-1193: the data string, or an object holding it.
      expect(say(Object.assign(new Error("execution reverted"), { code: 3, data }))).toBe(expected);
      expect(say(Object.assign(new Error("execution reverted"), { code: -32000, data: { data } }))).toBe(expected);
      // viem: the data on a cause further down.
      expect(say(new Error("The contract function reverted", { cause: Object.assign(new Error("reverted"), { cause: { data } }) }))).toBe(expected);
      // The text's tail, as the backend's RPC wording gives it.
      expect(say(new Error(`eth_sendTransaction: execution reverted, data: ${data}`))).toBe(expected);
    }
    expect(say(Object.assign(new Error("execution reverted"), { data: "0xa95362b5" }))).toMatch(/not verified/);
  });
  it("leaves another revert's data on the last-resort line", () => {
    const e = Object.assign(new Error("execution reverted"), { data: "0x08c379a0" });
    expect(friendlyError(e, () => {})).toBe("Unexpected error. Nothing was sent. Reload.");
  });
  it("says to check the wallet when the send may have landed", () => {
    expect(explain(new Error("kaboom"), { afterSend: true, wallet: "MetaMask" }).message).toBe("Unexpected error. Check MetaMask before trying again.");
  });
  it("a step that Solana confirmed but whose receipt is late says so and names the chain; a step Solana did not confirm says that; neither says rejected", () => {
    const late = explain(maybeLanded("0xabc", false, { variant: "seen" }), { wallet: "Phantom", chain: "Rubicon" });
    expect(late.message).toBe("Confirmed on Solana. Rubicon has not shown it yet. Check Phantom before trying again.");
    expect(explain(maybeLanded(null, false, { chain: "Solana" }), { wallet: "Phantom", chain: "Rubicon" }).message).toBe("This step is not confirmed on Solana. Check Phantom before trying again.");
    expect(explain(maybeLanded("0xabc", true, { variant: "seen" }), { wallet: "Phantom", chain: "Rubicon" }).message).toBe("Your send may still be processing. Check Phantom before sending again.");
    expect(explain(new RowError("A14"), { wallet: "MetaMask", chain: "Hadrian" }).message).toBe("This step is not confirmed on Hadrian. Check MetaMask before trying again.");
    expect(late.message).not.toMatch(/rejected|did not move/);
  });
  it("keeps a row's own line, and names the wallet that is connected", () => {
    expect(friendlyError(new RowError("A45a"), () => {})).toBe("Enter an amount.");
    expect(new PossiblySent("0xabc").message).toBe("Your send may still be processing. Check your wallet before sending again.");
    expect(new UserFacingError("Enter an amount to move.").message).toBe("Enter an amount to move.");
    expect(explain(new RowError("A41"), { wallet: "Phantom" }).message).toBe("Phantom has not opened the request. Open Phantom, or retry.");
  });
  it("never reads a cancel from words alone when the error is not a wallet's", () => {
    // A system error that says "denied" or "cancel" is not the person saying no.
    expect(isRejected(new Error("access denied by the node"))).toBe(false);
    expect(isRejected(new Error("request cancelled by the proxy"))).toBe(false);
    expect(friendlyError(new Error("access denied by the node"), () => {})).toMatch(/^Unexpected error/);
  });
  it("sends the raw error to the console", () => {
    const seen: unknown[] = [];
    const raw = new Error("rome_composeExternalDepositV1: empty result");
    friendlyError(raw, (e) => seen.push(e));
    expect(seen).toEqual([raw]);
  });
});

describe("isRejected", () => {
  it("is true for a refusal by code or by the wallet's own phrase, and for a Solana wallet's wrapped refusal", () => {
    expect(isRejected(Object.assign(new Error("x"), { code: 4001 }))).toBe(true);
    expect(isRejected({ code: "ACTION_REJECTED" })).toBe(true);
    expect(isRejected(new Error("The wallet closed the request."))).toBe(true);
    expect(isRejected(new Error("This wallet did not sign the transaction (it may not support v1 transactions yet): User rejected the request."))).toBe(true);
  });
  it("is false for a failure, and for a line already written for the screen", () => {
    expect(isRejected(new Error("execution reverted"))).toBe(false);
    expect(isRejected(new Error("insufficient funds"))).toBe(false);
    expect(isRejected(new UserFacingError("You cancelled that earlier."))).toBe(false);
    expect(isRejected(null)).toBe(false);
  });
});
