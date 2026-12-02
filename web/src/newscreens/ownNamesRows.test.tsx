// @vitest-environment jsdom
// Each chain shows its own name, on a transfer: a transfer is named where it LANDS (the record's `receives`): a deposit into Rome or Solana says the ro name, a send out of Rome to an Ethereum chain says the origin's own ("DAI", "ETH").
// The Arriving head (with the destination's badge), the Claim and Activity rows and the "is on Rome" line all follow it; the dust line keeps the sent name for what stays with the bridge. A token with one set of strings reads the same everywhere.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry, TransferView } from "../app/api";
import { TESTNET_SOLANA } from "../app/networkFixtures";
import { transfer } from "../status/fixtures";
import { Flight } from "./Flight";
import { NewLists } from "./Lists";
import { AboutPanelView } from "./About";
import { landedOnRome } from "./landed";
import { rowAmount } from "./model";

const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const rome: ChainView = { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } } as ChainView;
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } } as ChainView;
const chains = [rome, sepolia];
const dai: TokenEntry = { address: "0xaa", mint: "Mint1111111111111111111111111111111111111111", symbol: "roDAI", name: "Dai Stablecoin (Rome)", originSymbol: "DAI", originName: "Dai Stablecoin", decimals: 18, splDecimals: 9, addedBy: "rome", adapter: "0xab", originNetwork: 0, originToken: "0xdd" };
const plain = (h: string) => h.replace(/<span class="sg-whole">([^<]*)<\/span><span class="sg-dec">([^<]*)<\/span>/g, "$1$2").replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

// A deposit (DAI from Ethereum into a Solana wallet), ETH out of Rome to Ethereum, ETH in, and the rows of tokens with one set of strings.
const daiIn = (over: Partial<TransferView> = {}) => transfer("claimed", { id: "d1", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Test Chain" }, token: { symbol: "DAI", decimals: 18, originNetwork: 0, address: "0xdd" }, receives: { symbol: "roDAI" }, amount: "100000000000000000000", ...over });
const ethOut = (status: "ready_to_claim" | "sent" = "ready_to_claim") => transfer(status, { id: "e1", direction: "out", source: { networkId: 7, name: "Rome Test Chain" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, token: { symbol: "roETH", decimals: 18, originNetwork: 0, address: "0x0000000000000000000000000000000000000000" }, receives: { symbol: "ETH" }, amount: "100000000000000000" });
const ethIn = () => daiIn({ id: "e2", token: { symbol: "ETH", decimals: 18, originNetwork: 0, address: "0x0000000000000000000000000000000000000000" }, receives: { symbol: "roETH" }, amount: "100000000000000000" });
const rosolOut = () => transfer("ready_to_claim", { id: "r1", token: { symbol: "roSOL", decimals: 9 }, amount: "1500000000" });
const bonkIn = (): TransferView => ({ ...transfer("claimed", { id: "b1", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Test Chain" }, amount: "1000000" }), token: { symbol: "BONK", decimals: 5 } });
const head = (t: TransferView) => plain(renderToStaticMarkup(<Flight state={{ id: t.id, transfer: t, problem: null }} chains={chains} tokens={[dai]} wallets={{ evm: null, solana: SOL }} />));

describe("the Arriving head names the token where it lands, on the destination's badge", () => {
  it("DAI in to a Solana wallet says roDAI", () => {
    expect(head(daiIn())).toContain("100 roDAI");
    expect(head(daiIn())).not.toMatch(/\bDAI\b(?<!ro)/);
  });
  it("ETH out to Ethereum says ETH, ETH in says roETH", () => {
    expect(head(ethOut())).toMatch(/0\.1 ETH\b/);
    expect(head(ethOut())).not.toContain("roETH");
    expect(head(ethIn())).toContain("0.1 roETH");
  });
  it("roSOL and a Solana-born token are unchanged", () => {
    expect(head(rosolOut())).toContain("1.5 roSOL");
    expect(head(bonkIn())).toContain("10 BONK");
  });
  it("the dust line names what arrives as Rome calls it and what stays with the bridge as the sender's chain does", () => {
    const dust = head(daiIn({ status: "ready_to_claim", arrives: { amount: "1500000000000000000", remainder: "999999999" }, amount: "1500000000999999999" }));
    expect(dust).toContain("You get 1.5 roDAI");
    expect(dust).toContain("0.000000000999999999 DAI is below one Solana unit");
  });
});

describe("the rows name the amount where it lands", () => {
  it("rowAmount: ETH out says ETH, DAI in says roDAI, ETH in says roETH, one set of strings as it was", () => {
    expect(rowAmount(ethOut())).toBe("0.1 ETH");
    expect(rowAmount(daiIn())).toBe("100 roDAI");
    expect(rowAmount(ethIn())).toBe("0.1 roETH");
    expect(rowAmount(rosolOut())).toBe("1.5 roSOL");
    expect(rowAmount(bonkIn())).toBe("10 BONK");
  });
  it("the Claim row of ETH out says 0.1 ETH above 'Claim on Ethereum Sepolia'; the Activity row of a deposit says roDAI", () => {
    const claim = plain(renderToStaticMarkup(<NewLists tab="claim" history={{ kind: "ready", transfers: [ethOut()], partial: false }} chains={chains} open activeId={null} onOpen={() => {}} />));
    expect(claim).toMatch(/0\.1 ETH\b/);
    expect(claim).not.toContain("roETH");
    const activity = plain(renderToStaticMarkup(<NewLists tab="activity" history={{ kind: "ready", transfers: [daiIn()], partial: false }} chains={chains} open activeId={null} onOpen={() => {}} />));
    expect(activity).toContain("100 roDAI");
  });
});

describe("the token that landed on Rome is called as Rome calls it", () => {
  it("the 'is on Rome' line says roDAI, not DAI", () => {
    expect(landedOnRome({ ...daiIn(), toSolanaWallet: false }, chains)?.symbol).toBe("roDAI");
  });
});

describe("About this token", () => {
  const about = (side: React.ComponentProps<typeof AboutPanelView>["side"]) =>
    plain(renderToStaticMarkup(<AboutPanelView token={dai} side={side} chains={chains} solana={TESTNET_SOLANA} facts={{ kind: "idle" }} onUse={() => {}} onClose={() => {}} />));
  it("on the Ethereum side the name is the origin's, on Solana the wrapper's", () => {
    expect(about({ kind: "other", chain: sepolia })).toContain("Dai Stablecoin · on Ethereum Sepolia");
    expect(about({ kind: "solana" })).toContain("Dai Stablecoin (Rome) · on Solana");
  });
});
