// @vitest-environment jsdom
// The Updates of the Claim tab are one folded summary row with a secondary "Update all", which runs them one after another with an "N of M done" counter and a state per row.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import { NewLists } from "../newscreens/Lists";
import { transfer } from "../status/fixtures";
import type { ClaimControl } from "./control";
import type { ClaimUi } from "./run";
import { updateId } from "./update";
import { useClaims } from "./useClaims";

vi.mock("../app/api", async (orig) => ({ ...(await orig<typeof import("../app/api")>()), loadUpdateSteps: vi.fn(async () => [{ id: "update", kind: "evm-tx", chain: "Rome Hadrian", networkId: 1, to: "0xbridge", data: "0xcafe", value: "0", label: "Update", oneTime: false, skipIf: null }]) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const chain = (networkId: number, name: string, kind: ChainView["kind"]): ChainView => ({ networkId, name, kind, nativeSymbol: null, etaSeconds: null, autoClaim: null });
const chains = [chain(1, "Rome Hadrian", "rome"), chain(0, "Ethereum Sepolia", "ethereum")];
const tok = (symbol: string): TokenEntry => ({ address: `0x${symbol.toLowerCase()}`, mint: `Mint${symbol}`, symbol, name: symbol, decimals: 18, splDecimals: 9, addedBy: "rome", adapter: "0xadapter", originNetwork: 0, originToken: `0xorigin${symbol}` });
const TOKENS = ["AA", "BB", "CC"].map(tok);
const control = (over: Partial<ClaimControl> = {}, ui: Record<string, ClaimUi> = {}): ClaimControl => ({ uiOf: (id) => ui[id] ?? { kind: "idle" }, busy: false, run: vi.fn(), ...over });
const plain = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const list = (claims: ClaimControl, transfers = [transfer("ready_to_claim")]) => <NewLists tab="claim" history={{ kind: "ready", transfers, partial: false }} chains={chains} open activeId={null} onOpen={() => {}} claims={claims} />;

describe("the Updates section", () => {
  it("is Ready to claim first, then Updates folded into one summary row with a secondary Update all", () => {
    const out = renderToStaticMarkup(list(control({ updates: TOKENS, update: vi.fn(), updateAll: vi.fn() })));
    expect(out.indexOf("Ready to claim")).toBeLessThan(out.indexOf("Updates"));
    expect(plain(out)).toContain("Updates 3");
    expect(out).toContain('class="sg-act alt">Update all</button>');
    expect(out).toContain('aria-expanded="false"');
    expect(plain(out)).toContain("3 tokens AA, BB, CC");
    expect(out).not.toContain(">Update</button>");
  });
  it("is only its row for one token, with no Update all", () => {
    const out = renderToStaticMarkup(list(control({ updates: [TOKENS[0]!], update: vi.fn(), updateAll: vi.fn() })));
    expect(out).not.toContain("Update all");
    expect(out).not.toContain("sg-fold");
    expect(out).toContain(">Update</button>");
  });
  it("counts N of M done while it runs, with one state per row: Done, In your wallet, Queued", () => {
    const ids = TOKENS.map(updateId);
    const out = renderToStaticMarkup(list(control({ updates: TOKENS, update: vi.fn(), updateAll: vi.fn(), busy: true, batch: { ids, running: true } }, { [ids[0]!]: { kind: "done", line: "Updated." }, [ids[1]!]: { kind: "busy", line: "Approve in your wallet · 1 of 1 · Update" } })));
    expect(plain(out)).toContain("1 of 3 done");
    expect(out).toContain('role="progressbar"');
    expect(out).toContain('aria-valuenow="1"');
    expect(plain(out)).toContain("Done");
    expect(plain(out)).toContain("In your wallet");
    expect(plain(out)).toContain("Queued");
    expect(out).not.toContain("Update all");
    expect(out).not.toContain("sg-fold");
  });
  it("gives a row that stopped its own line and its button back", () => {
    const ids = TOKENS.map(updateId);
    const out = renderToStaticMarkup(list(control({ updates: TOKENS, update: vi.fn(), updateAll: vi.fn(), batch: { ids, running: false } }, { [ids[0]!]: { kind: "done", line: "Updated." }, [ids[1]!]: { kind: "error", line: "Cancelled." } })));
    expect(plain(out)).toContain("Cancelled.");
    expect(out).not.toContain("Queued");
    expect(out).not.toContain("of 3 done");
    expect(out).not.toContain("progressbar");
    expect(out).toContain('class="sg-act alt">Update all</button>');
    expect(out.match(/>Update<\/button>/g)).toHaveLength(2);
  });
});

describe("opening the summary and Update all in the page", () => {
  let host: HTMLElement;
  let root: Root;
  beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
  const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent === label);

  it("opens to one Update button per token, and Update all hands over the tokens still to update", async () => {
    const updateAll = vi.fn();
    await act(async () => root.render(list(control({ updates: TOKENS, update: vi.fn(), updateAll }), [])));
    expect(button("Update")).toBeUndefined();
    await act(async () => { host.querySelector<HTMLButtonElement>(".sg-fold")!.click(); });
    expect([...host.querySelectorAll("button")].filter((b) => b.textContent === "Update")).toHaveLength(3);
    await act(async () => { button("Update all")!.click(); });
    expect(updateAll).toHaveBeenCalledWith(TOKENS);
  });
  it("shows the line under the heading only while folded, and moves focus to the first Update when it opens", async () => {
    await act(async () => root.render(list(control({ updates: TOKENS, update: vi.fn(), updateAll: vi.fn() }), [])));
    expect(host.querySelector(".sg-seclede")).not.toBeNull();
    await act(async () => { host.querySelector<HTMLButtonElement>(".sg-fold")!.click(); });
    expect(host.querySelector(".sg-seclede")).toBeNull();
    expect(host.querySelector(".sg-fold")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Update");
  });
  it("shows Preparing as Queued, not In your wallet", () => {
    const ids = TOKENS.map(updateId);
    const out = renderToStaticMarkup(list(control({ updates: TOKENS, update: vi.fn(), updateAll: vi.fn(), busy: true, batch: { ids, running: true } }, { [ids[0]!]: { kind: "busy", line: "Preparing steps…" } })));
    expect(plain(out)).not.toContain("In your wallet");
  });
});

describe("useClaims updateAll", () => {
  const signers = { evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn() };
  let host: HTMLElement;
  let root: Root;
  let claims: ClaimControl;
  function Probe() {
    claims = useClaims({ signers, wallets: () => ({ evm: "0xabc", solana: null }), refresh: vi.fn(), updates: TOKENS });
    return null;
  }
  beforeEach(() => { signers.evmTx.mockReset(); host = document.createElement("div"); root = createRoot(host); });
  afterEach(async () => { await act(async () => root.unmount()); });

  it("updates the tokens one after another and ends done", async () => {
    signers.evmTx.mockResolvedValue("0xhash");
    await act(async () => root.render(<Probe />));
    await act(async () => { claims.updateAll!(TOKENS); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(signers.evmTx).toHaveBeenCalledTimes(3);
    expect(TOKENS.map((t) => claims.uiOf(updateId(t)).kind)).toEqual(["done", "done", "done"]);
    expect(claims.batch).toEqual({ ids: TOKENS.map(updateId), running: false });
    expect(claims.busy).toBe(false);
  });
  it("stops at the first one that does not finish and leaves the rest alone", async () => {
    signers.evmTx.mockResolvedValueOnce("0xhash").mockRejectedValueOnce(new Error("nope"));
    await act(async () => root.render(<Probe />));
    await act(async () => { claims.updateAll!(TOKENS); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(signers.evmTx).toHaveBeenCalledTimes(2);
    expect(TOKENS.map((t) => claims.uiOf(updateId(t)).kind)).toEqual(["done", "error", "idle"]);
    expect(claims.batch?.running).toBe(false);
  });
});
