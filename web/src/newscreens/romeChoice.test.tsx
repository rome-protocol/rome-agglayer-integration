// Several Rome chains on the chain list: the page offers the choice, names the chosen one, and prices and signs for it; one Rome chain is shown as it always was.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { formQuery } from "../bridge/quote";
import { NewScreens } from "./NewScreens";
import { networkLabel } from "./model";
import { FoundCard, RomeOffer, TokenPicker, type TokenPickerProps } from "./TokenPicker";
import { romeNameOf } from "../app/rome";
import { sideName } from "../app/bridgeModel";
import { badgeOf } from "./model";

const noop = () => {};
const rome = (networkId: number, name: string, chainId: number, cluster: string): ChainView => ({ networkId, name, kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId, solana: { cluster, explorerUrl: "https://sol.example" }, explorerUrl: `https://rome${networkId}.example`, bridge: null });
const eth: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } };
const alpha = rome(11, "Rome Alpha", 1101, "devnet");
const beta = rome(12, "Rome Beta", 1202, "mainnet-beta");
const one = [alpha, eth];
const two = [alpha, eth, beta];
const tokens: TokenEntry[] = [{ address: "0xaa", mint: "Mint1111111111111111111111111111111111111111", symbol: "wSOL", name: "Solana", decimals: 9, addedBy: "rome" }];
const on = { kind: "ready", switches: { outbound: true, inbound: true } } as const;
const base: ScreenProps = {
  tab: "bridge", chains: two, tokens, loadFailed: false, bridge: on, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 1101, direction: "fromRome", romeSide: "rome", otherId: 0, mint: tokens[0]!.mint, amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
};

describe("the picker's Your side tiles", () => {
  const props = (over: Partial<TokenPickerProps> = {}): TokenPickerProps => ({
    title: "Send to.", side: { kind: "solana" }, romeSide: "solana", onRomeSide: noop, chains: two, onOther: noop, tokens, mint: tokens[0]!.mint, onMint: noop,
    solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null,
    ethereumChainId: 11155111, onUseNew: noop, onAddToken: noop, onClose: noop, ...over,
  });
  it("has one tile for the one Rome chain, by its own name, as it always had", () => {
    const out = renderToStaticMarkup(<TokenPicker {...props({ chains: one })} />);
    expect(out).toContain("<b>Rome Alpha</b>");
    expect(out.match(/class="sg-tile"/g)).toHaveLength(2);
    expect(out).not.toContain('class="sg-tiles three"');
  });
  it("has a tile for each Rome chain when the list has several, and the chosen one is pressed", () => {
    const out = renderToStaticMarkup(<TokenPicker {...props({ side: { kind: "rome", chain: beta }, romeSide: "rome", romeId: 12 })} />);
    expect(out).toContain("<b>Rome Alpha</b>");
    expect(out).toContain("<b>Rome Beta</b>");
    expect(out.match(/class="sg-tile"/g)).toHaveLength(3);
    const tiles = out.split('class="sg-tile"').slice(1);
    expect(tiles.map((t) => t.startsWith(' aria-pressed="true"'))).toEqual([false, false, true]);
  });
  it("opened to choose a Rome chain, is only that choice: the Rome chains as tiles, no Solana tile, no token search or rows, no add-a-token line", () => {
    const out = renderToStaticMarkup(<TokenPicker {...props({ closeOnRome: true })} />);
    expect(out).toContain("<b>Rome Alpha</b>");
    expect(out).toContain("<b>Rome Beta</b>");
    expect(out.match(/class="sg-tile"/g)).toHaveLength(2);
    for (const gone of ["<b>Solana</b>", "Search or paste address", "Not listed?", "wSOL", "role=\"option\""]) expect(out).not.toContain(gone);
    const withSearch = renderToStaticMarkup(<TokenPicker {...props()} />);
    expect(withSearch).toContain("Search or paste address");
    expect(withSearch).toContain("<b>Solana</b>");
  });
  it("goes to Rome on the tile's chain, and closes when it was opened to choose one", () => {
    const src = readFileSync(join(import.meta.dirname, "TokenPicker.tsx"), "utf8");
    expect(src).toContain("const goRome = (networkId: number) => { if (p.onRomeChain) p.onRomeChain(networkId); else p.onRomeSide(\"rome\"); };");
    expect(src).toContain("if (p.closeOnRome) p.onClose();");
  });
  it("names no Rome chain in its own code", () => {
    for (const f of ["TokenPicker.tsx", "BridgeCard.tsx", "origin.ts", "../app/rome.ts", "../app/BridgeApp.tsx", "../bridge/quote.ts"]) {
      const src = readFileSync(join(import.meta.dirname, f), "utf8");
      expect(src, f).not.toMatch(/hadrian|rubicon|200010/i);
    }
  });
});

describe("the new screens with several Rome chains", () => {
  const page = (p: Partial<ScreenProps> = {}) => renderToStaticMarkup(<NewScreens {...base} {...p} />);
  it("name the chosen Rome chain on the Rome side, and the first one while none is chosen", () => {
    expect(page({ romeId: 12 })).toContain("Rome Beta");
    expect(page({ romeId: 12 })).not.toContain("Rome Alpha");
    expect(page({})).toContain("Rome Alpha");
  });
  it("take the network label from the chosen chain's cluster", () => {
    expect(networkLabel(two, 12)).toBe("MAINNET");
    expect(networkLabel(two, 11)).toBe("TESTNET");
    expect(networkLabel(two)).toBe("TESTNET");
  });
});

describe("the quote for the chosen Rome chain", () => {
  const token: TokenEntry = { address: "0x00000000000000000000000000000000000000aa", mint: "M", symbol: "wSOL", name: "Solana", decimals: 9 };
  const both = { evm: "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597", solana: "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX" };
  it("carries the chosen Rome chain's network id both ways, so the API prices and builds for that chain", () => {
    const ask = (direction: "toRome" | "fromRome", romeNetworkId: number | null, extra = {}) =>
      formQuery({ open: true, direction, token, amount: "1", otherId: 0, romeNetworkId, signer: "evm", wallets: both, recipient: { kind: "mine", lane: "evm", address: both.evm }, balance: null, ...extra });
    expect(ask("toRome", 11)).toMatchObject({ destination: "11", originNetwork: "11" });
    expect(ask("toRome", 12)).toMatchObject({ destination: "12", originNetwork: "12" });
    expect(ask("toRome", 12, { fresh: true })).toMatchObject({ destination: "12", source: "0" });
    expect(ask("fromRome", 11)).toMatchObject({ source: "11", destination: "0" });
    expect(ask("fromRome", 12)).toMatchObject({ source: "12", destination: "0" });
    expect(ask("toRome", null)).toBeNull();
    expect(ask("fromRome", null)).not.toHaveProperty("source");
    expect(formQuery({ open: false, direction: "toRome", token, amount: "1", otherId: 0, romeNetworkId: 12, signer: "evm", wallets: both, recipient: { kind: "mine", lane: "evm", address: both.evm }, balance: null })).toBeNull();
  });
  it("is asked of the page's chosen chain: the page reads the id from the chosen chain, not the first on the list", () => {
    const app = readFileSync(join(import.meta.dirname, "../app/BridgeApp.tsx"), "utf8");
    expect(app).toContain("const rome = romeChainOf(chains, romeChoice);");
    expect(app).toContain("const romeNetworkId = romeId;");
    expect(app).toContain("romeNetworkId: () => latest.current.romeId,");
    expect(app).toContain('onRomeChain={(id) => { setRomeChoice(id); setRomeSide("rome"); }}');
    expect(app).toContain("const onChain = romeIdOfTransfer(opened, latest.current.chains);");
  });
});

describe("a Rome chain the API gives no name", () => {
  const blank: ChainView = { ...alpha, name: "  " };
  const chainsBlank = [blank, eth, beta];
  it("is called Rome in the tiles, the offers, the chooser and the receive box, never left blank", () => {
    const picker = renderToStaticMarkup(<TokenPicker title="Send to." side={{ kind: "solana" }} romeSide="solana" onRomeSide={noop} chains={chainsBlank} onOther={noop} tokens={tokens} mint={tokens[0]!.mint} onMint={noop}
      solana={{ cluster: "devnet", explorerUrl: "https://sol.example" }} wallets={{ evm: null, solana: null }} walletNames={{ evm: null, solana: null }} ownSol={null} ethereumChainId={11155111} onUseNew={noop} onAddToken={noop} onClose={noop} />);
    expect(picker).toContain("<b>Rome</b>");
    expect(picker).not.toContain("<b></b>");
    expect(renderToStaticMarkup(<RomeOffer symbol="USDT" romes={[blank]} onUse={noop} />)).toContain(">bridge USDT to Rome</button>");
    expect(romeNameOf(blank)).toBe("Rome");
    expect(romeNameOf(null)).toBe("Rome");
    expect(sideName({ kind: "rome", chain: blank })).toBe("Rome");
    expect(badgeOf({ kind: "rome", chain: blank }).name).toBe("Rome");
    expect(renderToStaticMarkup(<NewScreens {...base} chains={chainsBlank} direction="toRome" romeSide="rome" />)).not.toContain("on  ");
  });
});

describe("the pasted-token card with several Rome chains and one chosen", () => {
  it("names the chosen chain in the found card too", () => {
    const src = readFileSync(join(import.meta.dirname, "TokenPicker.tsx"), "utf8");
    expect(src).toContain("const romeName = romeLabel(p.chains, p.romeId);");
    const card = renderToStaticMarkup(<FoundCard found={{ address: "0xe1", name: "Tether USD", symbol: "USDT", decimals: 6, balance: null }} chain={eth} tag={{ kind: "other", chain: eth }} rome="Rome Beta" onUse={noop} />);
    expect(card).toContain("Bridge it to Rome Beta first");
  });
});
