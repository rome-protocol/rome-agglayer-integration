// @vitest-environment jsdom
// The two-way arrow keeps the token; the card opens on the list's first token and only the visitor changes it (ZZ 2026-11-19: no largest-held default). A token with no route the other way stays on the card and the button says why.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NATIVE_SOL_MINT } from "./balances";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const EVM2 = "0x9a8b7c6d5e4f30211234567890abcdef12345678";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const view = { evm: EVM as string | null, solana: SOL as string | null, names: { evm: null, solana: null }, icons: { evm: null, solana: null }, busy: false, error: null, epoch: 0, restored: true };
let ownSol = 0n;
vi.mock("../wallet/WalletProvider", async (orig) => ({ ...(await orig<typeof import("../wallet/WalletProvider")>()), useWallet: () => view }));
vi.mock("../wallet/solanaLane", () => ({ buildLaneCtx: async () => ({}), readOwnSol: async () => ownSol }));
vi.mock("../wallet/evm", async (orig) => ({ ...(await orig<typeof import("../wallet/evm")>()), readEvmChainId: async () => 11155111 }));
vi.mock("../newscreens/lazyChooser", () => ({ LazyChooser: () => null }));

const chains = [
  { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const tok = (address: string, mint: string, symbol: string, decimals: number, more: object = {}) => ({ address, mint, symbol, name: `${symbol} (Rome)`, decimals, addedBy: "rome", ...more });
const DAI = tok("0xb1", "DaiMint22222222222222222222222222222222222", "DAI", 18);
const ETH = tok("0xb2", "EthMint22222222222222222222222222222222222", "ETH", 18);
const STS = tok("0xb3", "StsMint22222222222222222222222222222222222", "STS", 6);
const WSOL = tok("0xb4", NATIVE_SOL_MINT, "wSOL", 9);
const LIST = [DAI, ETH, STS, WSOL];
const units = (n: number, decimals: number) => (BigInt(n) * 10n ** BigInt(decimals)).toString();

/** Who holds what: `on` is the Solana wallet's own token account, `eth` the EVM wallet's on Ethereum Sepolia (whole units of each token). */
type Held = Record<string, { on?: number; eth?: number }>;
let held: Held = {};
let noRoute: string[] = [];
let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const sleep = async (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const waitFor = async (ok: () => boolean) => { for (let i = 0; i < 100 && !ok(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); }); };
const listing = () => vi.stubGlobal("fetch", vi.fn(async (input: string) => {
  const u = new URL(String(input), "http://x");
  const json = (b: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => b });
  if (u.pathname === "/v1/switches") return json({ outbound: true, inbound: true, foreignSpl: true });
  if (u.pathname === "/v1/chains") return json({ chains });
  if (u.pathname === "/v1/tokens") return json({ tokens: structuredClone(LIST) });
  if (u.pathname === "/v1/balances") {
    const t = LIST.find((x) => x.address === u.searchParams.get("token"))!;
    const h = held[t.address] ?? {};
    const entry = (holder: string, networkId: number | null, whole: number | undefined) => ({ networkId, chain: networkId === null ? "Solana" : "Ethereum Sepolia", holder, address: networkId === null ? SOL : EVM, amount: units(whole ?? 0, t.decimals), asOf: "2026-11-17T00:00:00Z" });
    return json({ token: { symbol: t.symbol, decimals: t.decimals }, balances: [entry("solana", null, h.on), entry("evm", 0, h.eth)] });
  }
  if (u.pathname === "/v1/quote") {
    const t = LIST.find((x) => x.address === u.searchParams.get("token"))!;
    if (noRoute.includes(t.address)) return json({ error: "token_not_supported", reason: "unmapped", message: "no route", rome: "Rome Alpha", chain: "Ethereum Sepolia" }, 422);
    return json({ error: "upstream_unavailable" }, 503);
  }
  if (u.pathname === "/v1/transfers") return json({ transfers: [] });
  return json({ error: "not_stubbed" }, 404);
}));
const show = async () => {
  const { BridgeApp } = await import("./BridgeApp");
  const { WalletProvider } = await import("../wallet/WalletProvider");
  await act(async () => root.render(<WalletProvider><BridgeApp /></WalletProvider>));
  await flush();
};
const sym = () => host.querySelector(".sg-box.from .sg-pill b")?.textContent ?? "";
const cta = () => host.querySelector(".sg-cta") as HTMLButtonElement | null;
const flip = async () => { await act(async () => { (host.querySelector(".sg-flip button") as HTMLElement).click(); }); await flush(); };
const pick = async (symbol: string) => {
  await act(async () => { (host.querySelector(".sg-box.from .sg-pill") as HTMLElement).click(); });
  await flush();
  await act(async () => { (document.querySelector(`button.sg-pick[aria-label^="${symbol}"]`) as HTMLElement).click(); });
  await flush();
};
const type = async (text: string) => {
  const box = host.querySelector("textarea.sg-amount") as HTMLTextAreaElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box, text); box.dispatchEvent(new Event("input", { bubbles: true })); });
  await flush();
};
beforeEach(() => { vi.resetModules(); view.evm = EVM; view.solana = SOL; ownSol = 0n; held = {}; noRoute = []; localStorage.clear(); listing(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); localStorage.clear(); });

describe("the card opens on the list's first token, and the flip keeps whatever is on it", () => {
  it("opens on the list's first token whatever the wallet holds", async () => {
    held = { [DAI.address]: { on: 5 }, [STS.address]: { on: 900 }, [ETH.address]: { on: 2 } };
    await show();
    await waitFor(() => sym() !== "STS");
    await sleep(300);
    expect(sym()).toBe("DAI");
  });

  it.each([
    ["SOL", "SOL", "SOL", "wSOL", { [WSOL.address]: { on: 0 }, [DAI.address]: { eth: 800 } }, 500_000_000_000n],
    ["ETH", "ETH", "ETH", "ETH", { [ETH.address]: { on: 700 }, [DAI.address]: { eth: 800 } }, 0n],
    ["an EVM-born token (DAI)", "DAI", "DAI", "DAI", { [DAI.address]: { on: 700, eth: 1 }, [STS.address]: { eth: 800 } }, 0n],
    ["a Solana-born token (STS)", "STS", "STS", "STS", { [STS.address]: { on: 700, eth: 1 }, [DAI.address]: { eth: 800 } }, 0n],
  ])("keeps %s on a flip", async (_name, picked, before, after, holdings, own) => {
    held = holdings as Held;
    ownSol = own;
    await show();
    await pick(picked);
    expect(sym()).toBe(before);
    await flip();
    expect(sym()).toBe(after);
    await flip();
    expect(sym()).toBe(before);
  });

  it("keeps the first token on a flip with nothing picked", async () => {
    held = { [STS.address]: { on: 700, eth: 50 }, [DAI.address]: { eth: 800 } };
    await show();
    await sleep(300);
    expect(sym()).toBe("DAI");
    await flip();
    expect(sym()).toBe("DAI");
    await flip();
    expect(sym()).toBe("DAI");
  });

  it("keeps a token with no route the other way, with the reason on the disabled button", async () => {
    held = { [STS.address]: { on: 700, eth: 50 }, [DAI.address]: { eth: 800 } };
    noRoute = [STS.address];
    await show();
    await pick("STS");
    await flip();
    expect(sym()).toBe("STS");
    await type("1");
    await waitFor(() => (cta()?.textContent ?? "").includes("not bridged"));
    expect(sym()).toBe("STS");
    expect(cta()?.textContent).toBe("STS is not bridged between Rome Alpha and Ethereum Sepolia yet.");
    expect(cta()?.disabled).toBe(true);
  });

  it("keeps a token the visitor chose through two flips", async () => {
    held = { [STS.address]: { on: 700 }, [DAI.address]: { on: 1, eth: 800 } };
    await show();
    await pick("STS");
    await pick("DAI");
    expect(sym()).toBe("DAI");
    await flip();
    expect(sym()).toBe("DAI");
    await flip();
    expect(sym()).toBe("DAI");
  });

  it("keeps the token when the other wallet connects after a flip", async () => {
    view.evm = null;
    held = { [STS.address]: { on: 700 }, [DAI.address]: { eth: 800 } };
    await show();
    await pick("STS");
    await flip();
    expect(sym()).toBe("STS");
    view.evm = EVM;
    await show();
    await sleep(300);
    expect(sym()).toBe("STS");
  });

  // (ZZ): the token on the card changes only when the visitor changes it; no re-take on a wallet change.
  it("a wallet change keeps the token on the card when nothing was chosen", async () => {
    held = { [STS.address]: { on: 700 }, [DAI.address]: { on: 1 } };
    await show();
    await sleep(300);
    expect(sym()).toBe("DAI");
    held = { [STS.address]: { on: 1 }, [DAI.address]: { on: 900 } };
    view.evm = EVM2;
    await show();
    await sleep(300);
    expect(sym()).toBe("DAI");
  });
});
