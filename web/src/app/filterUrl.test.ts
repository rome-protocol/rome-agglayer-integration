// @vitest-environment jsdom
// The Activity filter as an address: ?tab=activity&from=&to=&token=, kept by replaceState, dropped on every other tab, a bad value ignored, Back to Activity restores it.
import { afterEach, describe, expect, it } from "vitest";
import type { ChainView } from "./api";
import { asked, filterHref, filterKey, filterOf, hasFilter, isTokenKey, knownFilter, replaceFilter, tokenKey } from "./filterUrl";
import { pushTab, tabHref, tabOf } from "./tabUrl";

const TOKEN = `0:0x${"ab".repeat(20)}`;
/** The query of a token key. */
const query = (v: string): string => `token=${v}`;
const chain = (networkId: number): ChainView => ({ networkId, name: `C${networkId}`, kind: "agglayer", nativeSymbol: null, etaSeconds: null, autoClaim: null });

describe("filterOf", () => {
  it("reads a chain id, solana and a token key, and nothing else", () => {
    expect(filterOf(`?tab=activity&from=1&to=solana&${query(TOKEN)}`)).toEqual({ from: "1", to: "solana", asset: TOKEN });
    expect(filterOf("?tab=activity")).toEqual({});
    expect(filterOf(`?${query(encodeURIComponent(TOKEN))}`)).toEqual({ asset: TOKEN });
  });
  it("lower-cases the token's address, as the API compares it", () => {
    expect(filterOf(`?${query(`1:0x${"AB".repeat(20)}`)}`).asset).toBe(`1:0x${"ab".repeat(20)}`);
    expect(tokenKey(7, `0x${"AB".repeat(20)}`)).toBe(`7:0x${"ab".repeat(20)}`);
  });
  it("ignores a value of the wrong shape: it is not an error", () => {
    expect(filterOf(`?from=abc&to=-1&${query("0x1234")}`)).toEqual({});
    expect(filterOf("?from=4294967296&to=1.5")).toEqual({});
    expect(filterOf(`?${query(`0:0x${"ab".repeat(19)}`)}`)).toEqual({});
    expect(filterOf("?from=SOLANA")).toEqual({});
    expect(isTokenKey(TOKEN)).toBe(true);
    expect(isTokenKey("0x00")).toBe(false);
  });
});

describe("knownFilter", () => {
  it("drops a chain the list does not hold, keeps Solana, and drops nothing while the list is not read", () => {
    const list = [chain(0), chain(7)];
    expect(knownFilter({ from: "9", to: "7", asset: TOKEN }, list)).toEqual({ to: "7", asset: TOKEN });
    expect(knownFilter({ from: "solana", to: "0" }, list)).toEqual({ from: "solana", to: "0" });
    expect(knownFilter({ from: "9" }, null)).toEqual({ from: "9" });
  });
});

describe("the filter as the API is asked", () => {
  it("is only the keys that are set", () => {
    expect(hasFilter({})).toBe(false);
    expect(hasFilter(undefined)).toBe(false);
    expect(hasFilter({ to: "1" })).toBe(true);
    expect(asked({})).toBeUndefined();
    expect(asked({ from: "solana" })).toEqual({ from: "solana" });
    expect(filterKey({})).toBe("");
    expect(filterKey({ from: "1", asset: TOKEN })).not.toBe(filterKey({ to: "1", asset: TOKEN }));
  });
});

describe("the address", () => {
  it("keeps every other part when the filter is set or cleared", () => {
    const set = filterHref("/?tab=activity&transfer=abc#x", { from: "solana", asset: TOKEN });
    expect(filterOf(new URL(set, "https://x.invalid").search)).toEqual({ from: "solana", asset: TOKEN });
    expect(set).toContain("transfer=abc");
    expect(set.endsWith("#x")).toBe(true);
    expect(filterHref(set, {})).toBe("/?tab=activity&transfer=abc#x");
  });
  it("drops the filter on every tab but Activity, and keeps it on Activity", () => {
    const here = `/?tab=activity&from=1&to=solana&${query(encodeURIComponent(TOKEN))}`;
    for (const tab of ["bridge", "claim", "add", "tokens"] as const) { const next = tabHref(tab, here); expect(next, tab).not.toMatch(/(from|to|token)=/); }
    expect(tabHref("claim", here)).toBe("/?tab=claim");
    // a link's amount and recipient go with every tab, the Activity filter's own parameters stay on Activity
    const link = "/?tab=activity&from=74&amount=1&to_address=0xab&x=1";
    for (const tab of ["bridge", "claim", "activity"] as const) expect(tabHref(tab, link), tab).not.toMatch(/amount=|to_address=/);
    expect(tabHref("activity", link)).toBe("/?tab=activity&from=74&x=1");
    expect(tabHref("activity", here)).toBe(here);
  });
});

describe("in the address bar", () => {
  afterEach(() => { window.history.replaceState(null, "", "/"); });
  it("changes with replaceState: one history entry, not one per click", () => {
    window.history.replaceState(null, "", "/?tab=activity");
    const length = window.history.length;
    replaceFilter({ from: "solana" });
    replaceFilter({ from: "solana", to: "1" });
    expect(window.history.length).toBe(length);
    expect(filterOf(window.location.search)).toEqual({ from: "solana", to: "1" });
    replaceFilter({});
    expect(window.location.search).toBe("?tab=activity");
  });
  it("is restored by Back to Activity (popstate): the filter sits in the Activity entry", async () => {
    window.history.replaceState(null, "", "/?tab=activity");
    replaceFilter({ to: "solana", asset: TOKEN });
    pushTab("claim");
    expect(window.location.search).toBe("?tab=claim");
    expect(filterOf(window.location.search)).toEqual({});
    const back = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
    window.history.back();
    await back;
    expect(tabOf(window.location.search)).toBe("activity");
    expect(filterOf(window.location.search)).toEqual({ to: "solana", asset: TOKEN });
  });
});
