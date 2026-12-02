// @vitest-environment jsdom
// Favorites and recent tokens, mounted in a DOM and driven the way a person drives them: the bridge's picker (both sides), the Rome list and the Solana tab.
import { PublicKey } from "@solana/web3.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import { TESTNET_SOLANA } from "../app/networkFixtures";
import { resetMintFacts } from "../addtoken/api";
import { AUTH, facts as mintFacts, MINT, OTHER } from "../addtoken/fixtures";
import { evmEligible, ROME_NET } from "../setup/fixtures";
import { NewAddToken, type RomeAccess } from "./AddPage";
import { romePacing } from "./romePacing";
import { addRecent, FAVORITES_KEY, keyOf, readFavorites, readRecents, recentsKey, toggleFavorite } from "./favorites";
import { TokenPicker, type TokenPickerProps } from "./TokenPicker";
import { WIDE_QUERY } from "./useWide";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const rome = (networkId: number, name: string): ChainView => ({ networkId, name, kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100 + networkId, explorerUrl: "https://rome.example" });
const alpha = rome(ROME_NET, "Rome Alpha");
const beta = rome(8, "Rome Beta");
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 };
const chains = [alpha, sepolia];

const mintOf = (n: number) => `Mint${n}`.padEnd(44, "x");
const tok = (n: number, symbol: string, over: Partial<TokenEntry> = {}): TokenEntry => ({ address: `0x${n.toString(16).padStart(40, "b")}`, mint: mintOf(n), symbol, name: `${symbol} token`, decimals: 6, addedBy: "rome", ...over });
const tokens = [tok(1, "AAA"), tok(2, "BBB"), tok(3, "CCC"), tok(4, "DDD"), tok(5, "EEE"), tok(6, "FFF"), tok(7, "GGG")];

let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const text = () => document.body.textContent ?? "";
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { ((el as HTMLElement).matches(".sg-trow") ? (el as HTMLElement).querySelector<HTMLElement>(".sg-pick")! : (el as HTMLElement)).click(); }); await flush(); };
const type = async (el: HTMLInputElement | null, value: string) => { expect(el).toBeTruthy(); await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value); el!.dispatchEvent(new Event("input", { bubbles: true })); }); await flush(); };
/** Waits for what a stubbed answer will bring, as long as it takes. */
const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); expect(done()).toBe(true); };
const byText = (sel: string, t: string | RegExp) => [...document.body.querySelectorAll(sel)].find((e) => (typeof t === "string" ? e.textContent === t : t.test(e.textContent ?? "")));
const options = () => [...document.body.querySelectorAll('.sg-trow')];
const symbolOf = (o: Element) => (o.querySelector("b > .sym") ?? o.querySelector("b"))?.firstChild?.textContent ?? "";
const symbols = () => options().map(symbolOf);
const headings = () => [...document.body.querySelectorAll(".sg-group")].map((h) => h.firstChild?.textContent ?? "");
const star = (symbol: string, nth = 0) => options().filter((o) => symbolOf(o) === symbol)[nth]?.closest("li")?.querySelector("button.sg-star") ?? null;
const search = () => document.body.querySelector('input[placeholder="Search or paste address"]') as HTMLInputElement;

beforeEach(() => {
  paged = false;
  steps = [];
  offeredToo = new Set();
  limit = null;
  refuseOnce = new Set();
  tooMany = 0;
  asked = [];
  localStorage.clear();
  resetMintFacts();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { Object.assign(romePacing, saved); await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });

const noop = () => {};
let picked: string[];
let closed: number;
const picker = async (over: Partial<TokenPickerProps> = {}) => {
  picked = []; closed = 0;
  const props: TokenPickerProps = {
    title: "Send from.", side: { kind: "solana" }, romeSide: "solana", onRomeSide: noop, chains, onOther: noop, tokens, mint: mintOf(1), onMint: (m) => picked.push(m),
    solana: TESTNET_SOLANA, wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null, ethereumChainId: 11155111, onUseNew: noop, onAddToken: noop,
    onClose: () => { closed += 1; }, ...over,
  };
  await act(async () => root.render(<TokenPicker {...props} />));
  await flush();
};
const reopen = async (over: Partial<TokenPickerProps> = {}) => { await act(async () => root.render(<div />)); await picker(over); };

const chipGroup = (name: "Favorites" | "Recent") => document.body.querySelector<HTMLElement>(`.sg-quick[aria-label="${name}"]`);
const chipSymbol = (c: HTMLElement): string => c.querySelector(":scope > span:last-child")?.textContent ?? "";
const chips = (name: "Favorites" | "Recent") => [...(chipGroup(name)?.querySelectorAll<HTMLElement>("button.sg-tchip") ?? [])].map(chipSymbol);
const chipButton = (name: "Favorites" | "Recent", symbol: string) => [...(chipGroup(name)?.querySelectorAll<HTMLElement>("button.sg-tchip") ?? [])].find((c) => chipSymbol(c) === symbol);

// The picker: favorites and recent as chips on top, the full list under them, a clear button in the search box.
describe("the bridge's token picker", () => {
  it("puts a star on every row; tapping it adds the token to the favorites, and a second tap removes it, and neither picks the row", async () => {
    await picker();
    expect(document.body.querySelectorAll("button.sg-star")).toHaveLength(tokens.length);
    const s = star("CCC")!;
    expect(s.getAttribute("aria-label")).toBe("Add CCC to favorites");
    await click(s);
    expect(star("CCC", 0)!.getAttribute("aria-label")).toBe("Remove CCC from favorites");
    expect(readFavorites().map((f) => keyOf(f.where, f.address))).toEqual([keyOf("solana", mintOf(3))]);
    await click(star("CCC", 0));
    expect(star("CCC")!.getAttribute("aria-label")).toBe("Add CCC to favorites");
    expect(readFavorites()).toEqual([]);
    expect(picked).toEqual([]);
    expect(closed).toBe(0);
  });
  it("never asks for a logo the API did not list: a token with an adapter and no logo is its letter, with no image", async () => {
    const adapter = `0x${"5d2e".repeat(10)}`;
    await picker({ tokens: [tok(1, "AAA", { adapter })] });
    expect(document.body.querySelector('img[src*="/v1/logos/requester/"]')).toBeNull();
    expect(document.body.querySelector(".sg-trow img")).toBeNull();
    expect(document.body.querySelector(".sg-trow .sg-av")?.getAttribute("data-letter")).toBe("A");
  });
  it("shows the starred tokens as quick-pick chips on top, in the order they were starred, and the list under them stays whole and in its own order; no chips while nothing is starred", async () => {
    await picker();
    expect(chipGroup("Favorites")).toBeNull();
    await click(star("FFF"));
    await click(star("BBB"));
    expect(chips("Favorites")).toEqual(["FFF", "BBB"]);
    expect(symbols()).toEqual(["AAA", "BBB", "CCC", "DDD", "EEE", "FFF", "GGG"]);
    expect(headings()).toEqual([]);
    expect([...document.body.querySelectorAll("button.sg-star.on")].map((b) => b.getAttribute("aria-label"))).toEqual(["Remove BBB from favorites", "Remove FFF from favorites"]);
    // a chip picks its token, and a second tap on the star takes it off the chips
    await click(chipButton("Favorites", "BBB"));
    expect(picked).toEqual([mintOf(2)]);
    await click(star("FFF"));
    expect(chips("Favorites")).toEqual(["BBB"]);
  });
  it("shows the stars of the other side too, for the same token: a favorite is the token, wherever it is listed", async () => {
    toggleFavorite({ where: "solana", address: mintOf(4), symbol: "DDD" });
    await picker({ title: "Send to.", side: { kind: "other", chain: sepolia } });
    expect(chips("Favorites")).toEqual(["DDD"]);
    expect(star("DDD")!.getAttribute("aria-label")).toBe("Remove DDD from favorites");
  });
  it("keeps the 'Added by people' heading in the list and the chips on top when the people's tokens are grouped too", async () => {
    const mixed = [tok(1, "AAA"), tok(2, "UUU", { addedBy: "user" }), tok(3, "VVV", { addedBy: "user" })];
    toggleFavorite({ where: "solana", address: mintOf(2) });
    await picker({ tokens: mixed });
    expect(chips("Favorites")).toEqual(["UUU"]);
    expect(headings()).toEqual(["Added by people"]);
    expect(symbols()).toEqual(["AAA", "UUU", "VVV"]);
  });
  it("shows a favorite with details on as a chip, above the Verified group", async () => {
    const verified = [tok(1, "AAA", { verified: true }), tok(2, "BBB", { verified: true }), tok(3, "CCC", { verified: true })];
    toggleFavorite({ where: "solana", address: mintOf(3) });
    await picker({ tokens: verified, details: true });
    expect(chips("Favorites")).toEqual(["CCC"]);
    expect(headings()).toEqual(["Verified"]);
    expect(symbols()).toEqual(["AAA", "BBB", "CCC"]);
  });
  it("with details on and no token verified or held (as on testnet today), keeps a token picked from a pasted address as Recent and a star on its pasted row as a Favorite", async () => {
    await picker({ details: true, mint: null });
    expect(symbols()).toEqual([]);
    await type(search(), mintOf(3));
    await click(options().find((o) => symbolOf(o) === "CCC"));
    await reopen({ details: true, mint: null });
    expect(chips("Recent")).toEqual(["CCC"]);
    expect(symbols()).toEqual([]);
    await type(search(), mintOf(5));
    await click(star("EEE"));
    await type(search(), "");
    expect(chips("Favorites")).toEqual(["EEE"]);
    expect(chips("Recent")).toEqual(["CCC"]);
  });
  it("closes on Escape while a star has the focus, as from anywhere else in the dialog, and picks nothing", async () => {
    await picker();
    const s = star("CCC") as HTMLButtonElement;
    s.focus();
    await act(async () => { s.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(closed).toBe(1);
    expect(picked).toEqual([]);
  });
  it("records every token picked from the list as Recent, newest first, as chips under an empty search box, each one tap to pick again", async () => {
    await picker();
    expect(chipGroup("Recent")).toBeNull();
    for (const s of ["AAA", "CCC", "EEE"]) {
      await reopen();
      await click(options().find((o) => symbolOf(o) === s));
    }
    await reopen();
    expect(chips("Recent")).toEqual(["EEE", "CCC", "AAA"]);
    expect(symbols()).toEqual(["AAA", "BBB", "CCC", "DDD", "EEE", "FFF", "GGG"]);
    picked.length = 0;
    await click(chipButton("Recent", "CCC"));
    expect(picked).toEqual([mintOf(3)]);
    await reopen();
    expect(chips("Recent")).toEqual(["CCC", "EEE", "AAA"]);
  });
  it("keeps five and shows them under an empty box only: typing hides the chips, clearing the box brings them back", async () => {
    for (let n = 1; n <= 7; n++) addRecent("bridge", { where: "solana", address: mintOf(n) });
    await picker();
    expect(chips("Recent")).toEqual(["GGG", "FFF", "EEE", "DDD", "CCC"]);
    await type(search(), "bb");
    expect(chipGroup("Recent")).toBeNull();
    expect(symbols()).toEqual(["BBB"]);
    await type(search(), "");
    expect(chips("Recent")).toEqual(["GGG", "FFF", "EEE", "DDD", "CCC"]);
  });
  it("Clear empties this list's recents, the chips go, and the focus returns to the search box; the stars and the other lists' recents are left alone", async () => {
    addRecent("bridge", { where: "solana", address: mintOf(2) });
    addRecent("solana", { where: "solana", address: mintOf(3), symbol: "CCC" });
    toggleFavorite({ where: "solana", address: mintOf(4) });
    await picker();
    expect(chips("Recent")).toEqual(["BBB"]);
    await click(byText("button", "Clear"));
    expect(chipGroup("Recent")).toBeNull();
    expect(readRecents("bridge")).toEqual([]);
    expect(readRecents("solana")).toHaveLength(1);
    expect(readFavorites()).toHaveLength(1);
    expect(chips("Favorites")).toEqual(["DDD"]);
    expect(byText("button", "Clear")).toBeUndefined();
    expect(document.activeElement).toBe(search());
  });
  it("has an x in the search box that clears the text and puts the focus back in the box, and none while the box is empty", async () => {
    await picker();
    expect(document.body.querySelector('button[aria-label="Clear search"]')).toBeNull();
    await type(search(), "bb");
    expect(symbols()).toEqual(["BBB"]);
    await click(document.body.querySelector('button[aria-label="Clear search"]'));
    expect(search().value).toBe("");
    expect(symbols()).toHaveLength(7);
    expect(document.activeElement).toBe(search());
    expect(document.body.querySelector('button[aria-label="Clear search"]')).toBeNull();
  });
  it("ignores a stored token the list no longer offers: no chips, no row, no error", async () => {
    toggleFavorite({ where: "solana", address: mintOf(99), symbol: "OLD" });
    addRecent("bridge", { where: "solana", address: mintOf(98), symbol: "OLD2" });
    await picker();
    expect(chipGroup("Favorites")).toBeNull();
    expect(chipGroup("Recent")).toBeNull();
    expect(symbols()).toEqual(["AAA", "BBB", "CCC", "DDD", "EEE", "FFF", "GGG"]);
    expect(text()).not.toContain("OLD");
  });
  it("works the same with storage blocked: the list shows, nothing is stored, and a tap on a star is no error", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    await picker();
    expect(symbols()).toHaveLength(7);
    expect(chipGroup("Favorites")).toBeNull();
    await click(star("AAA"));
    expect(star("AAA")!.getAttribute("aria-label")).toBe("Add AAA to favorites");
    expect(chipGroup("Favorites")).toBeNull();
    await type(search(), "bbb");
    await click(options()[0]);
    expect(picked).toEqual([mintOf(2)]);
    await reopen();
    expect(chipGroup("Recent")).toBeNull();
    expect(symbols()).toHaveLength(7);
  });
  it("shows a token that is a favorite and a recent in both groups of chips, and once in the list", async () => {
    toggleFavorite({ where: "solana", address: mintOf(2) });
    addRecent("bridge", { where: "solana", address: mintOf(3) });
    addRecent("bridge", { where: "solana", address: mintOf(2) });
    await picker();
    expect(chips("Favorites")).toEqual(["BBB"]);
    expect(chips("Recent")).toEqual(["BBB", "CCC"]);
    expect(symbols()).toEqual(["AAA", "BBB", "CCC", "DDD", "EEE", "FFF", "GGG"]);
  });
  it("stars the Solana token, whichever Rome chain the picker is on", async () => {
    await picker({ chains: [alpha, beta, sepolia], romeId: ROME_NET, side: { kind: "rome", chain: alpha }, romeSide: "rome" });
    await click(star("BBB"));
    expect(readFavorites().map((f) => keyOf(f.where, f.address))).toEqual([keyOf("solana", mintOf(2))]);
    await reopen({ chains: [alpha, beta, sepolia], romeId: 8, side: { kind: "rome", chain: beta }, romeSide: "rome" });
    expect(chips("Favorites")).toEqual(["BBB"]);
    expect(star("BBB")!.getAttribute("aria-label")).toBe("Remove BBB from favorites");
  });
  it("starts the same after the storage was cleared", async () => {
    toggleFavorite({ where: "solana", address: mintOf(2) });
    await picker();
    expect(chips("Favorites")).toEqual(["BBB"]);
    localStorage.clear();
    await reopen();
    expect(chipGroup("Favorites")).toBeNull();
    expect(localStorage.getItem(FAVORITES_KEY)).toBeNull();
  });
});

describe("the picker's search (the guide's rules)", () => {
  it("reads a pasted address once the box has rested (300 ms), not while the keys are still coming", async () => {
    const ADDR = `0x${"7a1c".repeat(10)}`;
    const readOrigin = vi.fn(async () => ({ network: 0, token: ADDR }));
    const readInfo = vi.fn(async () => ({ name: "Chainlink", symbol: "LINK", decimals: 18 }));
    await picker({ side: { kind: "other", chain: sepolia }, readOrigin, readInfo });
    await type(search(), ADDR);
    expect(readOrigin).not.toHaveBeenCalled();
    await until(() => readOrigin.mock.calls.length > 0);
    expect(readOrigin).toHaveBeenCalledTimes(1);
  });
  it("matches a word in the symbol or the name anywhere, whatever the case", async () => {
    await picker({ tokens: [tok(1, "wSOL", { name: "Wrapped Solana" }), tok(2, "mSOL", { name: "Marinade staked SOL" }), tok(3, "JUP", { name: "Jupiter" })] });
    await type(search(), "sol");
    expect(symbols()).toEqual(["wSOL", "mSOL"]);
    await type(search(), "STAKED");
    expect(symbols()).toEqual(["mSOL"]);
    await type(search(), "upit");
    expect(symbols()).toEqual(["JUP"]);
  });
  it("matches a mint in full or by its first 4 or more characters, any case, and never by a piece from its middle", async () => {
    await picker();
    await type(search(), mintOf(3).toUpperCase());
    expect(symbols()).toEqual(["CCC"]);
    await type(search(), "mint3x");
    expect(symbols()).toEqual(["CCC"]);
    await type(search(), "Min");
    expect(symbols()).toEqual([]);
    await type(search(), "int3xx");
    expect(symbols()).toEqual([]);
  });
});

// The Add a token page: the Rome list of a chain, and the Solana tab.
const ROW = (net: number, n: number, symbol: string) => ({ romeNetworkId: net, originNetwork: 0, originToken: `0x${n.toString(16).padStart(40, "7")}`, address: `0x${n.toString(16).padStart(40, "c")}`, name: `${symbol} coin`, symbol, decimals: 6, state: "eligible" });
const LISTS: Record<number, ReturnType<typeof ROW>[]> = {
  [ROME_NET]: [ROW(ROME_NET, 1, "LNK"), ROW(ROME_NET, 2, "ORB"), ROW(ROME_NET, 3, "DAI")],
  8: [ROW(8, 1, "LNK"), ROW(8, 2, "ORB"), ROW(8, 4, "ARB")],
};
const REFUSED = new PublicKey(new Uint8Array(32).fill(9)).toBase58();
let paged = false;
let steps: string[] = [];
let offeredToo = new Set<string>();
/** The API's limit on the steps (a fixed window by the clock), the tokens it refuses once, and how many asks it refused. */
let limit: { max: number; windowMs: number } | null = null;
let refuseOnce = new Set<string>();
let tooMany = 0;
let asked: number[] = [];
const saved = { ...romePacing };
const OWNED: TokenEntry[] = [
  { address: "0xaa", mint: MINT, symbol: "wSOL", name: "Wrapped SOL", decimals: 9, addedBy: "rome" },
  { address: "0xbb", mint: OTHER, symbol: "USDT", name: "Tether", decimals: 6, addedBy: "rome" },
];
const access = (list: ChainView[]): RomeAccess => ({ chains: list, romeId: null, tokens: [], walletNames: { evm: null, solana: null }, signers: { evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn() }, details: false, focus: null, onFocusUsed: noop, onSendToken: noop });
const page = async (list: ChainView[] = [alpha, sepolia]) => {
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const u = new URL(String(input), "http://x");
    const json = (b: unknown) => ({ ok: true, status: 200, json: async () => b });
    if (u.pathname === "/v1/rome/tokens") {
      const net = Number(u.searchParams.get("network"));
      // The API does the searching: the words are part of a symbol or name, or of an address.
      const words = u.searchParams.get("q")?.toLowerCase();
      const all = (LISTS[net] ?? []).filter((r) => !words || `${r.symbol} ${r.name} ${r.address} ${r.originToken}`.toLowerCase().includes(words));
      const page = paged ? (u.searchParams.get("cursor") === "p2" ? { tokens: all.slice(2), next: null } : { tokens: all.slice(0, 2), next: "p2" }) : { tokens: all, next: null };
      return json({ romeNetworkId: net, ...page, ready: true, indexedTo: 1, updatedAt: null, stale: false });
    }
    if (u.pathname === "/v1/setup/steps") {
      const token = u.searchParams.get("romeToken")!;
      const row = Object.values(LISTS).flat().find((r) => r.address === token);
      const now = Date.now();
      const over = limit !== null && asked.filter((t) => t > now - limit!.windowMs).length >= limit.max;
      if (over || refuseOnce.delete(token)) { tooMany += 1; return { ok: false, status: 429, json: async () => ({ error: "rate_limited" }) }; }
      asked.push(now);
      steps.push(token);
      if (!row && offeredToo.has(token)) return json({ ...evmEligible, romeNetwork: Number(u.searchParams.get("romeNetwork")), romeToken: token, meta: { name: "Saved", symbol: "SV", decimals: 6 }, origin: { network: 0, token: "0x1" } });
      if (!row) return json({ ...evmEligible, state: "not_eligible", reason: "not_a_token", steps: [], romeNetwork: Number(u.searchParams.get("romeNetwork")), romeToken: token });
      return json({ ...evmEligible, romeNetwork: Number(u.searchParams.get("romeNetwork")), romeToken: token, meta: { name: row?.name ?? "x", symbol: row?.symbol ?? "X", decimals: 6 }, origin: { network: 0, token: row?.originToken ?? "0x1" } });
    }
    if (u.pathname === "/v1/tokens/mint") { const m = u.searchParams.get("mint")!; return json(mintFacts({ mint: m, status: m === REFUSED ? "refused" : m === AUTH ? "can_add" : "listed", reason: m === REFUSED ? "not_a_mint" : null, token: null, symbol: m === MINT ? "wSOL" : "USDT", name: m === MINT ? "Wrapped SOL" : "Tether" })); }
    return { ok: false, status: 404, json: async () => ({}) };
  }));
  await act(async () => root.render(<NewAddToken add={{ state: { kind: "idle" }, start: noop, reset: noop, connect: noop }} solana={TESTNET_SOLANA} wallets={{ evm: null, solana: null }} open="open" onBridgeIt={async () => true} rome={access(list)} tokens={OWNED} />));
  await flush();
};
// Add a token is one box now: the Rome tokens, the received ones and the Solana tokens share one list, and a tap picks a token (a card opens) in place of putting its address in the box.
const romeTab = async () => { await flush(); };
const box = () => document.body.querySelector('input[aria-label="Search, or paste a mint or 0x address"]') as HTMLInputElement;
const pasteBox = box;
const searchBox = box;
const BACK = "‹ Add a token";
const NOT_YET = "Not on Solana yet";

describe("the Rome list on Add a token", () => {
  it("puts a star on every row, adds and removes a favorite without picking the row, and shows the favorites first", async () => {
    await page();
    await romeTab();
    expect(document.body.querySelectorAll("button.sg-star")).toHaveLength(3);
    await click(star("DAI"));
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(text()).not.toContain(BACK);
    expect(headings()).toEqual(["Favorites", NOT_YET]);
    expect(symbols()).toEqual(["DAI", "LNK", "ORB"]);
    await click(star("DAI"));
    expect(headings()).toEqual([NOT_YET]);
    expect(readFavorites()).toEqual([]);
  });
  it("keeps two Rome chains' tokens apart: the same address starred on one chain is a plain row on the other", async () => {
    await page([alpha, beta, sepolia]);
    await romeTab();
    await click(star("LNK"));
    expect(readFavorites().map((f) => f.where)).toEqual([ROME_NET]);
    await click(byText("button", /Rome Beta/));
    expect(symbols()).toEqual(["LNK", "ORB", "ARB"]);
    expect(star("LNK")!.getAttribute("aria-label")).toBe("Add LNK to favorites");
    expect(headings()).toEqual([NOT_YET]);
    await click(star("ORB"));
    await click(byText("button", /Rome Alpha/));
    expect(symbols()).toEqual(["LNK", "ORB", "DAI"]);
    expect(star("ORB")!.getAttribute("aria-label")).toBe("Add ORB to favorites");
  });
  it("shows a pick from a search as Recent under an empty box, with Clear, and keeps each Rome chain's recents to itself", async () => {
    await page([alpha, beta, sepolia]);
    await romeTab();
    await type(searchBox(), "orb");
    await until(() => symbols().join() === "ORB");
    await click(options()[0]);
    await click(byText("button", BACK));
    expect(headings()).toEqual(["Recent", NOT_YET]);
    expect(symbols().slice(0, 1)).toEqual(["ORB"]);
    await click(byText("button", /Rome Beta/));
    expect(headings()).toEqual([NOT_YET]);
    await click(byText("button", /Rome Alpha/));
    await click(byText("button", "Clear"));
    expect(headings()).toEqual([NOT_YET]);
    expect(readRecents("rome")).toEqual([]);
  });
  it("shows a token pasted by its address as Recent", async () => {
    await page();
    await romeTab();
    await type(pasteBox(), ROW(ROME_NET, 3, "DAI").address);
    await until(() => readRecents("rome").length === 1);
    await click(byText("button", BACK));
    expect(readRecents("rome").map((r) => r.address)).toEqual([ROW(ROME_NET, 3, "DAI").address]);
    expect(headings()[0]).toBe("Recent");
  });
  it("keeps a token pasted by its address as Recent even when it is on a page not read yet, shows it from what was saved while pages remain, and once in its place when the page is read", async () => {
    paged = true;
    await page();
    await romeTab();
    expect(symbols()).toEqual(["LNK", "ORB"]);
    await type(pasteBox(), ROW(ROME_NET, 3, "DAI").address);
    await until(() => readRecents("rome").length === 1);
    await click(byText("button", BACK));
    expect(readRecents("rome").map((r) => r.address)).toEqual([ROW(ROME_NET, 3, "DAI").address]);
    expect(headings()).toEqual(["Recent", NOT_YET]);
    expect(symbols()).toEqual(["DAI", "LNK", "ORB"]);
    await click(byText("button", "Show more tokens"));
    expect(symbols()).toEqual(["DAI", "LNK", "ORB"]);
    expect(options()[0]!.textContent).toContain("from Ethereum Sepolia");
  });
  it("shows a favorite on a page not read yet from what was saved, and hides a stored token once every page is read and it is not on the list", async () => {
    paged = true;
    toggleFavorite({ where: ROME_NET, address: ROW(ROME_NET, 3, "DAI").address, symbol: "DAI", name: "DAI coin" });
    toggleFavorite({ where: ROME_NET, address: ROW(ROME_NET, 9, "OLD").address, symbol: "OLD", name: "Old coin" });
    localStorage.setItem(FAVORITES_KEY, JSON.stringify([...JSON.parse(localStorage.getItem(FAVORITES_KEY)!), { c: ROME_NET, a: "junk", s: "JUNK" }]));
    await page();
    await romeTab();
    // The saved tokens are asked of the API before they show: DAI is on a page not read, OLD is not offered any more.
    expect(steps.sort()).toEqual([ROW(ROME_NET, 3, "DAI").address, ROW(ROME_NET, 9, "OLD").address].sort());
    expect(symbols()).toEqual(["DAI", "LNK", "ORB"]);
    expect(text()).not.toContain("OLD");
    await click(byText("button", "Show more tokens"));
    expect(symbols()).toEqual(["DAI", "LNK", "ORB"]);
    expect(headings()).toEqual(["Favorites", NOT_YET]);
  });
  it("checks every saved token on a page not read yet, not only the first ten", async () => {
    paged = true;
    for (let n = 20; n < 32; n++) { const at = ROW(ROME_NET, n, "X").address; offeredToo.add(at); toggleFavorite({ where: ROME_NET, address: at, symbol: `S${n}`, name: `Saved ${n}` }); }
    await page();
    await romeTab();
    await until(() => symbols().length === 14);
    expect(symbols().slice(12)).toEqual(["LNK", "ORB"]);
  });
  it("checks more than 60 saved tokens within the API's limit, so none is refused and every one shows", async () => {
    paged = true;
    Object.assign(romePacing, { max: 50, windowMs: 300, waitMs: 20 });
    limit = { max: 60, windowMs: 300 };
    for (let n = 20; n < 90; n++) { const at = ROW(ROME_NET, n, "X").address; offeredToo.add(at); toggleFavorite({ where: ROME_NET, address: at, symbol: `S${n}`, name: `Saved ${n}` }); }
    await page();
    await romeTab();
    await until(() => symbols().length === 72);
    expect(tooMany).toBe(0);
    expect(steps).toHaveLength(70);
  });
  it("asks again after the API's wait when it says too many requests, and never takes that for 'not offered'", async () => {
    paged = true;
    Object.assign(romePacing, { max: 50, windowMs: 300, waitMs: 20 });
    const a = ROW(ROME_NET, 20, "X").address;
    const b = ROW(ROME_NET, 21, "X").address;
    for (const at of [a, b]) { offeredToo.add(at); toggleFavorite({ where: ROME_NET, address: at, symbol: "SV", name: "Saved" }); }
    refuseOnce = new Set([a, b]);
    await page();
    await romeTab();
    await until(() => symbols().length === 4);
    expect(tooMany).toBe(2);
    expect(steps.sort()).toEqual([a, b].sort());
  });
  it("keeps a saved token shown while the saved tokens are asked again, and when asking it again fails", async () => {
    paged = true;
    Object.assign(romePacing, { max: 50, windowMs: 300, waitMs: 5 });
    const a = ROW(ROME_NET, 20, "X").address;
    const b = ROW(ROME_NET, 21, "X").address;
    toggleFavorite({ where: ROME_NET, address: a, symbol: "SA", name: "Saved A" });
    toggleFavorite({ where: ROME_NET, address: b, symbol: "SB", name: "Saved B" });
    offeredToo = new Set([a, b]);
    await page();
    await romeTab();
    await until(() => symbols().length === 4);
    // From here every ask is refused for too many requests: SB was offered, and a refusal is never a "no".
    limit = { max: 0, windowMs: 60_000 };
    act(() => { (star("SA") as HTMLElement).click(); });
    expect(symbols()).toEqual(["SB", "LNK", "ORB"]);
    await until(() => tooMany >= 6);
    await flush();
    expect(symbols()).toEqual(["SB", "LNK", "ORB"]);
  });
  it("never shows a saved token on one Rome chain from the answer for the same address on another", async () => {
    paged = true;
    Object.assign(romePacing, { max: 50, windowMs: 300, waitMs: 5 });
    const a = ROW(ROME_NET, 20, "X").address;
    toggleFavorite({ where: ROME_NET, address: a, symbol: "SA", name: "Saved A" });
    toggleFavorite({ where: 8, address: a, symbol: "SA", name: "Saved A" });
    offeredToo = new Set([a]);
    await page([alpha, beta, sepolia]);
    await romeTab();
    await until(() => symbols().length === 3);
    // From here every ask is refused: on Rome Beta the token has no answer of its own yet.
    limit = { max: 0, windowMs: 60_000 };
    await click(byText("button", /Rome Beta/));
    expect(symbols()).toEqual(["LNK", "ORB"]);
    await until(() => tooMany >= 6);
    await flush();
    expect(symbols()).toEqual(["LNK", "ORB"]);
  });
  it("ignores a stored token the list does not offer, and works with storage blocked", async () => {
    toggleFavorite({ where: ROME_NET, address: ROW(ROME_NET, 9, "OLD").address });
    addRecent("rome", { where: ROME_NET, address: ROW(ROME_NET, 8, "OLD2").address });
    await page();
    await romeTab();
    expect(headings()).toEqual([NOT_YET]);
    expect(symbols()).toEqual(["LNK", "ORB", "DAI"]);
    await act(async () => root.render(<div />));
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    await page();
    await romeTab();
    expect(symbols()).toEqual(["LNK", "ORB", "DAI"]);
    await click(star("ORB"));
  });
});

/** A desktop screen: two columns, so the box stays beside the card of the token (on a phone a card takes the page and Back brings the box). */
const wide = () => vi.stubGlobal("matchMedia", (q: string) => ({ media: q, matches: q === WIDE_QUERY, addEventListener: noop, removeEventListener: noop }));

describe("the Solana tokens in the one box", () => {
  beforeEach(wide);
  const cardStar = () => document.body.querySelector('[role="group"][aria-label="About this token"] button.sg-star');
  it("shows a star on the card of a token that can be added, and it is the same token as in the bridge's picker", async () => {
    toggleFavorite({ where: "solana", address: AUTH, symbol: "USDT", name: "Tether" });
    await page();
    await type(box(), AUTH);
    await until(() => !!cardStar());
    expect(cardStar()?.getAttribute("aria-label")).toBe("Remove USDT from favorites");
    await click(cardStar());
    expect(readFavorites()).toEqual([]);
    await click(cardStar());
    expect(readFavorites().map((f) => f.address)).toEqual([AUTH]);
  });
  it("shows a token Solgate lists as its card (On Solgate, Already added); its star is on its row", async () => {
    toggleFavorite({ where: "solana", address: OTHER, symbol: "USDT", name: "Tether" });
    await page();
    await type(box(), OTHER);
    await until(() => text().includes("Already added"));
    expect(cardStar()).toBeNull();
    expect(document.body.querySelector(".sg-pane")?.textContent).toContain("On Solgate");
  });
  it("keeps a pasted mint Solgate does not list yet (it can be added) as a recent and a favorite, from what was saved, and leaves a refused one out", async () => {
    await page();
    await type(box(), AUTH);
    await until(() => !!cardStar());
    await click(cardStar());
    await type(box(), REFUSED);
    await until(() => text().includes("Enter a valid Solana token address."));
    await type(box(), "");
    expect(readRecents("solana").map((r) => r.address)).toEqual([AUTH]);
    expect(headings()).toEqual(["Favorites", NOT_YET]);
    expect(symbols().slice(0, 1)).toEqual(["USDT"]);
    await click(options()[0]);
    await until(() => !!document.body.querySelector('[role="group"][aria-label="About this token"]'));
    expect(document.body.querySelector('.sg-trow.picked')?.textContent).toContain("USDT");
  });
  it("leaves out a saved mint that is refused now, and a refused mint's card has no star", async () => {
    toggleFavorite({ where: "solana", address: REFUSED, symbol: "BAD", name: "Bad" });
    addRecent("solana", { where: "solana", address: AUTH, symbol: "NEW", name: "New" });
    await page();
    await until(() => symbols().includes("NEW"));
    expect(headings()).toEqual(["Recent", NOT_YET]);
    expect(symbols()).toEqual(["NEW", "LNK", "ORB", "DAI"]);
    expect(text()).not.toContain("BAD");
    await type(box(), REFUSED);
    await until(() => !!document.body.querySelector('[role="group"][aria-label="About this token"]'));
    expect(cardStar()).toBeNull();
  });
  it("checks every saved mint the list does not hold, not only the first ten", async () => {
    const mints = Array.from({ length: 12 }, (_, n) => new PublicKey(new Uint8Array(32).fill(20 + n)).toBase58());
    mints.forEach((m, n) => toggleFavorite({ where: "solana", address: m, symbol: `S${n}`, name: `Saved ${n}` }));
    await page();
    await until(() => symbols().length === 15);
    expect(symbols().slice(0, 12)).toHaveLength(12);
  });
  it("ignores a stored entry that is not a Solana mint", async () => {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify([{ c: "solana", a: "not a mint", s: "JUNK" }]));
    await page();
    expect(headings()).toEqual([NOT_YET]);
    expect(text()).not.toContain("JUNK");
  });
  it("shows the favorites and the tokens pasted before as Recent under an empty box, newest first; a tap opens its card; Clear empties them", async () => {
    toggleFavorite({ where: "solana", address: OTHER, symbol: "USDT", name: "Tether" });
    await page();
    await type(box(), MINT);
    await until(() => text().includes("Already added"));
    await type(box(), "");
    expect(readRecents("solana").map((r) => r.address)).toEqual([MINT]);
    expect(headings()).toEqual(["Favorites", "Recent", NOT_YET]);
    expect(symbols().slice(0, 2)).toEqual(["USDT", "wSOL"]);
    await click(options()[1]);
    await until(() => text().includes("Already added"));
    await click(byText("button", "Clear"));
    expect(headings()).toEqual(["Favorites", NOT_YET]);
    expect(readRecents("solana")).toEqual([]);
    expect(recentsKey("solana")).not.toBe(recentsKey("bridge"));
  });
});

// Phone polish: a row's name and the rest of its grey line are apart, so a phone shows the name alone, cut to one line (the files hide the rest, and the address link and the info icon, under 640 px).
describe("the rows on a phone: the name is its own part of the grey line", () => {
  const lines = () => options().map((o) => o.querySelector("small"));
  it("the Rome list: the name leads, where it comes from is the rest", async () => {
    await page();
    await romeTab();
    const first = lines()[0]!;
    expect(first.querySelector(".lead")?.textContent).toBe("LNK coin");
    expect(first.querySelector(".rest")?.textContent).toBe(" · from Ethereum Sepolia");
    expect(first.textContent).toBe("LNK coin · from Ethereum Sepolia");
  });
  it("a saved Solana token: its name leads and its short address is the rest", async () => {
    toggleFavorite({ where: "solana", address: OTHER, symbol: "USDT", name: "Tether" });
    await page();
    await until(() => symbols().includes("USDT"));
    const line = lines()[0]!;
    expect(line.querySelector(".lead")?.textContent).toBe("Tether");
    expect(line.querySelector(".rest")?.textContent).toMatch(/^ · \S+…\S{4}$/);
    expect(line.querySelector("a, button")).toBeNull();
  });
});
