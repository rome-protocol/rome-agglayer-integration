// Cards on the screens: the freeze and fee cards in the About card of a mint (with the cards the API sends only when AGGLAYER_TOKEN2022_OUT is on), the issuer row with its link on a refusal, the stop of a step with the
// issuer to link, the notes on an EVM token's card, and the Legacy label.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TESTNET_SOLANA } from "../app/networkFixtures";
import { AUTH, facts } from "../addtoken/fixtures";
import type { MintFacts } from "../addtoken/api";
import { FREEZE_TEXT } from "../addtoken/model";
import { Facts } from "./MintParts";
import { AboutPanelView } from "./About";
import { FoundCard } from "./TokenPicker";
import { NotYetCard } from "./AddBox";
import type { ChainView, TokenEntry } from "../app/api";
import { OriginNotes, RefusalLine, StopLink, noStepsView } from "./Notes";
import { refusalDetails } from "../addtoken/model";

const text = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const FEE = { basisPoints: 100, maximumFee: "1000000000", authority: AUTH, ceilingBps: 10_000, net: { sample: "100000000", afterEntry: "99000000", afterExit: "98010000" } };
const t22 = (over: Partial<MintFacts> = {}) => facts({ ["tokenProgram"]: "token-2022", freezeAuthority: AUTH, ...over });

describe("the About card of a mint", () => {
  it("shows the freeze text and the fee card when the API sends cards", () => {
    const html = text(renderToStaticMarkup(<Facts f={t22({ cards: { freeze: { authority: AUTH }, fee: FEE } })} symbol="USDT" solana={TESTNET_SOLANA} />));
    expect(html).toContain(FREEZE_TEXT);
    for (const line of ["Transfer fee", "1% of each move", "Fee cap", "1,000 USDT per move", "Fee set by", "It can be raised to", "100% of each move", "100 USDT in and back out", "98.01 USDT"]) expect(html, line).toContain(line);
  });

  it("shows only the freeze text for a mint with no fee, and neither for a mint with neither", () => {
    const freeze = text(renderToStaticMarkup(<Facts f={facts({ freezeAuthority: AUTH, cards: { freeze: { authority: AUTH }, fee: null } })} symbol="USDT" solana={TESTNET_SOLANA} />));
    expect(freeze).toContain(FREEZE_TEXT);
    expect(freeze).not.toContain("Fee cap");
    const none = text(renderToStaticMarkup(<Facts f={facts({ cards: { freeze: null, fee: null } })} symbol="USDT" solana={TESTNET_SOLANA} />));
    expect(none).not.toContain(FREEZE_TEXT);
    expect(none).not.toContain("Fee cap");
  });

  it("is what it was with no cards (the switch is off): no freeze text, no fee card", () => {
    const html = text(renderToStaticMarkup(<Facts f={t22()} symbol="USDT" solana={TESTNET_SOLANA} />));
    expect(html).not.toContain(FREEZE_TEXT);
    expect(html).not.toContain("Fee cap");
    expect(html).toContain("Freeze authority");
  });
});

describe("a refusal's line", () => {
  it("is Moves by its issuer's own bridge with a link to the issuer's page when the book gave an http or https one", () => {
    const html = renderToStaticMarkup(<RefusalLine f={facts({ status: "refused", reason: "moves_by_issuer", issuer: { reason: "Moves by its issuer's own bridge (CCTP)", url: "https://issuer.example/bridge" } })} />);
    expect(text(html)).toContain("USDT uses its issuer's bridge instead of Solgate.");
    expect(html).toContain('href="https://issuer.example/bridge"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('target="_blank"');
  });

  it("the issuer link's label is neutral: it names the page, and never claims a bridge the line does not", () => {
    const html = renderToStaticMarkup(<RefusalLine f={facts({ status: "refused", reason: "moves_by_issuer", issuer: { reason: "Bridge ETH itself: it arrives as Ether (Rome)", url: "https://issuer.example/bridge" } })} />);
    expect(html).toContain('aria-label="Open the source page"');
    expect(html).not.toMatch(/aria-label="[^"]*Moves by its issuer/);
  });

  it("has no link when the book gave none, or one that is not an http or https address", () => {
    for (const url of [null, "javascript:alert(1)"]) {
      const html = renderToStaticMarkup(<RefusalLine f={facts({ status: "refused", reason: "moves_by_issuer", issuer: { reason: "x", url } })} />);
      expect(text(html), String(url)).toContain("uses its issuer's bridge instead of Solgate.");
      expect(html, String(url)).not.toContain("<a");
    }
  });

  it("is the plain line of any other refusal", () => {
    expect(text(renderToStaticMarkup(<RefusalLine f={facts({ status: "refused", reason: "usdc" })} />))).toContain("USDC uses Circle's bridge instead of Solgate.");
    expect(text(renderToStaticMarkup(<RefusalLine f={facts({ status: "refused", reason: null })} />))).toContain("Enter a valid Solana token address.");
  });
});

describe("a refusal's line follows the book's kind", () => {
  const URL = "https://issuer.example/bridge";
  const refusal = (issuer: NonNullable<MintFacts["issuer"]>) => renderToStaticMarkup(<RefusalLine f={facts({ status: "refused", reason: "moves_by_issuer", issuer })} />);

  it("an issuer route reads Moves by its issuer's own bridge, with the link", () => {
    const html = refusal({ reason: "Moves by its issuer's own bridge (NTT)", url: URL, kind: "issuer" });
    expect(text(html)).toContain("USDT uses its issuer's bridge instead of Solgate.");
    expect(html).toContain(`href="${URL}"`);
  });

  it("the CCTP refusal says it is blocked, with its recorded reason in Details only, and the link", () => {
    const html = refusal({ reason: "Moves by its issuer's own bridge (CCTP)", url: URL, kind: "refused" });
    expect(text(html)).toContain("USDT is blocked on Solgate.");
    expect(text(html)).not.toContain("(CCTP)");
    expect(refusalDetails(facts({ status: "refused", reason: "moves_by_issuer", issuer: { reason: "Moves by its issuer's own bridge (CCTP)", url: URL, kind: "refused" } }))).toBe("Moves by its issuer's own bridge (CCTP)");
    expect(html).toContain(`href="${URL}"`);
  });

  it("WETH9's refusal and Wormhole's ETH mint show what the refuser wrote for users, not that the issuer moves them", () => {
    for (const reason of ["Bridge ETH itself: it arrives as Ether (Rome)", "Wormhole's ETH: bridge ETH itself, it arrives as Ether (Rome)"]) {
      const html = refusal({ reason, url: URL, kind: "refused" });
      // The refuser's own words are the Details, never the line.
      expect(text(html), reason).not.toContain(reason);
      expect(refusalDetails(facts({ status: "refused", reason: "moves_by_issuer", issuer: { reason, url: URL, kind: "refused" } })), reason).toBe(reason.replace(/\s+/g, " "));
      expect(text(html), reason).not.toContain("its issuer's own bridge");
      expect(html, reason).toContain(`href="${URL}"`);
    }
  });

  it("a refusal with no recorded reason reads the fixed line, and the link is only ever http or https", () => {
    expect(text(refusal({ reason: "", url: null, kind: "refused" }))).toContain("is blocked on Solgate.");
    expect(refusal({ reason: "Bridge ETH itself", url: "javascript:alert(1)", kind: "refused" })).not.toContain("<a");
  });
});

describe("a pasted EVM token that carries a route has no Rome-copy path", () => {
  const eth: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } };
  const rome: ChainView = { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100 };
  const base = { address: "0xe1", name: "Wrapped Ether", symbol: "WETH", decimals: 18, balance: null };
  const route = { reason: "Bridge ETH itself: it arrives as Ether (Rome)", url: "https://issuer.example/", kind: "refused" as const };
  const origin = { network: 0, ["token"]: "0xe1" };

  it("the picker's card says the recorded reason and offers neither the 'Shows in Solana wallets as' line, the 'bridge it first' line nor a Use button", () => {
    const html = renderToStaticMarkup(<FoundCard found={{ ...base, notes: { route } }} chain={eth} tag={{ kind: "other", chain: eth }} rome="Rome Test Chain" onUse={() => {}} />);
    expect(text(html)).toContain("Bridge ETH itself: it arrives as Ether (Rome)");
    expect(text(html)).not.toContain("Shows in Solana wallets as");
    expect(text(html)).not.toContain("Bridge it to");
    expect(html).not.toContain("sg-cta");
  });

  it("the same card without a route is what it was", () => {
    const html = renderToStaticMarkup(<FoundCard found={base} chain={eth} tag={{ kind: "other", chain: eth }} rome="Rome Test Chain" onUse={() => {}} />);
    expect(text(html)).toContain("Shows in Solana wallets as");
    expect(text(html)).toContain("Use WETH");
  });

  it("Add a token's card for a token not on a Rome chain yet has no 'Bridge to Rome' button when it carries a route, and has it when it does not", () => {
    const withRoute = renderToStaticMarkup(<NotYetCard item={{ found: { ...base, notes: { route } }, chain: eth, origin }} rome={rome} onBridge={() => {}} />);
    expect(text(withRoute)).toContain("Bridge ETH itself: it arrives as Ether (Rome)");
    expect(withRoute).not.toContain("Bridge WETH to");
    expect(withRoute).not.toContain("sg-cta");
    const plain = renderToStaticMarkup(<NotYetCard item={{ found: base, chain: eth, origin }} rome={rome} onBridge={() => {}} />);
    expect(text(plain)).toContain("Bridge WETH to Rome Test Chain");
  });
});

describe("the About card of a listed token shows the cards too", () => {
  const token: TokenEntry = { address: "0xaa", mint: facts().mint, symbol: "TKN", name: "Token", decimals: 6, addedBy: "rome" };
  const about = (f: MintFacts) => text(renderToStaticMarkup(<AboutPanelView token={token} side={{ kind: "solana" }} chains={null} solana={TESTNET_SOLANA} facts={{ kind: "ready", facts: f }} onUse={() => {}} onClose={() => {}} />));

  it("carries the freeze text and the fee card when the API sends them", () => {
    const html = about(t22({ cards: { freeze: { authority: AUTH }, fee: FEE } }));
    expect(html).toContain(FREEZE_TEXT);
    for (const line of ["Transfer fee", "1% of each move", "Fee cap", "Fee set by", "100 TKN in and back out", "98.01 TKN"]) expect(html, line).toContain(line);
  });

  it("carries only the freeze text for a mint with a freeze authority and no fee, and neither with no cards", () => {
    const freeze = about(facts({ freezeAuthority: AUTH, cards: { freeze: { authority: AUTH }, fee: null } }));
    expect(freeze).toContain(FREEZE_TEXT);
    expect(freeze).not.toContain("Fee cap");
    const none = about(facts({ cards: { freeze: null, fee: null } }));
    expect(none).not.toContain(FREEZE_TEXT);
    expect(about(facts())).not.toContain(FREEZE_TEXT);
  });
});

describe("the stop of a step", () => {
  it("says why in the table's line, from the stop's code and where, and links the issuer, a frozen account's freeze authority, in the explorer", () => {
    const view = noStepsView({ stop: { code: "account_frozen", where: "wallet", issuer: AUTH }, unavailable: { steps: "The account is frozen by its issuer." } }, "USDT");
    expect(view.message).toBe("USDT's issuer froze the wallet account. Ask the issuer to unfreeze it.");
    expect(view.details).toContain("account_frozen");
    expect(view.message).not.toContain("The account is frozen by its issuer.");
    const html = renderToStaticMarkup(<StopLink stop={{ code: "account_frozen", where: "wallet", issuer: AUTH }} solana={TESTNET_SOLANA} />);
    expect(html).toContain(`${TESTNET_SOLANA.explorerUrl}/address/${AUTH}`);
    expect(text(html)).toContain("Issuer");
  });

  it("links the issuer of a frozen escrow like any other frozen end", () => {
    const html = renderToStaticMarkup(<StopLink stop={{ code: "account_frozen", where: "escrow", issuer: AUTH }} solana={TESTNET_SOLANA} />);
    expect(html).toContain(`${TESTNET_SOLANA.explorerUrl}/address/${AUTH}`);
  });

  it("is no link when no issuer is named (a memo or a CPI guard), and when the cluster is not known", () => {
    expect(renderToStaticMarkup(<StopLink stop={{ code: "memo_required", where: "rome" }} solana={TESTNET_SOLANA} />)).not.toContain("<a");
    expect(renderToStaticMarkup(<StopLink stop={{ code: "account_frozen", where: "rome", issuer: AUTH }} solana={null} />)).not.toContain("<a");
    expect(noStepsView({ stop: { code: "memo_required", where: "rome" } }, "USDT").message).toBe("Your Solana USDT account requires memos. Disable them or claim with another wallet.");
    expect(noStepsView({ stop: { code: "cpi_guard_on", where: "escrow" } }, "USDT").message).toBe("Solana blocked the bridge's USDT account. Your tokens are safe in the bridge.");
  });

  it("says why a quote has no steps when nothing stops them: a recipient to add, a token that is not listed, a chain that does not answer", () => {
    expect(noStepsView({ why: "no_recipient" }, "USDT").message).toBe("Add a recipient to see the steps.");
    expect(noStepsView({ why: "unknown_token" }, "USDT").message).toBe("USDT is not listed, so no steps are available.");
    expect(noStepsView({ why: "no_node", unavailable: { steps: "x" } }, null).message).toMatch(/not responding/);
    expect(noStepsView({ why: "no_node", unavailable: { steps: "x" } }, null).details).toBe("x");
  });
});

describe("the notes on an EVM token's card", () => {
  it("are the issuer row with its link, the permissioned hint and the upgradeable line, in that order", () => {
    const html = renderToStaticMarkup(<OriginNotes notes={{ route: { reason: "x", url: "https://issuer.example/" }, hints: { permissioned: true, upgradeable: true } }} />);
    const t = text(html);
    expect(t.indexOf("Moves by its issuer's own bridge")).toBeGreaterThan(-1);
    expect(t.indexOf("permissioned")).toBeGreaterThan(t.indexOf("Moves by its issuer's own bridge"));
    expect(t.indexOf("upgradeable")).toBeGreaterThan(t.indexOf("permissioned"));
    expect(html).toContain('href="https://issuer.example/"');
  });

  it("draw nothing for a token with no notes", () => {
    expect(renderToStaticMarkup(<OriginNotes notes={undefined} />)).toBe("");
    expect(renderToStaticMarkup(<OriginNotes notes={{}} />)).toBe("");
  });
});

describe("the screens use them", () => {
  const src = (file: string) => readFileSync(join(import.meta.dirname, file), "utf8");

  it("both Add a token views draw a refusal with RefusalLine, so the issuer's link shows wherever a refusal does", () => {
    for (const file of ["AddPage.tsx", "AddBox.tsx"]) {
      expect(src(file), file).toContain("<RefusalLine");
      expect(src(file), file).not.toMatch(/\{REFUSALS\[/);
    }
  });

  it("the bridge card draws the stop of a step under the line that says why there are no steps", () => {
    expect(src("BridgeCard.tsx")).toMatch(/noStepsView\(ready\.quote/);
    expect(src("BridgeCard.tsx")).toMatch(/<StopLink stop=\{ready\.quote\.stop\}/);
  });

  it("the cards of a pasted EVM token, in the card Add a token draws and the one the picker draws, carry the notes", () => {
    expect(src("AddBox.tsx")).toContain("<OriginNotes notes={found.notes}");
    expect(src("TokenPicker.tsx")).toContain("<OriginNotes notes={found.notes}");
  });
});
