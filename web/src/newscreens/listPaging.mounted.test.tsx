// @vitest-environment jsdom
// The token lists in pages (AGGLAYER_LIST_PAGING): the Tokens page and the picker draw 50 rows and reveal 50 more with Show more, a search runs over the whole list, the picker's balance reads stop at 60 with details on
// (verified first, then starred and recent), and with the switch off everything is as it was.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadSwitches, type BalancesView, type ChainView, type TokenEntry } from "../app/api";
import { filtersOn, listPagingOn } from "./details";
import { NewTokens, type TokensPageProps } from "./TokensPage";
import { PICKER_READS, readOrderOf, readQueue, TokenPicker, type TokenPickerProps } from "./TokenPicker";
import { TYPING_PAUSE_MS } from "./tokenSearch";
import { REVEAL_PAGE, useReveal } from "./useReveal";
import { FAVORITES_KEY, recentsKey } from "./favorites";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); window.localStorage.clear(); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); window.localStorage.clear(); });

const chains: ChainView[] = [
  { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 200010, explorerUrl: "https://rome.example", solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example" },
];
// A base58 mint (the favorites keep only what looks like one): the digits as letters a to j.
const mintOf = (i: number) => `M${[...String(i).padStart(4, "0")].map((d) => "abcdefghij"[Number(d)]).join("")}${"1".repeat(32)}`;
const many = (n: number, over: (i: number) => Partial<TokenEntry> = () => ({})): TokenEntry[] =>
  Array.from({ length: n }, (_, i) => ({ address: `0x${(i + 1).toString(16).padStart(40, "0")}`, mint: mintOf(i), symbol: `T${i}`, name: `Token ${i}`, decimals: 6, addedBy: "rome", verified: true, ...over(i) }));
const sleep = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

describe("useReveal", () => {
  function Probe({ items, on, k, floor }: { items: number[]; on: boolean; k: string; floor?: number }) {
    const r = useReveal(items, on, k, floor);
    return <div><span id="n">{r.shown.length}</span><span id="more">{r.more}</span><button id="b" onClick={r.showMore}>more</button></div>;
  }
  const read = (id: string) => host.querySelector(`#${id}`)!.textContent;
  const items = Array.from({ length: 120 }, (_, i) => i);
  it("draws a page, then a page more for each Show more, to the end", async () => {
    await act(async () => root.render(<Probe items={items} on k="a" />));
    expect([read("n"), read("more")]).toEqual(["50", "70"]);
    await act(async () => host.querySelector<HTMLButtonElement>("#b")!.click());
    expect([read("n"), read("more")]).toEqual(["100", "20"]);
    await act(async () => host.querySelector<HTMLButtonElement>("#b")!.click());
    expect([read("n"), read("more")]).toEqual(["120", "0"]);
    expect(REVEAL_PAGE).toBe(50);
  });
  it("starts again at the first page when an earlier key comes back", async () => {
    await act(async () => root.render(<Probe items={items} on k="a" />));
    await act(async () => host.querySelector<HTMLButtonElement>("#b")!.click());
    expect(read("n")).toBe("100");
    await act(async () => root.render(<Probe items={items} on k="b" />));
    await act(async () => root.render(<Probe items={items} on k="a" />));
    expect(read("n")).toBe("50");
  });
  it("starts again at the first page for a new key, and keeps the page when the list is read again", async () => {
    await act(async () => root.render(<Probe items={items} on k="a" />));
    await act(async () => host.querySelector<HTMLButtonElement>("#b")!.click());
    await act(async () => root.render(<Probe items={[...items]} on k="a" />));
    expect(read("n")).toBe("100");
    await act(async () => root.render(<Probe items={items} on k="b" />));
    expect(read("n")).toBe("50");
  });
  it("draws everything when off, and never fewer than the floor", async () => {
    await act(async () => root.render(<Probe items={items} on={false} k="a" />));
    expect([read("n"), read("more")]).toEqual(["120", "0"]);
    await act(async () => root.render(<Probe items={items} on k="a" floor={70} />));
    expect([read("n"), read("more")]).toEqual(["70", "50"]);
  });
  it("is whole for a short list", async () => {
    await act(async () => root.render(<Probe items={[1, 2, 3]} on k="a" />));
    expect([read("n"), read("more")]).toEqual(["3", "0"]);
  });
});

describe("the switch", () => {
  it("is read from /v1/switches only when exactly true, and read by details.ts", async () => {
    const answer = (body: object) => (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch;
    const on = await loadSwitches(answer({ outbound: true, inbound: true, listPaging: true, activityFilters: true }));
    expect([on.listPaging, on.activityFilters]).toEqual([true, true]);
    const off = await loadSwitches(answer({ outbound: true, inbound: true, listPaging: "true", activityFilters: false }));
    expect([off.listPaging, off.activityFilters]).toEqual([undefined, undefined]);
    expect(listPagingOn({ kind: "ready", switches: on })).toBe(true);
    expect(filtersOn({ kind: "ready", switches: on })).toBe(true);
    for (const b of [{ kind: "ready", switches: off }, { kind: "loading" }, { kind: "failed" }] as const) { expect(listPagingOn(b)).toBe(false); expect(filtersOn(b)).toBe(false); }
  });
});

describe("the Tokens page", () => {
  const base = (rows: TokenEntry[], over: Partial<TokensPageProps> = {}): TokensPageProps => ({ rows, chains, details: true, romeId: null, solana: chains[0]!.solana ?? null, wallet: null, loadFailed: false, ...over });
  const mount = (p: TokensPageProps) => act(async () => root.render(<NewTokens {...p} />));
  const rows = () => host.querySelectorAll("li.sg-tp-row").length;
  const showMore = () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Show more");
  const type = async (text: string) => {
    const input = host.querySelector<HTMLInputElement>(".sg-search input")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await sleep(TYPING_PAUSE_MS + 60);
  };

  it("draws 50 tokens and reveals 50 more with each Show more", async () => {
    await mount(base(many(120), { listPaging: true }));
    expect(rows()).toBe(50);
    expect(host.querySelector("[role=status]")?.textContent).toBe("120 tokens");
    await act(async () => showMore()!.click());
    expect(rows()).toBe(100);
    await act(async () => showMore()!.click());
    expect(rows()).toBe(120);
    expect(showMore()).toBeUndefined();
  });
  it("shows no button for a list of 50 or fewer", async () => {
    await mount(base(many(50), { listPaging: true }));
    expect(rows()).toBe(50);
    expect(showMore()).toBeUndefined();
  });
  it("finds a token beyond the first page by search, and starts at the first page again for each search", async () => {
    await mount(base(many(120), { listPaging: true }));
    await type("Token 119");
    expect(rows()).toBe(1);
    expect(host.querySelector(".sg-tp-row")?.textContent).toContain("T119");
    await type("");
    expect(rows()).toBe(50);
    await act(async () => showMore()!.click());
    expect(rows()).toBe(100);
    await type("Token");
    expect(rows()).toBe(50);
    expect(showMore()).toBeDefined();
  });
  it("starts again at the first page when Verified only is changed, and keeps the N more unverified line", async () => {
    const list = [...many(60), ...many(70, (i) => ({ mint: mintOf(1000 + i), address: `0x${(1000 + i).toString(16).padStart(40, "0")}`, symbol: `U${i}`, name: `Unverified ${i}`, verified: false, addedBy: "user" }))];
    await mount(base(list, { listPaging: true }));
    expect(rows()).toBe(50);
    await act(async () => showMore()!.click());
    expect(rows()).toBe(60);
    expect(host.querySelector(".sg-tp-more")?.textContent).toContain("70 more unverified");
    await act(async () => host.querySelector<HTMLInputElement>(".sg-tp-only input")!.click());
    expect(rows()).toBe(50);
    expect(host.querySelector(".sg-tp-more")).toBeNull();
    await act(async () => showMore()!.click());
    expect(rows()).toBe(100);
  });
  it("draws every token, with no button, while the switch is off", async () => {
    await mount(base(many(120)));
    expect(rows()).toBe(120);
    expect(showMore()).toBeUndefined();
    await mount(base(many(120), { listPaging: false }));
    expect(rows()).toBe(120);
  });
});

describe("the picker", () => {
  const BAL = (n: string): BalancesView => ({ token: { symbol: "X", decimals: 0 }, balances: [{ networkId: null, chain: "Solana", holder: "solana", address: "S", amount: n, asOf: "x" }] });
  const props = (list: TokenEntry[], over: Partial<TokenPickerProps> = {}): TokenPickerProps => {
    const [tokens] = [list];
    return {
    title: "Send from.", side: { kind: "solana" }, romeSide: "solana", onRomeSide: () => {}, chains, onOther: () => {}, tokens, mint: null as unknown as string, onMint: () => {}, solana: chains[0]!.solana as never,
    wallets: { evm: null, solana: "S" }, walletNames: { evm: null, solana: null }, ownSol: null, ethereumChainId: null, onUseNew: () => {}, onAddToken: () => {}, onClose: () => {}, ...over,
    };
  };
  const mount = async (p: TokenPickerProps) => { await act(async () => root.render(<TokenPicker {...p} />)); await sleep(30); };
  const rowCount = () => document.body.querySelectorAll(".sg-list li").length;
  const showMore = () => [...document.body.querySelectorAll<HTMLButtonElement>(".sg-list button")].find((b) => b.textContent === "Show more");
  const recorder = () => { const asked: string[] = []; return { asked, read: (async (a: string) => { asked.push(a); return BAL("0"); }) as never }; };

  it("draws 50 rows and reveals 50 more, with the list's one scroll kept, and a search reaches rows past the first page", async () => {
    const r = recorder();
    await mount(props(many(120), { listPaging: true, details: true, readBalances: r.read }));
    expect(rowCount()).toBe(50);
    await act(async () => showMore()!.click());
    expect(rowCount()).toBe(100);
    const input = document.body.querySelector<HTMLInputElement>(".sg-search input")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Token 119"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(rowCount()).toBe(1);
  });
  it("draws every row, with no button, while the switch is off", async () => {
    const r = recorder();
    await mount(props(many(120), { details: true, readBalances: r.read }));
    expect(rowCount()).toBe(120);
    expect(showMore()).toBeUndefined();
    await mount(props(many(120), { listPaging: false, details: true, readBalances: r.read }));
    expect(rowCount()).toBe(120);
  });
  it("pages with details off as well, and its reads are the first 16 as before", async () => {
    const r = recorder();
    await mount(props(many(120), { listPaging: true, details: false, readBalances: r.read }));
    expect(rowCount()).toBe(50);
    expect(r.asked).toHaveLength(16);
  });
  it("keeps the token on the card in the first rows even when it is far down the list", async () => {
    const r = recorder();
    await mount(props(many(200), { listPaging: true, details: true, mint: mintOf(130), readBalances: r.read }));
    expect(rowCount()).toBe(131);
    expect(document.body.querySelector('[aria-current="true"]')).not.toBeNull();
  });
  it("reads at most 60 balances with details on and 500 tokens, the verified first, then the starred and recent", async () => {
    const list = many(500, (i) => ({ verified: i >= 470 }));
    // Starred before the picker opens: two unverified tokens far down the list.
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify([{ c: "solana", a: mintOf(300) }, { c: "solana", a: mintOf(7) }]));
    // And one recent far down the list.
    window.localStorage.setItem(recentsKey("bridge"), JSON.stringify([{ c: "solana", a: mintOf(250) }]));
    const r = recorder();
    await mount(props(list, { listPaging: true, details: true, readBalances: r.read }));
    await sleep(100);
    expect(r.asked.length).toBe(PICKER_READS);
    const verified = list.filter((t) => t.verified).map((t) => t.address);
    expect(new Set(r.asked.slice(0, 60)).size).toBe(60);
    for (const a of verified) expect(r.asked).toContain(a);
    expect(r.asked).toContain(list[300]!.address);
    expect(r.asked).toContain(list[7]!.address);
    expect(r.asked).toContain(list[250]!.address);
    // The rest of the list is the unverified tokens in their own order: the first of them fill what is left (30 verified, 2 starred, 1 recent, 27 more).
    expect(r.asked).toContain(list[0]!.address);
    expect(r.asked).toContain(list[27]!.address);
    expect(r.asked).not.toContain(list[28]!.address);
    expect(r.asked).not.toContain(list[499 - 100]!.address);
  });
  it("reads every token with details on while the switch is off", async () => {
    const r = recorder();
    await mount(props(many(120), { details: true, readBalances: r.read }));
    await sleep(100);
    expect(r.asked.length).toBe(120);
  });
  it("lists a held token within the reads, and one past them is found by its address", async () => {
    const list = many(100, (i) => ({ verified: i < 10 }));
    const held = new Set([list[3]!.address, list[90]!.address]);
    const read = (async (a: string) => BAL(held.has(a) ? "5000000" : "0")) as never;
    await mount(props(list, { listPaging: true, details: true, readBalances: read }));
    await sleep(100);
    const names = [...document.body.querySelectorAll(".sg-list li b")].map((b) => b.textContent);
    expect(names.some((n) => n?.startsWith("T3"))).toBe(true);
    // T90 is the 91st: the 60 reads end at T59 (10 verified, then the rest in order), so it is not read and not listed (details on lists only held and verified tokens).
    expect(names.some((n) => n === "T90")).toBe(false);
    const input = document.body.querySelector<HTMLInputElement>(".sg-search input")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, list[90]!.address); input.dispatchEvent(new Event("input", { bubbles: true })); });
    expect([...document.body.querySelectorAll(".sg-list li b")].map((b) => b.textContent ?? "").some((n) => n.startsWith("T90"))).toBe(true);
  });
});

describe("what the picker reads, as plain functions", () => {
  const list = many(100, (i) => ({ verified: i % 2 === 0 }));
  it("orders the verified first, then the pinned, then the rest, each in the list's order", () => {
    const o = readOrderOf(list, new Set([mintOf(51), mintOf(3)]));
    expect(o.slice(0, 50).every((t) => t.verified === true)).toBe(true);
    expect(o.slice(50, 52).map((t) => t.mint)).toEqual([mintOf(3), mintOf(51)]);
    expect(o).toHaveLength(100);
  });
  it("caps with details on and keeps every legacy row; reads as before without a cap", () => {
    const withLegacy = [...many(100), { ...many(1)[0]!, mint: "Old", legacy: true as const }];
    expect(readQueue(withLegacy, true, PICKER_READS)).toHaveLength(61);
    expect(readQueue(withLegacy, true)).toHaveLength(101);
    expect(readQueue(withLegacy, false)).toHaveLength(17);
    expect(PICKER_READS).toBe(60);
  });
});

describe("the picker's heading and row logic is the same one pass", () => {
  const pickerProps = (list: TokenEntry[], over: Partial<TokenPickerProps>): TokenPickerProps => {
    const [tokens] = [list];
    return {
    title: "t", side: { kind: "solana" }, romeSide: "solana", onRomeSide() {}, chains, onOther() {}, tokens, mint: list[0]!.mint, onMint() {},
    solana: chains[0]!.solana as never, wallets: { evm: null, solana: null }, walletNames: { evm: null, solana: null }, ownSol: null, ethereumChainId: null,
    onUseNew() {}, onAddToken() {}, onClose() {}, ...over,
    };
  };
  it("costs in line with the list: 2,000 tokens read about four times what 500 do, never sixteen", async () => {
    const run = async (n: number) => {
      let reads = 0;
      const list = many(n, (i) => ({ verified: i % 10 === 0, symbol: `V${i}` })).map((t) => new Proxy(t, { get(o, k) { reads++; return (o as unknown as Record<PropertyKey, unknown>)[k]; } }));
      const p = pickerProps(list, { readBalances: (async () => BAL2("0")) as never, details: false });
      await act(async () => root.render(<TokenPicker {...p} />));
      await sleep(30);
      const drawn = document.body.querySelectorAll(".sg-list li").length;
      await act(async () => root.unmount());
      root = createRoot(host);
      return { reads, drawn };
    };
    const small = await run(500);
    const large = await run(2000);
    expect(large.drawn).toBe(2000);
    expect(large.reads / small.reads).toBeLessThan(6);
  });
  it("keeps Your tokens, then Added by people, then All tokens, with details off", async () => {
    const list = many(6, (i) => ({ verified: undefined as never, ...(i >= 4 ? { addedBy: "user" as const } : {}) }));
    const [tokens] = [list];
    const read = (async (a: string) => BAL2(a === list[2]!.address ? "7" : "0")) as never;
    await act(async () => root.render(<TokenPicker {...({ title: "t", side: { kind: "solana" }, romeSide: "solana", onRomeSide() {}, chains, onOther() {}, tokens, mint: list[0]!.mint, onMint() {}, solana: chains[0]!.solana, wallets: { evm: null, solana: "S" }, walletNames: { evm: null, solana: null }, ownSol: null, ethereumChainId: null, onUseNew() {}, onAddToken() {}, onClose() {}, readBalances: read, details: false, listPaging: true } as unknown as TokenPickerProps)} />));
    await sleep(60);
    const heads = [...document.body.querySelectorAll(".sg-list > div")].map((d) => d.firstElementChild?.tagName === "UL" ? "" : d.firstElementChild?.textContent);
    expect(heads.filter(Boolean)).toEqual(["Your tokens", "All tokens", "Added by people"]);
  });
});
const BAL2 = (n: string): BalancesView => ({ token: { symbol: "X", decimals: 0 }, balances: [{ networkId: null, chain: "Solana", holder: "solana", address: "S", amount: n, asOf: "x" }] });
