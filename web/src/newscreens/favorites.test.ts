// @vitest-environment jsdom
// Favorites and recent tokens kept in this browser: what is stored, under which keys, and how a list is split into Favorites, Recent and the rest.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addRecent, clearRecents, FAVORITES_KEY, keyOf, keyOfSaved, readFavorites, readRecents, RECENT_MAX, recentsKey, shelve, toggleFavorite } from "./favorites";

const sol = (n: number) => ({ where: "solana" as const, address: `Mint${n}`.padEnd(44, "x"), symbol: `T${n}`, name: `Token ${n}` });
const rome = (net: number, n: number) => ({ where: net, address: `0x${n.toString(16).padStart(40, "a")}` });

beforeEach(() => { localStorage.clear(); });
afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

const favoriteKeys = (): Set<string> => new Set(readFavorites().map(keyOfSaved));

describe("a token's key", () => {
  it("is its chain and its address: the network id or Solana, then the address (an EVM address in lower case, a mint as it is)", () => {
    expect(keyOf(7, "0xABCDEF")).toBe("7:0xabcdef");
    expect(keyOf("solana", "MintAbC")).toBe("solana:MintAbC");
    expect(keyOf(7, "0xabc")).not.toBe(keyOf(8, "0xabc"));
  });
});

describe("favorites", () => {
  it("adds a token and removes it on the second tap, under one versioned key", () => {
    expect(readFavorites()).toEqual([]);
    toggleFavorite(sol(1));
    expect(readFavorites().map((f) => f.address)).toEqual([sol(1).address]);
    expect(FAVORITES_KEY).toMatch(/\.v1$/);
    expect(localStorage.getItem(FAVORITES_KEY)).toContain(sol(1).address);
    toggleFavorite(sol(1));
    expect(readFavorites()).toEqual([]);
  });
  it("keeps two Rome chains' tokens apart: the same address starred on one chain is not starred on the other", () => {
    toggleFavorite(rome(7, 1));
    expect(favoriteKeys().has(keyOf(7, rome(7, 1).address))).toBe(true);
    expect(favoriteKeys().has(keyOf(8, rome(7, 1).address))).toBe(false);
    toggleFavorite(rome(8, 1));
    expect(readFavorites()).toHaveLength(2);
    toggleFavorite(rome(7, 1));
    expect(favoriteKeys().has(keyOf(8, rome(8, 1).address))).toBe(true);
    expect(favoriteKeys().has(keyOf(7, rome(7, 1).address))).toBe(false);
  });
  it("tells a token by its address, never its symbol: two tokens with one symbol are two favorites", () => {
    toggleFavorite({ ...sol(1), symbol: "USDC" });
    toggleFavorite({ ...sol(2), symbol: "USDC" });
    expect(readFavorites()).toHaveLength(2);
    toggleFavorite({ ...sol(2), symbol: "USDC" });
    expect(readFavorites().map((f) => f.address)).toEqual([sol(1).address]);
  });
  it("ignores what it cannot read: not JSON, not a list, entries without a chain or an address", () => {
    localStorage.setItem(FAVORITES_KEY, "{not json");
    expect(readFavorites()).toEqual([]);
    localStorage.setItem(FAVORITES_KEY, JSON.stringify({ a: 1 }));
    expect(readFavorites()).toEqual([]);
    const ok = sol(1).address;
    localStorage.setItem(FAVORITES_KEY, JSON.stringify([{ c: "solana", a: ok }, { c: "nope", a: "x" }, { c: 7 }, { c: 7, a: "" }, 5, null, { c: 1.5, a: rome(7, 1).address }, { c: 7, a: "not an address" }, { c: "solana", a: "short" }, { c: 7, a: rome(7, 2).address }]));
    expect(readFavorites().map((f) => keyOf(f.where, f.address))).toEqual([`solana:${ok}`, keyOf(7, rome(7, 2).address)]);
    // The page still writes after that.
    toggleFavorite(sol(2));
    expect(readFavorites()).toHaveLength(3);
  });
});

describe("recent tokens", () => {
  it("shows the newest first and keeps five", () => {
    for (let n = 1; n <= 7; n++) addRecent("bridge", sol(n));
    const got = readRecents("bridge");
    expect(RECENT_MAX).toBe(5);
    expect(got.map((r) => r.symbol)).toEqual(["T7", "T6", "T5", "T4", "T3"]);
  });
  it("moves a token picked again to the front, never twice", () => {
    for (const n of [1, 2, 3]) addRecent("bridge", sol(n));
    addRecent("bridge", sol(1));
    expect(readRecents("bridge").map((r) => r.symbol)).toEqual(["T1", "T3", "T2"]);
  });
  it("keeps one list for each kind, each under its own versioned key", () => {
    addRecent("bridge", sol(1));
    addRecent("rome", rome(7, 1));
    addRecent("solana", sol(2));
    expect(readRecents("bridge").map((r) => r.symbol)).toEqual(["T1"]);
    expect(readRecents("rome")).toHaveLength(1);
    expect(readRecents("solana").map((r) => r.symbol)).toEqual(["T2"]);
    const keys = (["bridge", "rome", "solana"] as const).map(recentsKey);
    expect(new Set(keys).size).toBe(3);
    for (const k of keys) expect(k).toMatch(/\.v1$/);
  });
  it("Clear empties one list and leaves the others and the favorites", () => {
    addRecent("bridge", sol(1));
    addRecent("solana", sol(2));
    toggleFavorite(sol(1));
    clearRecents("bridge");
    expect(readRecents("bridge")).toEqual([]);
    expect(readRecents("solana")).toHaveLength(1);
    expect(readFavorites()).toHaveLength(1);
  });
  it("keeps five for each Rome chain, and Clear on one chain leaves the other's", () => {
    for (let n = 1; n <= 6; n++) addRecent("rome", rome(7, n));
    addRecent("rome", rome(8, 1));
    expect(readRecents("rome").filter((r) => r.where === 7)).toHaveLength(5);
    expect(readRecents("rome").filter((r) => r.where === 8)).toHaveLength(1);
    clearRecents("rome", 7);
    expect(readRecents("rome").map((r) => r.where)).toEqual([8]);
  });
});

describe("storage that is blocked or cleared", () => {
  it("reads nothing and writes without an error when the browser refuses the storage: no favorites and no recents, even after a tap", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    expect(readFavorites()).toEqual([]);
    expect(readRecents("bridge")).toEqual([]);
    expect(() => toggleFavorite(sol(1))).not.toThrow();
    expect(() => addRecent("bridge", sol(1))).not.toThrow();
    expect(() => clearRecents("bridge")).not.toThrow();
    expect(readFavorites()).toEqual([]);
    expect(readRecents("bridge")).toEqual([]);
  });
  it("starts empty again when the storage was cleared", () => {
    toggleFavorite(sol(1));
    addRecent("bridge", sol(1));
    localStorage.clear();
    expect(readFavorites()).toEqual([]);
    expect(readRecents("bridge")).toEqual([]);
  });
});

describe("the shelves of a list", () => {
  const items = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id }));
  const key = (t: { id: string }) => `k:${t.id}`;
  const none = new Set<string>();
  it("puts the favorites first in the list's own order, then the rest without them", () => {
    const s = shelve({ items, keyOf: key, favorites: new Set(["k:e", "k:b"]), recents: [], showRecent: true });
    expect(s.favorites.map((t) => t.id)).toEqual(["b", "e"]);
    expect(s.rest.map((t) => t.id)).toEqual(["a", "c", "d", "f"]);
    expect(s.recent).toEqual([]);
  });
  it("has no favorites group when nothing is starred", () => {
    const s = shelve({ items, keyOf: key, favorites: none, recents: [], showRecent: true });
    expect(s.favorites).toEqual([]);
    expect(s.rest).toHaveLength(6);
  });
  it("lists the recents newest first, five at most, from what the list offers", () => {
    const s = shelve({ items, keyOf: key, favorites: none, recents: ["k:f", "k:a", "k:c", "k:b", "k:d", "k:e"], showRecent: true });
    expect(s.recent.map((t) => t.id)).toEqual(["f", "a", "c", "b", "d"]);
    // A token shown as a recent is not shown again in the rest.
    expect(s.rest.map((t) => t.id)).toEqual(["e"]);
  });
  it("shows a token that is a favorite and a recent once, as a favorite; a recent is not in the rest", () => {
    const s = shelve({ items, keyOf: key, favorites: new Set(["k:b"]), recents: ["k:b", "k:a"], showRecent: true });
    expect(s.favorites.map((t) => t.id)).toEqual(["b"]);
    expect(s.recent.map((t) => t.id)).toEqual(["a"]);
    expect(s.rest.map((t) => t.id)).toEqual(["c", "d", "e", "f"]);
    // While a search is typed there are no recents, so every match is in its place.
    const found = shelve({ items: items.slice(0, 3), pool: items, keyOf: key, favorites: new Set(["k:b"]), recents: ["k:a"], showRecent: false });
    expect(found.rest.map((t) => t.id)).toEqual(["a", "c"]);
  });
  it("leaves out a stored token the list no longer offers, and still fills the five from the ones it does", () => {
    const s = shelve({ items, keyOf: key, favorites: new Set(["k:gone"]), recents: ["k:gone", "k:b", "k:old", "k:a"], showRecent: true });
    expect(s.favorites).toEqual([]);
    expect(s.recent.map((t) => t.id)).toEqual(["b", "a"]);
    expect(s.rest.map((t) => t.id)).toEqual(["c", "d", "e", "f"]);
  });
  it("shows no recents while a search is typed, and finds them in the whole list, not only in the matches", () => {
    const matches = items.slice(0, 2);
    expect(shelve({ items: matches, pool: items, keyOf: key, favorites: none, recents: ["k:f"], showRecent: false }).recent).toEqual([]);
    expect(shelve({ items: matches, pool: items, keyOf: key, favorites: none, recents: ["k:f"], showRecent: true }).recent.map((t) => t.id)).toEqual(["f"]);
  });
  it("under an empty box finds the favorites in the whole list too, not only in the rows shown; while a search is typed, only among the matches", () => {
    const shown = items.slice(0, 2);
    expect(shelve({ items: shown, pool: items, keyOf: key, favorites: new Set(["k:e"]), recents: [], showRecent: true }).favorites.map((t) => t.id)).toEqual(["e"]);
    expect(shelve({ items: shown, pool: items, keyOf: key, favorites: new Set(["k:e"]), recents: [], showRecent: false }).favorites).toEqual([]);
  });
});
