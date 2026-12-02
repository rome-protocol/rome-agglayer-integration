// @vitest-environment jsdom
// The Theme provider mounted in a DOM: it waits for the switch and the wallets, paints Aurora or Cream on <html> while the switch is on for this visitor, keeps the
// Light / System / Dark choice, remembers that the switch was on for the head script, and takes everything off once the switch is known to be off.
import { createHash } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WalletView } from "../wallet/controller";
import { BridgeStateProvider } from "./BridgeState";
import { ThemeProvider, ThemeRow, useTheme } from "./Theme";
import { THEME_KEY, THEME_ON_KEY, serializeChoice } from "./themeModel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let wallet: WalletView;
vi.mock("../wallet/WalletProvider", () => ({ useWallet: () => wallet }));

const EVM = "0x" + "ab".repeat(20);
const EVM_2 = "0x" + "cd".repeat(20);
const SOL = new PublicKey(new Uint8Array(32).fill(9)).toBase58();
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const view = (over: Partial<WalletView> = {}): WalletView => ({ evm: null, solana: null, names: { evm: null, solana: null }, icons: { evm: null, solana: null }, busy: false, error: null, epoch: 0, restored: true, ...over });

let host: HTMLElement;
let root: Root;
let osDark = false;
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const html = document.documentElement;
const attr = () => html.getAttribute("data-rome-theme");

/** Mounts the page's providers over a /v1/switches answer. */
async function mount(theme: unknown, show: React.ReactNode = <ThemeRow />, answer: "ok" | "fail" | "never" = "ok") {
  vi.stubGlobal("fetch", vi.fn(() => (answer === "fail" ? Promise.reject(new Error("down")) : answer === "never" ? new Promise(() => {}) : Promise.resolve({ ok: true, status: 200, json: async () => ({ outbound: true, inbound: true, ...(theme === undefined ? {} : { theme }) }) }))));
  await act(async () => { root.render(<BridgeStateProvider><ThemeProvider>{show}</ThemeProvider></BridgeStateProvider>); });
  await flush();
}
const rerender = async (theme: unknown, show: React.ReactNode = <ThemeRow />) => { await mount(theme, show); };

beforeEach(() => {
  localStorage.clear();
  html.removeAttribute("data-rome-theme"); html.removeAttribute("data-theme"); html.className = ""; html.style.colorScheme = "";
  document.head.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.remove());
  wallet = view();
  osDark = false;
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q.includes("dark") && osDark, addEventListener: () => {}, removeEventListener: () => {} }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); localStorage.clear(); });

describe("the switch is on for everyone", () => {
  it("paints Dark (Aurora) on <html> when nothing is saved, on a light computer too, remembers the switch was on, shows Dark as the selected choice, and keeps Light / System / Dark in the menu", async () => {
    await mount("on");
    expect(attr()).toBe("dark");
    expect(html.getAttribute("data-theme")).toBe("dark");
    expect(html.classList.contains("dark")).toBe(true);
    expect(html.style.colorScheme).toBe("dark");
    expect(localStorage.getItem(THEME_ON_KEY)).toBe("1");
    expect(host.querySelector('[data-testid="theme-choice"]')).not.toBeNull();
    expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Light", "System", "Dark"]);
    expect([...host.querySelectorAll("button")].map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "false", "true"]);
    expect(document.head.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe("#0A0421");
    expect(localStorage.getItem(THEME_KEY)).toBeNull(); // the default is not written as if the visitor had chosen it
  });

  it("a missing or unreadable saved choice is Dark too, and a saved Light stays Light", async () => {
    localStorage.setItem(THEME_KEY, "garbage");
    await mount("on");
    expect(attr()).toBe("dark");
    await act(async () => root.unmount());
    root = createRoot(host);
    localStorage.setItem(THEME_KEY, serializeChoice("light"));
    await mount("on");
    expect(attr()).toBe("light");
    expect(host.querySelector('[data-testid="theme-light"]')?.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector('[data-testid="theme-dark"]')?.getAttribute("aria-pressed")).toBe("false");
  });

  it("a saved System still follows the computer", async () => {
    localStorage.setItem(THEME_KEY, serializeChoice("system"));
    await mount("on");
    expect(attr()).toBe("light");
    await act(async () => root.unmount());
    root = createRoot(host);
    osDark = true;
    await mount("on");
    expect(attr()).toBe("dark");
    expect(host.querySelector('[data-testid="theme-system"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  it("the choice is kept in localStorage in the guide's shape, and System follows the computer once chosen", async () => {
    await mount("on");
    expect(attr()).toBe("dark");
    expect(html.classList.contains("dark")).toBe(true);
    expect(document.head.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe("#0A0421");
    await act(async () => { (host.querySelector('[data-testid="theme-light"]') as HTMLElement).click(); });
    expect(attr()).toBe("light");
    expect(JSON.parse(localStorage.getItem(THEME_KEY) ?? "null")).toEqual({ state: { preference: "light" }, version: 0 });
    expect(host.querySelector('[data-testid="theme-light"]')?.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { (host.querySelector('[data-testid="theme-dark"]') as HTMLElement).click(); });
    expect(attr()).toBe("dark");
    expect(JSON.parse(localStorage.getItem(THEME_KEY) ?? "null").state.preference).toBe("dark");
    osDark = false;
    await act(async () => { (host.querySelector('[data-testid="theme-system"]') as HTMLElement).click(); });
    expect(attr()).toBe("light");
    expect(JSON.parse(localStorage.getItem(THEME_KEY) ?? "null").state.preference).toBe("system");
  });

  it("starts from the remembered choice", async () => {
    localStorage.setItem(THEME_KEY, serializeChoice("dark"));
    await mount("on");
    expect(attr()).toBe("dark");
    expect(host.querySelector('[data-testid="theme-dark"]')?.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("the switch is off", () => {
  it("paints nothing, shows no choice, and takes off what the head script painted and the remembered flag", async () => {
    localStorage.setItem(THEME_ON_KEY, "1");
    html.setAttribute("data-rome-theme", "dark"); html.setAttribute("data-theme", "dark"); html.classList.add("dark"); html.style.colorScheme = "dark";
    const meta = document.createElement("meta"); meta.setAttribute("name", "theme-color"); meta.setAttribute("content", "#0A0421"); meta.setAttribute("data-rome-theme-colour", ""); document.head.append(meta);
    await mount("off");
    expect(attr()).toBeNull();
    expect(html.getAttribute("data-theme")).toBeNull();
    expect(html.classList.contains("dark")).toBe(false);
    expect(html.style.colorScheme).toBe("");
    expect(localStorage.getItem(THEME_ON_KEY)).toBeNull();
    expect(host.querySelector('[data-testid="theme-choice"]')).toBeNull();
    expect(document.head.querySelector('meta[name="theme-color"]')).toBeNull();
  });

  it("is the same when /v1/switches has no theme at all (an older backend)", async () => {
    await mount(undefined);
    expect(attr()).toBeNull();
    expect(host.querySelector('[data-testid="theme-choice"]')).toBeNull();
  });
});

describe("pending: nothing new is painted, and nothing that was painted is taken away", () => {
  it("while the switches have not answered, or the request failed, the head script's paint and the flag stay", async () => {
    localStorage.setItem(THEME_ON_KEY, "1");
    html.setAttribute("data-rome-theme", "dark");
    await mount("on", <ThemeRow />, "never");
    expect(attr()).toBe("dark");
    expect(localStorage.getItem(THEME_ON_KEY)).toBe("1");
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount("on", <ThemeRow />, "fail");
    expect(attr()).toBe("dark");
    expect(localStorage.getItem(THEME_ON_KEY)).toBe("1");
    expect(host.querySelector('[data-testid="theme-choice"]')).toBeNull();
  });

  it("on a first visit nothing is painted until the switch says so", async () => {
    await mount("on", <ThemeRow />, "never");
    expect(attr()).toBeNull();
    expect(localStorage.getItem(THEME_ON_KEY)).toBeNull();
  });
});

describe("a list of wallets", () => {
  const list = { wallets: [sha256(EVM), sha256(SOL)] };

  it("is on for a connected EVM wallet in the list", async () => {
    wallet = view({ evm: EVM });
    await mount(list);
    expect(attr()).toBe("dark");
    expect(localStorage.getItem(THEME_ON_KEY)).toBe("1");
  });

  it("is on for a connected Solana wallet in the list, with an EVM wallet that is not", async () => {
    wallet = view({ evm: EVM_2, solana: SOL });
    await mount(list);
    expect(attr()).toBe("dark");
  });

  it("is off for a wallet that is not in it, and for no wallet once the wallets are known", async () => {
    wallet = view({ evm: EVM_2 });
    await mount(list);
    expect(attr()).toBeNull();
    expect(host.querySelector('[data-testid="theme-choice"]')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    wallet = view();
    await mount(list);
    expect(attr()).toBeNull();
  });

  it("stays pending while the wallets are still reconnecting: the paint of an earlier visit stays, and nothing new is painted", async () => {
    localStorage.setItem(THEME_ON_KEY, "1");
    html.setAttribute("data-rome-theme", "dark");
    wallet = view({ restored: false });
    await mount(list);
    expect(attr()).toBe("dark");
    expect(localStorage.getItem(THEME_ON_KEY)).toBe("1");
    html.removeAttribute("data-rome-theme");
    await act(async () => root.unmount());
    root = createRoot(host);
    localStorage.clear();
    await mount(list);
    expect(attr()).toBeNull();
  });

  it("turns on when a wallet in the list connects, and off again when it goes", async () => {
    wallet = view();
    await mount(list);
    expect(attr()).toBeNull();
    wallet = view({ evm: EVM });
    await rerender(list);
    expect(attr()).toBe("dark");
    wallet = view();
    await rerender(list);
    expect(attr()).toBeNull();
    expect(localStorage.getItem(THEME_ON_KEY)).toBeNull();
  });
});

describe("outside a provider", () => {
  it("useTheme answers off outside a provider, so the controls draw nothing", async () => {
    function Probe() { return <span>{String(useTheme().on)}</span>; }
    await act(async () => { root.render(<Probe />); });
    expect(host.textContent).toBe("false");
  });
});
