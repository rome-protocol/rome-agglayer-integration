// A line read with the values a call site really passes (or none): no stand-in doubles a word ("this this token"), and no line states something the page does not know.
import { describe, expect, it } from "vitest";
import type { QuoteView } from "../app/api";
import { ApiFailure } from "./classes";
import { apiRow } from "./apiRow";
import { explain } from "./explain";
import { quoteFacts } from "../steps/run";
import { TABLE } from "./table";
import type { Params } from "./table";
import { buildView } from "./view";
import type { RowId } from "./rows";

const BROKEN = /this this|the this token|a valid the network|one the network|the the\b|enough this token|enough the gas|at most the maximum|least the minimum|Maximum: the|\bthe an?\b|\ban? the\b/i;
const ROWS = Object.keys(TABLE) as RowId[];
const SETS: Params[] = [{}, { sym: "USDT" }, { chain: "Sepolia" }, { sym: "USDT", chain: "Sepolia" }, { wallet: "MetaMask" }, { sym: "USDT", chain: "Sepolia", wallet: "MetaMask", native: "ETH" }];

describe("fill-ins", () => {
  it("never double a word, for every row, whichever of the token and the chain the call site knows", () => {
    for (const id of ROWS) for (const p of SETS) expect(buildView(id, p).message, `${id} ${JSON.stringify(p)}`).not.toMatch(BROKEN);
  });

  it("read the neutral words where the page does not know a value", () => {
    expect(buildView("C15a", {}).message).toBe("This token route is not open yet.");
    expect(buildView("C19d", {}).message).toBe("Not enough tokens in your wallet.");
    expect(buildView("C13a", {}).message).toBe("That amount is more than Solana can receive in one transfer.");
    expect(buildView("B31a", {}).message).toBe("Enter a valid network address.");
    expect(buildView("B7d", {}).message).toBe("This claim is too large for one network transaction. Your tokens are safe in the bridge.");
    expect(buildView("B14", { sym: "USDT" }).message).toBe("Solgate does not carry USDT.");
    expect(buildView("B14", { sym: "USDT", chain: "Sepolia" }).message).toBe("Solgate does not carry USDT to Sepolia.");
  });

  it("do not say the amount moves in whole units: that is not what a multiple refusal means", () => {
    for (const id of ["B30b", "C12"] as const) expect(buildView(id, { sym: "ABC" }).message).not.toMatch(/whole units/);
    expect(buildView("B30b", { sym: "ABC", unit: "0.01" }).message).toBe("ABC moves in steps of 0.01.");
  });

  it("do not invent a gas line: C19a has the proposal's words, with the plain coin where none is known", () => {
    expect(buildView("C19a", { wallet: "MetaMask" }).message).toBe("Not enough gas coin on the network for gas. Add some gas coin to MetaMask.");
    expect(buildView("C19a", { wallet: "MetaMask", native: "ETH", chain: "Hadrian", est: "0.002" }).message).toBe("Not enough ETH on Hadrian for gas. Add about 0.002 ETH to MetaMask.");
  });
});

const quote = (o: Partial<QuoteView>): QuoteView => ({ direction: "out", amount: "1", token: { address: "0x1", symbol: "USDT", decimals: 6, originNetwork: 1, originToken: "0x2" }, source: { networkId: 1, name: "Hadrian" }, destination: { networkId: 2, name: "Solana" }, sourceGas: null, claimCost: null, unavailable: {}, steps: [], etaSeconds: null, stale: false, ...o }) as QuoteView;

describe("what a failed run knows from its fresh quote", () => {
  it("names the token, the gas coin and the priced gas", () => {
    const k = quoteFacts(quote({ sourceGas: { gasUnits: 1, cost: "2000000000000000", symbol: "ETH", mechanism: "m" } }));
    expect(k).toEqual({ sym: "USDT", amt: "0.000001", native: "ETH", est: "0.002" });
    expect(explain(new Error("insufficient funds for gas * price + value"), { ...k, chain: "Hadrian", wallet: "MetaMask" }).message).toBe("Not enough ETH on Hadrian for gas. Add about 0.002 ETH to MetaMask.");
    expect(explain(new Error("transfer amount exceeds balance"), { ...k, wallet: "MetaMask" }).message).toBe("Not enough USDT in MetaMask.");
  });

  it("leaves out what the quote does not say, and reads as the plain line", () => {
    expect(quoteFacts(quote({ token: { address: "0x1", symbol: null, decimals: null, originNetwork: 1, originToken: "0x2" } }))).toEqual({});
    const msg = explain(new Error("insufficient funds for gas * price + value"), { ...quoteFacts(quote({})), wallet: "MetaMask" }).message;
    expect(msg).toBe("Not enough gas coin on the network for gas. Add some gas coin to MetaMask.");
  });

  it("does not carry the sending chain's gas estimate into a Solana fee line", () => {
    const k = quoteFacts(quote({ sourceGas: { gasUnits: 1, cost: "2000000000000000", symbol: "ETH", mechanism: "m" } }));
    expect(explain(new Error("insufficient lamports for fee"), { ...k, wallet: "Phantom" }).message).toBe("Not enough SOL in Phantom for the Solana fee. Add some SOL.");
  });
});

describe("a refusal the API gives", () => {
  it("names the chain it sends, so a quote refusal does not say 'the network'", () => {
    const row = apiRow({ status: 409, code: "token_not_carried", fields: { chain: "Solana" }, retryAfter: undefined }, "quote");
    expect(buildView(row.row, { ...row.params, sym: "USDT" }).message).toBe("Solgate does not carry USDT to Solana.");
    const small = apiRow({ status: 400, code: "bad_amount", fields: { reason: "too_small", chain: "Solana" } }, "quote");
    expect(buildView(small.row, small.params).message).toBe("Too small to arrive on Solana.");
  });

  it("reads a 429 with no code as a rate limit that counts down, a 5xx as a retry and a 4xx as a fixed refusal", () => {
    expect(apiRow({ status: 429, code: null, fields: {}, retryAfter: 9 }).row).toBe("B1");
    expect(apiRow({ status: 429, code: null, fields: {}, retryAfter: 9 }, "quote").row).toBe("B1");
    const server = explain(new ApiFailure(503, null, "x"), {});
    expect(server.row).toBe("B38");
    expect(server.retry).toBe("manual");
    const refused = explain(new ApiFailure(400, null, "x"), {});
    expect(refused.row).toBe("B38");
    expect(refused.retry).toBeNull();
    expect(refused.actions).toEqual(["reload", "report"]);
  });
});
