// A deposit whose token the book stopped has no claim to make, so the Claim tab never counts it as ready: it sits under its own "Paused" heading with the word Activity uses. A flagged row (needsAttention) carries "Needs a look" on the Claim tab too.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ChainView, TransferView } from "../app/api";
import { pendingCounts } from "../history/counts";
import { transfer } from "../status/fixtures";
import { NewLists } from "./Lists";

const rome: ChainView = { networkId: 74, name: "Rome Hadrian", kind: "rome", nativeSymbol: "SOL", etaSeconds: null, autoClaim: null, chainId: 200010, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } } as ChainView;
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } } as ChainView;
const chains = [rome, sepolia];
const deposit = { direction: "in" as const, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 74, name: "Rome Hadrian" }, token: { symbol: "TKN", decimals: 6 }, amount: "1000000" };
const stoppedRow = transfer("ready_to_claim", { ...deposit, id: "stopped", stopped: { reason: "Paused by the book", url: null } });
const readyRow = transfer("ready_to_claim", { ...deposit, id: "ready" });
const flaggedRow = transfer("ready_to_claim", { ...deposit, id: "flagged", needsAttention: true });
const ready = (transfers: TransferView[]) => ({ kind: "ready" as const, transfers, partial: false });
const page = (transfers: TransferView[]) => renderToStaticMarkup(<NewLists tab="claim" history={ready(transfers)} chains={chains} tokens={null} details={false} open activeId={null} onOpen={() => {}} />);
const heading = (html: string, label: string) => html.match(new RegExp(`<h2>${label}<b>(\\d+)</b></h2>`))?.[1];

describe("the Claim tab counts only what the person can claim", () => {
  it("a stopped deposit is not counted on the tab", () => {
    expect(pendingCounts(ready([stoppedRow, readyRow]), ready([])).claim).toBe(1);
    expect(pendingCounts(ready([stoppedRow]), ready([])).claim).toBe(0);
  });
  it("a flagged deposit is still counted: it can be claimed", () => {
    expect(pendingCounts(ready([flaggedRow]), ready([])).claim).toBe(1);
  });
  it("a stopped deposit is not under 'Ready to claim' and is not in its count", () => {
    const html = page([stoppedRow, readyRow]);
    expect(heading(html, "Ready to claim")).toBe("1");
    expect(heading(html, "Paused")).toBe("1");
    const [before, after] = html.split('aria-label="Paused"');
    expect(before).not.toContain("TKN is paused on Solgate");
    expect(after).toContain("TKN is paused on Solgate");
  });
  it("with only a stopped deposit there is no 'Ready to claim' section, and the lede says nothing waits", () => {
    const html = page([stoppedRow]);
    expect(html).not.toContain('aria-label="Ready to claim"');
    expect(html).toContain("Nothing waiting for you.");
    expect(html).not.toContain("Waiting for you.");
  });
  it("a paused row says Paused and offers no Claim button", () => {
    const html = page([stoppedRow]);
    expect(html).toContain("Paused");
    expect(html).not.toMatch(/<button[^>]*>[^<]*Claim/);
  });
  it("a flagged row says 'Needs a look' and stays under 'Ready to claim'", () => {
    const html = page([flaggedRow]);
    expect(html).toContain("Needs a look");
    expect(heading(html, "Ready to claim")).toBe("1");
  });
  it("a plain ready row says no flag", () => {
    const html = page([readyRow]);
    expect(html).not.toContain("Needs a look");
    expect(html).not.toContain("Paused");
  });
});
