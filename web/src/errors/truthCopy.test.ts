// The lines the sweep found untrue: a paused quote, the Report step with reports off, an account switch, the proof wait, a cold start, and the Solana receiver's own verbs.
import { describe, expect, it } from "vitest";
import { ApiFailure } from "./classes";
import { explain } from "./explain";
import { buildView } from "./view";

const api = (code: string, fields: Record<string, unknown> = {}, status = 409) => new ApiFailure(status, code, "x", fields);

describe("a paused quote says nothing was sent", () => {
  it("on a quote, says nothing was sent and the tokens stay in the wallet: not 'safe in the bridge', not 'Claim when it resumes'", () => {
    const line = explain(api("bridge_paused", { chain: "Rubicon" }), { where: "quote" }).message;
    expect(line).toBe("Rubicon's bridge is paused. Nothing was sent; your tokens stay in your wallet.");
    expect(line).not.toMatch(/safe in the bridge|Claim when/);
  });
  it("on a claim keeps the bridge line, and a Receive says Claim when it resumes", () => {
    expect(explain(api("bridge_paused", { chain: "Ethereum" }), { where: "claim" }).message).toBe("Ethereum's bridge is paused. Your tokens are safe in the bridge. Claim when it resumes.");
    expect(explain(api("bridge_paused", { chain: "Rubicon" }), { where: "claim", variant: "receive" }).message).toBe("Rubicon's bridge is paused. Your tokens are safe in the bridge. Claim when it resumes.");
  });
});

describe("'then Report' only where a Report button is", () => {
  const rows = [["A46", {}], ["B11b", {}], ["B31b", {}], ["B39c", {}], ["E6b", {}], ["C27a", { rome: "Rubicon" }], ["E1", {}], ["E4", {}]] as const;
  it("says no Report with the switch off", () => {
    for (const [row, p] of rows) expect(buildView(row, p).message, row).not.toMatch(/Report/);
  });
  it("says it with the switch on (the error note asks for these words)", () => {
    for (const [row, p] of rows) expect(buildView(row, { ...p, reports: "on" }).message, row).toMatch(/then Report/);
  });
  it("gives the lines their reports-off wording", () => {
    expect(buildView("A46", {}).message).toBe("Solgate could not prepare this step. Nothing was sent. Reload.");
    expect(buildView("C27a", { rome: "Rubicon" }).message).toBe("Rubicon refused to prepare this step. Nothing was sent. Try again.");
    expect(buildView("E4", {}).message).toBe("Solgate could not prepare this quote. Reload.");
    expect(explain(new Error("kaboom")).message).toBe("Unexpected error. Nothing was sent. Reload.");
  });
});

describe("an account switch mid-run says what stopped and what to do", () => {
  it("names the wallet and the new account, says nothing more was signed, and says Bridge again", () => {
    expect(buildView("A19", { wallet: "MetaMask", short: "0x12…ab" }).message).toBe("MetaMask switched to 0x12…ab. Stopped; nothing more was signed. Bridge again.");
  });
});

describe("the proof wait, Solgate's own failure and a cold start", () => {
  it("is one proof-wait line whichever chain, naming no chain", () => {
    for (const row of ["B4", "B5c", "D26"] as const) expect(buildView(row, { chain: "Ethereum" }).message, row).toBe("Waiting for the bridge proof. Your tokens are safe in the bridge.");
  });
  it("does not blame Rubicon for Solgate's own failed read, and says nothing was sent", () => {
    expect(explain(api("upstream_unavailable", { chain: "Rubicon" }, 503), { where: "claim", chain: "Rubicon" }).message).toBe("Solgate cannot prepare this right now. Nothing was sent. Try again in a few minutes.");
  });
  it("says Solgate is starting, not that a step is paused, when its chain settings are not loaded", () => {
    const line = explain(api("not_claimable", { reason: "not_loaded", step: "Receiving", chain: "Rubicon" }), { where: "claim" }).message;
    expect(line).toBe("Solgate is starting. Try again in a minute. Nothing was sent.");
    expect(line).not.toMatch(/paused/);
    expect(explain(api("not_claimable", { reason: "route_paused", step: "Receiving", chain: "Rubicon" }), { where: "claim" }).message).toContain("is paused");
  });
});

describe("a Solana receiver sees 'claim', not 'receive'", () => {
  it("asks to connect the Solana wallet to claim, or to move, by what was clicked; an EVM claim keeps its word", () => {
    expect(buildView("A30", { variant: "kind", kind: "Solana", use: "receive" }).message).toBe("Connect your Solana wallet to claim.");
    expect(buildView("A30", { variant: "kind", kind: "Solana", use: "move" }).message).toBe("Connect your Solana wallet to move it.");
    expect(buildView("A30", { variant: "kind", kind: "EVM" }).message).toBe("Connect your EVM wallet to claim.");
  });
});
