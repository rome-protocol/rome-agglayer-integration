// @vitest-environment jsdom
// The Activity filter through the lists: the loaders pass it, a third list is read only while a filter is set, the numbers' lists stay unfiltered, Show more sends the filter again,
// a failed page keeps the rows, a new filter starts again, a wallet change resets.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadWalletPage, type TransferView } from "../app/api";
import { pendingCounts } from "./counts";
import { loadHistory, loadMore } from "./list";
import { POLL_MS, useLists, type Lists } from "./useHistory";
import { usePaging, type Paged } from "./usePaging";
import type { ActivityFilter } from "../app/filterUrl";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const EVM = "0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const TOKEN = `0:0x${"ab".repeat(20)}`;
/** The query of a token key. */
const query = (v: string): string => `token=${v}`;
const row = (id: string, at: string, status: TransferView["status"] = "claimed"): TransferView => ({ id, status, createdAt: at });
const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };

describe("the loaders", () => {
  it("loadWalletPage puts the filter in the query, each key only when set, encoded", async () => {
    const f = vi.fn<(u: string) => Promise<Response>>(async () => json({ transfers: [] }));
    await loadWalletPage("0xAb", 20, f as never, undefined, "c1", { from: "solana", asset: TOKEN });
    expect(String(f.mock.calls[0]![0])).toBe(`/v1/transfers?wallet=0xAb&limit=20&cursor=c1&from=solana&${query(encodeURIComponent(TOKEN))}`);
    await loadWalletPage("0xAb", 20, f as never, undefined, undefined, {});
    expect(String(f.mock.calls[1]![0])).toBe("/v1/transfers?wallet=0xAb&limit=20");
    await loadWalletPage("0xAb", 20, f as never, undefined, undefined, { to: "7" });
    expect(String(f.mock.calls[2]![0])).toBe("/v1/transfers?wallet=0xAb&limit=20&to=7");
  });
  it("loadHistory and loadMore hand the filter to every page, and nothing extra without one", async () => {
    const load = vi.fn(async () => ({ items: [row("a", "2026-10-30T10:00:00Z")], next: "c" }));
    await loadHistory({ evm: EVM, solana: SOL }, load, undefined, { to: "solana" });
    expect(load.mock.calls).toEqual([[EVM, 20, undefined, undefined, { to: "solana" }], [SOL, 20, undefined, undefined, { to: "solana" }]]);
    load.mockClear();
    await loadMore({ [EVM]: "ce" }, load, undefined, { to: "solana" });
    expect(load.mock.calls).toEqual([[EVM, 20, undefined, "ce", { to: "solana" }]]);
    load.mockClear();
    await loadHistory({ evm: EVM, solana: null }, load);
    await loadMore({ [EVM]: "ce" }, load);
    expect(load.mock.calls).toEqual([[EVM, 20], [EVM, 20, undefined, "ce"]]);
  });
  it("the empty-with-more page is a page with no rows and a cursor: ready, not ended", async () => {
    const out = await loadHistory({ evm: EVM, solana: null }, async () => ({ items: [], next: "older" }), undefined, { from: "solana" });
    expect(out).toEqual({ kind: "ready", transfers: [], partial: false, next: { [EVM]: "older" } });
  });
});

describe("useLists with a filter", () => {
  let host: HTMLElement;
  let root: Root;
  let urls: string[];
  let lists: Lists | null;
  function Probe({ filter, reload = 0, evm = EVM }: { filter?: ActivityFilter; reload?: number; evm?: string | null }) { lists = useLists({ evm, solana: null }, reload, "activity", filter); return null; }
  beforeEach(() => {
    urls = [];
    lists = null;
    host = document.createElement("div");
    root = createRoot(host);
    vi.stubGlobal("fetch", vi.fn(async (u: string) => {
      urls.push(String(u));
      const filtered = /[?&](from|to|token)=/.test(String(u));
      return json({ transfers: [filtered ? row("f1", "2026-10-30T09:00:00Z", "sent") : row("a1", "2026-10-30T10:00:00Z", "claimed"), ...(filtered ? [] : [row("a2", "2026-10-30T08:00:00Z", "sent")])] });
    }));
  });
  afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("reads two lists while no filter is set (as before) and a third, the filtered one, only while one is", async () => {
    await act(async () => root.render(<Probe />));
    await flush();
    expect(urls).toHaveLength(2);
    expect(lists?.filtered).toEqual({ kind: "none" });
    await act(async () => root.render(<Probe filter={{ from: "solana" }} />));
    await flush();
    expect(urls.slice(2).filter((u) => u.includes("from=solana"))).toHaveLength(1);
    expect(lists?.filtered).toMatchObject({ kind: "ready" });
    expect(lists?.filtered.kind === "ready" && lists.filtered.transfers.map((t) => t.id)).toEqual(["f1"]);
  });
  it("keeps the two lists the tab numbers count unfiltered: the filtered rows are a list of their own", async () => {
    await act(async () => root.render(<Probe filter={{ to: "1" }} />));
    await flush();
    const counts = pendingCounts(lists!.claim, lists!.activity);
    expect(counts.activity).toBe(1);
    expect(lists?.activity.kind === "ready" && lists.activity.transfers.map((t) => t.id)).toEqual(["a1", "a2"]);
    expect(urls.filter((u) => u.includes("status=claimable")).every((u) => !u.includes("to="))).toBe(true);
  });
  it("shows Loading for a new filter, never the rows of the one before", async () => {
    await act(async () => root.render(<Probe filter={{ from: "solana" }} />));
    await flush();
    expect(lists?.filtered).toMatchObject({ kind: "ready" });
    let release: (r: Response) => void = () => undefined;
    vi.stubGlobal("fetch", vi.fn(async (u: string) => (String(u).includes("to=1") ? new Promise<Response>((r) => { release = r; }) : json({ transfers: [] }))));
    await act(async () => root.render(<Probe filter={{ to: "1" }} />));
    expect(lists?.filtered).toEqual({ kind: "loading" });
    await act(async () => { release(json({ transfers: [row("g1", "2026-10-30T07:00:00Z")] })); });
    await flush();
    expect(lists?.filtered.kind === "ready" && lists.filtered.transfers.map((t) => t.id)).toEqual(["g1"]);
  });
  it("goes back to none when the filter clears, and the unfiltered list is still held", async () => {
    await act(async () => root.render(<Probe filter={{ from: "solana" }} />));
    await flush();
    await act(async () => root.render(<Probe />));
    expect(lists?.filtered).toEqual({ kind: "none" });
    expect(lists?.activity).toMatchObject({ kind: "ready" });
  });
  it("re-reads every 10 s while a row of the filtered list is in flight, all three lists in one go", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(async (u: string) => { urls.push(String(u)); return json({ transfers: /[?&]to=/.test(String(u)) ? [row("f1", "2026-10-30T09:00:00Z", "sent")] : [row("a1", "2026-10-30T10:00:00Z", "claimed")] }); }));
    await act(async () => root.render(<Probe filter={{ to: "1" }} />));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(urls).toHaveLength(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(POLL_MS); });
    expect(urls).toHaveLength(6);
  });
  it("keeps the filtered rows when a re-read fails", async () => {
    await act(async () => root.render(<Probe filter={{ from: "solana" }} />));
    await flush();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }) as unknown as Response));
    await act(async () => root.render(<Probe filter={{ from: "solana" }} reload={1} />));
    await flush();
    expect(lists?.filtered).toMatchObject({ kind: "ready" });
  });
});

describe("Show more under a filter", () => {
  let host: HTMLElement;
  let root: Root;
  let paged: Paged | null;
  let calls: string[];
  const first = (next?: Record<string, string>) => ({ kind: "ready" as const, partial: false, transfers: [row("n1", "2026-10-30T10:00:00Z"), row("n2", "2026-10-30T09:00:00Z")], ...(next && { next }) });
  const lists = (filtered: Lists["filtered"], activity: Lists["activity"] = first({ [EVM]: "act1" })): Lists => ({ claim: { kind: "ready", transfers: [], partial: false }, activity, filtered });
  function Probe({ l, filter, reload = 0, evm = EVM }: { l: Lists; filter?: ActivityFilter; reload?: number; evm?: string }) { paged = usePaging({ evm, solana: null }, l, reload, filter); return null; }
  beforeEach(() => {
    paged = null;
    calls = [];
    host = document.createElement("div");
    root = createRoot(host);
    vi.stubGlobal("fetch", vi.fn(async (u: string) => { calls.push(String(u)); return json({ transfers: [{ id: "o1", status: "claimed", createdAt: "2026-10-29T09:00:00Z" }], next: null }); }));
  });
  afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

  it("sends the filter again with the page after the cursor, and adds the rows to the filtered list only", async () => {
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "f1" }))} filter={{ from: "solana", asset: TOKEN }} />));
    await act(async () => { paged!.more.filtered.onMore(); });
    await flush();
    expect(calls).toEqual([`/v1/transfers?wallet=${EVM}&limit=20&cursor=f1&from=solana&${query(encodeURIComponent(TOKEN))}`]);
    expect(paged?.filtered.kind === "ready" && paged.filtered.transfers.map((t) => t.id)).toEqual(["n1", "n2", "o1"]);
    expect(paged?.activity.kind === "ready" && paged.activity.transfers).toHaveLength(2);
    expect(paged?.more.filtered.has).toBe(false);
  });
  it("lets the empty-with-more page look further back: no rows, Show more reads the next window", async () => {
    await act(async () => root.render(<Probe l={lists({ kind: "ready", partial: false, transfers: [], next: { [EVM]: "older" } })} filter={{ to: "solana" }} />));
    expect(paged?.more.filtered.has).toBe(true);
    await act(async () => { paged!.more.filtered.onMore(); });
    await flush();
    expect(calls[0]).toContain("cursor=older&to=solana");
    expect(paged?.filtered.kind === "ready" && paged.filtered.transfers.map((t) => t.id)).toEqual(["o1"]);
  });
  it("a failed page keeps the rows and the cursor, and says so", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }) as unknown as Response));
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "f1" }))} filter={{ from: "1" }} />));
    await act(async () => { paged!.more.filtered.onMore(); });
    await flush();
    expect(paged?.more.filtered).toMatchObject({ has: true, state: "failed" });
    expect(paged?.filtered.kind === "ready" && paged.filtered.transfers).toHaveLength(2);
  });
  it("starts again for a new filter, and keeps what Show more added to Activity", async () => {
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "f1" }))} filter={{ from: "1" }} />));
    await act(async () => { paged!.more.filtered.onMore(); });
    await flush();
    await act(async () => { paged!.more.activity.onMore(); });
    await flush();
    expect(paged?.filtered.kind === "ready" && paged.filtered.transfers).toHaveLength(3);
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "g1" }))} filter={{ to: "1" }} />));
    expect(paged?.filtered.kind === "ready" && paged.filtered.transfers).toHaveLength(2);
    expect(paged?.more.filtered).toMatchObject({ has: true, state: "idle" });
    expect(paged?.activity.kind === "ready" && paged.activity.transfers).toHaveLength(3);
  });
  it("a page of the old filter that lands after a change is dropped", async () => {
    let release: (r: Response) => void = () => undefined;
    vi.stubGlobal("fetch", vi.fn(async () => new Promise<Response>((r) => { release = r; })));
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "f1" }))} filter={{ from: "1" }} />));
    await act(async () => { paged!.more.filtered.onMore(); });
    expect(paged?.more.filtered.state).toBe("loading");
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "g1" }))} filter={{ to: "1" }} />));
    expect(paged?.more.filtered).toMatchObject({ has: true, state: "idle" });
    await act(async () => { release(json({ transfers: [{ id: "stale", status: "claimed", createdAt: "2026-10-27T09:00:00Z" }], next: null })); });
    await flush();
    expect(paged?.filtered.kind === "ready" && paged.filtered.transfers.map((t) => t.id)).toEqual(["n1", "n2"]);
  });
  it("drops what Show more added when the wallets change", async () => {
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "f1" }))} filter={{ from: "1" }} />));
    await act(async () => { paged!.more.filtered.onMore(); });
    await flush();
    expect(paged?.filtered.kind === "ready" && paged.filtered.transfers).toHaveLength(3);
    await act(async () => root.render(<Probe l={lists(first({ "0x1111111111111111111111111111111111111111": "f9" }))} filter={{ from: "1" }} evm="0x1111111111111111111111111111111111111111" />));
    expect(paged?.filtered.kind === "ready" && paged.filtered.transfers).toHaveLength(2);
  });
});
