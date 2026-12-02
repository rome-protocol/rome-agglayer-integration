// The legacy rows on the page (legacy forms are labelled and offer only exit or migration): the API lists them apart (`legacy` in GET /v1/tokens, book mode only); the page keeps them in its token list flagged
// `legacy`, shows them only for a wallet that holds one, labels them, and never lists them anywhere else. And the switch the Token-2022 cards ride on is read like the others.
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it } from "vitest";
import { TESTNET_SOLANA } from "./networkFixtures";
import { loadSwitches, loadTokens, resetApiCache, type ChainView, type TokenEntry } from "./api";
import { listedMatches } from "../addtoken/boxModel";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { detailRows, shownTokens } from "../newscreens/details";
import { readQueue, TokenPicker, type TokenPickerProps } from "../newscreens/TokenPicker";

const answer = (body: object) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
const LISTED: TokenEntry = { address: "0xaa", mint: "So11111111111111111111111111111111111111112", symbol: "SOL", name: "Solana", decimals: 9, addedBy: "rome" };
const OLD: TokenEntry = { address: "0xdd", mint: "4Qm7Zk2pRtYh8WvXc3nLd9sBfJgAeU6iNoPqTrMwK5aH", symbol: "USDC", name: "USD Coin (Rome)", decimals: 6, addedBy: "rome", originNetwork: 0, originToken: `0x${"7a".repeat(20)}`, adapter: "0xad", splDecimals: 6 };
beforeEach(() => resetApiCache());

describe("the token list", () => {
  it("keeps the API's legacy rows in the list, flagged legacy, after the listed tokens", async () => {
    const list = await loadTokens(answer({ ["tokens"]: [LISTED], legacy: [{ ...OLD, legacy: true }] }));
    expect(list.map((t) => [t.symbol, t.legacy])).toEqual([["SOL", undefined], ["USDC", true]]);
  });

  it("is the listed tokens alone when the API has no legacy list (book mode off) or an empty one", async () => {
    expect(await loadTokens(answer({ ["tokens"]: [LISTED] }))).toEqual([LISTED]);
    resetApiCache();
    expect(await loadTokens(answer({ ["tokens"]: [LISTED], legacy: [] }))).toEqual([LISTED]);
  });

  it("flags a legacy row even when the API forgot to, and ignores what is not a token", async () => {
    const list = await loadTokens(answer({ ["tokens"]: [LISTED], legacy: [OLD, null, 4, { symbol: "x" }] }));
    expect(list.map((t) => [t.symbol, t.legacy])).toEqual([["SOL", undefined], ["USDC", true]]);
  });
});

describe("the switch", () => {
  it("token2022Out is read from /v1/switches only when it is exactly true", async () => {
    expect((await loadSwitches(answer({ outbound: true, inbound: true, token2022Out: true }))).token2022Out).toBe(true);
    expect((await loadSwitches(answer({ outbound: true, inbound: true, token2022Out: false }))).token2022Out).toBeUndefined();
    expect((await loadSwitches(answer({ outbound: true, inbound: true, token2022Out: "true" }))).token2022Out).toBeUndefined();
  });
});

const chains: ChainView[] = [{ networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: null, etaSeconds: null, autoClaim: null, chainId: 100, solana: TESTNET_SOLANA, bridge: null }];
const props = (over: Partial<TokenPickerProps> = {}): TokenPickerProps => ({
  title: "Send from.", side: { kind: "solana" }, romeSide: "solana", onRomeSide: () => {}, chains, onOther: () => {}, ["tokens"]: [LISTED, { ...OLD, legacy: true }], mint: LISTED.mint, onMint: () => {}, solana: TESTNET_SOLANA,
  wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null, ethereumChainId: 11155111, onUseNew: () => {}, onAddToken: () => {}, onClose: () => {}, ...over,
});

describe("a legacy row in the picker", () => {
  it("is never listed: with nothing held it is not a row, with details off or on", () => {
    for (const details of [false, true]) {
      // with details on the plain rows are the verified tokens and what the wallet holds
      const html = renderToStaticMarkup(<TokenPicker {...props({ details, tokens: [{ ...LISTED, verified: true }, { ...OLD, legacy: true }] })} />);
      expect(html, String(details)).toContain("SOL");
      expect(html, String(details)).not.toContain("USDC");
    }
  });

  it("is read for a balance whatever its place in the list, so a holder sees it: the first 16 and every legacy row", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ ...LISTED, mint: `m${i}`, address: `0x${i}` }));
    const queue = readQueue([...many, { ...OLD, legacy: true }], false);
    expect(queue).toHaveLength(17);
    expect(queue[16]).toMatchObject({ symbol: "USDC", legacy: true });
    expect(readQueue([...many, { ...OLD, legacy: true }], true)).toHaveLength(21);
  });

  it("is not among the tokens Add a token lists for a word typed", () => {
    expect(listedMatches([LISTED, { ...OLD, legacy: true }], "usd", 6)).toEqual([]);
    expect(listedMatches([LISTED, { ...OLD, legacy: true }], "sol", 6).map((t) => t.symbol)).toEqual(["SOL"]);
  });
});

describe("a legacy row once the wallet holds some of it", () => {
  const OLD_L = { ...OLD, legacy: true as const };

  it("shows: a legacy row is kept only for a token the wallet holds, and every other token as it was", () => {
    expect(shownTokens([LISTED, OLD_L], {})).toEqual([LISTED]);
    expect(shownTokens([LISTED, OLD_L], { [OLD.mint]: "0" })).toEqual([LISTED]);
    expect(shownTokens([LISTED, OLD_L], { [OLD.mint]: "1.5" })).toEqual([LISTED, OLD_L]);
    expect(shownTokens([LISTED], {})).toEqual([LISTED]);
  });

  it("is labelled Legacy beside its symbol, like the Wormhole copy's tag", () => {
    const src = readFileSync(join(import.meta.dirname, "../newscreens/TokenPicker.tsx"), "utf8");
    expect(src).toMatch(/t\.legacy === true && <span className="sg-tag">Legacy<\/span>/);
  });
});

describe("a legacy row with token details on", () => {
  const OLD_L = { ...OLD, legacy: true as const };

  it("is never a verified pick, even when the verified list names it: the wallet that holds none does not see it", () => {
    const rows = detailRows([{ ...LISTED, verified: true }, { ...OLD_L, verified: true }], "", {});
    expect(rows.map((r) => r.t.symbol)).toEqual(["SOL"]);
  });

  it("is a row for a wallet that holds some of it, in the held group first and never the verified one", () => {
    const rows = detailRows([{ ...LISTED, verified: true }, { ...OLD_L, verified: true }], "", { [OLD.mint]: "1.5" });
    expect(rows.map((r) => [r.t.symbol, r.group])).toEqual([["USDC", "held"], ["SOL", "verified"]]);
  });

  it("is not found by its pasted address either when the wallet holds none of it: a token it holds none of is not offered at all", () => {
    expect(detailRows([OLD_L], OLD.originToken as string, {}).map((r) => r.t.symbol)).toEqual([]);
  });
});
