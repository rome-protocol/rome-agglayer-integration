import { describe, expect, it, vi } from "vitest";
import { loadBalances, type BalanceEntry, type BalancesView, type ChainView, type TokenEntry } from "./api";
import { AFTER_CACHE_MS, feeOfQuote, lessFee, heldOn, heldText, isOwnCoin, maxText, sendBalance, spendable, watchBalances } from "./balances";
import type { Side, Wallets } from "./bridgeModel";
import { checkAmount } from "../bridge/quote";

const EVM = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
const SOL = "So11111111111111111111111111111111111111112";
const rome: ChainView = { networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null };
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null };
const token: TokenEntry = { address: `0x${"11".repeat(20)}`, mint: SOL, symbol: "wSOL", name: "Rome SOL", decimals: 9 };
const entry = (over: Partial<BalanceEntry>): BalanceEntry => ({ networkId: 1, chain: "Rome Hadrian", holder: "evm", address: EVM, amount: "0", asOf: "2026-10-30T00:00:00Z", ...over });
const view = (...balances: BalanceEntry[]): BalancesView => ({ token: { symbol: "wSOL", decimals: 9 }, balances });
const answer = view(
  entry({ amount: "1500000000" }),
  entry({ holder: "solana-rome", address: "0xrome", amount: "9000000000" }),
  entry({ networkId: null, chain: "Solana", holder: "solana", address: SOL, amount: "2500000000" }),
  entry({ networkId: 0, chain: "Ethereum Sepolia", amount: "700000000" }),
);
const onRome: Side = { kind: "rome", chain: rome };
const onSepolia: Side = { kind: "other", chain: sepolia };
const onSolana: Side = { kind: "solana" };

describe("heldOn", () => {
  it("reads the Solana wallet's own token account on Solana, not its Rome address", () => {
    expect(heldOn(answer, onSolana, SOL)).toEqual({ kind: "amount", value: 2_500_000_000n });
  });
  it("reads the EVM address on the chain asked for", () => {
    expect(heldOn(answer, onRome, EVM)).toEqual({ kind: "amount", value: 1_500_000_000n });
    expect(heldOn(answer, onSepolia, EVM)).toEqual({ kind: "amount", value: 700_000_000n });
  });
  it("counts a chain the API has no entry for as 0", () => {
    const base: Side = { kind: "other", chain: { ...sepolia, networkId: 9, name: "Base Sepolia" } };
    expect(heldOn(answer, base, EVM)).toEqual({ kind: "amount", value: 0n });
  });
  it("says unavailable for an entry whose node did not answer", () => {
    const down = view(entry({ networkId: 0, amount: null, error: "unavailable" }));
    expect(heldOn(down, onSepolia, EVM)).toEqual({ kind: "unavailable" });
  });
  it("says nothing with no answer, no address, or a chain that is not known", () => {
    expect(heldOn(null, onRome, EVM)).toBeNull();
    expect(heldOn(answer, onRome, null)).toBeNull();
    expect(heldOn(answer, { kind: "other", chain: null }, EVM)).toBeNull();
  });
});

describe("what the lines show", () => {
  it("writes an amount with the token's decimals and a dash for unavailable, never 0", () => {
    expect(heldText({ kind: "amount", value: 1_500_000_000n }, 9)).toBe("1.5");
    expect(heldText({ kind: "amount", value: 0n }, 9)).toBe("0");
    expect(heldText({ kind: "unavailable" }, 9)).toBe("—");
    expect(heldText(null, 9)).toBeNull();
  });
  it("checks the amount only against a balance that is known", () => {
    expect(spendable({ kind: "amount", value: 5n })).toBe(5n);
    expect(spendable({ kind: "unavailable" })).toBeNull();
    expect(spendable(null)).toBeNull();
  });
});

describe("sendBalance: which holder feeds the You send line and the amount check", () => {
  const both: Wallets = { evm: EVM, solana: SOL };
  it("a Solana wallet counts the larger of its Rome address (holder solana-rome) and its own token account, never the sum", () => {
    // answer: 9 at the Rome address, 2.5 in the wallet
    expect(sendBalance(answer, onSolana, both)).toEqual({ kind: "amount", value: 9_000_000_000n });
    const walletBigger = view(entry({ holder: "solana-rome", address: "0xrome", amount: "3000000000" }), entry({ networkId: null, chain: "Solana", holder: "solana", address: SOL, amount: "4000000000" }));
    expect(sendBalance(walletBigger, onSolana, both)).toEqual({ kind: "amount", value: 4_000_000_000n });
  });
  it("5 at the Rome address and 0 in the wallet: the amount check says ok for 1, and MAX fills 5", () => {
    const atRome = view(entry({ holder: "solana-rome", address: "0xrome", amount: "5000000000" }), entry({ networkId: null, chain: "Solana", holder: "solana", address: SOL, amount: "0" }));
    const balance = spendable(sendBalance(atRome, onSolana, both));
    expect(balance).toBe(5_000_000_000n);
    expect(checkAmount("1", token, balance).kind).toBe("ok");
    expect(maxText(balance as bigint, 9, false, null)).toBe("5");
  });
  it("3 at the Rome address and 4 in the wallet: MAX fills 4", () => {
    const v = view(entry({ holder: "solana-rome", address: "0xrome", amount: "3000000000" }), entry({ networkId: null, chain: "Solana", holder: "solana", address: SOL, amount: "4000000000" }));
    expect(maxText(spendable(sendBalance(v, onSolana, both)) as bigint, 9, false, null)).toBe("4");
  });
  it("a Rome address with no entry counts as 0, and a failed read of either holder is unavailable", () => {
    expect(sendBalance(view(entry({ networkId: null, chain: "Solana", holder: "solana", address: SOL, amount: "4" })), onSolana, both)).toEqual({ kind: "amount", value: 4n });
    const down = view(entry({ holder: "solana-rome", address: "0xrome", amount: null, error: "unavailable" }), entry({ networkId: null, chain: "Solana", holder: "solana", address: SOL, amount: "4" }));
    expect(sendBalance(down, onSolana, both)).toEqual({ kind: "unavailable" });
  });
  it("an EVM wallet on Rome uses holder evm at Rome's network", () => {
    expect(sendBalance(answer, onRome, both)).toEqual({ kind: "amount", value: 1_500_000_000n });
  });
  it("an EVM wallet on Sepolia uses holder evm at network 0", () => {
    expect(sendBalance(answer, onSepolia, both)).toEqual({ kind: "amount", value: 700_000_000n });
  });
  it("is nothing for a side whose signing wallet is not connected, or before the answer", () => {
    expect(sendBalance(answer, onSolana, { evm: EVM, solana: null })).toBeNull();
    expect(sendBalance(answer, onSepolia, { evm: null, solana: SOL })).toBeNull();
    expect(sendBalance(null, onSepolia, both)).toBeNull();
  });
});

describe("sendBalance: wrapped SOL from a Solana wallet also counts the wallet's own SOL (on the wallet side only)", () => {
  const wsol = { ...token, decimals: 9 };
  const both: Wallets = { evm: EVM, solana: SOL };
  const own = (value: bigint | null, wanted = true) => ({ wallet: SOL, wanted, value });
  const wallet = (amount: string, atRome = "0") => view(entry({ holder: "solana-rome", address: "0xrome", amount: atRome }), entry({ networkId: null, chain: "Solana", holder: "solana", address: SOL, amount }));
  it("a wallet with only native SOL (wrapped-SOL account 0) can send wrapped SOL", () => {
    const usable = spendable(sendBalance(wallet("0"), onSolana, both, own(40_000_000n)));
    expect(usable).toBe(40_000_000n);
    expect(checkAmount("0.001", wsol, usable).kind).toBe("ok");
    // Without it the same wallet would read as over.
    expect(checkAmount("0.001", wsol, spendable(sendBalance(wallet("0"), onSolana, both, own(40_000_000n, false)))).kind).toBe("over");
  });
  it("adds to what the token account holds", () => {
    expect(spendable(sendBalance(wallet("2500000000"), onSolana, both, own(40_000_000n)))).toBe(2_540_000_000n);
  });
  it("is added to the wallet side only, then compared with the Rome address, never summed with it", () => {
    expect(spendable(sendBalance(wallet("2500000000", "9000000000"), onSolana, both, own(40_000_000n)))).toBe(9_000_000_000n);
    expect(spendable(sendBalance(wallet("2500000000", "2530000000"), onSolana, both, own(40_000_000n)))).toBe(2_540_000_000n);
  });
  it("is not known until the wallet's SOL is read, and never when a holder amount is not known", () => {
    expect(sendBalance(wallet("1"), onSolana, both, own(null))).toBeNull();
    const down = view(entry({ networkId: null, chain: "Solana", holder: "solana", address: SOL, amount: null, error: "unavailable" }));
    expect(sendBalance(down, onSolana, both, own(5n))).toEqual({ kind: "unavailable" });
    expect(sendBalance(null, onSolana, both, own(5n))).toBeNull();
  });
  it("leaves any other token or wallet alone", () => {
    expect(spendable(sendBalance(wallet("7"), onSolana, both, own(5n, false)))).toBe(7n);
    expect(spendable(sendBalance(wallet("7"), onSolana, both, own(null, false)))).toBe(7n);
  });
});

describe("MAX", () => {
  it("fills the whole balance of a token, with every decimal", () => {
    expect(maxText(2_500_000_001n, 9, false, null)).toBe("2.500000001");
    expect(maxText(2_500_000_000n, 9, false, "123")).toBe("2.5");
  });
  it("leaves the quote's gas aside for the chain's own coin", () => {
    expect(maxText(1_000_000_000_000_000_000n, 18, true, "250000000000000000")).toBe("0.75");
    expect(maxText(100n, 18, true, "250")).toBe("0");
  });
  it("offers no MAX for the chain's own coin without a gas figure", () => {
    expect(maxText(1n, 18, true, null)).toBeNull();
    expect(maxText(1n, 18, true, undefined)).toBeNull();
    expect(maxText(1n, 18, true, "abc")).toBeNull();
  });
  it("knows the live ETH entry: the Rome wrapper's address with a zero origin token", () => {
    const eth = { ...token, address: "0x6855000000000000000000000000000000008558", originToken: `0x${"00".repeat(20)}`, originNetwork: 0, decimals: 18, symbol: "ETH" };
    expect(isOwnCoin(eth, onSepolia)).toBe(true);
    expect(isOwnCoin(eth, onRome)).toBe(false);
    expect(isOwnCoin({ ...eth, originToken: "0x1111111111111111111111111111111111111111" }, onSepolia)).toBe(false);
    expect(isOwnCoin({ ...eth, originToken: "nope" }, onSepolia)).toBe(false);
  });
  it("knows the coin by the zero address, on a chain other than Rome", () => {
    const eth = { ...token, address: `0x${"00".repeat(20)}`, decimals: 18, symbol: "ETH" };
    expect(isOwnCoin(eth, onSepolia)).toBe(true);
    expect(isOwnCoin(eth, onRome)).toBe(false);
    expect(isOwnCoin(token, onSepolia)).toBe(false);
    expect(isOwnCoin(null, onSepolia)).toBe(false);
  });
});

describe("the chain's own coin is decided on the sending chain", () => {
  const ZERO = `0x${"00".repeat(20)}`;
  const xlayer: Side = { kind: "other", chain: { ...sepolia, networkId: 3, name: "X Layer", nativeSymbol: "OKB" } };
  const OKB_ON_ETH = `0x${"75".repeat(20)}`;
  // Live: OKB is an ERC-20 on Ethereum (its origin) and the gas coin on X Layer, where its address is the zero address.
  const okb = { ...token, address: "0x6855000000000000000000000000000000008558", originToken: OKB_ON_ETH, originNetwork: 0, decimals: 18, symbol: "OKB", evm: { "0": OKB_ON_ETH, "3": ZERO } };
  const ethOnXLayer = { ...token, address: "0x6855000000000000000000000000000000008559", originToken: ZERO, originNetwork: 0, decimals: 18, symbol: "ETH", evm: { "0": ZERO, "3": "0x5a77f1443d16ee5761d310e38b62f77f726bc71c" } };
  it("takes OKB on X Layer as the coin, though its origin token is a contract address", () => {
    expect(isOwnCoin(okb, xlayer)).toBe(true);
  });
  it("does not take OKB on Ethereum as the coin: there it is an ERC-20 at its own address", () => {
    expect(isOwnCoin(okb, onSepolia)).toBe(false);
  });
  it("does not take ETH on X Layer as the coin, though its origin token is the zero address", () => {
    expect(isOwnCoin(ethOnXLayer, xlayer)).toBe(false);
    expect(isOwnCoin(ethOnXLayer, onSepolia)).toBe(true);
  });
  it("leaves nothing for gas when Max meets OKB on X Layer, and offers no Max without a gas figure", () => {
    expect(maxText(2_000_000_000_000_000_000n, 18, isOwnCoin(okb, xlayer), "300000000000000000")).toBe("1.7");
    expect(maxText(2_000_000_000_000_000_000n, 18, isOwnCoin(okb, xlayer), undefined)).toBeNull();
  });
  it("keeps the coin when the API lists no address for the sending chain (Katana: network 20, coin ETH)", () => {
    const katana: Side = { kind: "other", chain: { ...sepolia, networkId: 20, name: "Katana", nativeSymbol: "ETH" } };
    const eth = { ...token, address: "0x6855000000000000000000000000000000008559", originToken: ZERO, originNetwork: 0, decimals: 18, symbol: "ETH" };
    expect(isOwnCoin(eth, katana)).toBe(true);
    expect(isOwnCoin({ ...eth, evm: { "0": ZERO } }, katana)).toBe(true);
    expect(isOwnCoin({ ...eth, evm: { "0": ZERO, "20": ZERO } }, katana)).toBe(true);
    expect(maxText(2_000_000_000_000_000_000n, 18, isOwnCoin(eth, katana), undefined)).toBeNull();
  });
  it("does not read an empty address as the zero address", () => {
    expect(isOwnCoin({ ...okb, evm: { "3": "" }, originNetwork: 0 }, xlayer)).toBe(false);
    expect(isOwnCoin({ ...okb, evm: { "3": null }, originNetwork: 0 }, xlayer)).toBe(false);
  });
});

describe("the fee a quote names", () => {
  it("reads a digit string, and says nothing for a quote that names none, so the last fee named is kept", () => {
    expect(feeOfQuote({ fee: { lamports: "200000" } })).toBe(200000n);
    expect(feeOfQuote({ fee: { lamports: "0" } })).toBe(0n);
    for (const q of [{ fee: null }, {}, { fee: { lamports: "" } }, { fee: { lamports: "1e5" } }]) expect(feeOfQuote(q)).toBeNull();
  });
});

describe("the wallet's own SOL less the bridge fee", () => {
  it("keeps the fee back, never below zero", () => {
    expect(lessFee(1_000_000_000n, 200_000n)).toBe(999_800_000n);
    expect(lessFee(100n, 200_000n)).toBe(0n);
    expect(lessFee(5n, 0n)).toBe(5n);
  });
});

describe("loadBalances", () => {
  it("asks for the token and each connected wallet, fresh", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 }));
    await loadBalances(token.address, { evm: EVM, solana: SOL }, f as never);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    const q = new URL(url, "http://x");
    expect(q.pathname).toBe("/v1/balances");
    expect(Object.fromEntries(q.searchParams)).toEqual({ token: token.address, evm: EVM, solana: SOL });
    expect(init.cache).toBe("no-store");
    await loadBalances(token.address, { evm: EVM, solana: null }, f as never);
    expect([...new URL((f.mock.calls[1] as unknown as [string])[0], "http://x").searchParams.keys()]).toEqual(["token", "evm"]);
  });
  it("refuses an answer that is not balances", async () => {
    const f = vi.fn(async () => new Response("{}", { status: 200 }));
    await expect(loadBalances(token.address, { evm: EVM, solana: null }, f as never)).rejects.toThrow();
  });
});

describe("watchBalances: one request per selection", () => {
  it("asks once for the token and wallets, and hands the answer on", async () => {
    const read = vi.fn(async () => answer);
    const set = vi.fn();
    watchBalances(token, { evm: EVM, solana: SOL }, set, read);
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(token.address, { evm: EVM, solana: SOL });
    expect(set).toHaveBeenCalledWith(answer);
  });
  it("asks nothing with no wallet connected or no token", () => {
    const read = vi.fn(async () => answer);
    watchBalances(token, { evm: null, solana: null }, vi.fn(), read);
    watchBalances(null, { evm: EVM, solana: null }, vi.fn(), read);
    expect(read).not.toHaveBeenCalled();
  });
  it("drops an answer that arrives after the selection changed, and a failed read gives none", async () => {
    let done: (v: BalancesView) => void = () => {};
    const set = vi.fn();
    const cancel = watchBalances(token, { evm: EVM, solana: null }, set, () => new Promise((r) => { done = r; }));
    cancel();
    done(answer);
    await Promise.resolve();
    expect(set).not.toHaveBeenCalled();
    const failed = vi.fn();
    watchBalances(token, { evm: EVM, solana: null }, failed, async () => { throw new Error("down"); });
    await new Promise((r) => setTimeout(r, 0));
    expect(failed).not.toHaveBeenCalled();
  });
  it("reads once more after the API's 10 s cache when asked (after a send or claim), with one timer and no polling", async () => {
    vi.useFakeTimers();
    try {
      const read = vi.fn(async () => answer);
      const set = vi.fn();
      watchBalances(token, { evm: EVM, solana: null }, set, read, AFTER_CACHE_MS);
      expect(read).toHaveBeenCalledTimes(1);
      expect(AFTER_CACHE_MS).toBeGreaterThan(10_000);
      await vi.advanceTimersByTimeAsync(AFTER_CACHE_MS - 1);
      expect(read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(read).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(10 * AFTER_CACHE_MS);
      expect(read).toHaveBeenCalledTimes(2);
      expect(set).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it("makes no second read without it, and cancelling drops the second read", async () => {
    vi.useFakeTimers();
    try {
      const read = vi.fn(async () => answer);
      watchBalances(token, { evm: EVM, solana: null }, vi.fn(), read);
      const cancel = watchBalances(token, { evm: EVM, solana: null }, vi.fn(), read, AFTER_CACHE_MS);
      cancel();
      await vi.advanceTimersByTimeAsync(5 * AFTER_CACHE_MS);
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
