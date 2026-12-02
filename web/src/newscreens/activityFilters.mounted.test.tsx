// @vitest-environment jsdom
// The Activity filter bar (activityFilters): shown only on Activity and only with its switch on; the three chips and their menus (roles, Escape, focus back, press outside); the Token menu (rows already read first,
// at most 8, Type to narrow); Clear; "No transfers match."; "None in your newer transfers." above Show more; the phone layout; the words.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState, type ComponentProps } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChainView, TokenEntry, TransferView } from "../app/api";
import type { ActivityFilter } from "../app/filterUrl";
import type { HistoryState } from "../history/list";
import { FILTER_COPY, TOKEN_MENU_MAX, tokenLines, tokenOptions } from "./ActivityFilters";
import type { MoreControl } from "./Lists";
import { NewScreens } from "./NewScreens";

const DETAILS = "tokenDetails";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 },
  { networkId: 3, name: "X Test", kind: "agglayer", nativeSymbol: "OKB", etaSeconds: null, autoClaim: null, chainId: 195 },
];
const addr = (n: number) => `0x${n.toString(16).padStart(40, "0")}`;
const entry = (i: number, over: Partial<TokenEntry> = {}): TokenEntry => ({ address: addr(0xa000 + i), mint: `Mint${i}`.padEnd(32, "x"), symbol: `TK${i}`, name: `Token ${i}`, decimals: 6, originNetwork: 0, originToken: addr(0xb000 + i), originSymbol: `TK${i}`, originName: `Token ${i}`, verified: true, ...over });
const list = Array.from({ length: 12 }, (_, i) => entry(i));
const row = (id: string, over: Partial<TransferView> = {}): TransferView => ({
  id, status: "claimed", direction: "out", source: { networkId: 7, name: "Rome Test Chain" }, destination: { networkId: 0, name: "Ethereum Sepolia" },
  token: { symbol: "USDC", decimals: 6, originNetwork: 0, address: addr(0x1111) }, amount: "25000000", createdAt: "2026-11-20T09:00:00Z", ...over,
});
const rows = [row("a"), row("b", { token: { symbol: "WEIRD", decimals: 6, originNetwork: 3, address: addr(0x2222) } })];
const ready = (transfers: TransferView[], more?: Record<string, string>): HistoryState => ({ kind: "ready", transfers, partial: false, ...(more ? { next: more } : {}) });
const IDLE: MoreControl = { has: false, state: "idle", onMore: () => {} };

interface Opts { tab?: string; on?: boolean; details?: boolean; start?: ActivityFilter; history?: HistoryState; more?: MoreControl; filtered?: MoreControl; catalog?: TokenEntry[]; seen?: TransferView[] }
let host: HTMLElement;
let root: Root;
let changes: ActivityFilter[];
let shownMore: number;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); changes = []; shownMore = 0; });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

function Harness({ o }: { o: Opts }) {
  const [value, setValue] = useState<ActivityFilter>(o.start ?? {});
  const props = {
    tab: o.tab ?? "activity", chains, ...Object.fromEntries([["tokens", o.catalog ?? list]]), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true, ...(o.on === false ? {} : { activityFilters: true }), ...(o.details ? { [DETAILS]: true } : {}) } },
    wallets: { evm: "0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597", solana: null }, custom: null, evmChainId: null, ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: "", amount: "", balance: null,
    quote: { kind: "idle" }, error: null, busy: false, onTab: () => {}, onDirection: () => {}, onRomeSide: () => {}, onOther: () => {}, onMint: () => {}, onAmount: () => {}, onAction: () => {},
    history: o.history ?? ready(rows), more: { claim: IDLE, activity: o.more ?? IDLE, filtered: o.filtered ?? o.more ?? IDLE },
    filter: { value, onChange: (f: ActivityFilter) => { changes.push(f); setValue(f); }, seen: o.seen ?? rows },
  } as unknown as ComponentProps<typeof NewScreens>;
  return <NewScreens {...props} />;
}
let mounts = 0;
const mount = async (o: Opts = {}) => { await act(async () => root.render(<Harness key={mounts++} o={o} />)); };
const chip = (name: string) => [...host.querySelectorAll<HTMLButtonElement>(".sg-fchip")].find((b) => b.querySelector(".k")?.textContent === name)!;
const items = () => [...host.querySelectorAll<HTMLElement>('.sg-fbar [role="menuitemradio"]')];
/** A line's words, without the letter of its round mark. */
const wordsOf = (el: Element): string => { const c = el.cloneNode(true) as HTMLElement; c.querySelectorAll(".sg-cm, .sg-av").forEach((m) => m.remove()); return c.textContent ?? ""; };
const itemTexts = () => items().map(wordsOf);
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const key = (el: Element, k: string) => act(async () => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true })); });

describe("where the bar is", () => {
  it("is above the list on Activity with its switch on: three chips, From, To, Token, each Any", async () => {
    await mount();
    expect(host.querySelector(".sg-fbar")).not.toBeNull();
    expect([...host.querySelectorAll(".sg-fchip")].map((b) => b.getAttribute("aria-label"))).toEqual(["From: Any chain", "To: Any chain", "Token: Any token"]);
    expect(host.querySelector(".sg-fclear")).toBeNull();
    const card = host.querySelector(".sg-card.wide")!;
    expect(card.querySelector(".sg-fbar")!.compareDocumentPosition(card.querySelector(".sg-rows")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("is not there with the switch off, and not on Claim", async () => {
    await mount({ on: false });
    expect(host.querySelector(".sg-fbar")).toBeNull();
    await mount({ tab: "claim" });
    expect(host.querySelector(".sg-fbar")).toBeNull();
  });
  it("is not there while the switches are read", () => {
    const out = renderToStaticMarkup(<NewScreens {...({ tab: "activity", chains, ...Object.fromEntries([["tokens", list]]), loadFailed: false, bridge: { kind: "loading" }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null, ethereumChainId: 1, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: "", amount: "", balance: null, quote: { kind: "idle" }, error: null, busy: false, onTab: () => {}, onDirection: () => {}, onRomeSide: () => {}, onOther: () => {}, onMint: () => {}, onAmount: () => {}, onAction: () => {}, filter: { value: {}, onChange: () => {}, seen: [] } } as unknown as ComponentProps<typeof NewScreens>)} />);
    expect(out).not.toContain("sg-fbar");
  });
});

describe("the From and To menus", () => {
  it("open under their chip with the roles of a menu, and list Any chain, the chains Solgate serves and Solana", async () => {
    await mount();
    const from = chip("From");
    expect(from.getAttribute("aria-haspopup")).toBe("menu");
    expect(from.getAttribute("aria-expanded")).toBe("false");
    await click(from);
    expect(from.getAttribute("aria-expanded")).toBe("true");
    expect(from.parentElement!.querySelector('[role="menu"]')).not.toBeNull();
    expect(from.getAttribute("aria-controls")).toBe(from.parentElement!.querySelector('[role="menu"]')!.id);
    expect(itemTexts()).toEqual(["Any chain", "Rome Test Chain", "Ethereum Sepolia", "X Test", "Solana"]);
    expect(items()[0]!.getAttribute("aria-checked")).toBe("true");
    expect(items().slice(1).every((i) => i.getAttribute("aria-checked") === "false")).toBe(true);
  });
  it("a pick sets the filter, closes the menu and puts focus back on the chip; the chip says the pick", async () => {
    await mount();
    await click(chip("From"));
    await click(items().find((i) => wordsOf(i) === "Solana")!);
    expect(changes).toEqual([{ from: "solana" }]);
    expect(host.querySelector('.sg-fbar [role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(chip("From"));
    expect(chip("From").getAttribute("aria-label")).toBe("From: Solana");
    expect(chip("From").getAttribute("aria-expanded")).toBe("false");
    await click(chip("To"));
    await click(items().find((i) => wordsOf(i) === "Ethereum Sepolia")!);
    expect(changes.at(-1)).toEqual({ from: "solana", to: "0" });
    expect(chip("To").getAttribute("aria-label")).toBe("To: Ethereum Sepolia");
  });
  it("Any chain takes the chain out of the filter; the menu marks the chosen line", async () => {
    await mount({ start: { from: "3", to: "solana" } });
    await click(chip("From"));
    expect(wordsOf(items().find((i) => i.getAttribute("aria-checked") === "true")!)).toBe("X Test");
    await click(items()[0]!);
    expect(changes).toEqual([{ to: "solana" }]);
  });
  it("closes on Escape with focus back on the chip, and on a press outside", async () => {
    await mount();
    await click(chip("To"));
    await key(items()[0]!, "Escape");
    expect(host.querySelector('.sg-fbar [role="menu"]')).toBeNull();
    expect(document.activeElement).toBe(chip("To"));
    await click(chip("To"));
    await act(async () => { document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
    expect(host.querySelector('.sg-fbar [role="menu"]')).toBeNull();
  });
  it("moves between lines with the arrow keys, and opens one menu at a time", async () => {
    await mount();
    await click(chip("From"));
    items()[0]!.focus();
    await key(items()[0]!, "ArrowDown");
    expect(document.activeElement).toBe(items()[1]);
    await key(items()[1]!, "End");
    expect(document.activeElement).toBe(items().at(-1));
    await key(items().at(-1)!, "ArrowUp");
    expect(document.activeElement).toBe(items().at(-2));
    await click(chip("To"));
    expect(host.querySelectorAll('.sg-fbar [role="menu"]')).toHaveLength(1);
    expect(chip("From").getAttribute("aria-expanded")).toBe("false");
  });
  it("a second press on the chip closes its menu", async () => {
    await mount();
    await click(chip("From"));
    await click(chip("From"));
    expect(host.querySelector('.sg-fbar [role="menu"]')).toBeNull();
  });
});

describe("the Token menu tags what the rows tag", () => {
  const real = entry(20, { symbol: "USDT", originSymbol: "USDT" });
  const fake = entry(21, { symbol: "USDT", originSymbol: "USDT", name: "Tether look-alike", originName: "Tether look-alike", verified: false });
  const coin = entry(22, { symbol: "ETH", originSymbol: "ETH", originToken: addr(0), verified: false });
  it("tags an unverified token and names the verified symbol it copies, with details on", async () => {
    await mount({ details: true, catalog: [real, fake, coin], seen: [] });
    await click(chip("Token"));
    const line = (name: string) => items().find((i) => i.querySelector("small")?.textContent === name)!;
    expect(line("Tether look-alike").textContent).toContain("Unverified");
    expect(line("Tether look-alike").textContent).toContain("Not the verified USDT.");
    expect(line("Token 20").textContent).not.toContain("Unverified");
    expect(line("Token 22").textContent).not.toContain("Unverified");
  });
  it("a token the list does not hold and whose record has no symbol is not tagged, as its Activity rows are not", async () => {
    const nameless = row("n", { token: { symbol: null, decimals: 6, originNetwork: 3, address: addr(0x3333) } });
    await mount({ details: true, catalog: [real], seen: [nameless] });
    await click(chip("Token"));
    expect(items().some((i) => i.textContent?.includes("0x"))).toBe(true);
    expect(host.querySelector(".sg-ftoken")?.textContent).not.toContain("Unverified");
  });
  it("tags nothing with details off", async () => {
    await mount({ catalog: [real, fake], seen: [] });
    await click(chip("Token"));
    expect(host.querySelector(".sg-ftoken")?.textContent).not.toContain("Unverified");
  });
});

describe("the Token menu", () => {
  it("has a search box with focus, Any token, and the tokens of the rows already read first, then the list", async () => {
    await mount();
    await click(chip("Token"));
    const search = host.querySelector<HTMLInputElement>(".sg-fsearch input")!;
    expect(search.getAttribute("aria-label")).toBe("Search a token");
    expect(document.activeElement).toBe(search);
    expect(itemTexts().slice(0, 4)).toEqual(["Any token", "USDC", "WEIRD", "TK0Token 0"]);
  });
  it("shows at most 8 lines and says Type to narrow; typing narrows over the whole list", async () => {
    await mount();
    await click(chip("Token"));
    expect(items().filter((i) => wordsOf(i) !== "Any token")).toHaveLength(TOKEN_MENU_MAX);
    expect(host.querySelector(".sg-fnarrow")?.textContent).toBe("Type to narrow");
    const search = host.querySelector<HTMLInputElement>(".sg-fsearch input")!;
    await act(async () => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!; set.call(search, "tk11"); search.dispatchEvent(new Event("input", { bubbles: true })); });
    expect(itemTexts()).toEqual(["TK11Token 11"]);
    expect(host.querySelector(".sg-fnarrow")).toBeNull();
  });
  it("a pick takes the key from the row's own token (an unlisted token can be filtered), and the chip shows it", async () => {
    await mount();
    await click(chip("Token"));
    await click(items().find((i) => wordsOf(i) === "WEIRD")!);
    expect(changes).toEqual([{ asset: `3:${addr(0x2222)}` }]);
    expect(chip("Token").getAttribute("aria-label")).toBe("Token: WEIRD");
    expect(document.activeElement).toBe(chip("Token"));
  });
  it("a listed token not in the rows has its key from the list: born elsewhere by its origin, born on Rome by the Rome chain", async () => {
    const rome: TokenEntry = { address: addr(0xa000 + 40), mint: "RomeMint".padEnd(32, "1"), symbol: "ROMETK", name: "Rome token", decimals: 6, verified: true };
    await mount({ catalog: [entry(5), rome], seen: [] });
    await click(chip("Token"));
    await click(items().find((i) => wordsOf(i).startsWith("TK5"))!);
    expect(changes.at(-1)).toEqual({ asset: `0:${addr(0xb005)}` });
    await click(chip("Token"));
    await click(items().find((i) => wordsOf(i).startsWith("ROMETK"))!);
    expect(changes.at(-1)).toEqual({ asset: `7:${addr(0xa000 + 40)}` });
  });
  it("Any token takes it out", async () => {
    await mount({ start: { asset: `0:${addr(0x1111)}` } });
    expect(chip("Token").getAttribute("aria-label")).toBe("Token: USDC");
    await click(chip("Token"));
    await click(items()[0]!);
    expect(changes).toEqual([{}]);
  });
  it("says a key it has no name for by its address", async () => {
    await mount({ start: { asset: `9:${addr(0xabcdef)}` } });
    expect(chip("Token").getAttribute("aria-label")).toMatch(/^Token: 0x0000…cdef$/);
  });
  it("lists no legacy token and no token twice", () => {
    const opts = tokenOptions([row("a"), row("c")], [entry(1, { originToken: addr(0x1111) }), entry(2, { legacy: true }), entry(3)], 7);
    expect(opts.map((o) => o.symbol)).toEqual(["USDC", "TK3"]);
    expect(tokenLines(opts, "usd").lines).toHaveLength(1);
    expect(tokenLines(opts, addr(0x1111)).lines).toHaveLength(1);
    expect(tokenLines(opts, addr(0x9999)).lines).toHaveLength(0);
  });
});

describe("the Token menu: one line per bridgeable token (live SOL, ETH and same-symbol cases)", () => {
  const ROME = 7;
  const ZERO = addr(0);
  const SOL_CACHED = addr(0x800b);
  const SOL_EARLIER = addr(0x2522);
  const ETH_COPY = addr(0xb90e);
  const OTHER_SOL = addr(0x0d0d);
  /** A token born on Solana: no origin fields. */
  const born = (address: string, mint: string, symbol: string, name: string): TokenEntry => ({ address, mint: mint.padEnd(32, "1"), symbol, name, decimals: 9, verified: true });
  const sol = born(SOL_CACHED, "SolMint", "SOL", "Wrapped SOL (Rome)");
  const eth = entry(101, { address: ETH_COPY, mint: "EthMint".padEnd(32, "1"), symbol: "ETH", name: "Ether (Rome)", originNetwork: 0, originToken: ZERO, originSymbol: "ETH", originName: "Ether" });
  const other = born(OTHER_SOL, "OtherMint", "SOL", "Wrapped SOL (Rome)");
  const catalog = [sol, eth, other];
  const keyed = (network: number, address: string, symbol: string, extra: Partial<NonNullable<TransferView["token"]>> = {}): TransferView => row(`r${network}${address}`, { token: { symbol, decimals: 9, originNetwork: network, address, ...extra } });
  const SOL_KEY = `${ROME}:${SOL_CACHED}`;
  const ETH_KEY = `0:${ZERO}`;

  it("SOL: rows under Rome's earlier wrapper and under the cached wrapper are one line, the cached wrapper's key", () => {
    const seen = [keyed(ROME, SOL_EARLIER, "SOL", { listedKey: SOL_KEY }), keyed(ROME, SOL_CACHED, "SOL", { listedKey: SOL_KEY })];
    const opts = tokenOptions(seen, [sol], ROME);
    expect(opts.map((o) => o.key)).toEqual([SOL_KEY]);
    expect(opts[0]!.name).toBe("Wrapped SOL (Rome)");
  });

  it("ETH: rows under its origin and under its Rome copy are one line, the origin's key", () => {
    const seen = [keyed(0, ZERO, "ETH", { listedKey: ETH_KEY }), keyed(ROME, ETH_COPY, "ETH", { listedKey: ETH_KEY })];
    expect(tokenOptions(seen, [eth], ROME).map((o) => o.key)).toEqual([ETH_KEY]);
  });

  it("after Show more (the rows read grow) no token gets a second line, and the order of the lines does not change", () => {
    const first = [keyed(ROME, SOL_CACHED, "SOL", { listedKey: SOL_KEY }), keyed(0, ZERO, "ETH", { listedKey: ETH_KEY })];
    const more = [...first, keyed(ROME, SOL_EARLIER, "SOL", { listedKey: SOL_KEY }), keyed(ROME, ETH_COPY, "ETH", { listedKey: ETH_KEY })];
    const a = tokenOptions(first, catalog, ROME);
    const b = tokenOptions(more, catalog, ROME);
    expect(b.map((o) => o.key)).toEqual(a.map((o) => o.key));
    expect(new Set(b.map((o) => o.key)).size).toBe(b.length);
    expect(b.filter((o) => o.symbol === "ETH")).toHaveLength(1);
  });

  it("two different tokens with one symbol stay two lines (never merged by symbol)", () => {
    const seen = [keyed(ROME, SOL_CACHED, "SOL", { listedKey: SOL_KEY }), keyed(ROME, OTHER_SOL, "SOL", { listedKey: `${ROME}:${OTHER_SOL}` })];
    const opts = tokenOptions(seen, catalog, ROME);
    expect(opts.filter((o) => o.symbol === "SOL").map((o) => o.key).sort()).toEqual([SOL_KEY, `${ROME}:${OTHER_SOL}`].sort());
  });

  it("a legacy wrapper no listed token replaces gets no line; a token the list does not know gets one line under its own key, however many rows it has", () => {
    const gone = addr(0x1e9a);
    const unknown = addr(0xfeed);
    const seen = [keyed(ROME, gone, "OLD", { legacy: true }), keyed(3, unknown, "WEIRD"), keyed(3, unknown, "WEIRD")];
    const opts = tokenOptions(seen, [sol], ROME);
    expect(opts.map((o) => o.key)).toEqual([`3:${unknown}`, SOL_KEY]);
  });

  it("a listed token shows once from the list too, even when two list entries carry one mint, and a legacy list entry never", () => {
    const again = born(addr(0x5151), sol.mint, "SOL", "Wrapped SOL (Rome)");
    const legacy = entry(104, { legacy: true });
    expect(tokenOptions([], [sol, again, legacy], ROME).map((o) => o.key)).toEqual([SOL_KEY]);
  });

  it("a token the list marks legacy gets no line from its rows under its Sepolia origin key, even when the API sent no flag; its rows are not touched", () => {
    const old = entry(105, { legacy: true, originNetwork: 0, originToken: addr(0xa64f), symbol: "LEGRT" });
    const seen = [keyed(0, addr(0xa64f), "LEGRT"), keyed(ROME, SOL_CACHED, "SOL", { listedKey: SOL_KEY })];
    expect(tokenOptions(seen, [sol, old], ROME).map((o) => o.key)).toEqual([SOL_KEY]);
    expect(seen).toHaveLength(2);
    // the same key listed by a live token is still that token's line
    const live = entry(106, { originNetwork: 0, originToken: addr(0xa64f), symbol: "LIVE" });
    expect(tokenOptions([keyed(0, addr(0xa64f), "LIVE")], [live, old], ROME).map((o) => o.key)).toEqual([`0:${addr(0xa64f)}`]);
  });

  it("rows with no listedKey (an API that does not send it) keep the earlier behaviour", () => {
    const opts = tokenOptions([row("a")], [entry(1, { originToken: addr(0x1111) })], ROME);
    expect(opts.map((o) => o.symbol)).toEqual(["USDC"]);
  });
});

describe("Clear", () => {
  it("shows only while a filter is set, and empties it", async () => {
    await mount();
    expect(host.querySelector(".sg-fclear")).toBeNull();
    await mount({ start: { from: "solana", to: "0" } });
    const clear = host.querySelector<HTMLButtonElement>(".sg-fclear")!;
    expect(clear.textContent).toBe("Clear");
    await click(clear);
    expect(changes).toEqual([{}]);
    expect(host.querySelector(".sg-fclear")).toBeNull();
    expect(chip("From").getAttribute("aria-label")).toBe("From: Any chain");
  });
});

describe("the lists under a filter", () => {
  it("No transfers match. with Clear, never No transfers yet, when nothing is left to look at", async () => {
    await mount({ start: { from: "solana" }, history: { kind: "ready", transfers: [], partial: false, ended: true } });
    expect(host.textContent).toContain(FILTER_COPY.noMatch);
    expect(host.textContent).not.toContain("No transfers yet");
    expect(host.querySelector(".sg-fnone")).toBeNull();
    const clear = [...host.querySelectorAll<HTMLButtonElement>(".sg-empty-card button")].find((b) => b.textContent === "Clear")!;
    await click(clear);
    expect(changes).toEqual([{}]);
  });
  it("None in your newer transfers. above Show more when older ones are left to look at, and Show more reads on", async () => {
    const more: MoreControl = { has: true, state: "idle", onMore: () => { shownMore++; } };
    await mount({ start: { to: "solana" }, history: ready([], { x: "older" }), more });
    const line = host.querySelector(".sg-fnone")!;
    expect(line.textContent).toBe("None in your newer transfers.");
    const button = host.querySelector<HTMLButtonElement>(".sg-more button")!;
    expect(button.textContent).toBe("Show more");
    expect(line.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.textContent).not.toContain(FILTER_COPY.noMatch);
    await click(button);
    expect(shownMore).toBe(1);
  });
  it("draws the rows and Show more of the filtered list; the unfiltered words stay without a filter", async () => {
    const more: MoreControl = { has: true, state: "idle", onMore: () => {} };
    await mount({ start: { from: "7" }, history: ready([row("a")], { x: "c" }), filtered: more });
    expect(host.querySelectorAll(".sg-rows > li")).toHaveLength(1);
    expect(host.querySelector(".sg-more button")?.textContent).toBe("Show more");
    expect(host.querySelector(".sg-fnone")).toBeNull();
    await mount({ history: ready([]) });
    expect(host.textContent).toContain("No transfers yet");
    expect(host.textContent).not.toContain(FILTER_COPY.noMatch);
  });
  it("a failed Show more keeps the rows and says so with Try again", async () => {
    const more: MoreControl = { has: true, state: "failed", onMore: () => {} };
    await mount({ start: { from: "7" }, history: ready([row("a")], { x: "c" }), filtered: more });
    expect(host.querySelectorAll(".sg-rows > li")).toHaveLength(1);
    expect(host.querySelector('.sg-more [role="alert"]')).not.toBeNull();
    expect(host.querySelector(".sg-more button")?.textContent).toBe("Try again");
  });
  it("a filtered list that is loading says Loading…, with the bar still there", async () => {
    await mount({ start: { from: "7" }, history: { kind: "loading" } });
    expect(host.textContent).toContain("Loading…");
    expect(host.querySelector(".sg-fbar")).not.toBeNull();
  });
});

describe("the phone and the words", () => {
  const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
  const mine = css.slice(css.indexOf("The Activity filter bar"));
  const phone = mine.slice(mine.indexOf("@media (max-width: 640px)"), mine.indexOf("@media (max-width: 640px)") + 1200);
  it("at 640 px the chips share one row, a third each, the value cut with an ellipsis, and a menu opens the card's width", () => {
    expect(css).toMatch(/\.sg-fbar \{[^}]*display: flex[^}]*flex-wrap: wrap/);
    expect(phone).toMatch(/\.sg-fwrap \{[^}]*position: static[^}]*flex: 1 1 0/);
    expect(phone).toMatch(/\.sg-fchip \{[^}]*display: grid/);
    expect(css).toMatch(/\.sg-fchip \.t \{[^}]*text-overflow: ellipsis/);
    expect(phone).toMatch(/\.sg-fmenu\.sg-menu \{[^}]*left: 0[^}]*right: 0[^}]*width: auto/);
    expect(phone).toMatch(/\.sg-fsearch input \{ font-size: 16px/);
  });
  it("the Token menu's list is bounded, and the bar adds no new visual: it reuses the chip and the menu", () => {
    expect(css).toMatch(/\.sg-fmenu\.sg-menu \{[^}]*max-height: 340px/);
    const src = readFileSync(join(import.meta.dirname, "ActivityFilters.tsx"), "utf8");
    expect(src).toContain('className="sg-chip sg-fchip"');
    expect(src).toContain("sg-menu sg-fmenu");
  });
  it("uses the words of the copy table, and never says Receive", async () => {
    expect(FILTER_COPY).toEqual({ from: "From", to: "To", asset: "Token", anyChain: "Any chain", anyToken: "Any token", clear: "Clear", searchToken: "Search a token", narrow: "Type to narrow", noMatch: "No transfers match.", noneNewer: "None in your newer transfers." });
    await mount({ start: { from: "solana" }, history: ready([], { x: "o" }), more: { has: true, state: "idle", onMore: () => {} } });
    await click(chip("From"));
    expect(host.textContent).not.toMatch(/receive/i);
    const src = readFileSync(join(import.meta.dirname, "ActivityFilters.tsx"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(src).not.toMatch(/receive/i);
  });
});
