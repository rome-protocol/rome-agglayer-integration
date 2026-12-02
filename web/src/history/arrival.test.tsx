// A deposit sent from elsewhere that is not whole Solana units says so wherever it is listed: the Claim and Activity pages and the transfer's own page.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import type { ClaimControl } from "../claim/control";
import { TOO_SMALL_LINE } from "../bridge/precision";
import { NewLists } from "../newscreens/Lists";
import { Flight } from "../newscreens/Flight";
import { transfer } from "../status/fixtures";

const chains: ChainView[] = [
  { networkId: 1, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 101, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const dust = (arrives: { amount: string; remainder: string }) => transfer("ready_to_claim", {
  id: "d1", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Alpha" }, token: { symbol: "USDT", decimals: 18 },
  amount: String(BigInt(arrives.amount) + BigInt(arrives.remainder)), recipient: "0xaa", arrives,
});
const control = (): ClaimControl => ({ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), receive: true, evm: "0xaa" });
const plain = (h: string) => h.replace(/<wbr\/>/g, "").replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
const DUST = "You get 1.5 USDT on Solana. 0.0000000005 USDT is below one Solana unit and stays with the bridge.";
const some = dust({ amount: "1500000000000000000", remainder: "500000000" });
const tiny = dust({ amount: "0", remainder: "999999999" });
const history = (t: ReturnType<typeof dust>) => ({ kind: "ready" as const, transfers: [t], partial: false });
const fresh = (tab: "claim" | "activity", t: ReturnType<typeof dust>) => renderToStaticMarkup(<NewLists tab={tab} history={history(t)} chains={chains} open activeId={null} onOpen={() => {}} claims={control()} />);
const panel = (t: ReturnType<typeof dust>) => renderToStaticMarkup(<Flight state={{ id: t.id, transfer: t, problem: null }} chains={chains} wallets={{ evm: "0xaa", solana: "So11111111111111111111111111111111111111112" }} claims={control()} />);

describe("the Claim page", () => {
  it("shows the dust line and keeps the Claim button", () => {
    const out = fresh("claim", some);
    expect(plain(out)).toContain(DUST);
    expect(out).toContain(">Claim<");
  });
  it("refuses a deposit below one Solana unit with one line and no Claim button", () => {
    const out = fresh("claim", tiny);
    expect(plain(out)).toContain(TOO_SMALL_LINE);
    expect(out).not.toContain(">Claim<");
    expect((plain(out).match(/Ready to claim/g) ?? []).length).toBe(1); // the section heading only, no row pill
  });
});

describe("the Activity page", () => {
  it("say what arrives under the amount, and that a deposit below one Solana unit is too small", () => {
    for (const list of [fresh]) {
      expect(plain(list("activity", some))).toContain(DUST);
      expect(plain(list("activity", tiny))).toContain(TOO_SMALL_LINE);
    }
  });
  it("say nothing for a whole amount", () => {
    for (const list of [fresh]) expect(plain(list("activity", dust({ amount: "1500000000000000000", remainder: "0" })))).not.toContain("below one Solana unit");
  });
});

describe("the transfer's page", () => {
  it("shows the dust line and keeps the Claim button", () => {
    const out = panel(some);
    expect(plain(out)).toContain(DUST);
    expect(out).toContain(">Claim on Solana<");
  });
  it("refuses a deposit below one Solana unit with one line and a Claim button that waits", () => {
    const out = panel(tiny);
    expect(plain(out)).toContain(TOO_SMALL_LINE);
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Claim on Solana<\/button>/);
  });
});

describe("the amount on the transfer's page", () => {
  const show = (amount: string, decimals = 18) => plain(renderToStaticMarkup(<Flight state={{ id: "a1", transfer: transfer("settled", { id: "a1", direction: "in", toSolanaWallet: false, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Alpha" }, token: { symbol: "ETH", decimals }, amount }), problem: null }} chains={chains} wallets={{ evm: "0xaa", solana: null }} claims={control()} />));
  it("keeps every digit, as the Activity and Claim rows do: a dust amount is never shown as 0, a long one is never cut", () => {
    expect(show("100000000000")).toContain("0 .0000001 ETH");
    expect(show("1234567891200000000000")).toContain("1,234 .5678912 ETH");
    expect(show("1234567891200000000000")).not.toContain("1,234 .567891 ETH");
  });
});

describe("the amount box keeps a visible focus", () => {
  it("the box border follows the focus of the amount box, whatever it is made of", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const css = readFileSync(join(import.meta.dirname, "../newscreens/screens.css"), "utf8");
    expect(css).toMatch(/\.sg-box:has\(textarea:focus\)/);
  });
});

describe("a deposit to an EVM address on a Rome chain", () => {
  const evmDust = (arrives: { amount: string; remainder: string }) => ({ ...dust(arrives), id: "e1", toSolanaWallet: false, recipient: "0xaa" });
  const LINE = "You get 1.5 USDT on Rome Alpha. 0.0000000005 USDT is below one Solana unit and stays with the bridge.";
  const SMALL = "Too small to arrive on Rome Alpha.";
  it("the Claim and Activity pages and the transfer's page say what arrives on the Rome chain", () => {
    const some = evmDust({ amount: "1500000000000000000", remainder: "500000000" });
    for (const out of [fresh("claim", some), fresh("activity", some), panel(some)]) {
      expect(plain(out)).toContain(LINE);
      expect(plain(out)).not.toContain("on Solana");
    }
  });
  it("and refuse a sub-unit one in each, with no Claim button in the Claim tabs and the panel", () => {
    const tiny = evmDust({ amount: "0", remainder: "999999999" });
    for (const out of [fresh("claim", tiny), fresh("activity", tiny), panel(tiny)]) expect(plain(out)).toContain(SMALL);
    for (const out of [fresh("claim", tiny)]) expect(out).not.toContain(">Claim on Rome Alpha<");
    expect(panel(tiny)).toMatch(/<button[^>]*disabled=""[^>]*>Claim on Rome Alpha<\/button>/);
  });
});
