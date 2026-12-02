import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { BalanceEntry, BalancesView } from "./api";
import { figureOn, heldText, NATIVE_SOL_MINT, sendBalance, spendable } from "./balances";

// What BridgeApp.tsx wires between the page's state and the one set of screens, read from its source: the runner, the quote, the balances, the tabs.
const app = readFileSync(join(import.meta.dirname, "BridgeApp.tsx"), "utf8");
const EVM = "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01";
const SOL = "So11111111111111111111111111111111111111112";
const both = { evm: EVM, solana: SOL };

describe("the app wiring that runs the steps", () => {
  it("hands the Bridge click to the runner, which asks for a fresh quote itself", () => {
    expect(app).toMatch(/onBridge=\{onBridge\}/);
    expect(app).toMatch(/const onBridge = \(\) => \{ void runner\.current\?\.start\(\); \};/);
    expect(app).toMatch(/quoteNow\(q\)/);
  });
  it("reads the balance again after a send, and checks each step's skipIf before the run", () => {
    expect(app).toMatch(/sends \+ listReads/);
    expect(app).toMatch(/const todo = \(steps: StepView\[\]\) => pendingSteps\(/);
  });
  it("asks for the quote again after a failure, and puts the transfer in the address bar after a send", () => {
    expect(app).toMatch(/s\.kind === "failed"\) setRefresh/);
    expect(app).toMatch(/showTransferInAddressBar\(s\.transfer\.id\)/);
  });
  it("builds the runner once, so a second click finds it busy", () => {
    expect(app).toMatch(/runner\.current \?\?= createRunner\(/);
  });
  it("never relays and never tops up gas anywhere in the signing code", () => {
    const code = ["../steps/run.ts", "../steps/signers.ts", "../steps/record.ts", "../wallet/solanaLane.ts", "BridgeApp.tsx"].map((f) => readFileSync(join(import.meta.dirname, f), "utf8")).join("\n");
    expect(code).not.toMatch(/relayV1|fundSyntheticGas|relayOnRefusal: true|submitRomeTx\(/);
  });
});

describe("the app wiring that keeps a bad amount from being priced", () => {
  it("cleans every typed amount before it is kept", () => {
    expect(app).toMatch(/onAmount=\{\(t\) => setAmount\(cleanAmount\(t, /);
  });
  it("asks formQuery with the switch and the balance as they are", () => {
    expect(app).toMatch(/formQuery\(\{ open, [^}]*\bbalance \}\)/);
  });
});

describe("the page's state", () => {
  it("opens on the Solana tab, and a transfer that is opened puts the form on its own tab and direction", () => {
    expect(app).toContain("useState<RomeSide | null>(null)");
    expect(app).not.toMatch(/pinRomeSide|defaultRomeSide/);
    expect(app).toMatch(/const home = homeOf\(opened\);\s+if \(!home\) return;\s+setDirectionChoice\(home.direction\);\s+if \(home.romeSide\) setRomeSide\(home.romeSide\);/);
  });
  it("a send that landed in this session does not re-map the form: the 'sent' branch marks the transfer as shown, before the form can read it", () => {
    expect(app).toMatch(/const shownId = useRef<string \| null>\(null\);\s+const runner = useRef/);
    expect(app).toMatch(/if \(s\.kind === "sent"\) \{ showTransferInAddressBar\(s\.transfer\.id\); shownId\.current = s\.transfer\.id; setSeed\(s\.transfer\); setActiveId\(s\.transfer\.id\);/);
    expect(app.match(/const shownId = /g)).toHaveLength(1);
  });
  it("the Claim tab keeps a row signed on this page when the 10 s read no longer lists it, and the tab numbers count the list as read", () => {
    expect(app).toContain('keepSigned(paged.claim, shownClaim.current, (id) => claims.uiOf(id).kind === "done")');
    expect(app).toContain("pendingCounts(lists.claim, lists.activity, ");
    expect(app).toContain("(t) => t.recording === true && inRome(claims.uiOf(t.id))");
    expect(app.indexOf("const claims = useClaims(")).toBeLessThan(app.indexOf('const history = tab === "claim" ? claimList'));
  });
  it("draws the new screens always: no choice between two sets, and no read of the selected token's facts for a block nothing draws", () => {
    expect(app).toMatch(/<NewScreensWired\b/);
    expect(app).not.toMatch(/useMintFacts|about=/);
  });
});

describe("the followed transfer's reads", () => {
  it("are asked again when a claim or move landed or was left unfollowed, because the panel stops reading a transfer that waits for the person", () => {
    expect(app).toMatch(/usePanel\(activeId, seed, panelReads\)/);
    expect(app).toMatch(/landed: \(\) => \{[^}]*setPanelReads\(\(n\) => n \+ 1\)/);
    expect(app).toMatch(/refresh: \(\) => \{ setListReads\(\(n\) => n \+ 1\); setPanelReads\(\(n\) => n \+ 1\); \}/);
  });
});

describe("balances", () => {
  const entry = (over: Partial<BalanceEntry>): BalanceEntry => ({ networkId: 1, chain: "Rome Hadrian", holder: "evm", address: EVM, amount: "0", asOf: "2026-10-30T00:00:00Z", ...over });
  const answer = (...balances: BalanceEntry[]): BalancesView => ({ token: { symbol: "wSOL", decimals: 9 }, balances });
  it("makes the request from the page once per selection: one hook call per wallets set, nothing for a picker", () => {
    expect(app.match(/useBalances\(/g)).toHaveLength(3); // the definition and the two calls: the wallets, and a pasted address
    expect(app).not.toMatch(/loadBalances\(/);
    expect(app).toMatch(/sends \+ listReads/);
  });
  it("reads once more after the API's cache window when the read follows a send or claim", () => {
    expect(app).toMatch(/afterSend \? AFTER_CACHE_MS : 0/);
  });
  it("wrapped SOL: the Solana row and the send line show one figure (token account plus the wallet's own SOL)", () => {
    const ownSol = 40_000_000n; // the wallet's SOL less the reserve
    const view = answer(entry({ networkId: null, chain: "Solana", holder: "solana", address: SOL, amount: "2500000000" }));
    const usable = spendable(sendBalance(view, { kind: "solana" }, both, { wallet: SOL, wanted: true, value: ownSol }));
    expect(usable).toBe(2_540_000_000n);
    const own = { wallet: SOL, wanted: true, value: ownSol };
    expect(figureOn(view, { kind: "solana" }, SOL, own)).toEqual({ kind: "amount", value: 2_540_000_000n });
    expect(heldText(figureOn(view, { kind: "solana" }, SOL, own), 9)).toBe("2.54");
    // A SOL-only wallet (no wrapped-SOL account): the row and the send line agree, not 0 next to a balance
    expect(heldText(figureOn(answer(), { kind: "solana" }, SOL, own), 9)).toBe("0.04");
    // Until the SOL is read, no figure for the row (as for the send line)
    expect(figureOn(view, { kind: "solana" }, SOL, { ...own, value: null })).toBeNull();
    // Another token, or an EVM address, is the API's figure as it is
    expect(figureOn(view, { kind: "solana" }, SOL, { ...own, wanted: false })).toEqual({ kind: "amount", value: 2_500_000_000n });
    expect(NATIVE_SOL_MINT).toBeTruthy();
  });
});
