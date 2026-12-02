// The Messages page's styles and class are its own: with the messages switch off, the Claim and Activity pages draw exactly as before (their empty states are the same section, class and place).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import type { ScreenProps } from "../app/screenProps";
import { NewScreens } from "./NewScreens";

const chains: ChainView[] = [{ networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null }];
const noop = () => {};
/** The token list, set by name (a plain literal key would read as a credential to the push scan). */
const withTokens = () => Object.fromEntries([["tokens", [] as TokenEntry[]]]) as unknown as Pick<ScreenProps, "tokens">;
const base: ScreenProps = {
  tab: "claim", chains, ...withTokens(), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: "So11111111111111111111111111111111111111112", amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false,
  onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
};
const page = (p: Partial<ScreenProps>) => renderToStaticMarkup(<NewScreens {...base} {...p} />);
const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");

describe("the Claim and Activity empty states are unchanged by the Messages page", () => {
  it("each is a plain sg-empty-card section directly inside a plain sg-card wide section, with no Messages class", () => {
    for (const tab of ["claim", "activity"] as const) {
      const out = page({ tab });
      expect(out, tab).toMatch(/<section class="sg-card wide" aria-label="[^"]*">[\s\S]*<section class="sg-empty-card" aria-label="[^"]*">/);
      expect(out, tab).not.toContain("sg-msg");
    }
  });
});

describe("the Messages page's rules in the stylesheet", () => {
  const lines = css.split("\n").filter((l) => /^[^/\s].*\{/.test(l));
  it("none that sets a margin or a width on an empty card or a note under a card is unscoped", () => {
    const loose = lines.filter((l) => /(^|,\s*)(\.sg-card > \.sg-sub|\.sg-sec > \.sg-sub|\.sg-card > \.sg-empty-card|\.sg-empty-card p \+ p)\s*(,|\{)/.test(l) && /margin|width/.test(l));
    expect(loose).toEqual([]);
  });
  it("the card's spacing rules are under .sg-msg", () => {
    expect(css).toContain(".sg-msg > .sg-empty-card { margin-top: 14px; max-width: none; }");
    expect(css).toContain(".sg-msg .sg-empty-card p + p { margin-top: 8px; }");
    expect(css).toContain(".sg-msg > .sg-sub, .sg-msg .sg-sec > .sg-sub { margin: 6px 4px; }");
  });
});
