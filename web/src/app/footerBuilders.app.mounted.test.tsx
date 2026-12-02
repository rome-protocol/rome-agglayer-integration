// @vitest-environment jsdom
// "For builders" in the footer, through the mounted app and the mounted guide page: shown once /v1/switches says agentAccess is true, absent with it false or missing.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const view = { evm: null as string | null, solana: null as string | null, names: { evm: null, solana: null }, icons: { evm: null, solana: null }, busy: false, error: null, epoch: 0, restored: true };
vi.mock("../wallet/WalletProvider", async (orig) => ({ ...(await orig<typeof import("../wallet/WalletProvider")>()), useWallet: () => view }));
vi.mock("../wallet/solanaLane", () => ({ buildLaneCtx: async () => ({}), readOwnSol: async () => 0n }));
vi.mock("../newscreens/lazyChooser", () => ({ LazyChooser: () => null }));

const chains = [
  { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example" },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const noTokens = (): never[] => [];
const URL_ON_DOCS = "https://docs.rome.builders/apps-on-rome/solgate/builders";

let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const listing = (extra: Record<string, unknown>) => vi.stubGlobal("fetch", vi.fn(async (input: string) => {
  const u = new URL(String(input), "http://x");
  const json = (b: unknown, status = 200) => ({ ok: status < 400, status, json: async () => b });
  if (u.pathname === "/v1/switches") return json({ outbound: true, inbound: true, foreignSpl: true, ...extra });
  if (u.pathname === "/v1/chains") return json({ chains });
  if (u.pathname === "/v1/tokens") return json({ tokens: noTokens() });
  if (u.pathname === "/v1/transfers") return json({ transfers: [] });
  return json({ error: "not_stubbed" }, 404);
}));
const showApp = async () => {
  const { BridgeApp } = await import("./BridgeApp");
  const { WalletProvider } = await import("../wallet/WalletProvider");
  await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
  await flush();
};
const showGuide = async () => {
  const { GuidePage } = await import("../guide/GuidePage");
  const { WalletProvider } = await import("../wallet/WalletProvider");
  await act(async () => root.render(<WalletProvider><GuidePage /></WalletProvider>));
  await flush();
};
const links = () => [...host.querySelectorAll(".sg-pagefoot a")] as HTMLAnchorElement[];
const builders = () => links().find((a) => a.textContent?.startsWith("For builders"));

beforeEach(() => { vi.resetModules(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe("For builders in the footer", () => {
  it("the app shows it last, to the docs page, in a new tab, once agentAccess is true", async () => {
    listing({ agentAccess: true });
    await showApp();
    expect(links().map((a) => a.textContent)).toEqual(["How it works", "Terms of Use", "Risk Notice", "For builders ↗"]);
    const a = builders()!;
    expect(a.getAttribute("href")).toBe(URL_ON_DOCS);
    expect(a.getAttribute("target")).toBe("_blank");
    expect(a.getAttribute("rel")).toBe("noopener noreferrer");
  });
  it("the app has no such link with agentAccess false or missing", async () => {
    for (const extra of [{ agentAccess: false }, {}]) {
      listing(extra);
      await showApp();
      expect(links().map((a) => a.textContent), JSON.stringify(extra)).toEqual(["How it works", "Terms of Use", "Risk Notice"]);
      await act(async () => root.unmount());
      root = createRoot(host);
    }
  });
  it("the guide page shows it with the switch on (without its own link) and not with it off", async () => {
    listing({ agentAccess: true });
    await showGuide();
    expect(links().map((a) => a.textContent)).toEqual(["Terms of Use", "Risk Notice", "For builders ↗"]);
    expect(builders()!.getAttribute("href")).toBe(URL_ON_DOCS);
    await act(async () => root.unmount());
    root = createRoot(host);
    listing({});
    await showGuide();
    expect(links().map((a) => a.textContent)).toEqual(["Terms of Use", "Risk Notice"]);
  });
});
