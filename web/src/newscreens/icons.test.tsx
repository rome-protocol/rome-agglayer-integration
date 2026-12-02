import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import type { FormState } from "../app/bridgeModel";
import { NewScreens } from "./NewScreens";
import { badgeOf, chainRefOf, connectFor, connectText, ctaState, ctaText, routeFor } from "./model";
import { chainLetter, ChainMark, logoSrc } from "./Marks";
import { RouteRow, TokenMark } from "./Parts";
import { CHAIN_TILES_MAX, matchChains, TokenPicker, type TokenPickerProps } from "./TokenPicker";

const noop = () => {};
const SOL_MINT = "So11111111111111111111111111111111111111112";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const AGG_LOGO = "/v1/logos/agglayer";
const bridge = { name: "AggLayer", by: "Polygon", logo: AGG_LOGO };
const view = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: "ETH", etaSeconds: 600, autoClaim: null, ...o });
const rome = view({ networkId: 7, name: "Rome Test Chain", kind: "rome", chainId: 100, bridge: null, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } });
const eth = view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", chainId: 11155111, bridge });
const katana = view({ networkId: 5, name: "Katana Bokuto", kind: "agglayer", bridge });
const tokens: TokenEntry[] = [
  { address: "0xaa", mint: SOL_MINT, symbol: "wSOL", name: "Solana", decimals: 9, addedBy: "rome", logo: "/v1/logos/sol" },
  { address: "0xbb", mint: "Mint2222222222222222222222222222222222222222", symbol: "mSOL", name: "Marinade staked SOL", decimals: 9, addedBy: "rome" },
];

/** The API's chain list, with `n` AggLayer chains after Rome (the first of them Ethereum). */
const chainList = (n: number): ChainView[] => [rome, eth, ...Array.from({ length: Math.max(0, n - 1) }, (_, i) => view({ networkId: 100 + i, name: `Chain ${String.fromCharCode(65 + i)}${i}`, kind: "agglayer", bridge }))].slice(0, n + 1);

const base = (chains: ChainView[]): ScreenProps => ({
  tab: "bridge", chains, tokens, loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: SOL_MINT, amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
});
const page = (p: Partial<ScreenProps> = {}, chains: ChainView[] = [rome, eth, katana]) => renderToStaticMarkup(<NewScreens {...base(chains)} {...p} />);
const cta = (html: string) => /<button type="button" class="sg-cta"([^>]*)>([^<]*)<\/button>/.exec(html);

const pickerProps = (chains: ChainView[], over: Partial<TokenPickerProps> = {}): TokenPickerProps => ({
  title: "Send to.", side: { kind: "other", chain: chains.find((c) => c.kind !== "rome") ?? null }, romeSide: "solana", onRomeSide: noop, chains, onOther: noop, tokens, mint: SOL_MINT, onMint: noop,
  solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null,
  ethereumChainId: 11155111, onUseNew: noop, onAddToken: noop, onClose: noop, ...over,
});

describe("chain marks", () => {
  it("are the Bridge page's own marks by the kind the API gives: Solana, Rome, Ethereum", () => {
    const solana = renderToStaticMarkup(<ChainMark chain={{ kind: "solana", name: "Solana" }} />);
    expect(solana).toContain('class="sg-cm solana"');
    expect(solana).toContain("linear-gradient(135deg,#9945FF,#14F195)");
    expect(solana).toContain("M6.8 15.6c.15-.15.35-.24.56-.24"); // the three bars of marks.tsx
    const ethereum = renderToStaticMarkup(<ChainMark chain={{ kind: "ethereum", name: "Ethereum Sepolia" }} />);
    expect(ethereum).toContain('class="sg-cm ethereum"');
    expect(ethereum).toContain("#627EEA");
    expect(ethereum).toContain("M12 1.5L4.5 12.5L12 16.5V1.5Z");
    const romeMark = renderToStaticMarkup(<ChainMark chain={{ kind: "rome", name: "Rome Test Chain" }} />);
    expect(romeMark).toContain('class="sg-cm rome"');
    expect(romeMark).toContain("#5E0A60");
    expect(romeMark).toContain("background:#FFFFFF");
    expect(romeMark).not.toContain("#FBF8F4");
    expect(romeMark).toContain('width="74%"');
    expect(romeMark).toContain('viewBox="1073 157 2005 1146"');
    for (const out of [solana, ethereum, romeMark]) expect(out).not.toMatch(/>[A-Z]<\/span>$/); // no letter badge
  });
  it("show the AggLayer route mark, served by the API, for an AggLayer chain; the chain's letter when the registry has none, or the logo does not come from the API", () => {
    const withLogo = renderToStaticMarkup(<ChainMark chain={chainRefOf(katana)} />);
    expect(withLogo).toContain('class="sg-cm agglayer logo"');
    expect(withLogo).toContain('<img src="/v1/logos/agglayer"');
    const without = renderToStaticMarkup(<ChainMark chain={chainRefOf({ ...katana, bridge: { name: "AggLayer" } })} />);
    expect(without).toContain('class="sg-cm agglayer txt"');
    expect(without).toContain(">K</span>");
    expect(renderToStaticMarkup(<ChainMark chain={{ kind: "agglayer", name: "Katana", logo: "https://evil.example/a.png" }} />)).not.toContain("<img");
    expect(chainLetter("  katana")).toBe("K");
    expect(chainLetter("")).toBe("?");
  });
  it("take a logo only from the API's /v1/logos/<asset> path", () => {
    expect(logoSrc("/v1/logos/sol")).toBe("/v1/logos/sol");
    expect(logoSrc("/v1/logos/lst_sol-2")).toBe("/v1/logos/lst_sol-2");
    for (const bad of ["https://cdn.example/sol.svg", "//cdn.example/sol.svg", "/v1/logos/../x", "/v1/logos/Sol", "/v1/logos/", "/v1/tokens", "data:image/svg+xml,x", "", null, undefined]) expect(logoSrc(bad as string | null | undefined), String(bad)).toBeNull();
  });
  it("name each side by kind: Solana, Rome, Ethereum, and every other AggLayer chain with the route mark", () => {
    expect(badgeOf({ kind: "solana" })).toEqual({ kind: "solana", name: "Solana" });
    expect(badgeOf({ kind: "rome", chain: rome }).kind).toBe("rome");
    expect(badgeOf({ kind: "other", chain: eth })).toEqual({ kind: "ethereum", name: "Ethereum Sepolia", logo: AGG_LOGO });
    expect(badgeOf({ kind: "other", chain: katana })).toEqual({ kind: "agglayer", name: "Katana Bokuto", logo: AGG_LOGO });
    expect(badgeOf({ kind: "other", chain: null }).kind).toBe("agglayer");
  });
});

describe("token marks", () => {
  it("show the token's logo from the API, with the chain it is on as a badge made of the chain's real mark", () => {
    const out = renderToStaticMarkup(<TokenMark symbol="wSOL" logo="/v1/logos/sol" badge={{ kind: "solana", name: "Solana" }} />);
    expect(out).toMatch(/class="sg-av m[0-5]"/); // the letter stays until the image has loaded (tokenMark.mounted.test.tsx)
    expect(out).toContain('<img src="/v1/logos/sol"');
    expect(out).toContain('<span class="sg-badge"><span class="sg-cm solana"');
    expect(out).toContain("hidden"); // the image is hidden until it has loaded
  });
  it("keep the letter circle when the token has no logo, and when the logo is not one of the API's", () => {
    const none = renderToStaticMarkup(<TokenMark symbol="mSOL" />);
    expect(none).toMatch(/class="sg-av m[0-5]"/);
    expect(none).toContain('data-letter="M"');
    expect(none).not.toContain("<img");
    expect(renderToStaticMarkup(<TokenMark symbol="mSOL" logo="https://evil.example/x.png" />)).toMatch(/class="sg-av m[0-5]" aria-hidden="true" data-letter="M"/);
    expect(renderToStaticMarkup(<TokenMark symbol="tJITO" />)).toContain('data-letter="T"');
  });
  it("show on the bridge card: the From and To pills wear the token's logo, a token with none its letters, and the badges are real marks, never letters", () => {
    const out = page();
    expect(out.match(/<img src="\/v1\/logos\/sol"/g)).toHaveLength(2);
    expect(out).toContain('class="sg-cm solana"');
    expect(out).toContain('class="sg-cm ethereum"'); // the To side is Ethereum Sepolia
    const noLogo = page({ mint: tokens[1]!.mint });
    expect(noLogo).not.toContain("/v1/logos/sol");
    expect(noLogo).toContain(">mSOL");
    expect(out).not.toMatch(/class="sg-badge (sol|eth|rome)"/);
    expect(out).not.toMatch(/<span class="sg-badge">[A-Z]<\/span>/);
  });
  it("put the wallet's own icon, never a chain mark, on the wallet chip of a connected side (the generic wallet glyph when it shared none)", () => {
    const out = page({ wallets: { solana: SOL, evm: EVM } });
    expect(out).toMatch(/aria-label="Solana wallet BsdL…YxMX"[^>]*><span class="sg-wm glyph"/);
    expect(out).toMatch(/aria-label="EVM wallet 0x5667…e597"[^>]*><span class="sg-wm glyph"/);
    const bar = out.slice(out.indexOf('class="sg-wallets"'), out.indexOf('class="sg-wallets"') + 1200);
    expect(bar).not.toContain("sg-cm solana");
    expect(bar).not.toContain("sg-cm ethereum");
  });
});

describe("the Route row", () => {
  it("wears the AggLayer mark from the registry's asset when the chain's bridge carries one, else the first letter of the bridge's name", () => {
    const withLogo = renderToStaticMarkup(<RouteRow route={routeFor(katana)!} />);
    expect(withLogo).toContain('<span class="mark logo"');
    expect(withLogo).toContain('<img src="/v1/logos/agglayer"');
    const letter = renderToStaticMarkup(<RouteRow route={routeFor({ ...katana, bridge: { name: "AggLayer", by: "Polygon" } })!} />);
    expect(letter).toContain('<span class="mark" aria-hidden="true">A</span>');
    expect(letter).not.toContain("<img");
    expect(routeFor(katana)).toEqual({ name: "AggLayer", by: "Polygon", mark: "A", logo: AGG_LOGO });
  });
});

describe("the big button", () => {
  const form = (over: Partial<FormState> = {}): FormState => ({
    direction: "fromRome", romeSide: "solana", otherId: 0, chains: [rome, eth, katana], bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: null, solana: null }, custom: null,
    evmChainId: null, ethereumChainId: 11155111, romeChainId: 100, quote: { kind: "idle" }, canBridge: true, amountCheck: { kind: "empty" }, ...over,
  });
  it("asks for the sending wallet first, then for the receiving wallet, each by its kind, then goes on with the amount", () => {
    expect(ctaText(ctaState(form()))).toBe("Connect a wallet");
    const destination = ctaState(form({ wallets: { solana: SOL, evm: null } }));
    expect(destination).toEqual({ kind: "destination", lane: "evm", text: "Connect an EVM wallet", disabled: false });
    expect(ctaText(destination)).toBe(connectText("evm"));
    expect(ctaState(form({ wallets: { solana: SOL, evm: EVM } }))).toMatchObject({ kind: "amount", text: "Enter an amount" });
  });
  it("names the kind of wallet the destination needs by the chain that receives: EVM for an AggLayer chain or Rome, Solana for Solana", () => {
    expect(ctaState(form({ direction: "toRome", wallets: { evm: EVM, solana: null } }))).toMatchObject({ kind: "destination", lane: "solana" });
    expect(ctaState(form({ direction: "fromRome", romeSide: "rome", evmChainId: 100, wallets: { evm: EVM, solana: null } })).kind).toBe("amount"); // one EVM wallet is both sides
    expect(ctaState(form({ direction: "toRome", romeSide: "rome", wallets: { evm: null, solana: SOL } }))).toMatchObject({ kind: "connect" });
  });
  it("keeps the other states in their order: closed first, a typed address counts as a destination, and the destination comes before a network switch", () => {
    expect(ctaState(form({ bridge: { kind: "loading" }, wallets: { solana: SOL, evm: null } })).kind).toBe("loading");
    expect(ctaState(form({ bridge: { kind: "failed" }, wallets: { solana: SOL, evm: null } })).kind).toBe("reload");
    expect(ctaState(form({ bridge: { kind: "ready", switches: { outbound: false, inbound: false } }, wallets: { solana: SOL, evm: null } })).kind).toBe("closed");
    expect(ctaState(form({ wallets: { solana: SOL, evm: null }, custom: { lane: "evm", address: EVM, side: "other:0" } })).kind).toBe("amount");
    expect(ctaState(form({ direction: "toRome", romeSide: "rome", otherId: 0, wallets: { evm: EVM, solana: null }, evmChainId: 1 })).kind).toBe("switch");
    expect(ctaState(form({ direction: "toRome", wallets: { evm: EVM, solana: null }, evmChainId: 1 })).kind).toBe("destination");
  });
  it("lets a blocking amount win over a missing receiving wallet and a wrong network, never over bridging being closed", () => {
    const over: FormState["amountCheck"] = { kind: "over", symbol: "SOL" };
    expect(ctaState(form({ wallets: { solana: SOL, evm: null }, amountCheck: over }))).toMatchObject({ kind: "balance", text: "Not enough SOL", disabled: true });
    expect(ctaState(form({ direction: "toRome", romeSide: "rome", otherId: 0, wallets: { evm: EVM, solana: null }, evmChainId: 1, amountCheck: over }))).toMatchObject({ kind: "balance", disabled: true });
    expect(ctaState(form({ wallets: { solana: SOL, evm: null }, amountCheck: { kind: "large" } }))).toMatchObject({ kind: "large", text: "Amount too large" });
    expect(ctaState(form({ bridge: { kind: "ready", switches: { outbound: false, inbound: false } }, wallets: { solana: SOL, evm: null }, amountCheck: over })).kind).toBe("closed");
  });
  it("each connect button asks for the kind of wallet that is missing, and no other state asks", () => {
    expect(connectFor(ctaState(form()))).toBe("solana");
    expect(connectFor(ctaState(form({ wallets: { solana: SOL, evm: null } })))).toBe("evm");
    expect(connectFor(ctaState(form({ wallets: { solana: SOL, evm: EVM } })))).toBeNull();
  });
  it("says Connect a wallet, naming no kind, while no wallet is connected (the one chooser lists both)", () => {
    expect(ctaState(form())).toMatchObject({ kind: "connect", lane: "solana", text: "Connect a wallet" });
    expect(ctaState(form({ wallets: { solana: null, evm: EVM }, direction: "toRome" }))).toMatchObject({ kind: "destination", text: "Connect a Solana wallet" });
  });
  it("shows on the page: Connect a wallet, then Connect an EVM wallet as an enabled button, then Enter an amount", () => {
    const first = cta(page());
    expect(first?.[2]).toBe("Connect a wallet");
    const second = cta(page({ wallets: { solana: SOL, evm: null } }));
    expect(second?.[2]).toBe("Connect an EVM wallet");
    expect(second?.[1]).not.toContain("disabled"); // clickable, like the source one
    expect(first?.[1]).not.toContain("disabled");
    const third = cta(page({ wallets: { solana: SOL, evm: EVM } }));
    expect(third?.[2]).toBe("Enter an amount");
    expect(third?.[1]).toContain("disabled");
  });
  it("is the same button for both: one class, no state of its own, and it works from the other direction too", () => {
    const out = page({ direction: "toRome", wallets: { evm: EVM, solana: null } });
    expect(cta(out)?.[2]).toBe("Connect a Solana wallet");
    // The wallets are in the bar: the EVM wallet is a chip, the missing Solana wallet an add-chip. The boxes carry no Connect of their own.
    expect(out).toContain('aria-label="Connect Solana wallet"');
    expect(out).toMatch(/aria-label="EVM wallet 0x/);
    expect(out).not.toMatch(/aria-label="To"[\s\S]*sg-nc/);
  });
  it("is wired: the button asks connectFor and opens the one chooser, for the kinds the route needs and does not have", () => {
    const card = readFileSync(join(import.meta.dirname, "BridgeCard.tsx"), "utf8");
    expect(card).toContain("const lane = connectFor(btn);");
    expect(card).toContain("CONNECT_EVENT");
    expect(card).toContain("needed(send, receive).filter((l) => p.wallets[l] === null)");
    expect(card).not.toContain("setChooser");
  });
});

describe("the AggLayer chain choice", () => {
  const tiles = (html: string) => html.match(/class="sg-tile sg-chain"/g)?.length ?? 0;
  const rows = (html: string) => html.match(/class="sg-crow"/g)?.length ?? 0;

  it("keeps the design's tiles for 1 chain, with no placeholder tile for the ones still to come", () => {
    const out = renderToStaticMarkup(<TokenPicker {...pickerProps(chainList(1))} />);
    expect(tiles(out)).toBe(1);
    expect(out).not.toContain("More as they join");
    expect(out).not.toContain("Search chains");
    expect(rows(out)).toBe(0);
  });
  it("keeps the tiles at 6 chains, each with its real mark", () => {
    const out = renderToStaticMarkup(<TokenPicker {...pickerProps(chainList(CHAIN_TILES_MAX))} />);
    expect(CHAIN_TILES_MAX).toBe(6);
    expect(tiles(out)).toBe(6);
    expect(out).not.toContain("More as they join");
    expect(out).not.toContain("Search chains");
    expect(out).toContain('class="sg-cm ethereum"');
    expect(out.match(/class="sg-cm agglayer logo"/g)).toHaveLength(5);
  });
  it("shows a search box and a scrolling list of rows above 6 chains (12 here): the real mark and the name in each", () => {
    const chains = chainList(12);
    const out = renderToStaticMarkup(<TokenPicker {...pickerProps(chains)} />);
    expect(tiles(out)).toBe(0);
    expect(out).not.toContain("More as they join");
    expect(out).toContain("Search chains");
    expect(out).toContain('placeholder="Search a chain"');
    expect(out).toContain('role="listbox" aria-label="AggLayer chains"');
    expect(rows(out)).toBe(12);
    expect(out).toContain('class="sg-cm ethereum"'); // Ethereum's row keeps Ethereum's mark
    expect(out.match(/class="sg-cm agglayer logo"/g)).toHaveLength(11);
    for (const c of chains.filter((x) => x.kind !== "rome")) expect(out).toContain(`<span class="name">${c.name}</span>`);
    expect(out).toMatch(/role="option" aria-selected="true" class="sg-crow"[^>]*>(?:(?!sg-crow)[\s\S])*Ethereum Sepolia/); // the chosen chain is marked
  });
  it("turns to the list at 7 chains, the first above the tiles' limit", () => {
    expect(rows(renderToStaticMarkup(<TokenPicker {...pickerProps(chainList(7))} />))).toBe(7);
  });
  it("searches the list by name, whatever the case, and says so when nothing matches", () => {
    const chains = chainList(12).filter((c) => c.kind !== "rome");
    expect(matchChains(chains, "")).toHaveLength(12);
    expect(matchChains(chains, "  ")).toHaveLength(12);
    expect(matchChains(chains, "ethereum").map((c) => c.name)).toEqual(["Ethereum Sepolia"]);
    expect(matchChains(chains, "CHAIN b")).toHaveLength(1);
    expect(matchChains(chains, "chain")).toHaveLength(11);
    expect(matchChains(chains, "nothing like it")).toEqual([]);
    const picker = readFileSync(join(import.meta.dirname, "TokenPicker.tsx"), "utf8");
    expect(picker).toContain("No chain matches that.");
    expect(picker).toContain("matchChains(otherChains, chainQuery)");
  });
  it("keeps the list inside the dialog: its own scroll with a height limit tied to the window, on the desktop and the phone", () => {
    const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
    const rule = css.split("\n").find((l) => l.startsWith(".sg-chainlist {")) ?? "";
    expect(rule).toContain("max-height: min(232px, 34vh)");
    expect(rule).toContain("overflow-y: auto");
    // No phone rule widens or lifts the limit, and the dialog's veil keeps its own scroll for the rest.
    expect(css.split("@media (max-width: 640px)")[1] ?? "").not.toContain(".sg-chainlist");
    expect(css).toMatch(/\.sg-veil \{[^}]*overflow-y: auto/);
  });
});

describe("the Rome side of the picker", () => {
  it("shows Solana's and Rome's real marks on the two tiles, not letters", () => {
    const out = renderToStaticMarkup(<TokenPicker {...pickerProps([rome, eth, katana], { title: "Send from.", side: { kind: "solana" } })} />);
    expect(out).toContain('class="sg-cm solana"');
    expect(out).toContain('class="sg-cm rome"');
    expect(out).not.toContain('<span class="dot">S</span>');
    expect(out).not.toContain("logomark-purple");
  });
  it("shows each token's logo in its row, and its letters when it has none", () => {
    const out = renderToStaticMarkup(<TokenPicker {...pickerProps([rome, eth, katana], { title: "Send from.", side: { kind: "solana" } })} />);
    expect(out).toContain('<img src="/v1/logos/sol"');
    expect(out).toContain(">mSOL");
  });
});

describe("Rome chain mark ring", () => {
  const read = (f: string) => readFileSync(join(__dirname, f), "utf8");
  const rule = (css: string, sel: string) => css.replace(/\/\*[\s\S]*?\*\//g, "").split("}").map((r) => r.trim()).find((r) => r.startsWith(sel + " {")) ?? "";
  it("is an outer ring, and the glyph and badge parents do not clip it", () => {
    const css = read("screens.css");
    expect(rule(css, ".sg-cm.rome")).toMatch(/box-shadow:\s*0 0 0 1\.5px var\(--mark-0\)/);
    expect(rule(css, ".sg-glyph")).toMatch(/border-radius/);
    expect(rule(css, ".sg-glyph")).not.toMatch(/overflow/);
    expect(rule(css, ".sg-badge")).toMatch(/position: absolute/);
    expect(rule(css, ".sg-badge")).not.toMatch(/overflow/);
    expect(read("../app/theme.css")).toMatch(/:root\[data-rome-theme="dark"\] \.sg-cm\.rome \{ box-shadow: 0 0 0 1\.5px var\(--bridge\)/);
  });
});
