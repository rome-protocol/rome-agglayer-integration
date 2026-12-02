import { buildView } from "../errors/view";
import type { RowId } from "../errors/rows";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChainView, QuoteView, TokenEntry } from "../app/api";
import type { QuoteState } from "../bridge/quote";
import { loadSwitches, loadTokenOrigin } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { createWalletController } from "../wallet/controller";
import { followed } from "../status/fixtures";
import { NewScreens } from "./NewScreens";
import { aboutText, flightSteps, networkLabel, routeFor, shortAddress, summaryLine, symbolOn } from "./model";
import { listedBorn, listedOrigin, comesFrom, loadTokenInfo, lookupPasted, NotAToken, pastedAddress, pasteTarget, readHolderBalance, readToken, type TokenRead } from "./origin";
import { RomeOffer, TokenPicker, type TokenPickerProps } from "./TokenPicker";
import { Flight } from "./Flight";

const ORIGIN = `0x${"7a1c".repeat(10)}`; // an address built from a pattern, so no scanner takes it for a credential
const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
  { networkId: 5, name: "Katana Bokuto", kind: "agglayer", nativeSymbol: "ETH", etaSeconds: 600, autoClaim: true, bridge: { name: "AggLayer", by: "Polygon" } },
];
const SOL_MINT = "So11111111111111111111111111111111111111112";
const tokens: TokenEntry[] = [
  { address: "0xaa", mint: SOL_MINT, symbol: "wSOL", name: "Solana", decimals: 9, addedBy: "rome" },
  { address: "0xbb", mint: "Mint2222222222222222222222222222222222222222", symbol: "mSOL", name: "Marinade staked SOL", decimals: 9, addedBy: "rome" },
  { address: "0xcc", mint: "Mint3333333333333333333333333333333333333333", symbol: "tJITO", name: "Jito test", decimals: 9, addedBy: "user" },
  { address: "0xdd", mint: "Mint4444444444444444444444444444444444444444", symbol: "USDT", name: "Tether USD", decimals: 6, addedBy: "rome", originNetwork: 0, originToken: ORIGIN, splDecimals: 6 },
];
const noop = () => {};
const on = { kind: "ready", switches: { outbound: true, inbound: true } } as const;
const base: ScreenProps = {
  tab: "bridge", chains, tokens, loadFailed: false, bridge: on, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: SOL_MINT, amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
};
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const page = (p: Partial<ScreenProps> = {}, extra: Partial<React.ComponentProps<typeof NewScreens>> = {}) => renderToStaticMarkup(<NewScreens {...base} {...p} {...extra} />);
const step = (id: string, oneTime: boolean) => ({ id, kind: "evm-tx" as const, chain: "Rome Test Chain", networkId: 7, to: "0xaa", data: "0x", value: "0", label: id, oneTime, skipIf: null });
const quoted = (): QuoteView => ({
  direction: "out", amount: "1500000000", token: { address: "0xaa", symbol: "wSOL", decimals: 9, originNetwork: 1, originToken: "0xaa" },
  source: { networkId: 7, name: "Rome Test Chain" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, sourceGas: null, claimCost: null, unavailable: {},
  steps: [step("a", true), step("b", true), step("send", false)], etaSeconds: 1140, stale: false,
});

describe("the page's switches and pasted tokens", () => {
  it("reads foreignSpl from GET /v1/switches: only true counts, a missing field is a deployment that sets nothing up", async () => {
    const answer = (body: unknown) => (async () => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    expect((await loadSwitches(answer({ outbound: true, inbound: true, foreignSpl: true }))).foreignSpl).toBe(true);
    for (const v of [false, "true", 1, undefined]) expect((await loadSwitches(answer({ outbound: true, inbound: true, foreignSpl: v }))).foreignSpl).toBeUndefined();
  });
  it("offers the pasted-token flow whatever foreignSpl says (a token goes to a Rome chain without any Solana setup); the picker has no setup card, so it takes no switch for one", () => {
    expect(pasteTarget(false, ` ${ORIGIN} `)).toBe(ORIGIN);
    expect(pasteTarget(true, ORIGIN)).toBeNull(); // the home side adds Solana mints, not EVM addresses
    expect(pasteTarget(false, "usdt")).toBeNull();
    const card = readFileSync(join(import.meta.dirname, "BridgeCard.tsx"), "utf8");
    expect(card).not.toContain("foreignSpl={");
    expect(card).not.toContain("signers={p.signers}");
    const picker = readFileSync(join(import.meta.dirname, "TokenPicker.tsx"), "utf8");
    expect(picker).toContain("pasteTarget(home, query)");
  });
});

describe("the type, as the canvas draws it", () => {
  const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
  const rule = (selector: string) => css.split("\n").find((l) => l.startsWith(`${selector} {`)) ?? "";
  it("marks are Plex Mono Medium (a letter mark is one letter in white on a palette colour)", () => {
    expect(rule(".sg-av")).toContain("font-weight: 500");
    expect(rule(".sg-chain.more .dot")).toContain("font-weight: 400");
  });
  it("the Wormhole copy and New to Solana tags are Medium, and the Decimals value is 13 px, not the old screens' 0.9em", () => {
    expect(rule(".sg-tag")).toContain("font-weight: 500");
    expect(rule(".sg-new")).toContain("font-weight: 500");
    expect(rule(".sg-found-facts dd.mono")).toContain("font-size: 13px");
  });
  it("on the phone the Route label is 12 px like the other box labels", () => {
    expect(css).toMatch(/@media \(max-width: 640px\) \{[\s\S]*\.sg-route \.sg-mono-label \{ font-size: 12px; \}/);
  });
});

describe("the numbers on the tabs", () => {
  const counts = (claim: number, activity: number, more = false) => ({ claim, activity, claimMore: more, activityMore: more });
  const tabs = (h: string) => [...h.matchAll(/<button type="button" class="sg-tab"[^>]*>(.*?)<\/button>/g)].map((m) => (m[1] ?? "").replace(/<span class="sg-n">(.*?)<\/span>/, "$1").replace(/<[^>]*>/g, ""));
  it("read 'Claim n' and 'Activity n', the number in a small pill", () => {
    expect(tabs(page({ counts: counts(2, 4) }))).toEqual(["Bridge", "Claim 2", "Activity 4", "More"]);
    expect(page({ counts: counts(2, 4) })).toContain('Claim <span class="sg-n">2</span>');
  });
  it("show no number for 0, and none when the page has no counts", () => {
    expect(tabs(page({ counts: counts(0, 0) }))).toEqual(["Bridge", "Claim", "Activity", "More"]);
    expect(tabs(page())).toEqual(["Bridge", "Claim", "Activity", "More"]);
    expect(tabs(page({ counts: counts(0, 3) }))).toEqual(["Bridge", "Claim", "Activity 3", "More"]);
  });
  it("say 'n+' for a list read at its cap", () => {
    expect(tabs(page({ counts: counts(20, 20, true) }))).toEqual(["Bridge", "Claim 20+", "Activity 20+", "More"]);
  });
  it("are one row of four tabs on a phone, spread across the width, at every phone width: the tabs keep their size, never wrap and nothing scrolls sideways", () => {
    const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
    expect(css).toMatch(/@media \(max-width: 640px\) \{[^@]*\.sg-tabs \{[^}]*flex-wrap: nowrap;[^}]*justify-content: space-between;/);
    expect(css).not.toMatch(/@media \(max-width: 640px\) \{[^@]*\.sg-tabs \{[^}]*overflow-x/);
    expect(css).toMatch(/@media \(max-width: 640px\) \{[^@]*\.sg-tab \{ flex: none; white-space: nowrap;/);
    expect(css).not.toMatch(/max-width: 389px/);
  });
  it("tighten at 380 px and below so four tabs with 20+ counts fit 360 px and 320 px", () => {
    const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
    expect(css).toMatch(/@media \(max-width: 380px\) \{[^@]*\.sg-tabs \{ gap: 0; \}\s*\.sg-tab \{ padding: 7px 8px; \}\s*\.sg-tab \.sg-n \{ margin-left: 0; padding: 1px 5px; \}\s*\.sg-tab svg \{ margin-left: 3px; \}/);
  });
  it("keep a space between a tab's name and its count, so the button reads 'Claim 8'", () => {
    expect(page({ counts: counts(8, 1) })).toMatch(/Claim <span class="sg-n">8<\/span>/);
  });
  it("sit on the tab that is open too, and on the phone's tab strip (the same markup)", () => {
    expect(tabs(page({ tab: "claim", counts: counts(1, 1) }))).toEqual(["Bridge", "Claim 1", "Activity 1", "More"]);
  });
});

describe("the shell", () => {
  it("has the three pages and More, the logo and the network pill the chain list gives", () => {
    const out = page();
    for (const name of ["Bridge", "Claim", "Activity"]) expect(out).toContain(`>${name}</button>`);
    expect(out).toMatch(/<button type="button" class="sg-tab" aria-haspopup="menu" aria-expanded="false">More<svg/);
    expect(out).toContain('aria-current="page">Bridge<');
    expect(out).toContain("/brand/logomark-purple.svg");
    expect(out).toMatch(/<span class="sg-net"><i aria-hidden="true"><\/i>TESTNET<\/span>/);
  });
  it("names the network from the cluster, and the pill shows on a testnet only: no MAINNET pill, nothing while the list is not read", () => {
    expect(networkLabel(chains)).toBe("TESTNET");
    expect(networkLabel([{ ...chains[0]!, solana: { cluster: "mainnet-beta", explorerUrl: "https://x" } }])).toBe("MAINNET");
    expect(networkLabel([{ ...chains[0]!, solana: null }])).toBeNull();
    expect(networkLabel(null)).toBeNull();
    const main = page({ chains: [{ ...chains[0]!, solana: { cluster: "mainnet-beta", explorerUrl: "https://x" } }, chains[1]!] });
    expect(main).not.toContain("MAINNET");
    expect(main).not.toContain("sg-net");
    expect(page({ chains: null })).not.toContain("sg-net");
  });
});

describe("the empty bridge card", () => {
  it("shows the names, the chain, the route and the time from what the API lists", () => {
    const out = page();
    expect(out).toContain("Bridge.");
    expect(out).toContain("Solana ↔ AggLayer · Enabled by <b>Rome</b>");
    expect(out).toContain("<b>SOL</b><small>on Solana</small>"); // wrapped SOL is the wallet's own SOL on Solana
    expect(out).toContain("<b>wSOL</b><small>on Sepolia</small>");
    expect(out).toContain("<b>AggLayer</b><small>by Polygon</small>");
    expect(out).toContain("Bridge fee: none · ≈ 18 min");
    expect(out).toContain('<button type="button" class="sg-cta">Connect a wallet</button>');
    expect(out).toContain(">Connect<"); // the one Connect in the bar
    expect(out).toContain("You sign in your own wallet. Transfers settle through the AggLayer.");
  });
  it("follows the chain list: another chain, another time", () => {
    const out = page({ otherId: 5 });
    expect(out).toContain("<small>on Katana Bokuto</small>");
    expect(out).toContain("≈ 10 min");
    expect(out).not.toContain("Ethereum Sepolia");
  });
  it("shows the time the API measured for the direction the form is on, and no time when that direction has none", () => {
    const timed = (into: number | null, out: number | null) => chains.map((c) => (c.networkId === 5 ? { ...c, etaSeconds: null, etaInSeconds: into, etaOutSeconds: out } : c));
    expect(page({ chains: timed(150, 330), otherId: 5, direction: "toRome" })).toContain("Bridge fee: none · ≈ 150 seconds");
    expect(page({ chains: timed(150, 330), otherId: 5, direction: "fromRome" })).toContain("≈ 6 min");
    expect(page({ chains: timed(null, 330), otherId: 5, direction: "toRome" })).not.toContain("about");
    expect(page({ chains: timed(150, null), otherId: 5, direction: "fromRome" })).not.toContain("about");
  });
  it("draws a chain's own logo on its mark in the form", () => {
    const logoed = chains.map((c) => (c.networkId === 5 ? { ...c, logo: "/v1/logos/katana" } : c));
    expect(page({ chains: logoed, otherId: 5 })).toMatch(/<img [^>]*src="[^"]*\/v1\/logos\/katana"/);
  });
  it("names the bridge the deployment names, not a fixed one", () => {
    const named = [chains[0]!, { ...chains[1]!, bridge: { name: "CCTP", by: "Circle" } }, chains[2]!];
    const out = page({ chains: named });
    expect(out).toContain("<b>CCTP</b><small>by Circle</small>");
    expect(out).not.toContain("AggLayer</b>");
    expect(routeFor(named[1])?.mark).toBe("C");
  });
  it("writes no bridge of its own: a chain list that names none has no Route row", () => {
    const unnamed = chains.map((c) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== "bridge")) as unknown as ChainView);
    const out = page({ chains: unnamed });
    expect(out).not.toContain('aria-label="Route"');
    expect(out).not.toContain("AggLayer</b>");
    expect(out).toContain("<b>wSOL</b><small>on Sepolia</small>");
    expect(routeFor(undefined)).toBeNull();
    expect(routeFor(unnamed[1])).toBeNull();
    expect(routeFor({ ...chains[1]!, bridge: { name: "  ", by: null } })).toBeNull();
    expect(routeFor({ ...chains[1]!, bridge: { name: "CCTP" } })).toEqual({ name: "CCTP", by: null, mark: "C", logo: null });
  });
  it("keeps the room of the Route row while the chain list is not in, so the button does not jump down when it arrives", () => {
    const wait = page({ chains: null });
    expect(wait).toContain('<div class="sg-route wait" aria-hidden="true">');
    expect(wait).not.toContain('aria-label="Route"');
    // The list is in: the row itself, and no stand-in; a list with no route to name leaves nothing.
    const loaded = page();
    expect(loaded).toContain('aria-label="Route"');
    expect(loaded).not.toContain("sg-route wait");
    expect(page({ chains: chains.map((c) => ({ ...c, bridge: null })) })).not.toContain("sg-route");
  });
  it("swaps the sides with the direction: Ethereum on top when it sends", () => {
    const out = page({ direction: "toRome" });
    expect(out.indexOf("on Ethereum Sepolia")).toBeLessThan(out.indexOf("on Solana"));
  });
});

describe("the connected card", () => {
  const connected: Partial<ScreenProps> = {
    wallets: { evm: EVM, solana: SOL }, amount: "1.5", balance: 4_203_100_000n, quote: { kind: "ready", quote: quoted(), amount: "1.5", symbol: "wSOL" }, onBridge: noop,
  };
  it("shows both wallets, the balance, the buttons and the Bridge button with the amount", () => {
    const out = page(connected, { walletNames: { evm: "Some EVM wallet", solana: "Some Solana wallet" } });
    expect(out).toContain("4.2031 SOL");
    expect(out).toContain(">BsdL…YxMX<");
    expect(out).toContain(">0x5667…e597<");
    expect(out).toContain(">25%<");
    expect(out).toContain(">50%<");
    expect(out).toContain(">Max<");
    expect(out).toContain("Bridge 1.5 SOL");
    expect(out).toContain("Bridge fee: none · ≈ 19 min · then claim");
    expect(out).not.toContain(">Connect<");
  });
  it("says why a quote has no steps, in the table's line from the code the API gives, under the card and above a button that cannot bridge; the API's own words are only in Details", () => {
    const why = "We could not check your account just now, so the steps are not ready.";
    const noSteps = { ...connected, quote: { kind: "ready" as const, quote: { ...quoted(), steps: null, unavailable: { steps: why }, why: "no_node" as const }, amount: "1.5", symbol: "wSOL" } };
    const out = page(noSteps);
    expect(out).toContain('role="status" data-row="C34"');
    expect(out).toContain("Ethereum Sepolia is not responding, so the gas cost cannot be shown.");
    expect(out).not.toContain(why);
    expect(out).toContain("Cannot bridge this yet");
    // No line when the quote has steps, or has none and the API gives no reason.
    expect(page(connected)).not.toContain("data-row=\"C34\"");
    expect(page({ ...connected, quote: { ...noSteps.quote, quote: { ...noSteps.quote.quote, unavailable: {} } } }).replace('<div class="sg-toast-live" role="status" aria-live="polite"></div>', "")).not.toContain('role="status"');
  });
  it("says nothing more while the button already names what is missing: with the destination wallet not connected the API's 'Add the recipient' line is not shown", () => {
    const why = "Add the recipient to see the steps.";
    const out = page({ ...connected, wallets: { evm: null, solana: SOL }, quote: { kind: "ready" as const, quote: { ...quoted(), steps: null, unavailable: { steps: why } }, amount: "1.5", symbol: "wSOL" } });
    expect(out).toContain("Connect an EVM wallet");
    expect(out).not.toContain(why);
  });
  it("states an amount problem once, in the button's words: Not enough <symbol> on the button and no second line under the box, the same words under the box while the button says something else", () => {
    const over = { ...connected, amount: "9", balance: 4_203_100_000n };
    const out = page(over);
    expect(out).not.toContain("Insufficient balance");
    expect(out.match(/Not enough \w+/g)).toHaveLength(1);
    expect(out).not.toContain("sg-problem");
    // A blocking amount wins over the receiving wallet that is not connected: the button says what is wrong with the amount, once, with a link to take the most.
    const elsewhere = page({ ...over, direction: "toRome", otherId: 0, evmChainId: 1, wallets: { evm: EVM, solana: null } });
    expect(elsewhere).not.toContain("Connect an EVM wallet");
    expect(elsewhere).not.toContain("Connect a Solana wallet");
    expect(elsewhere.match(/Not enough \w+/g)).toHaveLength(1);
    expect(elsewhere).not.toContain("Insufficient balance");
  });
  it("keeps the details shut until they are asked for", () => {
    const out = page(connected);
    expect(out).toContain('aria-expanded="false">Details ');
    expect(out).not.toContain("Network fee");
  });
  it("takes the rows from the quote: the one-time signatures, the claim by hand, what arrives where", () => {
    const out = page(connected, { detailsOpen: true });
    expect(out).toContain('aria-expanded="true">Hide ');
    expect(out).toContain("<dt>Bridge fee</dt><dd>none</dd>");
    expect(out).toContain('<dt>Network fee</dt><dd class="txt">Solana fee, from your wallet</dd>');
    expect(out).toContain('<dt>First time with SOL</dt><dd class="txt">2 one-time signatures</dd>');
    expect(out).toContain('<dt>Claim on Ethereum Sepolia</dt><dd class="txt">From your wallet</dd>');
    expect(out).toContain('<dd class="accent">1.5 wSOL to <span class="mono">0x5667…e597</span></dd>');
    // A chain that claims for the person has no claim row.
    expect(page({ ...connected, otherId: 5 }, { detailsOpen: true })).not.toContain("<dt>Claim on");
  });
});

describe("the token picker", () => {
  const props = (over: Partial<TokenPickerProps> = {}): TokenPickerProps => ({
    title: "Send from.", side: { kind: "solana" }, romeSide: "solana", onRomeSide: noop, chains, onOther: noop, tokens, mint: SOL_MINT, onMint: noop,
    solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null,
    ethereumChainId: 11155111, onUseNew: noop, onAddToken: noop, onClose: noop, ...over,
  });
  it("on your side: two tiles, the tokens the API lists, the people's group and an explorer link for each", () => {
    const out = renderToStaticMarkup(<TokenPicker {...props()} />);
    expect(out).toContain("Send from.");
    expect(out).toContain("Your side");
    expect(out).toMatch(/aria-pressed="true"[^>]*><span class="sg-cm solana"/);
    expect(out).toContain("<b>Rome Test Chain</b>");
    for (const t of tokens.filter((x) => x.addedBy !== "user")) expect(out).toContain(t.name); // a token a person added shows its address only
    expect(out).toContain("<b>SOL</b>"); // the wallet's own SOL
    expect(out).toContain("Added by people");
    expect(out.indexOf("Added by people")).toBeLessThan(out.indexOf("tJITO"));
    expect(out.indexOf("USDT")).toBeLessThan(out.indexOf("Added by people"));
    expect(out).toContain("https://sol.example/address/");
    expect(out).toContain("from Ethereum Sepolia");
    expect(out).toContain("Not listed? Paste its mint address.");
  });
  it("on the other side: the AggLayer chains the API lists, and no tile for ones that are not there", () => {
    const out = renderToStaticMarkup(<TokenPicker {...props({ title: "Send to.", side: { kind: "other", chain: chains[1]! } })} />);
    expect(out).toContain("AggLayer chain");
    expect(out).toContain("Ethereum Sepolia");
    expect(out).toContain("Katana Bokuto");
    expect(out).not.toContain("Rome Test Chain</span>");
    expect(out).not.toContain("More as they join");
    expect(out).not.toContain("Not listed?");
  });
});

describe("the token rows", () => {
  const props = (over: Partial<TokenPickerProps> = {}): TokenPickerProps => ({
    title: "Send from.", side: { kind: "solana" }, romeSide: "solana", onRomeSide: noop, chains, onOther: noop, tokens, mint: SOL_MINT, onMint: noop,
    solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null,
    ethereumChainId: 11155111, onUseNew: noop, onAddToken: noop, onClose: noop, ...over,
  });
  const rows = renderToStaticMarkup(<TokenPicker {...props()} />).split('class="sg-pick"').slice(1);
  const row = (symbol: string) => rows.find((r) => r.includes(`<b>${symbol}</b>`))!;
  it("shows the name and the address on one line, with the address as the design shortens it (four and four)", () => {
    expect(row("mSOL")).toContain('<small><span class="lead">Marinade staked SOL</span><span class="rest"> · Mint…2222</span> <a ');
  });
  it("shows a token born on another chain as its name and where it was born, with no address", () => {
    expect(row("USDT")).toContain('<small><span class="lead">Tether USD</span><span class="rest"> · from Ethereum Sepolia</span> <a ');
    expect(row("USDT")).not.toContain("Mint…4444");
  });
  it("shows a token a person added by its address only, with a letter mark like any other", () => {
    expect(row("tJITO")).toContain('<small><span class="lead">Mint…3333</span> <a ');
    expect(row("tJITO")).not.toContain("Jito test");
    expect(row("tJITO")).toMatch(/class="sg-av m[0-5]"/);
  });
  it("takes the focus into the dialog, not the search box", () => {
    const out = renderToStaticMarkup(<TokenPicker {...props()} />);
    expect(out).toMatch(/<div tabindex="-1" role="dialog"/);
  });
  it("tags a Wormhole copy, as the API marks it, and no other row", () => {
    const withCopy: TokenEntry[] = [...tokens, { address: "0xee", mint: "Mint5555555555555555555555555555555555555555", symbol: "WETH", name: "Wrapped ETH (Wormhole)", decimals: 8, addedBy: "rome", wormhole: true }];
    const out = renderToStaticMarkup(<TokenPicker {...props({ tokens: withCopy })} />);
    const all = out.split('class="sg-pick"').slice(1);
    const weth = all.find((r) => r.includes("<b>WETH"))!;
    expect(weth).toContain('<b>WETH<span class="sg-tag">Wormhole copy</span></b>');
    expect(weth).toContain('<small><span class="lead">Wrapped ETH (Wormhole)</span><span class="rest"> · Mint…5555</span> <a ');
    expect(out.match(/Wormhole copy/g)).toHaveLength(1);
    expect(renderToStaticMarkup(<TokenPicker {...props()} />)).not.toContain("Wormhole copy");
    expect(renderToStaticMarkup(<TokenPicker {...props({ tokens: [{ ...withCopy[4]!, wormhole: false }] })} />)).not.toContain("Wormhole copy");
  });
});

// A deployment with two Rome chains on its list (the names are the list's own; nothing here is a chain of ours).
const twoRome: ChainView[] = [chains[0]!, { ...chains[0]!, networkId: 8, name: "Rome Beta", chainId: 200 }, chains[1]!, chains[2]!];

describe("a pasted token on the form", () => {
  const usdt = { address: ORIGIN, name: "Tether USD", symbol: "USDT", decimals: 6, balance: 40_000_000n };
  // wSOL was the listed token: its wallet reads (4.2031 SOL, read with 9 places) must not reach the pasted token. The quote is the page's own for the pasted token.
  const pastedQuote = (amount: string): QuoteView => ({ ...quoted(), direction: "in", amount, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Test Chain" }, token: { address: ORIGIN, symbol: null, decimals: null, originNetwork: 0, originToken: ORIGIN } });
  const form = (amount: string, quote: QuoteState = { kind: "ready", quote: pastedQuote(amount), amount, symbol: "USDT" }): Partial<ScreenProps> => ({
    wallets: { evm: EVM, solana: SOL }, direction: "toRome", amount, balance: 4_203_100_000n, evmChainId: 11155111, quote, onBridge: noop,
  });
  // A token Solgate has not set up for Solana is sent to Rome (an EVM wallet there); Solana as the destination says to do that first.
  const shown = (amount: string, quote?: QuoteState) => page({ ...form(amount, quote), romeSide: "rome" }, { pasted: { found: usdt, chain: chains[1]! } });
  it("shows the pasted token's own balance on its chain and nothing of the listed token's on the other side", () => {
    const out = shown("1.5");
    expect(out).toContain("40 USDT");
    expect(out).not.toContain("4.2031");
    expect(out).not.toContain("4203.1");
    expect(out).not.toContain("wSOL");
  });
  it("checks the amount against the pasted token's balance and places, not the listed token's", () => {
    expect(shown("1.5")).not.toContain("Not enough USDT");
    expect(shown("40")).not.toContain("Not enough USDT");
    expect(shown("41")).toContain("Not enough USDT");
    expect(shown("1.1234567")).toContain("Enter an amount"); // seven places is more than USDT has
  });
  it("is bridged like any token: the button reads the page's quote, open once it has steps, shut while it is asked for", () => {
    const out = shown("1.5");
    expect(out).toContain("Bridge 1.5 USDT");
    expect(out).not.toContain("Cannot bridge this yet");
    expect(out).toMatch(/<button type="button" class="sg-cta">Bridge 1\.5 USDT/);
    expect(shown("1.5", { kind: "loading" })).toMatch(/<button type="button" class="sg-cta" disabled="">Getting your quote…/);
    expect(shown("1.5", { kind: "error", code: "upstream", message: "Solgate cannot get a quote right now. Try again in a minute.", view: buildView("D1b", {}) })).toContain("Solgate cannot get a quote right now. Try again in a minute.");
    expect(shown("")).toContain("Enter an amount");
    expect(shown("41")).toContain("Not enough USDT");
  });
  it("shares and fills 25%, 50% and Max from the pasted balance", () => {
    const out = shown("1.5");
    expect(out).toContain(">25%<");
    expect(out).toContain(">Max<");
  });
  it("takes its time, its first-time signatures and its receipt line from the quote the page asked for", () => {
    const out = page({ ...form("1.5"), romeSide: "rome" }, { pasted: { found: usdt, chain: chains[1]! }, detailsOpen: true });
    expect(out).toContain("Bridge fee: none · ≈ 19 min");
    expect(out).toContain('<dt>First time with USDT</dt><dd class="txt">2 one-time signatures</dd>');
    expect(out).toContain('<dd class="accent">1.5 USDT to ');
  });
  describe("with Solana as the destination (a token with no path into Solana yet)", () => {
    const onSolana = (extra: Partial<ScreenProps> = {}, props: Partial<React.ComponentProps<typeof NewScreens>> = {}) =>
      page({ ...form("1.5"), romeSide: "solana", ...extra }, { pasted: { found: usdt, chain: chains[1]! }, ...props });
    it("says to bridge it to the Rome chain first, named as the chain list names it, with a button that does it, and offers no send", () => {
      const out = onSolana();
      expect(out).toContain("Bridge it to Rome Test Chain first, then make it bridgeable to Solana.");
      expect(out).toMatch(/<button type="button" class="sg-cta">Bridge to Rome Test Chain<\/button>/);
      expect(out).not.toContain("Bridge 1.5 USDT");
      expect(out).not.toContain("Getting your quote");
    });
    it("names whatever Rome chain the list has, and says Rome when the API gives it no name", () => {
      const named = chains.map((c) => (c.kind === "rome" ? { ...c, name: "Rome Gamma" } : c));
      const out = onSolana({ chains: named });
      expect(out).toContain("Bridge it to Rome Gamma first, then make it bridgeable to Solana.");
      expect(out).toContain(">Bridge to Rome Gamma</button>");
      const unnamed = onSolana({ chains: chains.map((c) => (c.kind === "rome" ? { ...c, name: "" } : c)) });
      expect(unnamed).toContain("Bridge it to Rome first, then");
      expect(unnamed).toContain(">Bridge to Rome</button>");
    });
    it("with one Rome chain the button switches the destination to it; with several and none chosen it opens the choice of Rome chain", () => {
      const card = readFileSync(join(import.meta.dirname, "BridgeCard.tsx"), "utf8");
      expect(card).toContain('const goToRome = () => { if (manyRome && !chosen) { setForRome(true); setPicking("receive"); } else p.onRomeSide("rome"); };');
      expect(card).toContain("onBridge={goToRome}");
      expect(readFileSync(join(import.meta.dirname, "BridgeCard.tsx"), "utf8")).toContain("onClick={onBridge}>Bridge to {romeName}</button>");
    });
    it("with two Rome chains listed and none chosen, says Rome and does not pick one for the person", () => {
      const out = onSolana({ chains: twoRome });
      expect(out).toContain("Bridge it to Rome first, then make it bridgeable to Solana.");
      expect(out).toContain(">Bridge to Rome</button>");
      expect(out).not.toContain("Rome Beta");
    });
    it("with two Rome chains listed and one chosen, names the chosen chain and the button goes to it", () => {
      const out = onSolana({ chains: twoRome, romeId: 8 });
      expect(out).toContain("Bridge it to Rome Beta first, then make it bridgeable to Solana.");
      expect(out).toContain(">Bridge to Rome Beta</button>");
      const card = readFileSync(join(import.meta.dirname, "BridgeCard.tsx"), "utf8");
      expect(card).toContain('const goToRome = () => { if (manyRome && !chosen) { setForRome(true); setPicking("receive"); } else p.onRomeSide("rome"); };');
    });
    it("has no picker setup that gives a pasted token a path into Solana: with Solana as the destination a pasted token always says to bridge it to a Rome chain first", () => {
      const app = readFileSync(join(import.meta.dirname, "../app/BridgeApp.tsx"), "utf8");
      expect(app).toContain('const toRomeFirst = pasted !== null && romeSide === "solana";');
      expect(app).not.toContain("setUp");
      const picker = readFileSync(join(import.meta.dirname, "TokenPicker.tsx"), "utf8");
      expect(picker).not.toContain("setUp");
    });
    it("says nothing of it for a token Solgate lists, or when the form is on Rome", () => {
      expect(page({ ...form("1.5"), romeSide: "solana", direction: "toRome" })).not.toContain("First bridge it to");
      expect(shown("1.5")).not.toContain("First bridge it to");
    });
  });
  it("hands the pasted token to the page, which prices and sends it: nothing is held on the card", () => {
    const card = readFileSync(join(import.meta.dirname, "BridgeCard.tsx"), "utf8");
    expect(card).toContain("onUseNew={(found, chain, origin) => p.onPasted?.({ found, chain, origin })}");
    expect(card).not.toMatch(/useState<\{ found: OriginToken/);
    expect(card).not.toContain("fresh !== null");
  });
});

describe("the page and a pasted token", () => {
  const app = readFileSync(join(import.meta.dirname, "../app/BridgeApp.tsx"), "utf8");
  it("asks the API for it the explicit-origin way, sending into Rome, with the pasted balance and places", () => {
    expect(app).toMatch(/const direction: Direction = pasted \? "toRome" :/);
    expect(app).toMatch(/const token = pasted \? entryOfPasted\(pasted\) : listedToken;/);
    expect(app).toMatch(/formQuery\(\{ open, fresh: pasted !== null, origin: pasted\?\.origin, /);
    expect(app).toContain("&& !toRomeFirst;");
    expect(app).toMatch(/const balance = pasted \? pastedHeld : /);
    expect(app).toContain("pasted={pastedLive}");
    expect(app).toMatch(/useBalances\(pasted \? null : token, wallets, reads\)/);
  });
  it("leaves a pasted token for a listed one when the direction, the chain or the token changes, so it never shows as a Solana token", () => {
    expect(app).toMatch(/const leavePasted = \(\) => \{ if \(pasted\) \{ setPasted\(null\); setAmount\(""\); \} \};/);
    expect(app).toMatch(/const setDirectionChoice = \(d: Direction\) => \{\s+if \(exitOnly && d === "toRome"\) return;[\s\S]*?\s+leavePasted\(\); pickDirection\(d\);\s+\};/);
    expect(app).toMatch(/onOther=\{\(id\) => \{ if \(pasted && pasted\.chain\.networkId !== id\) leavePasted\(\);/);
    expect(app).toMatch(/onMint=\{\(m\) => \{ setPasted\(null\);/);
  });
  it("is gone from the form once a send landed", () => {
    expect(app).toMatch(/\{ setAmount\(""\); setPasted\(null\); \}/);
  });
});

describe("a token pasted from another chain", () => {
  const ADDRESS = ORIGIN;
  it("takes only a full EVM address", () => {
    expect(pastedAddress(` ${ADDRESS} `)).toBe(ADDRESS);
    expect(pastedAddress("0x7169")).toBeNull();
    expect(pastedAddress("USDT")).toBeNull();
  });
  it("finds the listed token born on that chain at that address, in any letter case", () => {
    expect(listedOrigin(tokens, 0, ADDRESS.toLowerCase())?.symbol).toBe("USDT");
    expect(listedOrigin(tokens, 5, ADDRESS)).toBeUndefined();
    expect(listedOrigin(null, 0, ADDRESS)).toBeUndefined();
  });
  it("asks the API for the token's name, symbol and decimals (the facts it read on the token's own chain), with no wallet in it", async () => {
    const urls: string[] = [];
    const answer = (status: number, body: unknown) => (async (url: string) => { urls.push(url); return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }); }) as unknown as typeof fetch;
    const facts = { network: 0, address: ADDRESS, name: "Tether USD", symbol: "USDT", decimals: 6 };
    expect(await loadTokenInfo(0, ADDRESS, answer(200, facts))).toEqual({ name: "Tether USD", symbol: "USDT", decimals: 6 });
    expect(urls[0]).toMatch(/\/v1\/tokens\/info\?network=0&address=0x7a1c/);
    await expect(loadTokenInfo(0, ADDRESS, answer(200, { ...facts, decimals: "6" }))).rejects.toThrow();
    await expect(loadTokenInfo(0, ADDRESS, answer(404, { error: "not_a_token" }))).rejects.toMatchObject({ name: "NotAToken" });
    await expect(loadTokenInfo(0, ADDRESS, answer(503, { error: "upstream_unavailable" }))).rejects.not.toMatchObject({ name: "NotAToken" });
  });
  it("turns the API's facts into the card's token, with no balance (that is the wallet's), and says why when it cannot", async () => {
    const ask = vi.fn(async () => ({ name: "Tether USD", symbol: "USDT", decimals: 6 }));
    expect(await readToken(ADDRESS, 0, ask)).toEqual({ kind: "new", found: { address: ADDRESS, name: "Tether USD", symbol: "USDT", decimals: 6, balance: null } });
    expect(ask).toHaveBeenCalledWith(0, ADDRESS);
    expect(await readToken(ADDRESS, 0, async () => { throw new NotAToken("none"); })).toEqual({ kind: "unreadable", why: "token" });
    expect(await readToken(ADDRESS, 0, async () => { throw new Error("down"); })).toEqual({ kind: "unreadable", why: "origin" });
  });
  it("reads the holder's balance as the wallet's own chain answers balanceOf", async () => {
    const word = (n: number) => n.toString(16).padStart(64, "0");
    const call = vi.fn(async () => `0x${word(40_000_000)}`);
    expect(await readHolderBalance(ADDRESS, EVM, call)).toBe(40_000_000n);
    expect(call).toHaveBeenCalledWith(ADDRESS, `0x70a08231${EVM.slice(2).toLowerCase().padStart(64, "0")}`);
    await expect(readHolderBalance(ADDRESS, EVM, async () => "0x")).rejects.toThrow();
  });
});

describe("what a pasted address is, by where its token was born", () => {
  const ADDRESS = ORIGIN;
  const newToken: TokenRead = { kind: "new", found: { address: ADDRESS, name: "Tether USD", symbol: "USDT", decimals: 6, balance: null } };
  const sepolia = chains[1]!;
  const lookup = (born: { network: number; token: string } | "fails", extra: { tokens?: TokenEntry[] | null } = {}) => {
    const read = vi.fn(async () => newToken);
    const ask = vi.fn<(network: number, address: string) => Promise<{ network: number; token: string }>>(async () => { if (born === "fails") throw new Error("down"); return born; });
    const done = lookupPasted({ address: ADDRESS, chain: sepolia, tokens: extra.tokens === undefined ? tokens : extra.tokens, romeNetworkId: 7, ask, read });
    return { done, read, ask };
  };
  it("shows a token born on that chain as new, and only then reads the chain for its name and symbol", async () => {
    const t = lookup({ network: 0, token: ADDRESS });
    expect(await t.done).toEqual({ ...newToken, origin: { network: 0, token: ADDRESS } });
    expect(t.ask).toHaveBeenCalledWith(0, ADDRESS);
    expect(t.read).toHaveBeenCalledTimes(1);
  });
  it("shows the bridge's copy of a Rome token as that token's listed row, never as new", async () => {
    const t = lookup({ network: 7, token: "0xAA" });
    expect(await t.done).toEqual({ kind: "listed", token: tokens[0] });
    expect(t.read).not.toHaveBeenCalled();
  });
  it("shows the bridge's copy of a token born on a third chain as that token's listed row when it is listed, and as new, with the origin the API read, when it is not (it follows the normal card)", async () => {
    const third = { ...tokens[3]!, originNetwork: 9, originToken: "0x00000000000000000000000000000000000000e9" };
    expect(await lookup({ network: 9, token: "0x00000000000000000000000000000000000000E9" }, { tokens: [third] }).done).toEqual({ kind: "listed", token: third });
    const t = lookup({ network: 9, token: "0x00000000000000000000000000000000000000e9" });
    expect(await t.done).toEqual({ ...newToken, origin: { network: 9, token: "0x00000000000000000000000000000000000000e9" } });
    expect(t.read).toHaveBeenCalledTimes(1);
  });
  it("says a Rome token that is not listed is a copy (it is never set up as one born elsewhere), keeps the origin the API read, and carries what the chain shows of it so it can still be sent to a Rome chain", async () => {
    const t = lookup({ network: 7, token: "0xfe" });
    expect(await t.done).toEqual({ kind: "copy", origin: { network: 7, token: "0xfe" }, found: { address: ADDRESS, name: "Tether USD", symbol: "USDT", decimals: 6, balance: null } });
    const unread = await lookupPasted({ address: ADDRESS, chain: sepolia, tokens, romeNetworkId: 7, ask: async () => ({ network: 7, token: "0xfe" }), read: async (): Promise<TokenRead> => ({ kind: "unreadable", why: "origin" }) });
    expect(unread).toEqual({ kind: "copy", origin: { network: 7, token: "0xfe" } });
  });
  it("passes on what could not be read of a token born elsewhere, with no origin attached", async () => {
    const read = vi.fn(async (): Promise<TokenRead> => ({ kind: "unreadable", why: "token" }));
    expect(await lookupPasted({ address: ADDRESS, chain: chains[1]!, tokens, romeNetworkId: 7, ask: async () => ({ network: 9, token: "0xe9" }), read })).toEqual({ kind: "unreadable", why: "token" });
  });
  it("names the home chain from the chain list when the pasted chain is not the token's home, and only then", () => {
    const sepolia = chains[1]!;
    const bokuto = chains[2]!;
    expect(comesFrom({ network: 0, token: ADDRESS }, sepolia, chains)).toBeNull();
    expect(comesFrom({ network: 0, token: ADDRESS }, bokuto, chains)).toBe("Ethereum Sepolia");
    expect(comesFrom({ network: 9, token: ADDRESS }, bokuto, chains)).toBe("another chain");
    expect(comesFrom({ network: 0, token: ADDRESS }, bokuto, null)).toBe("another chain");
  });
  it("does not call the address new when the check fails: it says it could not check", async () => {
    const t = lookup("fails");
    expect(await t.done).toEqual({ kind: "unreadable", why: "origin" });
    expect(t.read).not.toHaveBeenCalled();
  });
  it("matches a Rome-born token by its wrapper and a foreign one by its origin, in any letter case", () => {
    expect(listedBorn(tokens, 7, "0xAA", 7)?.symbol).toBe("wSOL");
    expect(listedBorn(tokens, 7, "0xaa", null)).toBeUndefined();
    expect(listedBorn(tokens, 0, ORIGIN.toUpperCase().replace("0X", "0x"), 7)?.symbol).toBe("USDT");
    expect(listedBorn(null, 7, "0xaa", 7)).toBeUndefined();
  });
  it("asks the API where it was born, and reads the answer's born field", async () => {
    const urls: string[] = [];
    const answer = (body: unknown) => (async (url: string) => { urls.push(url); return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }); }) as unknown as typeof fetch;
    expect(await loadTokenOrigin(0, ADDRESS, answer({ network: 0, address: ADDRESS, born: { network: 7, token: "0xaa" } }))).toEqual({ network: 7, token: "0xaa" });
    expect(urls[0]).toMatch(/\/v1\/tokens\/origin\?network=0&address=0x7a1c/);
    await expect(loadTokenOrigin(0, ADDRESS, answer({ born: { network: "7" } }))).rejects.toThrow();
  });
  it("is what the picker runs for a pasted address, and shows the listed row or the copy line", () => {
    const picker = readFileSync(join(import.meta.dirname, "TokenPicker.tsx"), "utf8");
    expect(picker).toContain("void lookupPasted({");
    expect(picker).toContain('showFound && lookup.kind === "copy"');
    // A Rome token's copy still goes back to a Rome chain: the line, and one offer per Rome chain when the chain showed it.
    expect(picker).toMatch(/lookup\.kind === "copy" \? \(\s*\/\/[^\n]*\n\s*<>\s*<p className="sg-said" role="status">\{COPY_SAID\}<\/p>\s*\{lookup\.found && chain && (?:!p\.listingClosed && )?<RomeOffer /);
    expect(picker).toContain("copyOf ? [{ t: copyOf }]");
    const flow = readFileSync(join(import.meta.dirname, "..", "setup", "SetupFlow.tsx"), "utf8");
    // What begin encoded is kept for the preview and Done: the steps under way show the values the answer gave (one source), and what begin sent once the wallet has signed it.
    expect(flow).toContain("onMeta: (m) => { if (live.current) setSent(m); }");
    expect(flow).toContain("meta={sent ?? p.answer.meta ?? null}");
    const runSrc = readFileSync(join(import.meta.dirname, "..", "setup", "run.ts"), "utf8");
    expect(runSrc).toContain("const meta = setupMeta(c);");
    // The page is told what begin sent only after the wallet has signed it.
    expect(runSrc).toMatch(/await c\.signers\.evmTx\(step\);[^]*c\.onMeta\?\.\(meta\)/);
  });
  it("shows a token pasted on a chain it was not born on as a line, not as the card that says it was born on that chain", () => {
    const picker = readFileSync(join(import.meta.dirname, "TokenPicker.tsx"), "utf8");
    expect(picker).toContain('lookup.kind === "new" && lookup.origin.network === chain.networkId ? (\n          <FoundCard');
  });
  it("offers to bridge a new token to a Rome chain under the copy lines, which send nothing themselves, and the choice carries the origin the API read", () => {
    const picker = readFileSync(join(import.meta.dirname, "TokenPicker.tsx"), "utf8");
    expect(picker).toContain("const useOnRome = (found: OriginToken, at: ChainView, origin: TokenOrigin, to: ChainView) => { p.onUseNew(found, at, origin); goRome(to.networkId); p.onClose(); };");
    expect(picker.match(/<RomeOffer /g)).toHaveLength(2);
    expect(picker).toContain("p.onUseNew(withHeld(lookup.found), chain, lookup.origin)");
  });
  it("offers one line for each Rome chain on the list, each by its own name", () => {
    const one = renderToStaticMarkup(<RomeOffer symbol="USDT" romes={[chains[0]!]} onUse={noop} />);
    expect(one).toContain(">bridge USDT to Rome Test Chain</button> first.");
    const two = renderToStaticMarkup(<RomeOffer symbol="USDT" romes={[chains[0]!, twoRome[1]!]} onUse={noop} />);
    expect(two).toContain(">bridge USDT to Rome Test Chain</button> first.");
    expect(two).toContain(">bridge USDT to Rome Beta</button> first.");
  });
  it("treats a copy of a token born on any listed Rome chain as a copy of a Rome token", async () => {
    const ask = async () => ({ network: 8, token: "0xe9" });
    const read = async (): Promise<TokenRead> => ({ kind: "new", found: { address: ADDRESS, name: "X", symbol: "X", decimals: 6, balance: null } });
    expect(await lookupPasted({ address: ADDRESS, chain: chains[1]!, tokens: [], romeNetworkId: 7, romeNetworkIds: [7, 8], ask, read })).toMatchObject({ kind: "copy", origin: { network: 8 } });
    expect(await lookupPasted({ address: ADDRESS, chain: chains[1]!, tokens: [], romeNetworkId: 7, ask, read })).toMatchObject({ kind: "new" });
  });
});

describe("a transfer in flight", () => {
  const into = (status: Parameters<typeof followed>[0], over = {}) => followed(status, { direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Test Chain" }, token: { symbol: "USDT", decimals: 6 }, amount: "25000000", recipient: SOL, ...over });
  it("lights the steps as the record says and leaves the last one to the person once it has arrived on Rome", () => {
    const steps = flightSteps(into("in_rome_account").transfer!);
    expect(steps.map((s) => s.label)).toEqual(["Sent on Ethereum Sepolia", "Confirmed on Ethereum", "Ready for your wallet", "Arrived"]);
    expect(steps.map((s) => s.state)).toEqual(["done", "done", "done", "turn"]);
    expect(steps[0]!.link).toBe("https://explorer.example/tx/0x0");
    // The second step names the Ethereum chain the list gives, and the plain name while there is no list.
    expect(flightSteps(into("settled").transfer!, chains).map((s) => s.label)[1]).toBe("Confirmed on Ethereum Sepolia");
    expect(flightSteps(into("settled").transfer!, null).map((s) => s.label)[1]).toBe("Confirmed on Ethereum");
    expect(flightSteps(into("sent").transfer!).map((s) => s.state)).toEqual(["done", "now", "waiting", "waiting"]);
    expect(flightSteps(into("settled").transfer!).map((s) => s.state)).toEqual(["done", "done", "now", "waiting"]);
    expect(flightSteps(into("received").transfer!).map((s) => s.state)).toEqual(["done", "done", "done", "done"]);
    expect(flightSteps(into("sent", { needsAttention: true }).transfer!)[1]!.state).toBe("attention");
  });
  it("a transfer claimed by hand waits at the last step too", () => {
    const out = flightSteps(followed("ready_to_claim").transfer!);
    expect(out.map((s) => s.state)).toEqual(["done", "done", "done", "turn"]);
  });
  it("shows the amount, the wallet it goes to, the route and Move to my wallet with the wallet's own name", () => {
    const claims = { uiOf: () => ({ kind: "idle" as const }), busy: false, run: noop };
    const out = renderToStaticMarkup(<Flight state={into("in_rome_account")} chains={chains} wallets={{ evm: null, solana: SOL }} walletNames={{ evm: null, solana: "Some Solana wallet" }} claims={claims} />);
    expect(out).toContain("Ready to move.");
    expect(out).toContain("Ethereum Sepolia → Solana");
    expect(out).toContain("USDT");
    // The record names the receiver by its Rome address, so the connected wallet is not shown as the receiver until it is checked to be that wallet.
    expect(out).toContain("to a Solana wallet");
    expect(out).not.toContain("to BsdL…YxMX");
    expect(out).toContain('<span class="sg-whole">25</span>');
    expect(out).toContain("Your move");
    expect(out).toContain("Move to my wallet");
    expect(out).toContain("One signature in Some Solana wallet. Solana fee from your wallet.");
    expect(out).toContain("<b>AggLayer</b>");
  });
  it("says Arrived once nothing is left, and shows no button", () => {
    const out = renderToStaticMarkup(<Flight state={into("received")} chains={chains} wallets={{ evm: null, solana: SOL }} claims={{ uiOf: () => ({ kind: "idle" as const }), busy: false, run: noop }} />);
    expect(out).toContain("Arrived.");
    expect(out).not.toContain("Move to my wallet");
  });
  it("replaces the form on the Bridge page while a transfer is followed", () => {
    const out = page({ panel: into("in_rome_account") });
    expect(out).toContain("Ready to move.");
    expect(out).not.toContain("Connect a Solana wallet");
    expect(page({ panel: into("in_rome_account"), run: { kind: "signing", index: 1, total: 2, label: "x", phase: "wallet" } })).toContain("Confirm in your wallet (1 of 2)");
  });
  it("the card names the phase of a step, and says so under the button when the wallet has not opened the request", () => {
    const signing = { kind: "signing", index: 2, total: 4, label: "x" } as const;
    expect(page({ run: { ...signing, phase: "ready" } })).toContain("Getting step 2 ready…");
    expect(page({ run: { ...signing, phase: "sending" } })).toContain("Sending step 2…");
    const waiting = page({ run: { ...signing, phase: "wallet" } });
    expect(waiting).toContain("Confirm in your wallet (2 of 4)");
    expect(waiting).not.toContain("opened the request");
    const slow = page({ run: { ...signing, phase: "wallet", slow: true } });
    expect(slow).toContain("Confirm in your wallet (2 of 4)");
    expect(slow).toMatch(/role="status">Your wallet has not opened the request\. Open your wallet, or retry\.</);
  });
});

describe("the small functions", () => {
  it("shortens an EVM address to 0x and four, a Solana one to four and four", () => {
    expect(shortAddress(EVM)).toBe("0x5667…e597");
    expect(shortAddress(SOL)).toBe("BsdL…YxMX");
    expect(shortAddress("short")).toBe("short");
  });
  it("writes the time and the summary line from what is measured", () => {
    expect(aboutText(1080)).toBe("≈ 18 min");
    expect(aboutText(40)).toBe("≈ 40 seconds");
    expect(aboutText(120)).toBe("≈ 120 seconds");
    expect(aboutText(112)).toBe("≈ 110 seconds");
    expect(aboutText(3)).toBe("≈ 10 seconds");
    expect(aboutText(174)).toBe("≈ 170 seconds");
    expect(aboutText(175)).toBe("≈ 3 min");
    expect(aboutText(180)).toBe("≈ 3 min");
    expect(aboutText(null)).toBeNull();
    expect(summaryLine("none", null, false)).toBe("Bridge fee: none");
    expect(summaryLine("none", "≈ 18 min", true)).toBe("Bridge fee: none · ≈ 18 min · then claim");
  });
  it("calls wrapped SOL by the wallet's own name on Solana only", () => {
    expect(symbolOn(tokens[0]!, { kind: "solana" })).toBe("SOL");
    expect(symbolOn(tokens[0]!, { kind: "other", chain: chains[1]! })).toBe("wSOL");
    expect(symbolOn(tokens[1]!, { kind: "solana" })).toBe("mSOL");
  });
});

describe("the wallet's own name", () => {
  it("is kept for a connected wallet and dropped with it", async () => {
    const driver = (address: string) => ({ list: async () => [], connect: async () => address, disconnect: async () => {} });
    const c = createWalletController({ drivers: { evm: async () => driver("0xE"), solana: async () => driver("SOL") }, storage: null });
    await c.connect({ id: "a", name: "First wallet", lane: "solana" });
    expect(c.getState().names).toEqual({ evm: null, solana: "First wallet" });
    await c.disconnect("solana");
    expect(c.getState().names).toEqual({ evm: null, solana: null });
  });
});

describe("brief failures are said as what they are", () => {
  const solConnected = { wallets: { evm: null, solana: SOL } };
  it("says Loading while the switches load, and never 'not open yet'", () => {
    const out = page({ ...solConnected, bridge: { kind: "loading" } });
    expect(out).toContain("Loading…");
    expect(out).not.toContain("Bridging is not open yet");
  });
  it("says it could not reach Solgate, with a button, when the switches failed; 'not open' only once they loaded and are off", () => {
    const failed = page({ ...solConnected, bridge: { kind: "failed" } });
    expect(failed).toContain("Solgate is unavailable. Retry");
    expect(failed).not.toContain("Bridging is not open yet");
    expect(page({ ...solConnected, bridge: { kind: "ready", switches: { outbound: false, inbound: false } } })).toContain("Bridging out of Solana is not open yet.");
  });
  it("gives the chains and tokens note a Retry button when the page can read them again", () => {
    expect(page({ loadFailed: true, onRetryLoad: noop })).toMatch(/Solgate could not load chains and tokens\. Try again\.<\/span><span class="sg-err-actions"><button[^>]*>Try again<\/button>/);
    expect(page({ loadFailed: true })).toContain("Solgate could not load chains and tokens. Try again.");
    expect(page({ loadFailed: true })).not.toContain(">Retry<");
  });
  it("makes the quote button Try again when the quote failed for a reason that passes", () => {
    const failedQuote = (row: RowId): QuoteState => { const view = buildView(row, {}); return { kind: "error", code: row, message: view.message, view }; };
    const connected = { wallets: { evm: EVM, solana: SOL }, amount: "1", balance: 5_000_000_000n };
    expect(page({ ...connected, quote: failedQuote("D1b") })).toContain(">Try again</button>");
    // A refusal is said on the disabled button itself, with no Try again.
    const refused = page({ ...connected, quote: failedQuote("B26") });
    expect(refused).toContain("is not listed on Solgate.");
    expect(refused).not.toContain(">Try again</button>");
  });
});
