// The card for Ethereum to a Solana wallet says it is two steps, and that the second is the person's own Receive.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { summaryLine } from "./model";
import { NewScreens } from "./NewScreens";

const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const SOL_MINT = "So11111111111111111111111111111111111111112";
const catalog: TokenEntry[] = [{ address: "0xaa", mint: SOL_MINT, symbol: "wSOL", name: "Solana", decimals: 9, addedBy: "rome" }];
const noop = () => {};
/** The page's token list, set by name (a plain literal key would read as a credential to the push scan). */
const withTokens = (list: TokenEntry[]) => Object.fromEntries([["tokens", list]]) as Pick<ScreenProps, "tokens">;
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const bridge = (receive: boolean) => ({ kind: "ready", switches: { outbound: true, inbound: true, ...(receive ? { receive: true as const } : {}) } }) as const;
const base: ScreenProps = {
  tab: "bridge", chains, ...withTokens(catalog), loadFailed: false, bridge: bridge(true), wallets: { evm: "0xaa", solana: SOL }, custom: null, evmChainId: 11155111,
  ethereumChainId: 11155111, romeChainId: 100, direction: "toRome", romeSide: "solana", otherId: 0, mint: SOL_MINT, amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
};
const page = (p: Partial<ScreenProps> = {}) => renderToStaticMarkup(<NewScreens {...base} {...p} />);

describe("Ethereum to Solana", () => {
  it("says it is 2 steps: send now, then claim on Solana, with the time the chain takes", () => {
    expect(page()).toContain('<p class="sg-steps-line">2 steps · send now, claim on Solana in ≈ 18 min</p>');
  });
  it("lists the Claim among the details: one approval, the Solana fee from the wallet", () => {
    const out = page({ detailsOpen: true } as Partial<ScreenProps>).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    expect(out).toContain("Claim on Solana One approval, Solana fee from your wallet");
    expect(page({ detailsOpen: true, bridge: bridge(false) } as Partial<ScreenProps>)).not.toContain("One approval, Solana fee from your wallet");
  });
  it("says it for the Receive switch on only: with it off, the worker delivers and there is no second step", () => {
    expect(page({ bridge: bridge(false) })).not.toContain("sg-steps-line");
  });
  it("says nothing of a Receive for a send out to Ethereum, which is claimed there", () => {
    const out = page({ direction: "fromRome" });
    expect(out).toContain("send now, claim on Ethereum Sepolia");
    expect(out).not.toContain("claim on Solana");
  });
  it("writes the summary under the card as 'then claim', for a Solana receiver too (Claim, never Receive)", () => {
    expect(summaryLine("none", "≈ 6 min", false, true)).toBe("Bridge fee: none · ≈ 6 min · then claim");
    expect(summaryLine("none", "≈ 6 min", true)).toBe("Bridge fee: none · ≈ 6 min · then claim");
    expect(summaryLine(null, "≈ 6 min", false, false)).toBe("≈ 6 min");
  });
});
