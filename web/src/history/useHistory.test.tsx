// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POLL_MS, useLists, type Lists } from "./useHistory";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
let urls: string[];
let lists: Lists | null;
let answer: (url: string) => unknown[];
function Probe({ evm = "0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597", reload = 0 }: { evm?: string | null; reload?: number }) { lists = useLists({ evm, solana: null }, reload); return null; }
const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const tick = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

beforeEach(() => {
  urls = [];
  lists = null;
  answer = () => [{ id: "t1", status: "sent" }];
  vi.stubGlobal("fetch", vi.fn(async (u: string) => { urls.push(String(u)); return { ok: true, status: 200, json: async () => ({ transfers: answer(String(u)) }) }; }));
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("the lists the page keeps for the tab numbers", () => {
  it("reads both lists as soon as a wallet is connected, on any tab: the newest for Activity and the claimable ones for Claim", async () => {
    await act(async () => root.render(<Probe />));
    await flush();
    expect(urls).toHaveLength(2);
    expect(urls.filter((u) => u.includes("status=claimable"))).toHaveLength(1);
    expect(lists?.claim).toMatchObject({ kind: "ready" });
    expect(lists?.activity).toMatchObject({ kind: "ready" });
  });
  it("reads nothing with no wallet", async () => {
    await act(async () => root.render(<Probe evm={null} />));
    await flush();
    expect(urls).toEqual([]);
    expect(lists).toEqual({ claim: { kind: "none" }, activity: { kind: "none" }, filtered: { kind: "none" } });
  });
  it("reads again when `reload` goes up (a claim or a send)", async () => {
    await act(async () => root.render(<Probe />));
    await flush();
    await act(async () => root.render(<Probe reload={1} />));
    await flush();
    expect(urls).toHaveLength(4);
  });
  it("reads again every 10 s while a transfer is not finished", async () => {
    vi.useFakeTimers();
    await act(async () => root.render(<Probe />));
    await tick(0);
    expect(urls).toHaveLength(2);
    await tick(POLL_MS);
    expect(urls).toHaveLength(4);
    await tick(POLL_MS);
    expect(urls).toHaveLength(6);
  });
  it("stops reading once nothing is in flight", async () => {
    vi.useFakeTimers();
    answer = () => [{ id: "t1", status: "received" }];
    await act(async () => root.render(<Probe />));
    await tick(0);
    await tick(POLL_MS * 3);
    expect(urls).toHaveLength(2);
  });
  it("stops reading while every transfer waits for the person: ready to claim, or arrived and waiting to be moved", async () => {
    vi.useFakeTimers();
    answer = () => [{ id: "t1", status: "ready_to_claim" }, { id: "t2", status: "claimed", toSolanaWallet: true }];
    await act(async () => root.render(<Probe />));
    await tick(0);
    await tick(POLL_MS * 3);
    expect(urls).toHaveLength(2);
    expect(lists?.claim).toMatchObject({ kind: "ready" });
  });
  it("keeps the last list on screen when a read fails", async () => {
    vi.useFakeTimers();
    await act(async () => root.render(<Probe />));
    await tick(0);
    answer = () => { throw new Error("down"); };
    (fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async () => ({ ok: false, status: 500, json: async () => ({}) }));
    await tick(POLL_MS);
    expect(lists?.activity).toMatchObject({ kind: "ready" });
  });
  it("does not read while the page is hidden, and reads at once when it is shown again", async () => {
    vi.useFakeTimers();
    await act(async () => root.render(<Probe />));
    await tick(0);
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    await tick(POLL_MS * 2);
    expect(urls).toHaveLength(2);
    Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
    document.dispatchEvent(new Event("visibilitychange"));
    await tick(0);
    expect(urls.length).toBeGreaterThanOrEqual(4);
  });
});
