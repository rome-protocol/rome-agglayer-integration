// The switches that say whether a token the list does not hold has a path (book mode, open listing) and whether token setup can run.
import { describe, expect, it } from "vitest";
import { loadSwitches, type Switches } from "../app/api";
import type { BridgeStateValue } from "../app/BridgeState";
import { listingClosed, setupOn } from "./details";

const answer = (b: unknown) => (async () => ({ ok: true, status: 200, json: async () => b })) as never;
const ready = (over: Partial<Switches>): BridgeStateValue => ({ kind: "ready", switches: { outbound: true, inbound: true, ...over } });
const BASE = { outbound: true, inbound: true };

describe("reading the switches the closed paths depend on", () => {
  it("takes book mode and open listing only when the API says true", async () => {
    expect(await loadSwitches(answer({ ...BASE, assetBook: true, openListing: true }))).toMatchObject({ assetBook: true, openListing: true });
    for (const v of [false, "true", 1, undefined]) {
      const s = await loadSwitches(answer({ ...BASE, assetBook: v, openListing: v }));
      expect(s).not.toHaveProperty("assetBook");
      expect(s).not.toHaveProperty("openListing");
    }
  });
  it("says setup is on when Solgate sets a token up or relays the setup, and off otherwise", async () => {
    expect(await loadSwitches(answer({ ...BASE, setupBySolgate: true }))).toMatchObject({ setup: true });
    expect(await loadSwitches(answer({ ...BASE, solanaSetupRelay: true }))).toMatchObject({ setup: true });
    expect(await loadSwitches(answer({ ...BASE, setupBySolgate: false, solanaSetupRelay: false, foreignSpl: true }))).not.toHaveProperty("setup");
  });
});

describe("closed paths", () => {
  it("lists are closed in book mode with open listing off, and open in every other case, including before the switches are read", () => {
    expect(listingClosed(ready({ assetBook: true }))).toBe(true);
    expect(listingClosed(ready({ assetBook: true, openListing: true }))).toBe(false);
    expect(listingClosed(ready({}))).toBe(false);
    expect(listingClosed({ kind: "loading" } as BridgeStateValue)).toBe(false);
  });
  it("setup is on only when the switches say so", () => {
    expect(setupOn(ready({ setup: true }))).toBe(true);
    expect(setupOn(ready({}))).toBe(false);
    expect(setupOn({ kind: "loading" } as BridgeStateValue)).toBe(false);
  });
});
