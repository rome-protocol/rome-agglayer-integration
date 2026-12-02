import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { loadSwitches } from "../app/api";
import type { ChainView, TokenEntry } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { TESTNET_SOLANA } from "../app/networkFixtures";
import type { AddViewProps } from "../addtoken/viewProps";
import { MINT, OTHER, facts } from "../addtoken/fixtures";
import { NewAddTokenView } from "./AddPage";
import { AboutPanelView, VerifiedMark } from "./About";
import { chainLink, detailRows, detailsOn, plainTokens, subParts } from "./details";
import { logoSrc } from "./Marks";
import { NewScreens } from "./NewScreens";
import { readQueue, TokenPicker, type TokenPickerProps } from "./TokenPicker";

const noop = () => {};
const view = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const chains: ChainView[] = [
  view({ networkId: 1, name: "Rome Hadrian", kind: "rome", chainId: 100, solana: TESTNET_SOLANA, explorerUrl: "https://rome.example", bridge: null }),
  view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } }),
  view({ networkId: 9, name: "Katana Bokuto", kind: "agglayer", explorerUrl: "https://kat.example", bridge: { name: "AggLayer" } }),
];
const ORIGIN = `0x${"7a1c".repeat(10)}`;
const COPY = `0x${"5d2e".repeat(10)}`;
const SOL_MINT = "So11111111111111111111111111111111111111112";
const MSOL = "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So";
const USDT_MINT = "4Qm7Zk2pRtYh8WvXc3nLd9sBfJgAeU6iNoPqTrMwK5aH";
const tokens: TokenEntry[] = [
  { address: "0xaa", mint: SOL_MINT, symbol: "SOL", name: "Solana", decimals: 9, addedBy: "rome", verified: true, logo: `/v1/logos/mint/${SOL_MINT}`, evm: { "0": COPY, "9": null } },
  { address: "0xbb", mint: MSOL, symbol: "mSOL", name: "Marinade staked SOL", decimals: 9, addedBy: "rome", verified: true, logo: "/v1/logos/msol" },
  { address: "0xdd", mint: USDT_MINT, symbol: "USDT", name: "Tether USD (Rome)", decimals: 6, addedBy: "rome", originNetwork: 0, originToken: ORIGIN, splDecimals: 6, adapter: "0xad", provenance: "Set up by a user", verified: false, evm: { "0": ORIGIN, "9": null } },
  { address: "0xee", mint: MINT, symbol: "JUNK", name: "Junk", decimals: 6, addedBy: "user", provenance: "Added by a user", verified: false },
];
const text = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const pickerProps = (over: Partial<TokenPickerProps> = {}): TokenPickerProps => ({
  title: "Send from.", side: { kind: "solana" }, romeSide: "solana", onRomeSide: noop, chains, onOther: noop, tokens, mint: SOL_MINT, onMint: noop, solana: TESTNET_SOLANA,
  wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null, ethereumChainId: 11155111, onUseNew: noop, onAddToken: noop, onClose: noop, ...over,
});

describe("token logos", () => {
  it("are loaded only from the API's /v1/logos paths: a registry asset or a stored mint logo, nothing else", () => {
    expect(logoSrc("/v1/logos/msol")).toBe("/v1/logos/msol");
    expect(logoSrc(`/v1/logos/mint/${SOL_MINT}`)).toBe(`/v1/logos/mint/${SOL_MINT}`);
    for (const bad of ["https://evil.example/x.png", "//evil.example/x.png", "/v1/logos/mint/", "/v1/logos/mint/../../x", "/v1/logos/mint/not base58!", "/v1/logos/mint/a/b", "/v1/other/mint/x", "data:image/png;base64,AAAA", undefined, null]) {
      expect(logoSrc(bad as string | undefined)).toBeNull();
    }
  });
  it("never reach the page from anywhere else: a token whose logo is another site's draws its letters, in the picker and in About", () => {
    const evil: TokenEntry = { ...tokens[0]!, logo: "https://evil.example/x.png" };
    expect(renderToStaticMarkup(<TokenPicker {...pickerProps({ tokens: [evil], details: true })} />)).not.toContain("evil.example");
    const about = renderToStaticMarkup(<AboutPanelView token={evil} side={{ kind: "solana" }} chains={chains} solana={TESTNET_SOLANA} facts={{ kind: "idle" }} onUse={noop} onClose={noop} />);
    expect(about).not.toContain("evil.example");
    expect(about).not.toContain("<img");
  });
});

describe("the switch", () => {
  it("is read from /v1/switches only when it is exactly true", async () => {
    const answer = (body: object) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
    expect((await loadSwitches(answer({ outbound: true, inbound: true, tokenDetails: true }))).tokenDetails).toBe(true);
    expect((await loadSwitches(answer({ outbound: true, inbound: true, tokenDetails: false }))).tokenDetails).toBeUndefined();
    expect((await loadSwitches(answer({ outbound: true, inbound: true, tokenDetails: "true" }))).tokenDetails).toBeUndefined();
  });
});

describe("with token details OFF", () => {
  it("is on only when the switches answer says so", () => {
    expect(detailsOn({ kind: "ready", switches: { outbound: true, inbound: true, tokenDetails: true } })).toBe(true);
    expect(detailsOn({ kind: "ready", switches: { outbound: true, inbound: true } })).toBe(false);
    expect(detailsOn({ kind: "loading" })).toBe(false);
    expect(detailsOn({ kind: "failed" })).toBe(false);
  });
  it("takes the details off the tokens, so every screen draws what it drew before", () => {
    const plain = plainTokens(tokens)!;
    expect(plain.map((t) => [t.verified, t.provenance, t.evm])).toEqual([[undefined, undefined, undefined], [undefined, undefined, undefined], [undefined, undefined, undefined], [undefined, undefined, undefined]]);
    expect(plain[0]!.logo).toBe(`/v1/logos/mint/${SOL_MINT}`); // a stored mint logo stays: a logo is part of a token's identity
    expect(plain[1]!.logo).toBe("/v1/logos/msol"); // so does a registry logo
    expect(plainTokens(null)).toBeNull();
  });
  it("shows the picker as it is: no verified mark, no About, no groups, today's footer, today's rows", () => {
    const out = renderToStaticMarkup(<TokenPicker {...pickerProps({ tokens: plainTokens(tokens)! })} />);
    expect(out).not.toMatch(/Verified|About |Set up by|In your wallet/);
    expect(out).toContain("Added by people");
    expect(out).toContain("Not listed? Paste its mint address.");
    expect(out.match(/class="sg-pick"/g)).toHaveLength(4);
    expect(renderToStaticMarkup(<TokenPicker {...pickerProps({ tokens: plainTokens(tokens)!, details: false })} />)).toBe(out);
  });
  it("shows the bridge card as it is: the same page whatever details the API sent", () => {
    const base: ScreenProps = {
      tab: "bridge", chains, tokens, loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
      ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: SOL_MINT, amount: "", balance: null, quote: { kind: "idle" }, error: null, busy: false,
      onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
    };
    const off = renderToStaticMarkup(<NewScreens {...base} />);
    expect(off).toContain(`<img src="/v1/logos/mint/${SOL_MINT}"`);
    expect(off).toBe(renderToStaticMarkup(<NewScreens {...base} tokens={plainTokens(tokens)!} />));
    const on = renderToStaticMarkup(<NewScreens {...base} bridge={{ kind: "ready", switches: { outbound: true, inbound: true, ["tokenDetails"]: true } }} />);
    expect(on).toContain(`<img src="/v1/logos/mint/${SOL_MINT}"`);
  });
});

describe("the picker with token details ON", () => {
  it("lists the verified tokens first, each with the Verified mark, its logo and a way to About; a token nobody verified and the wallet does not hold is left out", () => {
    const out = renderToStaticMarkup(<TokenPicker {...pickerProps({ details: true })} />);
    expect(out).toContain('<div class="sg-group">Verified</div>');
    expect(out.match(/class="sg-pick"/g)).toHaveLength(2);
    expect(out.match(/Verified<\/span>/g)).toHaveLength(2);
    expect(out).toContain(`<img src="/v1/logos/mint/${SOL_MINT}"`);
    expect(out).toContain('aria-label="About SOL"');
    expect(out).toContain('aria-label="About mSOL"');
    expect(text(out)).not.toMatch(/USDT|JUNK/);
    expect(out).not.toContain("Added by people");
    expect(text(out)).toContain("Not listed? Paste its address.");
  });
  it("says nothing of a failed search while nothing is typed: an empty list shows only the footer", () => {
    const none = tokens.map((t) => ({ ...t, verified: false }));
    const out = renderToStaticMarkup(<TokenPicker {...pickerProps({ tokens: none, details: true })} />);
    expect(out).not.toContain("No token matches that.");
    expect(text(out)).toContain("Not listed? Paste its address.");
  });
  it("is in the canvas's words under a verified row: its name and where it is, a link to the explorer", () => {
    const out = text(renderToStaticMarkup(<TokenPicker {...pickerProps({ details: true })} />));
    expect(out).toContain("Marinade staked SOL · mSoL…m7So");
  });
  it("puts what the wallet holds first, the largest balance first, then the verified ones, with how each came", () => {
    const rows = detailRows(tokens, "", { [USDT_MINT]: "25.00", [MINT]: "0", [MSOL]: "0.50" });
    expect(rows.map((r) => [r.t.symbol, r.group])).toEqual([["USDT", "held"], ["mSOL", "held"], ["SOL", "verified"]]);
    expect(subParts(tokens[2]!, "4Qm7…K5aH", null, true).join(" · ")).toBe("Tether USD (Rome) · Set up by a user");
    expect(subParts(tokens[3]!, "Mint…1111", null, true).join(" · ")).toBe("Mint…1111 · Added by a user");
    expect(subParts(tokens[1]!, "mSoL…m7So", null, true).join(" · ")).toBe("Marinade staked SOL · mSoL…m7So");
    expect(subParts(tokens[0]!, "So111…1112", "from Ethereum Sepolia", true).join(" · ")).toBe("Solana · from Ethereum Sepolia");
  });
  it("finds any other token only by its pasted address, and a search by name reaches only the listed ones", () => {
    expect(detailRows(tokens, USDT_MINT, {}).map((r) => [r.t.symbol, r.group])).toEqual([["USDT", "found"]]);
    expect(detailRows(tokens, ORIGIN.toUpperCase().replace("0X", "0x"), {}).map((r) => r.t.symbol)).toEqual(["USDT"]);
    expect(detailRows(tokens, "usdt", {})).toEqual([]);
    expect(detailRows(tokens, "msol", {}).map((r) => r.t.symbol)).toEqual(["mSOL"]);
    expect(detailRows(tokens, "", { [MINT]: "—" }).map((r) => r.t.symbol)).toEqual(["SOL", "mSOL"]);
  });
  it("links a token on an AggLayer chain: its own address where it was born, its copy elsewhere, or says it is not there yet", () => {
    expect(chainLink(tokens[2]!, chains[1])).toEqual({ short: "0x7a1c…7a1c", href: `https://eth.example/address/${ORIGIN}` });
    expect(chainLink(tokens[0]!, chains[1])).toEqual({ short: "0x5d2e…5d2e", href: `https://eth.example/address/${COPY}` });
    expect(chainLink(tokens[0]!, chains[2])).toEqual({ short: "Not on Katana Bokuto yet: the first claim there creates it", href: null });
    expect(chainLink(tokens[1]!, chains[1])).toEqual({ short: "", href: null }); // not read yet: nothing is said
    const out = renderToStaticMarkup(<TokenPicker {...pickerProps({ details: true, side: { kind: "other", chain: chains[1]! } })} />);
    expect(out).toContain(`href="https://eth.example/address/${COPY}"`);
    expect(out).toContain('aria-label="Open SOL in the explorer"');
  });
});

describe("what the picker reads", () => {
  it("is every token with details on, so a held token past the 16th is listed; the first 16 with them off", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ ...tokens[3]!, mint: `Mint${i}`, symbol: `T${i}` }));
    expect(readQueue(many, true)).toHaveLength(20);
    expect(readQueue(many, false)).toHaveLength(16);
  });
});

describe("About this token", () => {
  const panel = (token: TokenEntry, over: Partial<React.ComponentProps<typeof AboutPanelView>> = {}) =>
    renderToStaticMarkup(<AboutPanelView token={token} side={{ kind: "solana" }} chains={chains} solana={TESTNET_SOLANA} facts={{ kind: "idle" }} onUse={noop} onClose={noop} {...over} />);
  it("draws a chain's own logo on its link pill, as everywhere else, and the route mark for a chain with none", () => {
    const logoed = chains.map((c) => (c.networkId === 9 ? { ...c, logo: "/v1/logos/katana", bridge: { name: "AggLayer", logo: "/v1/logos/agglayer" } } : c));
    const token: TokenEntry = { ...tokens[0]!, evm: { "0": COPY, "9": COPY } };
    const own = renderToStaticMarkup(<AboutPanelView token={token} side={{ kind: "solana" }} chains={logoed} solana={TESTNET_SOLANA} facts={{ kind: "idle" }} onUse={noop} onClose={noop} />);
    const katana = own.split("<a ").find((x) => x.includes("kat.example"))!;
    expect(katana).toMatch(/<img [^>]*src="[^"]*\/v1\/logos\/katana"/);
    expect(katana).not.toContain("/v1/logos/agglayer");
    const plain = logoed.map((c) => { const d = { ...c }; if (d.networkId === 9) delete d.logo; return d; });
    const route = renderToStaticMarkup(<AboutPanelView token={token} side={{ kind: "solana" }} chains={plain} solana={TESTNET_SOLANA} facts={{ kind: "idle" }} onUse={noop} onClose={noop} />);
    expect(route.split("<a ").find((x) => x.includes("kat.example"))!).toMatch(/<img [^>]*src="[^"]*\/v1\/logos\/agglayer"/);
  });
  // The token details page says in one line what "ro" marks.
  it("says plainly what ro marks: a Solana-born mint is the Solana token itself on Rome (roSOL is Solana's own wSOL there), and only a token born elsewhere is Rome's token for it", () => {
    const roSol: TokenEntry = { address: "0xc1", mint: SOL_MINT, symbol: "roSOL", name: "Wrapped SOL (Rome)", decimals: 9, addedBy: "rome", verified: true };
    expect(text(panel(roSol))).toContain("roSOL is Solana's own wSOL, on Rome Hadrian.");
    const roMsol: TokenEntry = { ...tokens[1]!, symbol: "roMSOL", name: "Marinade staked SOL (Rome)" };
    expect(text(panel(roMsol))).toContain("roMSOL is the Solana token itself, on Rome Hadrian.");
    expect(text(panel(roMsol))).not.toMatch(/Rome's bridge made|Rome's version/);
    const roEth: TokenEntry = { address: "0xc2", mint: USDT_MINT, symbol: "roETH", name: "Ether (Rome)", decimals: 8, addedBy: "rome", originNetwork: 0, originToken: ORIGIN, splDecimals: 8, adapter: "0xad" };
    expect(text(panel(roEth))).toContain("ro marks a token Rome's bridge made. roETH is Rome's token for the one from Ethereum Sepolia.");
  });
  it("8.2: with messagesScreens on, the Address there of ETH on Ethereum (the zero address) reads Native coin, as the Tokens page and the picker say it; a token with an address is unchanged; with it off the row is as it was", () => {
    const eth: TokenEntry = { address: "0xc2", mint: USDT_MINT, symbol: "roETH", name: "Ether (Rome)", decimals: 8, addedBy: "rome", originNetwork: 0, originToken: `0x${"0".repeat(40)}`, splDecimals: 8, adapter: "0xad" };
    const on = text(panel(eth, { screens: true }));
    expect(on).toContain("Address there Native coin");
    expect(on).not.toMatch(/0x0000/);
    expect(text(panel(eth))).toContain("Address there 0x0000…0000");
    expect(text(panel(tokens[2]!, { screens: true }))).toContain("Address there 0x7a1c…7a1c");
    // a token born on Solana keeps its mint, whatever the switch
    expect(text(panel(tokens[1]!, { screens: true }))).toBe(text(panel(tokens[1]!)));
  });
  it("says nothing of ro for a token that is not one: a symbol that starts with ro but a name that is not Rome's, or no ro at all", () => {
    expect(text(panel(tokens[1]!))).not.toContain("ro marks");
    const rocket: TokenEntry = { ...tokens[1]!, symbol: "ROCKET", name: "Rocket Fuel" };
    expect(text(panel(rocket))).not.toContain("ro marks");
    const lookalike: TokenEntry = { ...tokens[1]!, symbol: "roFAKE", name: "Fake coin" };
    expect(text(panel(lookalike))).not.toContain("ro marks");
  });
  it("tells a token set up by a user as the canvas does: home chain, addresses, who can create more, freezing, how it came, links on each chain", () => {
    const out = panel(tokens[2]!);
    const t = text(out);
    expect(out).toContain('role="dialog"');
    expect(t).toContain("About this token.");
    expect(t).toContain("USDT Set up by a user Tether USD (Rome) · on Solana");
    expect(t).toContain("Home chain Ethereum Sepolia");
    expect(t).toContain("Address there 0x7a1c…7a1c");
    expect(t).toContain("Its Solana token 4Qm7…K5aH");
    expect(t).toContain("Who can create more Created only when tokens arrive from Ethereum Sepolia");
    expect(t).toContain("Can anyone freeze it Nobody can freeze balances");
    expect(t).toContain("How it came Set up by a user");
    expect(t).toContain("Open in the explorer");
    expect(out).toContain(`href="${TESTNET_SOLANA.explorerUrl}/address/${USDT_MINT}?cluster=${TESTNET_SOLANA.cluster}"`);
    expect(out).toContain('href="https://rome.example/address/0xdd"');
    expect(out).toContain(`href="https://eth.example/address/${ORIGIN}"`);
    expect(t).toContain("Solana ↗");
    expect(t).toContain("Rome Hadrian ↗");
    expect(t).toContain("Ethereum Sepolia ↗");
    expect(t).toContain("Not on Katana Bokuto yet: the first claim there creates it.");
    expect(t).toContain("Use USDT");
  });
  it("tells a verified Solana token from what its mint says: the Verified mark, who can create more and freeze", () => {
    const sol = tokens[1]!;
    const out = panel(sol, { facts: { kind: "ready", facts: facts({ mint: MSOL, mintAuthority: "Auth1111111111111111111111111111111111111111", freezeAuthority: null }) } });
    const t = text(out);
    expect(t).toContain("mSOL Verified");
    expect(t).toContain("Home chain Solana");
    expect(t).toContain("Who can create more Its issuer can create more");
    expect(t).toContain("Can anyone freeze it Nobody can freeze balances");
    expect(t).toContain("How it came Verified");
    expect(t).not.toContain("Its Solana token");
    expect(panel(sol, { facts: { kind: "ready", facts: facts({ mint: MSOL, mintAuthority: null, freezeAuthority: "Frz11111111111111111111111111111111111111111" }) } })).toMatch(/Nobody can create more[\s\S]*Its issuer can freeze balances/);
    expect(text(panel(sol))).not.toContain("Who can create more"); // until the mint is read
    expect(panel(sol)).toContain('src="/v1/logos/msol"');
  });
  it("draws a token with no logo as its letters, and says nothing of who can create more for wrapped SOL", () => {
    const sol = tokens[0]!;
    const noLogo: TokenEntry = { ...tokens[1]! };
    delete noLogo.logo;
    const out = panel(noLogo);
    expect(out).toMatch(/class="sg-av m[0-5]" aria-hidden="true" data-letter="M" style="width:40px;height:40px"/);
    expect(out).not.toMatch(/<svg[^>]*><rect/);
    expect(text(panel(sol, { facts: { kind: "ready", facts: facts({ mint: SOL_MINT, mintAuthority: null }) } }))).not.toContain("Who can create more");
  });
  it("says only what it knows: a token with no way it came adds no such row, and no technical names are on it", () => {
    const plain: TokenEntry = { ...tokens[1]!, verified: false };
    const t = text(panel(plain, { facts: { kind: "ready", facts: facts({ mint: MSOL }) } }));
    expect(t).not.toContain("How it came");
    expect(t).not.toMatch(/adapter|wrapper|factory|PDA|mint authority/i);
  });
  it("closes with its own button and uses the token with its own", () => {
    const out = panel(tokens[2]!);
    expect(out).toContain('aria-label="Close"');
    expect(out).toContain('class="sg-cta"');
    expect(renderToStaticMarkup(<VerifiedMark />)).toContain("Verified");
  });
});

describe("Add a token with token details ON", () => {
  const base: AddViewProps = {
    text: "", onText: noop, facts: { kind: "idle" }, solana: TESTNET_SOLANA, open: "open", wallets: { evm: null, solana: null },
    add: { kind: "idle" }, onAdd: noop, onConnect: noop, bridgeFailed: false, onBridgeIt: noop,
  };
  const listed = (token: TokenEntry) => ({ kind: "ready", facts: facts({ mint: token.mint, status: "listed", addedBy: "rome", token, name: token.name, symbol: token.symbol }) }) as const;
  it("shows a listed token's own logo and the Verified mark when its mint is on Rome's list", () => {
    const out = renderToStaticMarkup(<NewAddTokenView {...base} text={SOL_MINT} facts={listed(tokens[0]!)} details />);
    expect(out).toContain(`<img src="/v1/logos/mint/${SOL_MINT}"`);
    expect(text(out)).toContain("SOL Verified");
  });
  it("shows the logo but not the Verified mark with the switch OFF: a logo is part of a token's identity", () => {
    const out = renderToStaticMarkup(<NewAddTokenView {...base} text={SOL_MINT} facts={listed(tokens[0]!)} />);
    expect(out).toContain(`<img src="/v1/logos/mint/${SOL_MINT}"`);
    expect(out).not.toContain("Verified");
  });
  it("shows letters for a mint pasted for the first time, with no logo to show", () => {
    const out = renderToStaticMarkup(<NewAddTokenView {...base} text={OTHER} facts={{ kind: "ready", facts: facts() }} details />);
    expect(out).not.toContain("<img");
  });
});

describe("the files", () => {
  it("fetch no logo themselves: every image in the new screens goes through logoSrc", () => {
    for (const f of ["About.tsx", "AddPage.tsx", "TokenPicker.tsx", "Parts.tsx"]) {
      const src = readFileSync(join(import.meta.dirname, f), "utf8");
      expect(src, f).not.toMatch(/fetch\(|new Image\(|<img src=\{(?!image\.src|logo\.src)/);
    }
  });
});
