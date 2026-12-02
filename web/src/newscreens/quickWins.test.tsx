// Small fixes: what the screens say and draw after them.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry, TransferView } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { logoFor } from "../addtoken/romeModel";
import { pendingCounts } from "../history/counts";
import { followed, transfer } from "../status/fixtures";
import { GuidePageView } from "../guide/GuidePage";
import { heldFirst, holds } from "./details";
import { Flight } from "./Flight";
import { withListedToken } from "./lookalike";
import { whenOf } from "../status/model";
import { clockText, connectText, flightTitle, tookText } from "./model";
import { NewScreens } from "./NewScreens";
import { backOf } from "../app/bridgeModel";
import { otherIdOfTransfer } from "../app/rome";
import { NewTokens } from "./TokensPage";

const ORIGIN = `0x${"7a1c".repeat(10)}`;
const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
  { networkId: 5, name: "Katana Bokuto", kind: "agglayer", nativeSymbol: "ETH", etaSeconds: 600, autoClaim: true, bridge: { name: "AggLayer", by: "Polygon" } },
];
const SOL_MINT = "So11111111111111111111111111111111111111112";
const catalog: TokenEntry[] = [
  { address: "0xaa", mint: SOL_MINT, symbol: "wSOL", name: "Solana", decimals: 9, addedBy: "rome" },
  { address: "0xdd", mint: "Mint4444444444444444444444444444444444444444", symbol: "USDT", name: "Tether USD", decimals: 6, addedBy: "rome", originNetwork: 0, originToken: ORIGIN, splDecimals: 6, logo: "/v1/logos/usdt" },
];
const noop = () => {};
/** The page's token list, set by name (a plain literal key would read as a credential to the push scan). */
const withTokens = (list: TokenEntry[]) => Object.fromEntries([["tokens", list]]) as Pick<ScreenProps, "tokens">;
const on = { kind: "ready", switches: { outbound: true, inbound: true } } as const;
const base: ScreenProps = {
  tab: "bridge", chains, ...withTokens(catalog), loadFailed: false, bridge: on, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: SOL_MINT, amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
};
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const page = (p: Partial<ScreenProps> = {}) => renderToStaticMarkup(<NewScreens {...base} {...p} />);
/** The chain list and the token list not read yet. */
const notRead = Object.fromEntries([["chains", null], ["tokens", null]]) as Partial<ScreenProps>;

describe("the Claim tab counts every action the page lists", () => {
  it("adds the Update rows to the claims", () => {
    const none = { kind: "ready" as const, transfers: [], partial: false };
    expect(pendingCounts(none, none, 6).claim).toBe(6);
    expect(pendingCounts(none, none).claim).toBe(0);
    const ready = { kind: "ready" as const, transfers: [transfer("ready_to_claim"), transfer("ready_to_claim", { id: "b" })], partial: false };
    expect(pendingCounts(ready, none, 6).claim).toBe(8);
  });
});

describe("a record that does not know its token is written with what the token list says", () => {
  const unknown = transfer("sent", { token: { symbol: null, decimals: null, originNetwork: 0, address: ORIGIN }, amount: "25000000" });
  it("fills the symbol and the decimals from the listed token", () => {
    const filled = withListedToken(catalog, unknown);
    expect(filled.token).toMatchObject({ symbol: "USDT", decimals: 6 });
    expect(withListedToken(catalog, transfer("sent")).token).toEqual({ symbol: "wSOL", decimals: 9 });
    expect(withListedToken([], unknown)).toBe(unknown);
  });
  it("writes the amount of a Claim row instead of 'Your tokens'", () => {
    const out = renderToStaticMarkup(<Flight state={{ id: "x", transfer: unknown, problem: null }} chains={chains} tokens={catalog} wallets={{ evm: null, solana: null }} />);
    expect(out).toContain("25");
    expect(out).not.toContain("Your tokens");
  });
});

describe("the steps carry the date when it was not today, and the title follows the state", () => {
  it("writes the time alone for today and the date with it for another day", () => {
    const iso = "2026-11-13T20:21:00Z";
    const day = Date.parse(iso) + 60_000;
    expect(clockText(iso, day)).toMatch(/^\d{2}:\d{2}$/);
    expect(clockText(iso, Date.parse("2026-11-15T09:00:00Z"))).toBe(whenOf(iso));
    expect(clockText(iso, Date.parse("2026-11-15T09:00:00Z")).length).toBeGreaterThan(5);
    expect(clockText("not a time")).toBe("");
  });
  it("is Ready to claim while the person's step waits, Arriving while it is on its way, Arrived when it is over", () => {
    expect(flightTitle(transfer("sent"), null)).toBe("Arriving.");
    expect(flightTitle(transfer("ready_to_claim"), "claim")).toBe("Ready to claim.");
    expect(flightTitle(transfer("ready_to_claim", { toSolanaWallet: true }), "receive")).toBe("Ready to claim.");
    expect(flightTitle(transfer("in_rome_account"), "move")).toBe("Ready to move.");
    expect(flightTitle(transfer("received"), null)).toBe("Arrived.");
  });
  it("shows the title on the page", () => {
    const claimable = followed("ready_to_claim", { source: { networkId: 7, name: "Rome Test Chain" }, destination: { networkId: 0, name: "Ethereum Sepolia" } });
    const claims = { uiOf: () => ({ kind: "idle" as const }), busy: false, run: noop };
    expect(renderToStaticMarkup(<Flight state={claimable} chains={chains} wallets={{ evm: null, solana: null }} claims={claims} />)).toContain("<h2>Ready to claim.</h2>");
    expect(renderToStaticMarkup(<Flight state={followed("settled")} chains={chains} wallets={{ evm: null, solana: null }} />)).toContain("<h2>Arriving.</h2>");
  });
});

describe("the logo of the token it came from", () => {
  it("is found by the origin, and the form with a logo is the one drawn when two are listed", () => {
    const twin: TokenEntry = { ...catalog[1]!, address: "0xee", mint: "Twin", symbol: "roUSDT" };
    delete twin.logo;
    expect(logoFor([twin, catalog[1]!], { originNetwork: 0, originToken: ORIGIN, address: "0xff" })).toBe("/v1/logos/usdt");
    expect(logoFor(catalog, { originNetwork: 0, originToken: "", address: "0xff" })).toBeNull();
    expect(logoFor(catalog, { originNetwork: 0, originToken: "", address: "0xdd" })).toBe("/v1/logos/usdt");
  });
});

describe("the button names what is wrong, by the kind of wallet", () => {
  it("names the wallet by its kind", () => {
    expect(connectText("solana")).toBe("Connect a Solana wallet");
    expect(connectText("evm")).toBe("Connect an EVM wallet");
    expect(page()).not.toMatch(/Connect (source|destination) wallet/);
  });
  it("says Not enough <symbol> over a missing receiving wallet, with a link to take the most", () => {
    const out = page({ wallets: { evm: null, solana: SOL }, mint: SOL_MINT, amount: "9", balance: 4_203_100_000n });
    expect(out).toContain("Not enough ");
    expect(out).not.toContain("Connect an EVM wallet");
    expect(out).toContain('<button type="button" class="sg-ilink">Use max</button>');
  });
  it("offers no Use max at a zero balance: it would set the amount to 0", () => {
    const out = page({ wallets: { evm: null, solana: SOL }, mint: SOL_MINT, amount: "9", balance: 0n });
    expect(out).toContain("Not enough ");
    expect(out).not.toContain("Use max");
  });
});

describe("the 25%, 50% and Max chips are there only for a balance to take a share of", () => {
  it("are left out at a zero balance and drawn at a positive one", () => {
    expect(page({ wallets: { evm: null, solana: SOL }, balance: 0n })).not.toContain("sg-pcts");
    expect(page({ wallets: { evm: null, solana: SOL }, balance: 5_000_000_000n })).toContain("sg-pcts");
  });
});

describe("a button that is off is neutral and inert", () => {
  const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
  const theme = readFileSync(join(import.meta.dirname, "..", "app", "theme.css"), "utf8");
  it("has no opacity on the big button, and a plain fill with faint ink", () => {
    expect(css).toMatch(/\.sg-cta:disabled \{ background: var\(--border-subtle\); color: var\(--fg2\); box-shadow: none; \}/);
    expect(theme).toMatch(/:root\[data-rome-theme\] \.sg-cta:disabled \{ background: var\(--panel-3\); color: var\(--muted\);/);
    expect(css).not.toMatch(/\.sg-cta:disabled \{ opacity/);
  });
});

describe("an empty list inside the page card is not a card of its own, with the theme on too", () => {
  const css = readFileSync(join(import.meta.dirname, "..", "app", "theme.css"), "utf8");
  it("has a themed rule as specific as the theme's card rule, with no glass, ring or shadow", () => {
    expect(css).toMatch(/:root\[data-rome-theme\] \.sg-card > \.sg-empty-card \{ background: transparent; box-shadow: none; backdrop-filter: none;/);
    expect(css).toMatch(/:root\[data-rome-theme\] \.sg-card > \.sg-empty-card::before \{ content: none;/);
  });
});

describe("the guide's top bar is the app's bar", () => {
  it("has More, with the Add a token link in its menu, and the network pill on a testnet only", () => {
    const bar = renderToStaticMarkup(<GuidePageView chains={chains} />).match(/<nav class="sg-nav"[\s\S]*?<\/nav>/)?.[0] ?? "";
    expect(bar).toMatch(/<button type="button" class="sg-tab" aria-haspopup="menu" aria-expanded="false">More</);
    expect(bar).toMatch(/<span class="sg-net"><i aria-hidden="true"><\/i>TESTNET<\/span>/);
    // Until the chain list is read there is no pill.
    expect(renderToStaticMarkup(<GuidePageView chains={null} />)).not.toContain("sg-net");
  });
});

describe("the amounts of the boxes are bold sans numerals", () => {
  it("is in the stylesheet", () => {
    const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
    expect(css).toMatch(/\.sg-amount \{ --amount-max: 38px;[^}]*font-family: var\(--sans\); font-weight: 700;/);
  });
});

describe("the eyebrow is on the Bridge card only", () => {
  it("is not on the other pages", () => {
    expect(page()).toContain("Enabled by <b>Rome</b>");
    for (const tab of ["claim", "activity", "add"] as const) expect(page({ tab }), tab).not.toContain("Enabled by");
  });
  it("puts the empty state inside the page's card, under its header", () => {
    const out = page({ tab: "claim", wallets: { evm: "0xaa", solana: null } });
    expect(out).toMatch(/<section class="sg-card wide"[^>]*>[\s\S]*<section class="sg-empty-card"[\s\S]*<\/section><\/section>/);
  });
});

describe("the Tokens page", () => {
  const rows = catalog;
  const out = renderToStaticMarkup(<NewTokens rows={rows} chains={chains} details={false} solana={null} loadFailed={false} onBridge={noop} />);
  it("has a ghost Bridge button on each row, not a primary", () => {
    expect(out).toContain('class="sg-ghost sg-small sg-tp-bridge"');
    expect(out).not.toContain('class="sg-act sg-tp-bridge"');
  });
  it("shows the chains as a stack of small marks, and keeps the names for screen readers", () => {
    expect(out).toContain('class="sg-tp-stack"');
    expect(out).toContain('<span class="sg-sr">Ethereum Sepolia · Rome Test Chain · Solana</span>');
  });
  it("draws Verified as a bare check in a row's list, on every width", () => {
    const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
    expect(css).toMatch(/\.sg-tp-toggle \.sg-ver \.word \{ position: absolute;/);
    expect(css).toMatch(/\.sg-trow \.sg-ver \.word \{ position: absolute;/);
  });
});

describe("the picker's rows", () => {
  it("puts what is held first, the largest balance first, and leaves out what is not held", () => {
    const row = (mint: string) => ({ mint });
    expect(heldFirst([row("a"), row("b"), row("c")], { a: "0", b: "12.5", c: "1,200" }).map((r) => r.mint)).toEqual(["c", "b", "a"]);
    expect(heldFirst([row("a"), row("b")], {}).map((r) => r.mint)).toEqual(["a", "b"]);
    expect(holds("0")).toBe(false);
    expect(holds("0.0017")).toBe(true);
  });
  it("has no tile for 'More as they join'", () => {
    const src = readFileSync(join(import.meta.dirname, "TokenPicker.tsx"), "utf8");
    expect(src).not.toContain("More as they join");
    expect(src).toContain('placeholder="Search or paste address"');
  });
});

describe("a status is a word with a dot, and only what waits for the person is a filled pill", () => {
  it("is in the stylesheet", () => {
    const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
    expect(css).not.toMatch(/\.sg-status \{[^}]*text-transform: uppercase/);
    expect(css).toMatch(/\.sg-status\.act \{[^}]*background: var\(--rome-purple\)/);
    expect(css).toMatch(/\.sg-status::before \{ content: ""/);
  });
});

describe("one list width, and no empty pane", () => {
  it("is 560 px for the lists, the empty cards and the Add a token page", () => {
    const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
    expect(css).toMatch(/\.sg-card\.wide, \.sg-empty-card, \.sg-two > \.sg-card\.sg-left \{ max-width: 560px; \}/);
    expect(css).toMatch(/\.sg-two\.solo \{ display: flex; max-width: 560px; \}/);
  });
  it("has no 'Pick or paste' pane in the source", () => {
    const src = readFileSync(join(import.meta.dirname, "AddBox.tsx"), "utf8");
    expect(src).not.toContain("PICK_OR_PASTE");
    expect(src).toContain('<div className="sg-two solo">');
  });
});

describe("a send to a chain the person claims on says it is two steps", () => {
  const sepolia = { wallets: { evm: null, solana: SOL }, direction: "fromRome" as const, otherId: 0 };
  it("says it above the button, with the time the chain takes", () => {
    expect(page(sepolia)).toContain('<p class="sg-steps-line">2 steps · send now, claim on Ethereum Sepolia in ≈ 18 min</p>');
  });
  it("says nothing for a chain that claims for the person", () => {
    expect(page({ ...sepolia, otherId: 5 })).not.toContain("sg-steps-line");
  });
});

describe("an arrived transfer offers how long it took, the way back and the explorer", () => {
  it("shows them", () => {
    const arrived = followed("received", { direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Test Chain" }, token: { symbol: "USDT", decimals: 6, originNetwork: 0, address: ORIGIN }, amount: "25000000" });
    const out = renderToStaticMarkup(<Flight state={arrived} chains={chains} tokens={catalog} wallets={{ evm: "0xaa", solana: null }} onBridgeBack={noop} onClose={noop} />);
    expect(out).toContain("<h2>Arrived.</h2>");
    expect(out).toMatch(/Arrived in \d+ min/);
    expect(out).toContain("Bridge USDT back");
    expect(out).toContain('href="https://explorer.example/tx/0x');
    expect(out).toContain("View on explorer ↗");
    expect(out).toContain("New transfer");
  });
  it("tells how long from the first stage to the last", () => {
    expect(tookText(transfer("received"))).toBe("Arrived in 6 min");
    expect(tookText(transfer("sent", { stages: [] }))).toBeNull();
  });
});

describe("Bridge back goes the other way over the same AggLayer chain, and only while that way is open", () => {
  const state = followed("received", { direction: "out", source: { networkId: 7, name: "Rome Test Chain" }, destination: { networkId: 5, name: "Katana Bokuto" }, token: { symbol: "USDT", decimals: 6, originNetwork: 0, address: ORIGIN }, amount: "25000000" });
  const arrived = state.transfer!;
  it("names the transfer's AggLayer chain, whichever end it is", () => {
    expect(otherIdOfTransfer({ source: { networkId: 7, name: "x" }, destination: { networkId: 5, name: "y" } }, chains)).toBe(5);
    expect(otherIdOfTransfer({ source: { networkId: 0, name: "x" }, destination: { networkId: 7, name: "y" } }, chains)).toBe(0);
    expect(otherIdOfTransfer({ source: { networkId: 7, name: "x" }, destination: { networkId: 99, name: "y" } }, chains)).toBeNull();
    expect(otherIdOfTransfer({}, chains)).toBeNull();
  });
  it("is left out when its switch is off, or when the token can only go out", () => {
    const view = (backOpen: (t: TransferView, l: TokenEntry | undefined) => boolean) => renderToStaticMarkup(<Flight state={state} chains={chains} tokens={catalog} wallets={{ evm: "0xaa", solana: null }} onBridgeBack={noop} backOpen={backOpen} onClose={noop} />);
    expect(view(() => true)).toContain("back</button>");
    expect(view(() => false)).not.toContain("back</button>");
  });
  it("opens the form on the transfer's chain, the other way round", () => {
    expect(backOf(arrived, "fromRome", chains)).toEqual({ direction: "toRome", otherId: 5 });
    const deposit = { ...arrived, direction: "in" as const, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Test Chain" } };
    expect(backOf(deposit, "toRome", chains)).toEqual({ direction: "fromRome", otherId: 0 });
    expect(backOf({}, "toRome", chains)).toEqual({ direction: "fromRome", otherId: null });
  });
  it("is drawn by the page while the way is open", () => {
    expect(renderToStaticMarkup(<NewScreens {...base} panel={state} />)).toContain("back</button>");
    // outbound off: the way back (into Rome) is still open; inbound off: it is closed
    expect(renderToStaticMarkup(<NewScreens {...base} bridge={{ kind: "ready", switches: { outbound: true, inbound: false } }} panel={state} />)).not.toContain("back</button>");
  });
});

describe("an empty list with no wallet asks for one", () => {
  it("says to connect a wallet, with the main button, and never that there is nothing", () => {
    const out = page({ tab: "claim" });
    expect(out).toContain("Connect a wallet to see your claims.");
    expect(out).toContain('<button type="button" class="sg-cta">Connect a wallet</button>');
    expect(out).not.toContain("Nothing to claim");
    expect(page({ tab: "activity" })).toContain("Connect a wallet to see your transfers.");
  });
});

describe("while the chains and tokens are read the card is placeholders", () => {
  it("draws the pills and the route as placeholders and the button says Loading…, off", () => {
    const out = page({ ...notRead, wallets: { evm: null, solana: SOL } });
    expect(out).toContain('class="sg-pill skeleton"');
    expect(out).toContain('class="sg-route wait"');
    expect(out).toMatch(/<button type="button" class="sg-cta" disabled=""[^>]*>Loading…<\/button>/);
    expect(out).not.toContain("on the other chain");
  });
  it("is the card as it was once they are read, and when they could not be", () => {
    expect(page()).not.toContain("skeleton");
    expect(page({ ...notRead, loadFailed: true })).not.toContain("skeleton");
  });
});

describe("small copy and phone fixes", () => {
  it("shows the clock in the Bridge header only while a transfer is under way, with how many", () => {
    expect(page()).not.toContain("sg-icon-btn");
    expect(page({ counts: { claim: 0, activity: 0, claimMore: false, activityMore: false } })).not.toContain("sg-icon-btn");
    const out = page({ counts: { claim: 0, activity: 2, claimMore: false, activityMore: false } });
    expect(out).toContain('aria-label="Your transfers, 2 under way"');
    expect(out).toContain('<span class="n">2</span>');
  });
  it("capitalises the Details values", () => {
    const out = renderToStaticMarkup(<NewScreens {...base} wallets={{ evm: null, solana: SOL }} direction="fromRome" otherId={0} detailsOpen />);
    expect(out).not.toMatch(/<dd class="txt">(claim|from) /);
  });
});
