// The app shell and the screens' accessibility: the Add a token page's card while the app loads, the rows of the lists (one pick button, the other controls beside it), the wallet menu and the payer without menu or radio roles,
// the logo's file input in the tab order, and the style sheet's rules for focus, links, forced colours and a phone's fields.
import { buildView } from "../errors/view";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import type { AddViewProps } from "../addtoken/viewProps";
import { facts } from "../addtoken/fixtures";
import { TESTNET_SOLANA } from "../app/networkFixtures";
import { NewAddTokenView } from "./AddPage";
import { LogoSlot } from "./CardParts";
import { NewScreens } from "./NewScreens";
import { TokenPicker, type TokenPickerProps } from "./TokenPicker";
import { WalletBar } from "./WalletBar";

const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
const themeCss = readFileSync(join(import.meta.dirname, "..", "app", "theme.css"), "utf8");
const noop = () => {};
const plain = (h: string): string => h.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ").trim();
const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, explorerUrl: "https://rome.example", solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111 },
];
const tokens = [
  { address: "0xaa", mint: "So11111111111111111111111111111111111111112", symbol: "wSOL", name: "Solana", decimals: 9, addedBy: "rome", verified: true },
  { address: "0xcc", mint: "Mint3333333333333333333333333333333333333333", symbol: "tJITO", name: "Jito test", decimals: 9, addedBy: "user" },
] as TokenEntry[];
const base: ScreenProps = {
  tab: "add", chains, tokens, loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: null, amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
};
const screen = (p: Partial<ScreenProps> = {}) => renderToStaticMarkup(<NewScreens {...base} {...p} />);

describe("the Add a token page while the app loads", () => {
  it("is the page's own card with the box held and one line while the switches are read, not the Solana-only page (which would throw away a pasted mint)", () => {
    const out = screen({ bridge: { kind: "loading" } });
    expect(plain(out)).toContain("Add a token.");
    expect(out).toMatch(/<input[^>]*disabled=""/);
    expect(out).toContain('aria-busy="true"');
    expect(plain(out)).toContain("Loading…");
    expect(out).not.toContain('id="add-token-mint"');
  });
  it("says it could not reach Solgate, with a Try again that loads the page again, when the switches cannot be read", () => {
    const out = screen({ bridge: { kind: "failed" } });
    expect(plain(out)).toContain("Solgate could not load this list. Try again");
    expect(out).toMatch(/role="alert"[^>]*>Solgate could not load this list\. Try again\. <button type="button" class="sg-link">Try again<\/button>/);
    expect(out).not.toContain('id="add-token-mint"');
  });
  it("holds where Rome token setup is on (the foreign switch) while the chain list is read, and says so when it cannot be read", () => {
    const on = { kind: "ready", switches: { outbound: true, inbound: true, foreignSpl: true } } as const;
    expect(plain(screen({ bridge: on, chains: null }))).toContain("Loading…");
    expect(plain(screen({ bridge: on, chains: null, loadFailed: true }))).toContain("Solgate could not load this list.");
  });
  it("is the Solana flow as before where the deployment sets nothing up on Rome, even before the chain list is read", () => {
    expect(screen({ chains: null })).toContain('id="add-token-mint"');
    expect(screen()).toContain('id="add-token-mint"');
  });
  it("has the network pill on a testnet only: none until the name arrives, and the wallets keep the right end without it", () => {
    expect(screen({ chains: null })).not.toContain("sg-net");
    expect(screen()).toMatch(/<span class="sg-net"><i aria-hidden="true"><\/i>TESTNET<\/span>/);
    expect(css).toMatch(/\.sg-tabs \+ \.sg-wallets \{ margin-left: auto; \}/);
  });
});

describe("the cost of adding a Solana token", () => {
  const props: AddViewProps = {
    text: "OTHER", onText: noop, facts: { kind: "ready", facts: facts({ name: "Samoyed Coin", symbol: "SAMO", decimals: 9, supply: "1000000000000000000", mintAuthority: null, freezeAuthority: null }) }, solana: TESTNET_SOLANA, open: "open",
    wallets: { evm: null, solana: "SolWallet1111111111111111111111111111111111" }, add: { kind: "idle" }, onAdd: noop, onConnect: noop, bridgeFailed: false, onBridgeIt: noop,
  };
  const view = (p: Partial<AddViewProps>) => plain(renderToStaticMarkup(<NewAddTokenView {...props} {...p} text="" />));
  it("is shown to a Solana wallet, and not to an EVM wallet (which pays in its own coin: the SOL figure is not its cost)", () => {
    expect(view({})).toContain("Adding costs ≈ 0.04 SOL, from your wallet.");
    expect(view({ wallets: { evm: "0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597", solana: null } })).not.toContain("0.04 SOL");
    expect(view({ wallets: { evm: "0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597", solana: null } })).toContain("Add SAMO");
  });
  it("puts a Try again beside a failed check of the mint when the page can read it again", () => {
    const view = buildView("D13", {});
    const failed = { facts: { kind: "failed", message: view.message, view } as const };
    expect(renderToStaticMarkup(<NewAddTokenView {...props} {...failed} text="" onRetry={noop} />)).toMatch(/Solgate cannot check this token right now\.<\/span><span class="sg-err-actions"><button type="button" class="sg-ilink">Try again<\/button>/);
    expect(plain(renderToStaticMarkup(<NewAddTokenView {...props} {...failed} text="" />))).not.toContain("Try again");
  });
});

describe("the rows of a list", () => {
  const picker = (over: Partial<TokenPickerProps> = {}) => renderToStaticMarkup(<TokenPicker {...({
    title: "Send from.", side: { kind: "solana" }, romeSide: "solana", onRomeSide: noop, chains, onOther: noop, tokens, mint: tokens[0]!.mint, onMint: noop,
    solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null,
    ethereumChainId: 11155111, onUseNew: noop, onAddToken: noop, onClose: noop, details: true, ...over,
  } as TokenPickerProps)} />);
  const picks = (html: string): string[] => [...html.matchAll(/<button type="button" class="sg-pick"[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1]!);
  it("is a list of items, each with one pick button named for the token, and the picked one marked", () => {
    // Details off: every token is a row. Details on: the verified tokens and the wallet's holdings.
    const out = picker({ details: false });
    expect(out).toContain('<ul class="sg-trows">');
    expect(out).not.toContain('class="sg-rows"');
    expect(out.match(/<li class="sg-trow( picked)?">/g)).toHaveLength(2);
    expect(out.match(/<li class="sg-trow picked">/g)).toHaveLength(1);
    expect(picks(out)).toHaveLength(2);
    expect(out.match(/<button type="button" class="sg-pick" aria-label="[^"]+" aria-describedby="[^"]+" aria-current="true">/g)).toHaveLength(1);
    expect(picks(picker())).toHaveLength(1);
  });
  it("holds no link and no button inside the pick button (it is empty): the explorer link, About and the star are in the row, each with its own label, the link and About inline after the address as before", () => {
    const out = picker();
    for (const inside of picks(out)) expect(inside).toBe("");
    expect(out).toMatch(/<span class="rest">[^<]*<\/span> <a href="[^"]+"[^>]*aria-label="Open SOL in the explorer">↗<\/a><\/small>/);
    expect(out).toContain(`class="sg-info" aria-label="About SOL"`);
    expect(out).toContain('aria-label="Add SOL to favorites"');
  });
  it("uses no option, listbox or menu role for the token rows (they are buttons in a list)", () => {
    const out = picker();
    expect(out).not.toContain('role="option" tabindex');
    expect(out).not.toMatch(/role="listbox" aria-label="Tokens"/);
    expect(out).toContain('role="group" aria-label="Tokens"');
  });
  it("keeps the group headings as headings of lists", () => {
    const out = picker();
    expect(out).toMatch(/class="sg-group">Verified<\/div><ul class="sg-trows">/);
  });
  it("draws no hairline between token rows: the Claim and Activity rule is on .sg-rows, which the token lists do not use", () => {
    expect(css).toMatch(/\.sg-rows > li \+ li \{ border-top:/);
    expect(css).not.toMatch(/\.sg-trows[^{]*li \+ li/);
    expect(css).not.toMatch(/\.sg-trow(?![a-z-])[^{]*\+ \.sg-trow[^{]*\{[^}]*border-top/);
  });
  it("gives the link and About in a row a 24 px target, with the row as it was (they stay in the line, and a phone's row has none of them as before)", () => {
    expect(css).toMatch(/\.sg-trow \.text small a \{[^}]*min-width: 24px; min-height: 24px;/);
    // About is the one control a phone's row keeps, at the row's end.
    expect(css).toMatch(/\.sg-trow \.sg-end button\.sg-info \{[^}]*min-width: 24px; min-height: 24px;/);
    expect(css).toMatch(/\.sg-star \{[^}]*width: 32px; height: 32px;/);
    const phone = css.slice(css.indexOf("@media (max-width: 640px) {"));
    expect(phone).toContain(".sg-trow .text small .rest, .sg-trow .text small a { display: none; }");
    expect(phone).not.toContain("button.sg-info { display: none; }");
    expect(css).toMatch(/\.sg-trow \{ position: relative; display: flex; align-items: center; gap: 14px; padding: 11px 14px;/);
  });
  it("marks the picked row in both looks by a class on the row (no :has(), no dead aria-selected rule), and its button fills the row so a tap anywhere on it picks", () => {
    expect(css).toContain(".sg-trow.picked {");
    expect(themeCss).toContain(".sg-trow.picked");
    expect(css).not.toContain(":has(.sg-pick");
    expect(themeCss).not.toContain(":has(.sg-pick");
    expect(css).not.toContain(".sg-trow[aria-selected");
    expect(themeCss).not.toContain(".sg-trow[aria-selected");
    expect(css).toMatch(/\.sg-pick \{ position: absolute; z-index: 1; inset: 0;/);
  });
  it("puts the pick button above the row's own marks and balance (the token mark and the balance note are positioned), and the row's links and buttons above the pick button, so a tap anywhere else on the row picks", () => {
    expect(css).toMatch(/\.sg-av \{ position: relative;/);
    expect(css).toMatch(/\.sg-pick \{[^}]*z-index: 1;/);
    expect(css).toMatch(/\.sg-trow a, \.sg-trow button:not\(\.sg-pick\) \{ position: relative; z-index: 2; \}/);
  });
  it("describes each pick button by the row's own text (symbol, tags, sub-line), so a Legacy row and the current row of one token are told apart", () => {
    const out = picker({ details: false });
    const ids = [...out.matchAll(/class="sg-pick" aria-label="[^"]+" aria-describedby="([^"]+)"/g)].map((m) => m[1]!);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) expect(out).toContain(`<span class="text" id="${id}">`);
  });
});

describe("the wallet chips and their menu", () => {
  const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
  it("has no menu role and no menu items: the chips are buttons, the menu is a group of buttons (nothing here is a menu with arrow keys)", () => {
    const out = renderToStaticMarkup(<WalletBar wallets={{ solana: SOL, evm: null }} names={{ solana: "Phantom", evm: null }} onConnect={noop} onDisconnect={noop} />);
    expect(out).not.toMatch(/role="menu"|role="menuitem"|aria-haspopup="menu"/);
    expect(out).toMatch(/<button type="button" class="sg-chip" aria-expanded="false" aria-label="Phantom BsdL…YxMX"/);
  });
});

describe("the logo's file input", () => {
  const slot = (props: Partial<Parameters<typeof LogoSlot>[0]> = {}) => renderToStaticMarkup(<LogoSlot file={null} onChoose={noop} {...props} />);
  it("is out of sight with the screen-reader class and not hidden, so the keyboard can reach it (a hidden input cannot be focused)", () => {
    const out = slot();
    expect(out).toMatch(/<input type="file" class="sg-sr"/);
    expect(out).not.toMatch(/<input[^>]*\shidden/);
    expect(slot({ file: { name: "a.png", size: 10 } })).toMatch(/<input type="file" class="sg-sr"/);
  });
  it("shows the focus on its label", () => {
    expect(css).toContain(".sg-slot label:focus-within { outline: 2px solid var(--rome-purple); outline-offset: 2px; }");
    expect(css).toContain(".sg-slot label { position: relative; }");
  });
  it("says what happens to the image: press Add logo where there is that button, and the words the card gives where there is none", () => {
    expect(plain(slot())).toContain("Pick the image, then press Add logo.");
    expect(plain(slot({ hint: "Added after you start, one more signature." }))).toContain("Added after you start, one more signature.");
    expect(plain(slot({ hint: "Added after you start, one more signature." }))).not.toContain("press Add logo");
  });
});

describe("the style sheet", () => {
  it("styles the 'Connect a wallet' link as a link: coloured and underlined, not plain text", () => {
    expect(css).toMatch(/\.sg \.sg-ilink \{[^}]*color: var\(--rome-purple\);[^}]*text-decoration: underline;/);
  });
  it("sets a phone's fields to 16 px, so the page does not zoom when one takes the focus", () => {
    const phone = css.slice(css.indexOf("/* A phone zooms the page"));
    expect(phone).toMatch(/@media \(max-width: 640px\) \{\s*\.sg \.sg-search input, \.sg \.sg-search input\.mono, \.sg \.sg-mint input, \.sg \.sg-ns input \{ font-size: 16px; \}/);
  });
  it("keeps the button, the current page, the chosen row and the chosen payer visible in forced colours, as outlines or borders", () => {
    const forced = css.slice(css.indexOf("@media (forced-colors: active)"));
    expect(forced).toContain(".sg-cta { border: 2px solid ButtonText; }");
    expect(forced).toContain('.sg-tab[aria-current="page"] { outline: 2px solid Highlight;');
    expect(forced).toContain('.sg-trow.picked { outline: 2px solid Highlight;');
    expect(forced).toContain('.sg-payopt[aria-pressed="true"]');
    // Nothing changes in the normal colours: the rules above are inside the forced-colours query only.
    expect(css.slice(0, css.indexOf("@media (forced-colors: active)"))).not.toContain("ButtonText");
  });
  it("marks the chosen payer by aria-pressed in both looks", () => {
    expect(css).toContain('.sg-payopt[aria-pressed="true"]');
    expect(themeCss).toContain('.sg-payopt[aria-pressed="true"]');
    expect(css).not.toContain('aria-checked');
    expect(themeCss).not.toContain('aria-checked');
  });
});
