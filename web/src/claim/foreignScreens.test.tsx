// Foreign tokens as SPL on the screens: the Update row, and that nothing changes when the API sends no foreign token.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { loadUpdateSteps, type ChainView, type TokenEntry } from "../app/api";
import { NewLists } from "../newscreens/Lists";
import { transfer } from "../status/fixtures";
import type { ClaimControl } from "./control";
import type { ClaimUi } from "./run";

const chain = (networkId: number, name: string, kind: ChainView["kind"]): ChainView => ({ networkId, name, kind, nativeSymbol: null, etaSeconds: null, autoClaim: null });
const chains = [chain(1, "Rome Hadrian", "rome"), chain(0, "Ethereum Sepolia", "ethereum")];
const TKA: TokenEntry = { address: "0xwrapper", mint: "MintAMintAMintAMintAMintAMintAMintAMint", symbol: "TKA", name: "Token A", decimals: 18, splDecimals: 9, addedBy: "rome", adapter: "0xadapter", originNetwork: 0, originToken: "0xabc" };
const control = (over: Partial<ClaimControl> = {}, ui: Record<string, ClaimUi> = {}): ClaimControl => ({ uiOf: (id) => ui[id] ?? { kind: "idle" }, busy: false, run: vi.fn(), ...over });
const plain = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const claimTab = (claims: ClaimControl, transfers = [transfer("ready_to_claim")]) =>
  renderToStaticMarkup(<NewLists tab="claim" history={{ kind: "ready", transfers, partial: false }} chains={chains} open activeId={null} onOpen={() => {}} claims={claims} />);

describe("Update in the Claim tab", () => {
  it("shows the button and the token for an update, under the transfers to claim", () => {
    const out = claimTab(control({ updates: [TKA], update: vi.fn() }));
    expect(out).toMatch(/<button[^>]*>Update<\/button>/);
    expect(plain(out)).toContain("TKA Solana wallet version Update");
    expect(out.indexOf(">Update<")).toBeGreaterThan(out.indexOf('aria-label="Claim on Ethereum Sepolia"'));
  });
  it("shows on its own when there is no transfer to claim, instead of the empty note", () => {
    const out = claimTab(control({ updates: [TKA] }), []);
    expect(out).toContain(">Update</button>");
    expect(out).not.toContain("Nothing to claim");
  });
  it("is the same page as today when there is nothing to update (the control has none, an empty list, or the API sent no foreign token)", () => {
    const today = claimTab(control());
    expect(claimTab(control({ updates: [] }))).toBe(today);
    expect(today).not.toContain("Update");
    expect(claimTab(control(), [])).toContain("Nothing to claim");
    expect(claimTab(control({ updates: [] }), [])).toBe(claimTab(control(), []));
  });
  it("is not in the Activity tab", () => {
    const out = renderToStaticMarkup(<NewLists tab="activity" history={{ kind: "ready", transfers: [transfer("ready_to_claim")], partial: false }} chains={chains} open activeId={null} onOpen={() => {}} claims={control({ updates: [TKA] })} />);
    expect(out).not.toContain("Update");
  });
  it("is disabled and busy while it runs, and once done shows the line and no button", () => {
    const busy = claimTab(control({ updates: [TKA], busy: true }, { "update:0xwrapper": { kind: "busy", line: "Approve in your wallet · 1 of 1 · Update your TKA" } }), []);
    expect(busy).toMatch(/<button[^>]*disabled=""[^>]*aria-busy="true"[^>]*>Working…<\/button>/);
    const done = claimTab(control({ updates: [TKA] }, { "update:0xwrapper": { kind: "done", line: "Updated." } }), []);
    expect(done).not.toContain("<button");
    expect(plain(done)).toContain("Updated.");
  });
  it("asks the API's update route with the wallet and token, never from the browser's cache", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ kind: "update", steps: [] }), { status: 200 }));
    expect(await loadUpdateSteps("0xabc", "0xwrapper", f as never)).toEqual([]);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/v1/route?kind=update&account=0xabc&token=0xwrapper");
    expect(init.cache).toBe("no-store");
    await expect(loadUpdateSteps("0xabc", "0xwrapper", (async () => new Response("{}", { status: 200 })) as never)).rejects.toThrow(/no steps/);
  });
});
