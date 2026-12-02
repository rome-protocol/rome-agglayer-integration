// @vitest-environment jsdom
// The Activity filters in the whole page: the address names the filter and a reload opens it, a pick is replaceState (one history entry), the filtered list is read beside the others, the tab numbers stay unfiltered,
// the filter is dropped on every other tab and comes back with Back (popstate), an unknown chain in the address is ignored, and with the switch off nothing is asked or drawn.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filterOf } from "./filterUrl";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const view = { evm: EVM as string | null, solana: null as string | null, names: { evm: null, solana: null }, icons: { evm: null, solana: null }, busy: false, error: null, epoch: 0, restored: true };
vi.mock("../wallet/WalletProvider", async (orig) => ({ ...(await orig<typeof import("../wallet/WalletProvider")>()), useWallet: () => view }));
vi.mock("../wallet/solanaLane", () => ({ buildLaneCtx: async () => ({}), readOwnSol: async () => 0n }));
vi.mock("../wallet/evm", async (orig) => ({ ...(await orig<typeof import("../wallet/evm")>()), readEvmChainId: async () => 11155111 }));
vi.mock("../newscreens/lazyChooser", () => ({ LazyChooser: () => null }));

const chains = [
  { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const ADDR = `0x${"ab".repeat(20)}`;
const asset = (v: string): string => `token=${v}`;
const mk = (id: string, status: string, at: string) => ({ id, status, direction: "out", source: { networkId: 7, name: "Rome Alpha" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, token: { symbol: "USDC", decimals: 6, originNetwork: 0, address: ADDR }, amount: "5000000", createdAt: at });
let on = true;
let urls: string[];
let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
beforeEach(() => {
  urls = [];
  on = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const u = new URL(String(input), "http://x");
    const json = (b: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => b });
    if (u.pathname === "/v1/switches") return json({ outbound: true, inbound: true, ...(on ? { activityFilters: true } : {}) });
    if (u.pathname === "/v1/chains") return json({ chains });
    if (u.pathname === "/v1/tokens") return json({ tokens: [] });
    if (u.pathname === "/v1/transfers") {
      urls.push(`${u.pathname}${u.search}`);
      if (u.searchParams.get("status") === "claimable") return json({ transfers: [] });
      if (u.searchParams.has("from") || u.searchParams.has("to") || u.searchParams.has("token")) return json({ transfers: [mk("f1", "claimed", "2026-11-20T08:00:00Z")], next: null });
      return json({ transfers: [mk("a1", "sent", "2026-11-20T09:00:00Z"), mk("a2", "claimed", "2026-11-20T08:00:00Z"), mk("a3", "claimed", "2026-11-19T08:00:00Z")], next: null });
    }
    return json({ error: "not_stubbed" }, 404);
  }));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

const show = async (url: string) => {
  window.history.replaceState(null, "", url);
  const { BridgeApp } = await import("./BridgeApp");
  const { WalletProvider } = await import("../wallet/WalletProvider");
  await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
  await flush();
};
const chip = (name: string) => [...host.querySelectorAll<HTMLButtonElement>(".sg-fchip")].find((b) => b.querySelector(".k")?.textContent === name)!;
const click = (el: Element) => act(async () => { (el as HTMLElement).click(); await new Promise((r) => setTimeout(r, 0)); });
const rowCount = () => host.querySelectorAll(".sg-rows > li").length;
const isFiltered = (u: string) => /[?&](from|to|token)=/.test(u);

describe("the Activity filters in the page", () => {
  it("opens the filtered view from the address: the bar says the filter, the filtered list is read beside the other two, the numbers stay the unfiltered count", async () => {
    await show("/?tab=activity&from=solana");
    expect(chip("From").getAttribute("aria-label")).toBe("From: Solana");
    expect(urls.filter(isFiltered).length).toBeGreaterThan(0);
    expect(urls.filter((u) => !isFiltered(u) && !u.includes("status=")).length).toBeGreaterThan(0);
    expect(rowCount()).toBe(1);
    const activityTab = [...host.querySelectorAll<HTMLElement>(".sg-tab")].find((t) => t.textContent?.startsWith("Activity"))!;
    expect(activityTab.textContent).toContain("1");
  });
  it("a pick is a replaceState (no new history entry), reads the filtered list and shows its rows; Clear brings the whole list back", async () => {
    await show("/?tab=activity");
    expect(rowCount()).toBe(3);
    expect(urls.some(isFiltered)).toBe(false);
    const length = window.history.length;
    await click(chip("To"));
    await click([...host.querySelectorAll<HTMLElement>('.sg-fbar [role="menuitemradio"]')].find((i) => i.textContent?.includes("Ethereum Sepolia"))!);
    await flush();
    expect(window.history.length).toBe(length);
    expect(filterOf(window.location.search)).toEqual({ to: "0" });
    expect(window.location.search).toContain("tab=activity");
    expect(urls.some((u) => u.includes("to=0"))).toBe(true);
    expect(rowCount()).toBe(1);
    await click(host.querySelector(".sg-fclear")!);
    await flush();
    expect(window.location.search).toBe("?tab=activity");
    expect(rowCount()).toBe(3);
  });
  it("drops the filter from the address on every other tab and gets it back with Back (popstate)", async () => {
    await show(`/?tab=activity&to=solana&${asset(`0:${ADDR}`)}`);
    expect(chip("To").getAttribute("aria-label")).toBe("To: Solana");
    expect(chip("Token").getAttribute("aria-label")).toMatch(/^Token: /);
    const claimTab = [...host.querySelectorAll<HTMLElement>(".sg-tab")].find((t) => t.textContent?.startsWith("Claim"))!;
    await click(claimTab);
    expect(window.location.search).toBe("?tab=claim");
    expect(host.querySelector(".sg-fbar")).toBeNull();
    const back = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
    await act(async () => { window.history.back(); await back; });
    await flush();
    expect(filterOf(window.location.search)).toEqual({ to: "solana", asset: `0:${ADDR}` });
    expect(chip("To").getAttribute("aria-label")).toBe("To: Solana");
    expect(rowCount()).toBe(1);
  });
  it("coming back to Activity by its tab is the whole list: a filter lives in its own history entry only", async () => {
    await show("/?tab=activity&from=solana");
    const tabs = () => [...host.querySelectorAll<HTMLElement>(".sg-tab")];
    await click(tabs().find((t) => t.textContent?.startsWith("Claim"))!);
    await click(tabs().find((t) => t.textContent?.startsWith("Activity"))!);
    await flush();
    expect(window.location.search).toBe("?tab=activity");
    expect(chip("From").getAttribute("aria-label")).toBe("From: Any chain");
    expect(rowCount()).toBe(3);
  });
  it("ignores a chain the list does not hold and a value of the wrong shape: the whole list, no error", async () => {
    await show(`/?tab=activity&from=99&${asset("0x12")}`);
    expect(chip("From").getAttribute("aria-label")).toBe("From: Any chain");
    expect(chip("Token").getAttribute("aria-label")).toBe("Token: Any token");
    expect(rowCount()).toBe(3);
    expect(urls.some(isFiltered)).toBe(false);
    expect(host.textContent).not.toMatch(/could not|went wrong/i);
  });
  it("with the switch off: no bar, and no filter ever reaches the API, whatever the address says", async () => {
    on = false;
    await show("/?tab=activity&from=solana");
    expect(host.querySelector(".sg-fbar")).toBeNull();
    expect(urls.some(isFiltered)).toBe(false);
    expect(rowCount()).toBe(3);
  });
});
