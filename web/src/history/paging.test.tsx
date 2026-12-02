// @vitest-environment jsdom
// the API's next cursor, Show more on Activity and Claim, and what survives the page's own re-reads. The tabs as addresses. The leave prompt.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadWalletPage, type TransferView } from "../app/api";
import { pushTab, tabHref, tabOf, TAB_LINKS } from "../app/tabUrl";
import { useLeaveWarning } from "../app/useLeaveWarning";
import { loadHistory, loadMore, type HistoryState } from "./list";
import { usePaging, type Paged } from "./usePaging";
import type { Lists } from "./useHistory";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const EVM = "0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const t = (id: string, at: string, status: TransferView["status"] = "settled"): TransferView => ({ id, status, createdAt: at });
const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;

describe("the API's next cursor", () => {
  it("is read as a string, and a missing or null next is a last page", async () => {
    expect(await loadWalletPage("0xAb", 20, (async () => json({ transfers: [{ id: "a", status: "sent" }], next: "c1" })) as never)).toEqual({ items: [{ id: "a", status: "sent" }], next: "c1" });
    expect((await loadWalletPage("0xAb", 20, (async () => json({ transfers: [], next: null })) as never)).next).toBeNull();
    expect((await loadWalletPage("0xAb", 20, (async () => json({ transfers: [] })) as never)).next).toBeNull();
    expect((await loadWalletPage("0xAb", 20, (async () => json({ transfers: [], next: 5 })) as never)).next).toBeNull();
  });
  it("reads the rows from items too, and asks with the cursor", async () => {
    const f = vi.fn<(u: string) => Promise<Response>>(async () => json({ items: [{ id: "a", status: "sent" }], next: null }));
    expect((await loadWalletPage("0xAb", 20, f as never, undefined, "a/b+c")).items).toHaveLength(1);
    expect(String(f.mock.calls[0]![0])).toBe("/v1/transfers?wallet=0xAb&limit=20&cursor=a%2Fb%2Bc");
    await loadWalletPage("0xAb", 20, f as never, "claimable", "c2");
    expect(String(f.mock.calls[1]![0])).toBe("/v1/transfers?wallet=0xAb&limit=20&status=claimable&cursor=c2");
  });
  it("is kept per address by loadHistory, and left out when no list goes on", async () => {
    const load = async (w: string) => (w === EVM ? { items: [t("e", "2026-10-30T09:00:00Z")], next: "ce" } : { items: [t("s", "2026-10-30T10:00:00Z")], next: null });
    expect(await loadHistory({ evm: EVM, solana: SOL }, load)).toMatchObject({ kind: "ready", next: { [EVM]: "ce" } });
    const out = await loadHistory({ evm: null, solana: SOL }, load);
    expect(out).toEqual({ kind: "ready", transfers: [t("s", "2026-10-30T10:00:00Z")], partial: false, ended: true });
  });
  it("loadMore asks each address for its own page, keeps a failed address's cursor and says so", async () => {
    const load = vi.fn(async (w: string, _n: number, _status?: "claimable", cursor?: string) => {
      if (w === SOL) throw new Error("down");
      return { items: [t(`from-${cursor}`, "2026-10-29T09:00:00Z")], next: "next-e" };
    });
    const out = await loadMore({ [EVM]: "ce", [SOL]: "cs" }, load);
    expect(load.mock.calls).toEqual([[EVM, 20, undefined, "ce"], [SOL, 20, undefined, "cs"]]);
    expect(out).toEqual({ items: [t("from-ce", "2026-10-29T09:00:00Z")], next: { [EVM]: "next-e", [SOL]: "cs" }, failed: true });
  });
});

describe("Show more", () => {
  let host: HTMLElement;
  let root: Root;
  let paged: Paged | null;
  let calls: string[];
  const first = (next?: Record<string, string>): HistoryState => ({ kind: "ready", partial: false, transfers: [t("n1", "2026-10-30T10:00:00Z"), t("n2", "2026-10-30T09:00:00Z")], ...(next && { next }) });
  const lists = (a: HistoryState): Lists => ({ claim: { kind: "ready", transfers: [], partial: false }, activity: a, filtered: { kind: "none" } });
  function Probe({ l, reload = 0 }: { l: Lists; reload?: number }) { paged = usePaging({ evm: EVM, solana: null }, l, reload); return null; }
  const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  beforeEach(() => {
    paged = null;
    calls = [];
    host = document.createElement("div");
    root = createRoot(host);
    vi.stubGlobal("fetch", vi.fn(async (u: string) => {
      calls.push(String(u));
      return json(String(u).includes("cursor=c1") ? { transfers: [{ id: "o1", status: "claimed", createdAt: "2026-10-29T09:00:00Z" }], next: "c2" } : { transfers: [{ id: "o2", status: "claimed", createdAt: "2026-10-28T09:00:00Z" }], next: null });
    }));
  });
  afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

  it("has nothing to show while the list does not go on", async () => {
    await act(async () => root.render(<Probe l={lists(first())} />));
    expect(paged?.more.activity.has).toBe(false);
  });
  it("adds the page after the cursor, then the one after it, newest first, and ends when the API says so", async () => {
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "c1" }))} />));
    expect(paged?.more.activity).toMatchObject({ has: true, state: "idle" });
    await act(async () => { paged!.more.activity.onMore(); });
    await flush();
    expect(calls).toEqual([`/v1/transfers?wallet=${EVM}&limit=20&cursor=c1`]);
    expect(paged?.activity.kind === "ready" && paged.activity.transfers.map((x) => x.id)).toEqual(["n1", "n2", "o1"]);
    expect(paged?.more.activity.has).toBe(true);
    await act(async () => { paged!.more.activity.onMore(); });
    await flush();
    expect(calls[1]).toBe(`/v1/transfers?wallet=${EVM}&limit=20&cursor=c2`);
    expect(paged?.activity.kind === "ready" && paged.activity.transfers.map((x) => x.id)).toEqual(["n1", "n2", "o1", "o2"]);
    expect(paged?.more.activity.has).toBe(false);
  });
  it("asks the Claim list with its status", async () => {
    const l: Lists = { claim: { ...first({ [EVM]: "c1" }) } as HistoryState, activity: first(), filtered: { kind: "none" } };
    await act(async () => root.render(<Probe l={l} />));
    await act(async () => { paged!.more.claim.onMore(); });
    await flush();
    expect(calls[0]).toBe(`/v1/transfers?wallet=${EVM}&limit=20&status=claimable&cursor=c1`);
  });
  it("keeps the added rows across a re-read of the first page, and drops them when reload goes up", async () => {
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "c1" }))} />));
    await act(async () => { paged!.more.activity.onMore(); });
    await flush();
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "c1" }))} />));
    expect(paged?.activity.kind === "ready" && paged.activity.transfers).toHaveLength(3);
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "c1" }))} reload={1} />));
    expect(paged?.activity.kind === "ready" && paged.activity.transfers).toHaveLength(2);
    expect(paged?.more.activity.has).toBe(true);
  });
  it("a reload during a page load does not leave Show more dead, and the stale page is dropped", async () => {
    let release: (r: Response) => void = () => undefined;
    const slow = new Promise<Response>((r) => { release = r; });
    vi.stubGlobal("fetch", vi.fn(async (u: string) => { calls.push(String(u)); return calls.length === 1 ? slow : json({ transfers: [{ id: "fresh", status: "claimed", createdAt: "2026-10-29T09:00:00Z" }], next: null }); }));
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "c1" }))} />));
    await act(async () => { paged!.more.activity.onMore(); });
    expect(paged?.more.activity.state).toBe("loading");
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "c1" }))} reload={1} />));
    expect(paged?.more.activity).toMatchObject({ has: true, state: "idle" });
    await act(async () => { paged!.more.activity.onMore(); });
    await flush();
    expect(calls).toHaveLength(2);
    expect(paged?.activity.kind === "ready" && paged.activity.transfers.map((x) => x.id)).toEqual(["n1", "n2", "fresh"]);
    await act(async () => { release(json({ transfers: [{ id: "stale", status: "claimed", createdAt: "2026-10-27T09:00:00Z" }], next: null })); });
    await flush();
    expect(paged?.activity.kind === "ready" && paged.activity.transfers.map((x) => x.id)).toEqual(["n1", "n2", "fresh"]);
    expect(paged?.more.activity).toMatchObject({ has: false, state: "idle" });
  });
  it("says a page could not be read and keeps the cursor to try again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }) as unknown as Response));
    await act(async () => root.render(<Probe l={lists(first({ [EVM]: "c1" }))} />));
    await act(async () => { paged!.more.activity.onMore(); });
    await flush();
    expect(paged?.more.activity).toMatchObject({ has: true, state: "failed" });
    expect(paged?.activity.kind === "ready" && paged.activity.transfers).toHaveLength(2);
  });
});

describe("the tabs as addresses", () => {
  it("reads the tab from ?tab=, the Bridge when it names none or a wrong one", () => {
    expect(tabOf("?tab=claim")).toBe("claim");
    expect(tabOf("?tab=activity&transfer=x")).toBe("activity");
    expect(tabOf("?tab=add")).toBe("add");
    expect(tabOf("")).toBe("bridge");
    expect(tabOf("?tab=nope")).toBe("bridge");
  });
  it("writes the tab into an address and keeps the rest; the Bridge has none", () => {
    expect(tabHref("claim", "/")).toBe("/?tab=claim");
    expect(tabHref("activity", "/?transfer=abc")).toBe("/?transfer=abc&tab=activity");
    expect(tabHref("bridge", "/?tab=claim&transfer=abc")).toBe("/?transfer=abc");
    expect(tabHref("bridge", "/?tab=claim")).toBe("/");
    expect(TAB_LINKS.claim).toBe("/?tab=claim");
  });
  it("pushes one history entry per change and none for the tab already named", () => {
    const push = vi.spyOn(window.history, "pushState");
    window.history.replaceState(null, "", "/");
    pushTab("claim");
    expect(window.location.search).toBe("?tab=claim");
    pushTab("claim");
    expect(push).toHaveBeenCalledTimes(1);
    pushTab("bridge");
    expect(window.location.search).toBe("");
    expect(push).toHaveBeenCalledTimes(2);
    push.mockRestore();
  });
});

describe("the leave prompt", () => {
  let host: HTMLElement;
  let root: Root;
  function Probe({ on }: { on: boolean }) { useLeaveWarning(on); return null; }
  beforeEach(() => { host = document.createElement("div"); root = createRoot(host); });
  afterEach(async () => { await act(async () => root.unmount()); });
  it("asks only while on", async () => {
    const leave = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    await act(async () => root.render(<Probe on={false} />));
    expect(leave()).toBe(false);
    await act(async () => root.render(<Probe on />));
    expect(leave()).toBe(true);
    await act(async () => root.render(<Probe on={false} />));
    expect(leave()).toBe(false);
  });
});
