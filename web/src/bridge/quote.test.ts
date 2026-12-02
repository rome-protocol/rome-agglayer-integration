import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuoteView, TokenEntry } from "../app/api";
import { balanceToCheck, buildQuoteQuery, checkAmount, cleanAmount, formQuery, oneTimeCount, quoteNow, quoteUrl, scheduleQuote, type QuoteInput, type QuoteState } from "./quote";

const EVM = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
const SOL = "So11111111111111111111111111111111111111112";
const token: TokenEntry = { address: "0x00000000000000000000000000000000000000aa", mint: "MINT111111111111111111111111111111111111111", symbol: "wSOL", name: "Rome SOL", decimals: 9 };
const input = (over: Partial<QuoteInput> = {}): QuoteInput => ({
  direction: "fromRome", token, amount: "1.5", otherId: 0, romeNetworkId: 7, signer: "evm",
  wallets: { evm: EVM, solana: null }, recipient: { kind: "mine", lane: "evm", address: EVM }, balance: null, ...over,
});

describe("the quote request for a token pasted from the other chain", () => {
  const pasted: TokenEntry = { address: "0x7a1c7a1c7a1c7a1c7a1c7a1c7a1c7a1c7a1c7a1c", mint: "", symbol: "USDT", name: "Tether USD", decimals: 6, addedBy: "user" };
  const into = (over: Partial<QuoteInput> = {}) => input({ direction: "toRome", token: pasted, amount: "1.5", otherId: 0, romeNetworkId: 7, fresh: true, recipient: { kind: "mine", lane: "solana", address: SOL }, ...over });
  it("names the token as the source chain's own, born there: the API's explicit-origin form, with the amount in the token's places", () => {
    expect(buildQuoteQuery(into())).toEqual({ direction: "in", amount: "1500000", token: pasted.address, source: "0", originNetwork: "0", originToken: pasted.address, account: EVM, recipient: SOL });
  });
  it("names the origin the picker found when the pasted address is the source chain's copy of a token born elsewhere", () => {
    const born = { network: 9, token: "0x00000000000000000000000000000000000000e9" };
    expect(buildQuoteQuery(into({ origin: born }))).toMatchObject({ token: pasted.address, source: "0", originNetwork: "9", originToken: born.token });
    // Born on the pasted chain itself: the same pair as with no origin read.
    expect(buildQuoteQuery(into({ origin: { network: 0, token: pasted.address } }))).toMatchObject({ originNetwork: "0", originToken: pasted.address });
  });
  it("is the page's own form for a token Rome lists: Rome's address for it, with Rome as the origin", () => {
    const q = buildQuoteQuery(input({ direction: "toRome", fresh: false }));
    expect(q).toMatchObject({ direction: "in", source: "0", originNetwork: "7", originToken: token.address });
  });
  it("is not asked for past the pasted token's balance or places, and with the switch closed", () => {
    expect(buildQuoteQuery(into({ amount: "41", balance: 40_000_000n }))).toBeNull();
    expect(buildQuoteQuery(into({ amount: "1.1234567" }))).toBeNull();
    expect(formQuery({ ...into(), open: false, balance: null })).toBeNull();
    expect(formQuery({ ...into(), open: true, balance: 40_000_000n })).toMatchObject({ originNetwork: "0" });
  });
});

describe("the quote request, built from the form", () => {
  it("is nothing for an empty, zero or too large amount", () => {
    for (const amount of ["", "0", "0.", "18446744074"]) expect(buildQuoteQuery(input({ amount }))).toBeNull();
  });
  it("is nothing for an amount past the balance, and is something with the balance unknown or enough", () => {
    expect(buildQuoteQuery(input({ amount: "2", balance: 1_500_000_000n }))).toBeNull();
    expect(buildQuoteQuery(input({ amount: "2", balance: null }))).not.toBeNull();
    expect(buildQuoteQuery(input({ amount: "1.5", balance: 1_500_000_000n }))).not.toBeNull();
    expect(buildQuoteQuery(input({ amount: "1", balance: 0n }))).toBeNull();
  });
  it("out of Rome with an EVM wallet: destination, the signing wallet and the recipient, the amount in base units", () => {
    expect(buildQuoteQuery(input())).toEqual({ direction: "out", amount: "1500000000", token: token.address, destination: "0", account: EVM, recipient: EVM });
  });
  it("out of Solana: the Solana wallet signs, and the recipient is an address on the other chain", () => {
    const q = buildQuoteQuery(input({ signer: "solana", wallets: { evm: null, solana: SOL }, recipient: { kind: "custom", lane: "evm", address: `0x${"12".repeat(20)}` } }));
    expect(q).toEqual({ direction: "out", amount: "1500000000", token: token.address, destination: "0", solanaWallet: SOL, recipient: `0x${"12".repeat(20)}` });
  });
  it("in to Rome: the source chain, where the token was born, the EVM signer on the source chain as account, and the recipient", () => {
    expect(buildQuoteQuery(input({ direction: "toRome" }))).toEqual({
      direction: "in", amount: "1500000000", token: token.address, source: "0", originNetwork: "7", originToken: token.address, account: EVM, recipient: EVM,
    });
  });
  it("in to a Solana recipient: the recipient is the Solana address", () => {
    const q = buildQuoteQuery(input({ direction: "toRome", recipient: { kind: "mine", lane: "solana", address: SOL } }));
    expect(q).toMatchObject({ direction: "in", account: EVM, recipient: SOL });
  });
  it("in with no wallet and no recipient yet still asks for the price", () => {
    const q = buildQuoteQuery(input({ direction: "toRome", wallets: { evm: null, solana: null }, recipient: { kind: "none", lane: "evm" } }));
    expect(q).toEqual({ direction: "in", amount: "1500000000", token: token.address, source: "0", originNetwork: "7", originToken: token.address });
  });
  it("leaves out the wallet and the recipient that are not there, and still asks for the price", () => {
    expect(buildQuoteQuery(input({ wallets: { evm: null, solana: null }, recipient: { kind: "none", lane: "evm" } }))).toEqual({ direction: "out", amount: "1500000000", token: token.address, destination: "0" });
  });
  it("leaves out a recipient that is not an address yet", () => {
    expect(buildQuoteQuery(input({ recipient: { kind: "custom", lane: "evm", address: "0x12" } }))).not.toHaveProperty("recipient");
  });
  it("asks for nothing without a token, a chain, or an amount above zero that fits the token", () => {
    expect(buildQuoteQuery(input({ token: null }))).toBeNull();
    expect(buildQuoteQuery(input({ otherId: null }))).toBeNull();
    expect(buildQuoteQuery(input({ direction: "toRome", romeNetworkId: null }))).toBeNull();
    for (const amount of ["", "0", "0.0", ".", "1.2345678901", "abc"]) expect(buildQuoteQuery(input({ amount })), amount).toBeNull();
  });
  it("writes the address of the API into the URL, with every value escaped", () => {
    const url = quoteUrl({ direction: "out", amount: "1", token: "0xaa" });
    expect(url).toBe("/v1/quote?direction=out&amount=1&token=0xaa");
  });
});

describe("the amount box", () => {
  it("keeps digits and one dot, and no more decimals than the token has", () => {
    expect(cleanAmount("1.234567", 6)).toBe("1.234567");
    expect(cleanAmount("1.2345678", 6)).toBe("1.234567");
    expect(cleanAmount("1.2.3", 9)).toBe("1.23");
    expect(cleanAmount("a1b", 9)).toBe("1");
    expect(cleanAmount(".5", 9)).toBe("0.5");
    expect(cleanAmount("12.", 9)).toBe("12.");
    expect(cleanAmount("1.5", 0)).toBe("1");
  });
  it("turns the screenshot's 0....1 into 0.1 and 1.2.3 into 1.23", () => {
    expect(cleanAmount("0....1", 9)).toBe("0.1");
    expect(cleanAmount("1.2.3", 9)).toBe("1.23");
  });
  it("reads a lone comma as the decimal point, so 0,05 is not 5", () => {
    expect(cleanAmount("0,05", 9)).toBe("0.05");
    expect(cleanAmount("0,5", 9)).toBe("0.5");
    expect(cleanAmount(",5", 9)).toBe("0.5");
    expect(cleanAmount("1,5", 0)).toBe("1");
    expect(cleanAmount("1,000,5", 9)).toBe("10005");
    expect(cleanAmount("1,000", 9)).toBe("1000");
    expect(cleanAmount("0,500", 9)).toBe("0.500");
  });
  it("takes a pasted 1,000.5 or ' 1.5 ' as the number it reads", () => {
    expect(cleanAmount("1,000.5", 9)).toBe("1000.5");
    expect(cleanAmount(" 1.5 ", 9)).toBe("1.5");
  });
  it("drops leading zeros, and keeps the 0 and the 0. a visitor is typing", () => {
    expect(cleanAmount("000.5", 9)).toBe("0.5");
    expect(cleanAmount("007", 9)).toBe("7");
    expect(cleanAmount("00", 9)).toBe("0");
    expect(cleanAmount("0", 9)).toBe("0");
    expect(cleanAmount("0.", 9)).toBe("0.");
    expect(cleanAmount("00.", 9)).toBe("0.");
    expect(cleanAmount("0.05", 9)).toBe("0.05");
    expect(cleanAmount("100", 9)).toBe("100");
    expect(cleanAmount("0100.50", 9)).toBe("100.50");
    expect(cleanAmount("0.5", 0)).toBe("0");
  });
});

describe("checking the amount before any quote", () => {
  const MAX_U64 = 18446744073709551615n;
  const spl = (decimals: number): TokenEntry => ({ ...token, decimals });
  it("calls an empty, zero, half-typed or unreadable amount empty", () => {
    for (const a of ["", " ", "0", "0.", "0.000", "."]) expect(checkAmount(a, token, null)).toEqual({ kind: "empty" });
    expect(checkAmount("1", null, null)).toEqual({ kind: "empty" });
  });
  it("accepts an amount with no balance known, or within the balance", () => {
    expect(checkAmount("1.5", token, null)).toEqual({ kind: "ok" });
    expect(checkAmount("1.5", token, 1_500_000_000n)).toEqual({ kind: "ok" });
    expect(checkAmount("1.5", token, 9_000_000_000n)).toEqual({ kind: "ok" });
  });
  it("refuses an amount above the balance, naming the token", () => {
    expect(checkAmount("1.500000001", token, 1_500_000_000n)).toEqual({ kind: "over", symbol: "wSOL" });
    expect(checkAmount("1", token, 0n)).toEqual({ kind: "over", symbol: "wSOL" });
  });
  it("refuses an amount above u64 for a token backed by an SPL mint, with or without a balance", () => {
    expect(checkAmount("18446744073.709551615", spl(9), null)).toEqual({ kind: "ok" });
    expect(checkAmount("18446744073.709551616", spl(9), null)).toEqual({ kind: "large" });
    expect(checkAmount("18446744073709551616", spl(0), null)).toEqual({ kind: "large" });
    expect(checkAmount("18446744073709551616", spl(0), MAX_U64)).toEqual({ kind: "large" });
    expect(checkAmount("99999999999999999999999999999999999999999999999999", spl(0), 5n)).toEqual({ kind: "large" });
  });
  it("uses uint256 for an ERC-20 with no mint", () => {
    const erc20 = { ...token, mint: "", decimals: 0 };
    expect(checkAmount("18446744073709551616", erc20, null)).toEqual({ kind: "ok" });
    expect(checkAmount((2n ** 256n - 1n).toString(), erc20, null)).toEqual({ kind: "ok" });
    expect(checkAmount((2n ** 256n).toString(), erc20, null)).toEqual({ kind: "large" });
  });
});

const quote = (over: Partial<QuoteView> = {}): QuoteView => ({
  direction: "out", amount: "1500000000", token: { address: token.address, symbol: "wSOL", decimals: 9, originNetwork: 7, originToken: token.address },
  source: { networkId: 7, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, sourceGas: null, claimCost: null, unavailable: {}, steps: null, etaSeconds: 1140, stale: false, ...over,
});
const display = { amount: "1.5", symbol: "wSOL" };

describe("asking for the quote", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetcher = (body: unknown, status = 200) => vi.fn<typeof fetch>(async () => json(body, status));
  const query = { direction: "out", amount: "1500000000", token: token.address, destination: "0" };

  it("waits 400 ms after the last change, and asks once", async () => {
    const f = fetcher(quote());
    const states: QuoteState[] = [];
    scheduleQuote(query, display, (s) => states.push(s), { fetch: f as never });
    await vi.advanceTimersByTimeAsync(399);
    expect(f).not.toHaveBeenCalled();
    expect(states).toEqual([{ kind: "loading" }]);
    await vi.advanceTimersByTimeAsync(1);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0]![0]).toBe(`/v1/quote?direction=out&amount=1500000000&token=${token.address}&destination=0`);
    expect(states.at(-1)).toMatchObject({ kind: "ready", amount: "1.5", symbol: "wSOL", quote: { etaSeconds: 1140 } });
  });
  it("a new input cancels the one waiting: three changes in a row, one request", async () => {
    const f = fetcher(quote());
    let cancel = scheduleQuote({ ...query, amount: "1" }, display, () => {}, { fetch: f as never });
    await vi.advanceTimersByTimeAsync(200);
    cancel();
    cancel = scheduleQuote({ ...query, amount: "12" }, display, () => {}, { fetch: f as never });
    await vi.advanceTimersByTimeAsync(200);
    cancel();
    scheduleQuote({ ...query, amount: "123" }, display, () => {}, { fetch: f as never });
    await vi.advanceTimersByTimeAsync(1000);
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0]![0]).toContain("amount=123");
  });
  it("a new input cancels the request on its way, and its answer is not shown", async () => {
    let release: (r: Response) => void = () => {};
    const f = vi.fn<typeof fetch>((...a) => new Promise<Response>((res, rej) => { release = res; a[1]?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))); }));
    const states: QuoteState[] = [];
    const cancel = scheduleQuote(query, display, (s) => states.push(s), { fetch: f as never });
    await vi.advanceTimersByTimeAsync(400);
    const signal = f.mock.calls[0]![1]!.signal!;
    cancel();
    expect(signal.aborted).toBe(true);
    release(json(quote()));
    await vi.advanceTimersByTimeAsync(10);
    expect(states).toEqual([{ kind: "loading" }]);
  });
  it("never asks on the spot: nothing is sent before the wait is over", async () => {
    const f = fetcher(quote());
    scheduleQuote(query, display, () => {}, { fetch: f as never });
    expect(f).not.toHaveBeenCalled();
  });
  it("says idle and asks nothing when there is nothing to quote", async () => {
    const f = fetcher(quote());
    const states: QuoteState[] = [];
    scheduleQuote(null, display, (s) => states.push(s), { fetch: f as never });
    await vi.advanceTimersByTimeAsync(1000);
    expect(f).not.toHaveBeenCalled();
    expect(states).toEqual([{ kind: "idle" }]);
  });
  /** The last state the form shows once the API answers `body` with `status`. */
  const answered = async (body: unknown, status: number): Promise<Extract<QuoteState, { kind: "error" }>> => {
    const states: QuoteState[] = [];
    scheduleQuote(query, display, (s) => states.push(s), { fetch: fetcher(body, status) as never });
    await vi.advanceTimersByTimeAsync(1000);
    return states.at(-1) as Extract<QuoteState, { kind: "error" }>;
  };
  it("turns the API's errors into the table's one line, with the code kept", async () => {
    const lines: [string, number, string][] = [
      ["usdc_not_supported", 400, "USDC uses Circle's bridge instead of Solgate."],
      ["unknown_token", 400, "wSOL is not listed on Solgate."],
      ["upstream_unavailable", 503, "Solgate cannot get a quote right now. Try again in a minute."],
      ["token_not_carried", 409, "Solgate does not carry wSOL."],
      ["inbound_disabled", 403, "Bridging into the network is not open yet."],
      ["outbound_disabled", 403, "Bridging out of the network is not open yet."],
    ];
    for (const [code, status, line] of lines) {
      const s = await answered({ error: code, message: "the API's own words" }, status);
      expect(s, code).toMatchObject({ kind: "error", code, message: line });
    }
  });
  it("keeps the API's own words, and the code, in Details and never in the line", async () => {
    const s = await answered({ error: "token_not_carried", message: "This token is not carried here." }, 409);
    expect(s.message).not.toContain("This token is not carried here.");
    expect(s.view.details).toContain("token_not_carried");
    expect(s.view.details).toContain("This token is not carried here.");
  });
  it("names the chain from the fields the API sends, never from its prose", async () => {
    const s = await answered({ error: "chain_not_set_up", message: "<script>alert(1)</script>", chain: "Ethereum Sepolia" }, 400);
    expect(s).toMatchObject({ kind: "error", message: "wSOL is not set up on Ethereum Sepolia yet." });
    const paused = await answered({ error: "bridge_paused", message: "x", chain: "Ethereum Sepolia" }, 409);
    expect(paused.message).toBe("Ethereum Sepolia's bridge is paused. Nothing was sent; your tokens stay in your wallet.");
  });
  it("offers a Retry only where trying again can work: a rate limit counts down by itself, a server fault asks again, a refusal never", async () => {
    const limited = await answered({ error: "rate_limited", message: "Too many requests." }, 429);
    expect(limited.view).toMatchObject({ retry: "auto", seconds: 60 });
    const down = await answered({ statusCode: 500, error: "Internal Server Error", message: "boom" }, 500);
    expect(down).toMatchObject({ kind: "error", code: "upstream", message: "Solgate cannot get a quote right now. Try again in a minute." });
    expect(down.view.retry).toBe("manual");
    for (const code of ["usdc_not_supported", "token_not_carried", "token_stopped", "unknown_token"]) expect((await answered({ error: code, message: "x" }, 409)).view.retry, code).toBeNull();
  });
  it("uses the Retry-After the API names for the countdown", async () => {
    const f = vi.fn<typeof fetch>(async () => ({ ok: false, status: 429, headers: new Headers({ "retry-after": "17" }), json: async () => ({ error: "rate_limited", message: "x" }) }) as never);
    const states: QuoteState[] = [];
    scheduleQuote(query, display, (s) => states.push(s), { fetch: f as never });
    await vi.advanceTimersByTimeAsync(1000);
    expect((states.at(-1) as Extract<QuoteState, { kind: "error" }>).view.seconds).toBe(17);
  });
  it("says Solgate could not prepare a quote it has no word for, with the code in Details", async () => {
    const s = await answered({ error: "something_new", message: "x" }, 400);
    expect(s.message).toBe("Solgate could not prepare this quote. Reload.");
    expect(s.view.details).toContain("something_new");
    expect(s.view.reportable).toBe(true);
  });
  it("shows a failed request, or an answer that is not a quote, as Solgate being unavailable, and an offline browser as offline", async () => {
    const down = vi.fn(async () => { throw new TypeError("network"); });
    const junk = fetcher({ hello: "world" });
    for (const f of [down, junk]) {
      const states: QuoteState[] = [];
      scheduleQuote(query, display, (s) => states.push(s), { fetch: f as never });
      await vi.advanceTimersByTimeAsync(400);
      expect(states.at(-1)).toMatchObject({ kind: "error", code: "upstream", message: "Solgate cannot get a quote right now. Try again in a minute." });
    }
    vi.stubGlobal("navigator", { onLine: false });
    try {
      const states: QuoteState[] = [];
      scheduleQuote(query, display, (s) => states.push(s), { fetch: down as never });
      await vi.advanceTimersByTimeAsync(400);
      expect(states.at(-1)).toMatchObject({ kind: "error", message: "You are offline. Reconnect, then try again." });
    } finally { vi.unstubAllGlobals(); }
  });
});

describe("one-time steps", () => {
  const step = (id: string, oneTime: boolean) => ({ id, kind: "evm-tx" as const, chain: "Rome Hadrian", networkId: 7, to: "0xaa", data: "0x", value: "0", label: id, oneTime, skipIf: null });
  it("counts the ones that are done once per token", () => {
    expect(oneTimeCount(null)).toBe(0);
    expect(oneTimeCount([step("send", false)])).toBe(0);
    expect(oneTimeCount([step("grant-token", true), step("grant-bridge", true), step("send", false)])).toBe(2);
  });
});

describe("the balance an amount is checked against", () => {
  it("is what the signing wallet can spend, for either kind of wallet, and nothing when it is not known", () => {
    expect(balanceToCheck("evm", 5n)).toBe(5n);
    expect(balanceToCheck("evm", null)).toBeNull();
    expect(balanceToCheck("solana", 0n)).toBe(0n);
    expect(balanceToCheck("solana", 5n)).toBe(5n);
    expect(balanceToCheck("solana", null)).toBeNull();
  });
  it("stops a Solana signer past its spendable balance, and lets one within it be priced", () => {
    const solana = (amount: string, balance: bigint | null) => input({ signer: "solana", wallets: { evm: null, solana: SOL }, amount, balance: balanceToCheck("solana", balance) });
    expect(checkAmount("2", token, balanceToCheck("solana", 1_000_000_000n))).toEqual({ kind: "over", symbol: "wSOL" });
    expect(buildQuoteQuery(solana("2", 1_000_000_000n))).toBeNull();
    expect(buildQuoteQuery(solana("1", 1_000_000_000n))).not.toBeNull();
    expect(buildQuoteQuery(solana("2", null))).not.toBeNull();
  });
});

describe("the app's query: the switch and the balance rule, applied together", () => {
  const form = (over: Partial<Parameters<typeof formQuery>[0]> = {}) => formQuery({ ...input(), open: true, balance: null, ...over });
  it("is nothing while the switch is closed", () => {
    expect(form({ open: false })).toBeNull();
  });
  it("is nothing for an EVM amount past the balance, and the query for one within it", () => {
    expect(form({ amount: "2", balance: 1_500_000_000n })).toBeNull();
    // The same request, with the Rome chain the form is on named (formQuery's romeNetworkId is 7 here): out of Rome it is the source.
    expect(form({ amount: "1.5", balance: 1_500_000_000n })).toEqual({ ...buildQuoteQuery(input({ amount: "1.5" })), source: "7" });
  });
  it("checks a Solana signer against its spendable balance like any other", () => {
    const solana = { signer: "solana" as const, wallets: { evm: null, solana: SOL }, recipient: { kind: "custom" as const, lane: "evm" as const, address: `0x${"12".repeat(20)}` } };
    expect(form({ ...solana, balance: 0n })).toBeNull();
    expect(form({ ...solana, balance: 2_000_000_000n })).not.toBeNull();
  });
});

describe("a quote right now, for the Bridge click", () => {
  const f = (body: unknown, status = 200) => vi.fn(async () => ({ ok: status < 300, status, json: async () => body }) as unknown as Response);
  const full = { amount: "1500000000", steps: [], token: {}, source: {}, destination: {} };
  it("asks at once, with no wait, for the same URL the form uses, and gives back the quote", async () => {
    const fetcher = f(full);
    const s = await quoteNow({ direction: "out", amount: "1" }, fetcher as never);
    expect(s).toMatchObject({ kind: "ready" });
    expect(fetcher).toHaveBeenCalledWith(quoteUrl({ direction: "out", amount: "1" }), expect.anything());
  });
  it("never answers from the browser's cache: the API's quote is cacheable for 30 seconds, and a retry needs the steps now", async () => {
    const fetcher = f(full);
    await quoteNow({ direction: "out", amount: "1" }, fetcher as never);
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].cache).toBe("no-store");
  });
  it("gives back the plain line when the API refuses", async () => {
    expect(await quoteNow({ direction: "out" }, f({ error: "usdc_not_supported" }, 400) as never)).toMatchObject({ kind: "error", code: "usdc_not_supported", message: "USDC uses Circle's bridge instead of Solgate." });
  });
});

describe("the quote request for a token that moves in whole Solana units", () => {
  const ORIGIN = `0x${"7a1c".repeat(10)}`;
  const wide = (d: number, m: number): TokenEntry => ({ ...token, symbol: "USDT", decimals: d, originNetwork: 0, originToken: ORIGIN, splDecimals: m, adapter: "0xad" });
  it("asks for the amount in the origin's units, a whole number of steps", () => {
    expect(buildQuoteQuery(input({ token: wide(18, 9), amount: "1.5" }))).toMatchObject({ amount: "1500000000000000000" });
    expect(buildQuoteQuery(input({ token: wide(18, 9), amount: "18000000000" }))).toMatchObject({ amount: "18000000000000000000000000000" });
    expect(buildQuoteQuery(input({ token: wide(18, 6), amount: "0.000001" }))).toMatchObject({ amount: "1000000000000" });
  });
  it("asks for nothing past the real edge of a Solana token account, nor for an amount with more places than the step", () => {
    expect(buildQuoteQuery(input({ token: wide(18, 9), amount: "18446744073.709551616" }))).toBeNull();
    expect(buildQuoteQuery(input({ token: wide(18, 9), amount: "1.0000000001" }))).toBeNull();
    expect(buildQuoteQuery(input({ token: wide(18, 6), amount: "0.0000001" }))).toBeNull();
  });
  it("is as before for a token with 6 places on both sides", () => {
    expect(buildQuoteQuery(input({ token: wide(6, 6), amount: "1.5" }))).toMatchObject({ amount: "1500000" });
    expect(buildQuoteQuery(input({ token: wide(6, 6), amount: "18446744073709.551616" }))).toBeNull();
  });
  it("keeps the exact amount that arrives, as the API answers it, with the quote", async () => {
    const f = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ...quote({ amount: "1500000000000000000" }), arrives: { amount: "1500000000000000000", remainder: "0" } }), { status: 200, headers: { "content-type": "application/json" } }));
    const s = await quoteNow({ direction: "in", amount: "1500000000000000000", token: ORIGIN, source: "0" }, f as never);
    expect(s).toMatchObject({ kind: "ready", quote: { arrives: { amount: "1500000000000000000", remainder: "0" } } });
  });
});
