// Tests of the Unverified tag, the look-alike line, the claim cost and network fee, the other-wallet line, Show more, the info button, the way back and the connect label.
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NewScreens } from "./NewScreens";
import { describe, expect, it, vi } from "vitest";
import type { ChainView, QuoteView, TokenEntry, TransferView } from "../app/api";
import { claimShort, costText } from "./model";
import { Flight } from "./Flight";
import { NewLists } from "./Lists";
import { TokenPicker, type TokenPickerProps } from "./TokenPicker";
import { entryOfTransfer, foldSymbol, lookOf, lookOfTransfer } from "./lookalike";
import { followed, listed, transfer } from "../status/fixtures";

const noop = () => {};
const plain = (h: string): string => h.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const chain = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const chains = [chain({ networkId: 1, name: "Rome Hadrian", kind: "rome", chainId: 100 }), chain({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", chainId: 11155111 })];
const token = (o: Partial<TokenEntry> & Pick<TokenEntry, "symbol" | "address">): TokenEntry => ({ mint: `Mint${o.address}`, name: o.symbol, decimals: 6, ...o });
const real = token({ symbol: "USDT", address: "0xaa", verified: true });
const fake = token({ symbol: "ＵＳＤＴ", address: "0xbb" });
const held = (...t: TokenEntry[]): TokenEntry[] => t;
const tokens = held(real, fake);

describe("the look of a symbol", () => {
  it("folds full-width and mixed case to one form", () => {
    expect(foldSymbol("ＵＳＤＴ")).toBe("usdt");
    expect(foldSymbol("UsDt")).toBe("usdt");
    expect(foldSymbol("ﬁ")).toBe("fi");
  });
  it("tags an unverified token, and names the verified one its symbol folds to", () => {
    expect(lookOf(tokens, true, fake, fake.symbol)).toEqual({ unverified: true, lookalike: "USDT" });
    expect(lookOf(tokens, true, token({ symbol: "usdt", address: "0xcc" }), "usdt")).toEqual({ unverified: true, lookalike: "USDT" });
  });
  it("tags a token the list does not hold, and says nothing for a different symbol", () => {
    expect(lookOf(tokens, true, undefined, "DAI")).toEqual({ unverified: true, lookalike: null });
  });
  it("says nothing for a verified token (not even against itself), for a legacy row, with details off, or before the list is read", () => {
    expect(lookOf(tokens, true, real, "USDT")).toEqual({ unverified: false, lookalike: null });
    expect(lookOf(tokens, true, { ...fake, legacy: true }, "USDT").unverified).toBe(false);
    expect(lookOf(tokens, false, fake, "USDT").unverified).toBe(false);
    expect(lookOf(null, true, undefined, "USDT").unverified).toBe(false);
  });
  it("finds a transfer's token by where it was born or by its Rome address", () => {
    const foreign = token({ symbol: "DAI", address: "0xdd", originNetwork: 0, originToken: "0xABC" });
    expect(entryOfTransfer([foreign], transfer("sent", { token: { symbol: "DAI", decimals: 6, originNetwork: 0, address: "0xabc" } }))).toBe(foreign);
    expect(entryOfTransfer([foreign], transfer("sent", { token: { symbol: "DAI", decimals: 6, address: "0xDD" } }))).toBe(foreign);
    expect(lookOfTransfer(tokens, true, transfer("sent", { token: { symbol: "USDT", decimals: 6, address: "0xbb" } })).lookalike).toBe("USDT");
  });
});

describe("a chain coin is never unverified", () => {
  const ZERO = "0x0000000000000000000000000000000000000000";
  const coin = (o: Partial<TransferView> = {}) => transfer("sent", { token: { symbol: "ETH", decimals: 18, address: ZERO }, ...o });
  it("treats the zero address, as a transfer's token or as a listed token's origin, as verified", () => {
    expect(lookOfTransfer(tokens, true, coin())).toEqual({ unverified: false, lookalike: null });
    expect(lookOfTransfer(tokens, true, coin({ token: { symbol: "ETH", decimals: 18, address: ZERO, originNetwork: 0 } }))).toEqual({ unverified: false, lookalike: null });
    const held = token({ symbol: "ETH", address: "0xee", originNetwork: 0, originToken: ZERO });
    expect(lookOf([real, held], true, held, "ETH")).toEqual({ unverified: false, lookalike: null });
    expect(lookOf([real, token({ symbol: "ETH", address: ZERO })], true, token({ symbol: "ETH", address: ZERO }), "ETH").unverified).toBe(false);
  });
  it("hands back a verified entry for it, and a token with another address is still unverified", () => {
    expect(entryOfTransfer(tokens, coin())?.verified).toBe(true);
    expect(entryOfTransfer(null, coin())?.verified).toBe(true);
    expect(lookOfTransfer(tokens, true, transfer("sent", { token: { symbol: "ETH", decimals: 18, address: "0xcc" } })).unverified).toBe(true);
  });
  it("shows no Unverified tag on a chain coin's Arriving screen", () => {
    const out = plain(renderToStaticMarkup(<Flight state={{ id: "x", transfer: coin({ amount: "1000000000000000000" }), problem: null }} chains={chains} tokens={tokens} details wallets={{ evm: null, solana: null }} />));
    expect(out).not.toContain("Unverified");
  });
});

describe("where the tag shows", () => {
  const stranger = transfer("settled", { id: "x", token: { symbol: "USDT", decimals: 6, address: "0xbb" }, amount: "5000000" });
  const lists = (tab: "claim" | "activity") => renderToStaticMarkup(<NewLists tab={tab} history={listed(["ready_to_claim"], { token: { symbol: "USDT", decimals: 6, address: "0xbb" }, amount: "5000000" })} chains={chains} tokens={tokens} details open activeId={null} onOpen={noop} />);
  it("tags the Claim and Activity rows of an unverified token", () => {
    for (const tab of ["claim", "activity"] as const) {
      expect(plain(lists(tab))).toContain("Unverified");
      expect(plain(lists(tab))).toContain("Not the verified USDT.");
    }
  });
  it("leaves a verified token's row and a details-off list as they were", () => {
    const ok = renderToStaticMarkup(<NewLists tab="activity" history={listed(["settled"], { token: { symbol: "USDT", decimals: 6, address: "0xaa" } })} chains={chains} tokens={tokens} details open activeId={null} onOpen={noop} />);
    expect(ok).not.toContain("Unverified");
    const off = renderToStaticMarkup(<NewLists tab="activity" history={listed(["settled"], { token: { symbol: "USDT", decimals: 6, address: "0xbb" } })} chains={chains} tokens={tokens} open activeId={null} onOpen={noop} />);
    expect(off).not.toContain("Unverified");
  });
  it("tags the Flight view", () => {
    const out = renderToStaticMarkup(<Flight state={{ id: "x", transfer: stranger, problem: null }} chains={chains} tokens={tokens} details wallets={{ evm: null, solana: null }} />);
    expect(plain(out)).toContain("Unverified");
    expect(plain(out)).toContain("Not the verified USDT.");
  });
  it("keeps About at the end of a picker row, and tags no verified row", () => {
    const out = renderToStaticMarkup(<TokenPicker {...({
      title: "Send from.", side: { kind: "solana" }, romeSide: "solana", onRomeSide: noop, chains, onOther: noop, tokens, mint: real.mint, onMint: noop,
      solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null,
      ethereumChainId: 11155111, onUseNew: noop, onAddToken: noop, onClose: noop, details: true,
    } as TokenPickerProps)} />);
    // The verified row has no tag; About is a button in the row's end span, not in the grey line.
    expect(out).not.toContain("Unverified");
    expect(out).toMatch(/<span class="sg-end">[\s\S]*?<button type="button" class="sg-info" aria-label="About USDT">/);
    expect(out).not.toMatch(/<small>[^]*?class="sg-info"[^]*?<\/small>/);
  });
});

describe("the claim cost and the network fee", () => {
  it("writes a cost line by the guide's number rules, in the chain's own decimals", () => {
    expect(costText({ cost: "1200000000000000", symbol: "ETH" }, 18)).toBe("≈ 0.0012 ETH");
    expect(costText({ cost: "1", symbol: "USDC" }, 18)).toBe("≈ <0.000001 USDC");
    expect(costText({ cost: "2500000", symbol: null }, 6, "USDC")).toBe("≈ 2.5 USDC");
    expect(costText(null, 18)).toBeNull();
    expect(costText({ cost: "x", symbol: "ETH" }, 18)).toBeNull();
  });
  it("says the wallet is short only when its balance is below the cost", () => {
    const cost = { cost: "1000" };
    expect(claimShort(999n, cost, "Rome Hadrian", "≈ 0.1 USDC")).toBe("Not enough gas on Rome Hadrian to claim: it needs ≈ 0.1 USDC.");
    expect(claimShort(1000n, cost, "Rome Hadrian", "≈ 0.1 USDC")).toBeNull();
    expect(claimShort(null, cost, "Rome Hadrian", null)).toBeNull();
    expect(claimShort(5n, null, "Rome Hadrian", null)).toBeNull();
  });
  const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
  const cards: ChainView[] = [
    chain({ networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } }),
    chain({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", chainId: 11155111 }),
  ];
  const quote = (over: Partial<QuoteView>): QuoteView => ({
    direction: "in", amount: "1500000", token: { address: "0xaa", symbol: "USDT", decimals: 6, originNetwork: 0, originToken: "0xaa" },
    source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Test Chain" }, sourceGas: { gasUnits: 90000, cost: "1200000000000000", symbol: "ETH", mechanism: "bridgeAsset" },
    claimCost: { gasUnits: 200000, cost: "2500000000000000000", symbol: "USDC" }, unavailable: {}, steps: null, etaSeconds: 1080, stale: false, ...over,
  });
  const screen = (q: QuoteView, wallets: { evm: string | null; solana: string | null } = { evm: EVM, solana: null }) => renderToStaticMarkup(<NewScreens {...({
    tab: "bridge", chains: cards, tokens: held(real), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets, custom: null, evmChainId: 11155111,
    ethereumChainId: 11155111, romeChainId: 100, direction: "toRome", romeSide: "rome", otherId: 0, mint: real.mint, amount: "1.5", balance: 5_000_000n,
    quote: { kind: "ready", quote: q, amount: "1.5", symbol: "USDT" }, error: null, busy: false, onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop, detailsOpen: true,
  } as unknown as ComponentProps<typeof NewScreens>)} />);
  it("shows the Claim on Rome row and the network fee for an EVM wallet bridging into Rome", () => {
    const out = screen(quote({}));
    expect(out).toContain('<dt>Claim on Rome Test Chain</dt><dd class="txt">≈ 2.5 USDC, from your wallet</dd>');
    expect(out).toContain('<dt>Network fee</dt><dd class="txt">≈ 0.0012 ETH, from your wallet</dd>');
    expect(plain(out)).toContain("then claim");
  });
  it("says only 'from your wallet' when the quote names no cost", () => {
    const out = screen(quote({ claimCost: null, sourceGas: null }));
    expect(out).toContain('<dt>Claim on Rome Test Chain</dt><dd class="txt">From your wallet</dd>');
    expect(out).toContain('<dt>Network fee</dt><dd class="txt">From your wallet</dd>');
  });
  it("says the network fee is not known when the quote says it could not price the send", () => {
    const out = screen(quote({ sourceGas: null, unavailable: { sourceGas: "bridge service answered 404" } }));
    expect(out).toContain('<dt>Network fee</dt><dd class="txt">Not known</dd>');
    expect(out).not.toContain("bridge service answered");
  });
  it("has no Claim on Rome row without an EVM wallet to claim with", () => {
    expect(screen(quote({}), { evm: null, solana: null })).not.toContain("<dt>Claim on Rome Test Chain</dt>");
  });
  it("has the quote's claim cost typed", () => {
    const q = { claimCost: { gasUnits: 1, cost: "1", symbol: "USDC" } } as Pick<QuoteView, "claimCost">;
    expect(q.claimCost?.cost).toBe("1");
  });
});

describe("the other-wallet line and Show more", () => {
  it("says it under an empty list, with a button while a kind of wallet is missing", () => {
    const empty = (canConnect: boolean) => renderToStaticMarkup(<NewLists tab="claim" history={{ kind: "ready", transfers: [], partial: false }} chains={chains} open activeId={null} onOpen={noop} canConnect={canConnect} />);
    expect(plain(empty(true))).toContain("Sent from or to another wallet? Connect it too.");
    expect(empty(true)).toContain('<button type="button" class="sg-ilink">Connect it too.</button>');
    expect(plain(empty(false))).toContain("Sent from or to another wallet? Connect it too.");
    expect(empty(false)).not.toContain("Connect it too.</button>");
  });
  const rows = listed(["settled"]);
  it("shows Show more only when the list goes on, and says when a page could not be read", () => {
    const view = (state: "idle" | "loading" | "failed", has = true) => renderToStaticMarkup(<NewLists tab="activity" history={rows} chains={chains} open activeId={null} onOpen={noop} more={{ has, state, onMore: vi.fn() }} />);
    expect(plain(view("idle"))).toContain("Show more");
    expect(view("idle", false)).not.toContain("Show more");
    expect(plain(view("loading"))).toContain("Loading…");
    expect(view("loading")).toContain("disabled");
    expect(plain(view("failed"))).toContain("Could not load more transfers.");
    expect(plain(view("failed"))).toContain("Try again");
  });
});

describe("the Arriving screen says the person need not wait", () => {
  const view = (state: Parameters<typeof Flight>[0]["state"], onActivity?: () => void) => renderToStaticMarkup(<Flight state={state} chains={chains} wallets={{ evm: null, solana: null }} onClose={noop} onActivity={onActivity} />);
  it("says it, with Activity as a link to the Activity tab, while the transfer is not done", () => {
    for (const status of ["sent", "settled", "ready_to_claim"] as const) {
      const out = view(followed(status));
      expect(plain(out).replace(/ \./g, "."), status).toContain("You can leave this page. This transfer stays in Activity.");
      expect(out, status).toMatch(/<a[^>]*href="\/\?tab=activity"[^>]*>Activity<\/a>/);
      expect(plain(out), status).toContain("Back to Bridge");
    }
  });
  it("leaves it out once the transfer is done, and keeps New transfer", () => {
    const out = plain(view(followed("received", { direction: "in", toSolanaWallet: true })));
    expect(out).not.toContain("You can leave this page");
    expect(out).toContain("New transfer");
  });
});

describe("the way back and the connect label", () => {
  const flight = (state: Parameters<typeof Flight>[0]["state"]) => plain(renderToStaticMarkup(<Flight state={state} chains={chains} wallets={{ evm: null, solana: null }} onClose={noop} />));
  it("always offers Back to Bridge: loading, in flight and not found", () => {
    expect(flight({ id: "x", transfer: null, problem: null })).toContain("Back to Bridge");
    expect(flight({ id: "x", transfer: null, problem: "missing" })).toContain("No transfer has this ID. Check the link or find it in Activity. Back to Bridge");
    expect(flight(followed("settled"))).toContain("Back to Bridge");
  });
  it("offers New transfer once it has arrived", () => {
    const out = flight(followed("received", { direction: "in", toSolanaWallet: true }));
    expect(out).toContain("New transfer");
    expect(out).not.toContain("Back to Bridge");
  });
  it("offers no way back where the view has no handler", () => {
    expect(plain(renderToStaticMarkup(<Flight state={followed("sent")} chains={chains} wallets={{ evm: null, solana: null }} />))).not.toContain("Back to Bridge");
  });
});
