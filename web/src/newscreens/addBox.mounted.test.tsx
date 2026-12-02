// @vitest-environment jsdom
// The one box of Add a token, mounted in a DOM and driven the way a person drives it: no tabs, a word, a Solana mint or any 0x address, a short card, one progress view. The API is a stub that answers by the Rome chain's network id.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeFunctionData, parseAbi, type Hex } from "viem";
import type { ChainView, StepView, TokenEntry, TransferView } from "../app/api";
import { TESTNET_SOLANA } from "../app/networkFixtures";
import { resetCopyCache } from "../addtoken/copyCache";
import { resetMintFacts } from "../addtoken/api";
import { facts as mintFacts } from "../addtoken/fixtures";
import { evmShown, FACTORY, ADAPTER, ROME_NET, solanaNeedsEvm, solanaShown } from "../setup/fixtures";
import { NewAddToken, type RomeAccess } from "./AddPage";
import { FAVORITES_KEY, recentsKey } from "./favorites";
import { WIDE_QUERY } from "./useWide";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const rome = (networkId: number, name: string, over: Partial<ChainView> = {}): ChainView => ({ networkId, name, kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100 + networkId, explorerUrl: "https://rome.example", ...over });
const alpha = rome(ROME_NET, "Rome Alpha", { publicRpcUrl: "https://rome-rpc.example/" });
const beta = rome(8, "Rome Beta");
const sepolia: ChainView = { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 };
const copyOf = (n: number) => `0x${(0xc0de0000 + n).toString(16).padStart(40, "0")}`;
const originOf = (n: number) => `0x${(0x7700 + n).toString(16).padStart(40, "0")}`;
const SYMS = ["DAI", "LINK", "ORB", "AAVE", "WBTC", "UNI", "LDO"];
const NAMES: Record<string, string> = { DAI: "Dai Stablecoin", LINK: "Chainlink", ORB: "Orbit Dollar", AAVE: "Aave Token", WBTC: "Wrapped Bitcoin", UNI: "Uniswap", LDO: "Lido DAO" };
const rowOf = (net: number, i: number) => ({ romeNetworkId: net, originNetwork: 0, originToken: originOf(i), address: copyOf(net * 100 + i), name: NAMES[SYMS[i - 1]!], symbol: SYMS[i - 1]!, decimals: 18, state: i === 5 ? "pending" : "eligible" });
const addrOf = (i: number, net = ROME_NET) => copyOf(net * 100 + i);
const EVM = "0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const SOL_MINT = "4Qm7Zk2pRtYh8WvXc3nLd9sBfJgAeU6iNoPqTrMwK5aH";
const WSOL = "So11111111111111111111111111111111111111112";
const listedTokens = [{ address: "0x00000000000000000000000000000000000000a1", mint: WSOL, symbol: "wSOL", name: "Solana", decimals: 9, addedBy: "rome" }] as TokenEntry[];

let host: HTMLElement;
let root: Root;
let urls: string[];
let posts: { url: string; body: unknown }[];
/** The paying EVM wallet's balance on the Rome chain: 2 USDC (the setup needs about 1.2). */
let balance = "0x1bc16d674ec80000";
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const text = () => host.textContent ?? "";
/** Waits for what a dynamic import or a stubbed answer will bring, as long as it takes (a loaded machine takes longer), never a fixed few ticks. */
const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); expect(done()).toBe(true); };
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); await act(async () => { ((el as HTMLElement).matches(".sg-trow") ? (el as HTMLElement).querySelector<HTMLElement>(".sg-pick")! : (el as HTMLElement)).click(); }); await flush(); };
const byText = (sel: string, t: string | RegExp) => [...host.querySelectorAll(sel)].find((e) => (typeof t === "string" ? e.textContent === t : t.test(e.textContent ?? "")));
const box = () => host.querySelector('input[aria-label="Search, or paste a mint or 0x address"]') as HTMLInputElement;
const type = async (value: string) => { await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box(), value); box().dispatchEvent(new Event("input", { bubbles: true })); }); };
const symbols = () => [...host.querySelectorAll('.sg-trow b')].map((b) => b.firstChild?.textContent);
const heads = () => [...host.querySelectorAll(".sg-group")].map((g) => g.firstChild?.textContent);
const paneText = () => host.querySelector(".sg-pane")?.textContent ?? "";

const json = (b: unknown, status = 200) => ({ ok: status < 400, status, json: async () => b });

interface Stub { /** The API's steps answer says it takes no logo (logoUpload false). */ noLogos?: boolean; /** What GET /v1/setup/mine says for a wallet (by its address), and the tokens (by their place in the list) whose setup is begun. */ mine?: Record<string, unknown[]>; /** listPaging: what GET /v1/setup/mine answers for a wallet, a page at a time (by `after` / 10), and the page that answers 503. */ minePages?: Record<string, { setups: unknown[]; next: number | null }[]>; minePageFails?: number | undefined; begun?: number[]; /** The tokens whose setup is done (the steps answer is set_up with nothing left, and takes a logo), and whether the adapter already has a logo. */ setUp?: number[]; hasLogo?: boolean; /** The API's answer for a Solana wallet with the setup by Solgate off: no steps, an EVM wallet is needed. */ solanaNeedsEvm?: boolean; notYetOrigin?: string; /** What the API answers for the steps asked by the origin (a token with no copy on Rome): the offer with the values, the same without them (the v6 switch off), or not claimed. Left out: it cannot be asked (503). */ originSteps?: "offer" | "no_values" | "not_claimed" | "pending" | undefined;  copyFor?: Record<string, { romeNetworkId: number; address: string }>; mintFacts?: Record<string, unknown>; /** The API cannot answer these reads (503) while set: the list of tokens, a token's steps, a Solana mint's facts, the address lookup. */ failing?: { list?: boolean; steps?: boolean; mint?: boolean; info?: boolean } }
let stub: Stub;
beforeEach(() => {
  urls = [];
  posts = [];
  stub = {};
  balance = "0x1bc16d674ec80000";
  window.localStorage.clear();
  resetCopyCache();
  resetMintFacts();
  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const u = new URL(String(input), "http://x");
    urls.push(`${u.pathname}${u.search}`);
    if (init?.method === "POST") { posts.push({ url: u.pathname, body: JSON.parse(String(init.body)) }); if (u.hostname === "rome-rpc.example") return json({ jsonrpc: "2.0", id: 1, result: balance }); return json({}, 201); }
    if (stub.failing?.list && u.pathname === "/v1/rome/tokens") return json({}, 503);
    if (stub.failing?.steps && u.pathname === "/v1/setup/steps") return json({}, 503);
    if (stub.failing?.mint && u.pathname === "/v1/tokens/mint") return json({}, 503);
    if (stub.failing?.info && u.pathname === "/v1/tokens/info") return json({}, 503);
    if (u.pathname === "/v1/rome/tokens") {
      const net = Number(u.searchParams.get("network"));
      const q = (u.searchParams.get("q") ?? "").toLowerCase();
      const all = SYMS.map((_, i) => rowOf(net, i + 1)).filter((r) => !q || `${r.symbol} ${r.name}`.toLowerCase().includes(q));
      return json({ romeNetworkId: net, tokens: all, next: null, ready: true, indexedTo: 1, updatedAt: null, stale: false });
    }
    if (u.pathname === "/v1/setup/steps" && u.searchParams.get("originToken")) {
      const wallet = u.searchParams.get("wallet");
      const proxy = copyOf(ROME_NET * 100 + 90);
      if (!stub.originSteps) return json({}, 503);
      if (stub.originSteps === "not_claimed") return json({ open: true, wallet, factory: FACTORY, state: "not_eligible", reason: "not_claimed", steps: [], costsAre: "", romeNetwork: ROME_NET, romeToken: proxy });
      const base = (wallet === "solana" ? solanaShown : evmShown) as object;
      const asked = Object.fromEntries(u.searchParams);
      const { originToken: token } = asked;
      const body: Record<string, unknown> = { ...base, state: "new", romeNetwork: ROME_NET, romeToken: proxy, origin: { network: Number(asked["originNetwork"]), token }, meta: { name: "Chainlink", symbol: "LINK", decimals: 18, splDecimals: 9 } };
      if (stub.originSteps === "no_values") for (const k of ["meta", "origin", "romeToken", "romeNetwork"]) delete body[k];
      const shown = wallet === "solana" ? solanaShown : evmShown;
      if (stub.originSteps === "pending" && shown.open) Object.assign(body, { state: "pending", adapter: ADAPTER, steps: shown.steps.filter((x) => x.id !== "begin") });
      return json(body);
    }
    if (u.pathname === "/v1/setup/steps") {
      const net = Number(u.searchParams.get("romeNetwork"));
      const token = u.searchParams.get("romeToken")!;
      const wallet = u.searchParams.get("wallet");
      const i = SYMS.findIndex((_, k) => addrOf(k + 1, net).toLowerCase() === token.toLowerCase()) + 1;
      if (i === 0) return json({ open: true, wallet, factory: FACTORY, state: "not_eligible", reason: "not_a_token", steps: [], costsAre: "", romeNetwork: net, romeToken: token });
      const base = wallet === "solana" ? (stub.solanaNeedsEvm ? solanaNeedsEvm : solanaShown) : evmShown;
      const begun = stub.begun?.includes(i) && base.open ? { state: "pending", adapter: ADAPTER, steps: base.steps.filter((x) => x.id !== "begin") } : {};
      const done = stub.setUp?.includes(i) && base.open ? { state: "set_up", adapter: ADAPTER, steps: [], logoUpload: true } : {};
      return json({ ...(base as object), ...begun, ...done, ...(stub.noLogos && { logoUpload: false }), romeNetwork: net, romeToken: token, meta: { name: NAMES[SYMS[i - 1]!], symbol: SYMS[i - 1]!, decimals: 18 }, origin: { network: 0, token: originOf(i) } });
    }
    if (u.pathname === `/v1/logos/requester/${ADAPTER}`) return stub.hasLogo ? json({}) : json({ error: "no_logo" }, 404);
    if (u.pathname === "/v1/setup/mine") {
      const pages = stub.minePages?.[u.searchParams.get("wallet")!];
      const at = Number(u.searchParams.get("after") ?? 0) / 10;
      if (pages && stub.minePageFails === at) return json({ error: "down" }, 503);
      if (pages) return json(pages[at] ?? { setups: [], next: null });
      return json({ setups: stub.mine?.[u.searchParams.get("wallet")!] ?? [] });
    }
    if (u.pathname === "/v1/tokens/info") {
      if (u.searchParams.get("address") === originOf(1)) return json({ name: "Chainlink", symbol: "LINK", decimals: 18 });
      return json({ error: "none" }, 404);
    }
    if (u.pathname === "/v1/tokens/origin") return json({ born: { network: Number(u.searchParams.get("network")), token: u.searchParams.get("address") } });
    if (u.pathname === "/v1/rome/copy") {
      const tok = u.searchParams.get("originToken")!;
      return json({ originNetwork: 0, originToken: tok, copies: stub.copyFor?.[tok] ? [{ ...stub.copyFor[tok], state: "eligible" }] : [] });
    }
    if (u.pathname === "/v1/tokens/mint") {
      const mint = u.searchParams.get("mint")!;
      return json(stub.mintFacts?.[mint] ?? { mint, status: "can_add", reason: null, addedBy: null, token: null, add: { call: "with_metadata" }, tokenProgram: "token", decimals: 6, supply: "1234567890000", mintAuthority: SOL, freezeAuthority: null, extensions: null, name: "Tether", symbol: "USDT" });
    }
    return json({}, 404);
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const transfer = (id: string, i: number): TransferView => ({ id, status: "claimed", direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: ROME_NET, name: "Rome Alpha" }, token: { symbol: SYMS[i - 1]!, decimals: 18, originNetwork: 0, address: originOf(i) } });

const signers = (over: Partial<RomeAccess["signers"]> = {}) => ({ evmTx: vi.fn().mockResolvedValue("0xhash"), romeCall: vi.fn().mockResolvedValue("0xrome"), solanaInstructions: vi.fn(), ...over });
const access = (chains: ChainView[], over: Partial<RomeAccess> = {}): RomeAccess => ({
  chains, romeId: null, tokens: listedTokens, walletNames: { evm: "MetaMask", solana: "Phantom" }, signers: signers(), details: true, focus: null, onFocusUsed: () => {}, onSendToken: () => {}, ...over,
});
interface MountOpts { /** A desktop screen (two columns): the default. */ wide?: boolean; /** The page's token list (default: the one listed token). */ tokens?: TokenEntry[]; access?: RomeAccess; wallets?: { evm: string | null; solana: string | null }; history?: TransferView[]; add?: Partial<Parameters<typeof NewAddToken>[0]["add"]>; onBridgeIt?: (m: string) => Promise<boolean>; onBridgeFrom?: (...a: unknown[]) => void; prefill?: string; onPrefillUsed?: () => void }
/** The page's token list for a mount: the one given, else the one listed token. */
const pageTokens = (o: MountOpts): TokenEntry[] => o.tokens ?? listedTokens;
const mount = async (chains: ChainView[], o: MountOpts = {}) => {
  const r = o.access ?? access(chains);
  vi.stubGlobal("matchMedia", (q: string) => ({ media: q, matches: q === WIDE_QUERY && o.wide !== false, addEventListener: () => {}, removeEventListener: () => {} }));
  const add = { state: { kind: "idle" as const }, start: vi.fn(), reset: vi.fn(), connect: vi.fn(), ...(o.add ?? {}) };
  const props = { add, solana: TESTNET_SOLANA, wallets: o.wallets ?? { evm: EVM, solana: null }, open: "open" as const, details: true, onBridgeIt: o.onBridgeIt ?? (async () => true), rome: r, tokens: pageTokens(o), history: o.history ? { kind: "ready" as const, transfers: o.history, partial: false } : undefined, onBridgeFrom: o.onBridgeFrom, prefill: o.prefill, onPrefillUsed: o.onPrefillUsed };
  await act(async () => root.render(<NewAddToken {...(props as unknown as Parameters<typeof NewAddToken>[0])} />));
  await flush();
  return { r, add };
};

describe("one box, no tabs", () => {
  it("opens on the list with the lede and the box, and has no tabs", async () => {
    await mount([alpha, sepolia]);
    expect(text()).toContain("Add a token.");
    expect(text()).toContain("Pick a token, or paste its address.");
    expect(box().placeholder).toBe("Search, or paste a mint or 0x address");
    expect(host.querySelector('[role="tablist"]')).toBeNull();
    expect(text()).not.toContain("A Solana token");
    expect(text()).not.toContain("A token on Rome");
    // The token's pane is not there until a token is chosen: the page is the one column.
    expect(host.querySelector(".sg-pane")).toBeNull();
    expect(host.querySelector(".sg-two.solo")).toBeTruthy();
  });
  it("lists the groups in order: Favorites, Arrived on the Rome chain, Recent with Clear, Not on Solana yet, each token once", async () => {
    window.localStorage.setItem(FAVORITES_KEY, JSON.stringify([{ c: ROME_NET, a: addrOf(1), s: "DAI", n: "Dai Stablecoin" }]));
    window.localStorage.setItem(recentsKey("rome"), JSON.stringify([{ c: ROME_NET, a: addrOf(4), s: "AAVE", n: "Aave Token" }]));
    stub.copyFor = { [originOf(2)]: { romeNetworkId: ROME_NET, address: addrOf(2) }, [originOf(3)]: { romeNetworkId: ROME_NET, address: addrOf(3) } };
    await mount([alpha, sepolia], { history: [transfer("a", 2), transfer("b", 3)] });
    await until(() => heads().includes("Arrived on Rome Alpha"));
    expect(heads()).toEqual(["Favorites", "Arrived on Rome Alpha", "Recent", "Not on Solana yet"]);
    expect(symbols()).toEqual(["DAI", "LINK", "ORB", "AAVE", "WBTC", "UNI", "LDO"]);
    expect(host.querySelector(".sg-group.with-clear button")?.textContent).toBe("Clear");
  });
  it("names the Received group by the Rome chain's own name from the list", async () => {
    stub.copyFor = { [originOf(2)]: { romeNetworkId: 8, address: addrOf(2, 8) } };
    await mount([beta, sepolia], { history: [{ ...transfer("a", 2), destination: { networkId: 8, name: "Rome Beta" } }] });
    await until(() => heads().includes("Arrived on Rome Beta"));
  });
  it("has no Received group when the wallet received nothing that is still to make", async () => {
    await mount([alpha, sepolia], { history: [] });
    expect(heads()).toEqual(["Not on Solana yet"]);
  });
  it("Clear empties the Recent group", async () => {
    window.localStorage.setItem(recentsKey("rome"), JSON.stringify([{ c: ROME_NET, a: addrOf(4), s: "AAVE", n: "Aave Token" }]));
    await mount([alpha, sepolia]);
    await click(host.querySelector(".sg-group.with-clear button"));
    expect(heads()).not.toContain("Recent");
  });
});

describe("a line about a read that failed has a button that makes the read again", () => {
  const tryAgain = () => byText("button", "Try again");
  it("the list of tokens", async () => {
    stub.failing = { list: true };
    await mount([alpha, sepolia]);
    await until(() => text().includes("Could not load tokens on Rome Alpha."));
    expect(text()).not.toContain("Try again.");
    stub.failing = {};
    await click(tryAgain());
    await until(() => symbols().includes("DAI"));
    expect(text()).not.toContain("Could not load the tokens");
  });
  it("a token's steps", async () => {
    stub.failing = { steps: true };
    await mount([alpha, sepolia]);
    await until(() => symbols().includes("LINK"));
    await click([...host.querySelectorAll(".sg-trow")].find((e) => e.querySelector("b")?.firstChild?.textContent === "LINK"));
    await until(() => paneText().includes("Solgate cannot check this token right now."));
    stub.failing = {};
    await click(byText(".sg-pane button", "Try again"));
    await until(() => paneText().includes("Make it bridgeable to Solana"));
  });
  it("a Solana mint's facts", async () => {
    stub.failing = { mint: true };
    await mount([alpha, sepolia], { wallets: { evm: null, solana: SOL } });
    await type(SOL_MINT);
    await until(() => paneText().includes("Solgate cannot check this token right now."));
    stub.failing = {};
    await click(byText(".sg-pane button", "Try again"));
    await until(() => paneText().includes("Add USDT to Solgate"));
  });
  it("a pasted address", async () => {
    stub.failing = { info: true };
    await mount([alpha, sepolia]);
    await type(originOf(1));
    await until(() => text().includes("Solgate cannot check this token right now."));
    stub.failing = {};
    await click(byText("button", "Try again"));
    await until(() => !text().includes("Solgate cannot check this token right now."));
  });
});

describe("a token picked from the list: the short card", () => {
  const pick = async (sym: string) => click([...host.querySelectorAll('.sg-trow')].find((e) => e.querySelector("b")?.firstChild?.textContent === sym));
  it("asks the steps for the paying wallet, and shows the token, its address, what Solana wallets show, the logo, one cost line and the payer", async () => {
    await mount([alpha, sepolia]);
    await pick("LINK");
    expect(urls.some((u) => u.startsWith(`/v1/setup/steps?romeNetwork=${ROME_NET}&romeToken=${addrOf(2)}&wallet=evm`) && u.endsWith(`&from=${EVM}`))).toBe(true);
    await until(() => paneText().includes("Make it bridgeable to Solana"));
    const t = paneText().replace(/Setup fee[\s\S]*?Rome Alpha(?=\s*·)/, "");
    for (const part of ["LINK", "Chainlink · from Ethereum Sepolia", "In Solana wallets", "Chainlink (Rome) · LINK", "Optional", "Add image", "≈ 1.2 USDC", "· 3 signatures", "MetaMask · 0x5667…e597"]) expect(t).toContain(part);
    expect(paneText()).not.toContain("Three steps");
  });
  it("offers no logo field when the API says it takes no logo (logoUpload false), and none is signed or sent; the rest of the card is as before", async () => {
    stub.noLogos = true;
    await mount([alpha, sepolia]);
    await pick("LINK");
    await until(() => paneText().includes("Make it bridgeable to Solana"));
    expect(paneText()).not.toContain("Add image");
    expect(paneText()).not.toContain("Optional");
    expect(paneText()).toContain("≈ 1.2 USDC");
  });
  it("marks the picked row in the list (two columns on a desktop screen)", async () => {
    await mount([alpha, sepolia]);
    await pick("LINK");
    await until(() => paneText().includes("Make it bridgeable to Solana"));
    expect(host.querySelector('.sg-trow.picked')?.textContent).toContain("LINK");
  });
  it("the star on the card makes it a favorite", async () => {
    await mount([alpha, sepolia]);
    await pick("LINK");
    await until(() => paneText().includes("Make it bridgeable to Solana"));
    await click(host.querySelector(".sg-pane .sg-star"));
    expect(JSON.parse(window.localStorage.getItem(FAVORITES_KEY)!)).toEqual([expect.objectContaining({ c: ROME_NET, a: addrOf(2), s: "LINK" })]);
  });
  it("with both wallets connected shows each wallet's price, and the Solana choice asks the Solana steps with the Solana wallet's key, so the API can price them from the proxy's estimate", async () => {
    await mount([alpha, sepolia], { wallets: { evm: EVM, solana: SOL } });
    await pick("LINK");
    await until(() => paneText().includes("Phantom") && paneText().includes("≈ 0.15 SOL · 2 signatures"));
    expect(paneText()).toContain("MetaMask≈ 1.2 USDC · 3 signatures");
    await click(host.querySelector('.sg-pay .sg-payopt:nth-of-type(2)'));
    expect(urls.some((u) => u.includes("&wallet=solana") && u.includes(`from=${SOL}`))).toBe(true);
    await until(() => paneText().includes("Make it bridgeable to Solana"));
  });
  it("with the setup by Solgate off a Solana wallet alone gets one line (connect an EVM wallet) and no button that would stop after the first step", async () => {
    stub.solanaNeedsEvm = true;
    await mount([alpha, sepolia], { wallets: { evm: null, solana: SOL } });
    await pick("LINK");
    await until(() => paneText().includes("Connect an EVM wallet to make LINK bridgeable to Solana"));
    expect(byText("button", "Make it bridgeable to Solana")).toBeUndefined();
    expect(paneText()).not.toContain("Solgate");
  });
  it("with both wallets connected the Solana choice is held with its reason, and the EVM wallet makes it bridgeable", async () => {
    stub.solanaNeedsEvm = true;
    await mount([alpha, sepolia], { wallets: { evm: EVM, solana: SOL } });
    await pick("LINK");
    await until(() => paneText().includes("Needs an EVM wallet"));
    expect((host.querySelector('.sg-pay .sg-payopt:nth-of-type(2)') as HTMLButtonElement).disabled).toBe(true);
    expect(byText("button", "Make it bridgeable to Solana")).toBeTruthy();
  });
  it("shows one short line and holds the button when the paying wallet holds less than the cost", async () => {
    balance = "0x58d15e176280000";
    await mount([alpha, sepolia]);
    await pick("LINK");
    await until(() => paneText().includes("You have 0.4 USDC on Rome Alpha. This needs ≈ 1.2 USDC."));
    expect((byText("button", "Make it bridgeable to Solana") as HTMLButtonElement).disabled).toBe(true);
    expect(posts.some((p) => JSON.stringify(p.body).includes("eth_getBalance"))).toBe(true);
  });
  it("lets the button be pressed when the wallet holds enough", async () => {
    await mount([alpha, sepolia]);
    await pick("LINK");
    await until(() => paneText().includes("Make it bridgeable to Solana"));
    await flush();
    expect(paneText()).not.toContain("You have");
    expect((byText("button", "Make it bridgeable to Solana") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("a word, a Solana mint or any 0x address in the box", () => {
  it("a word asks the API for the tokens on the Rome chain, and the page's own list for the Solana tokens Solgate lists, under their own heading", async () => {
    await mount([alpha, sepolia]);
    await type("sol");
    await until(() => urls.some((u) => u.includes("&q=sol")));
    await until(() => heads().includes("On Solgate"));
    expect(symbols()).toContain("wSOL");
  });
  it("a token Solgate lists is picked to its card: On Solgate, Already added, Bridge it with its symbol", async () => {
    const bridged: string[] = [];
    stub.mintFacts = { [WSOL]: { mint: WSOL, status: "listed", reason: null, addedBy: "rome", token: listedTokens[0], add: null, tokenProgram: "token", decimals: 9, supply: "1000000000", mintAuthority: null, freezeAuthority: null, extensions: null, name: "Solana", symbol: "wSOL" } };
    await mount([alpha, sepolia], { onBridgeIt: async (m) => { bridged.push(m); return true; } });
    await type("sol");
    await until(() => symbols().includes("wSOL"));
    await click([...host.querySelectorAll('.sg-trow')].find((e) => e.textContent?.includes("wSOL")));
    await until(() => paneText().includes("Already added"));
    expect(paneText()).toContain("On Solgate");
    await click(byText("button", "Bridge wSOL"));
    expect(bridged).toEqual([WSOL]);
  });
  it("a listed token's card wears the token's round logo, as its row and the picker do, not a letter", async () => {
    const logo = "/v1/logos/eth";
    const listed = () => ({ ...listedTokens[0]!, logo });
    stub.mintFacts = { [WSOL]: mintFacts({ mint: WSOL, status: "listed", addedBy: "rome", token: listed(), add: null, decimals: 9, supply: "1000000000", mintAuthority: null, name: "Solana", symbol: "wSOL" }) as never };
    await mount([alpha, sepolia], { tokens: [{ ...listedTokens[0]!, logo }] });
    await type("sol");
    await until(() => symbols().includes("wSOL"));
    await click([...host.querySelectorAll('.sg-trow')].find((e) => e.textContent?.includes("wSOL")));
    await until(() => paneText().includes("Already added"));
    expect(host.querySelector(".sg-found-top img")?.getAttribute("src")).toBe(logo);
  });
  it("words that match nothing say so and ask for a mint or 0x address", async () => {
    await mount([alpha, sepolia]);
    await type("zzzz");
    await until(() => text().includes("No match. Paste a mint or 0x address."));
    expect(host.querySelector(".sg-pane")).toBeNull();
  });
  it("a Clear in the box puts the list back", async () => {
    await mount([alpha, sepolia]);
    await type("zzzz");
    await until(() => text().includes("No match."));
    await click(host.querySelector('button[aria-label="Clear"]'));
    expect(box().value).toBe("");
    await until(() => symbols().length === 7);
  });
  it("a pasted 0x address of the Rome copy opens its card at once, under a heading that names the token and the chain", async () => {
    await mount([alpha, sepolia]);
    await type(addrOf(2));
    await until(() => paneText().includes("Make it bridgeable to Solana"));
    expect(heads()).toEqual(["LINK on Rome Alpha"]);
    expect(host.querySelector('.sg-trow.picked')).toBeTruthy();
    expect(host.querySelector('button[aria-label="Clear"]')).toBeTruthy();
  });
  it("a pasted address of a token on its home chain opens its Rome copy when a Rome chain has one", async () => {
    stub.copyFor = { [originOf(1)]: { romeNetworkId: ROME_NET, address: addrOf(2) } };
    await mount([alpha, sepolia]);
    await type(originOf(1));
    await until(() => paneText().includes("Make it bridgeable to Solana"));
    expect(urls.some((u) => u.startsWith("/v1/tokens/info?network=0"))).toBe(true);
    expect(urls.some((u) => u.startsWith(`/v1/rome/copy?originNetwork=0&originToken=${originOf(1)}`))).toBe(true);
  });
  it("a pasted address of a token not on Rome yet says Not yet, and the button bridges it to the Rome chain", async () => {
    const calls: unknown[][] = [];
    await mount([alpha, sepolia], { onBridgeFrom: (...a: unknown[]) => { calls.push(a); } });
    await type(originOf(1));
    await until(() => paneText().includes("Not yet"));
    expect(paneText()).toContain("On Rome Alpha");
    expect(paneText()).toContain("LINK");
    expect(paneText()).toContain("on Ethereum Sepolia");
    await click(byText("button", "Bridge LINK to Rome Alpha"));
    expect(calls).toHaveLength(1);
    expect(calls[0]![0]).toMatchObject({ found: { address: originOf(1), symbol: "LINK", name: "Chainlink", decimals: 18 }, chain: { networkId: 0 }, origin: { network: 0, token: originOf(1) } });
    expect(calls[0]![1]).toBe(ROME_NET);
  });
  it("a pasted address of a token not on Rome yet shows the setup card directly when the API answers steps with no copy (no first claim), asked by the origin", async () => {
    stub.originSteps = "offer";
    const calls: unknown[][] = [];
    await mount([alpha, sepolia], { onBridgeFrom: (...a: unknown[]) => { calls.push(a); } });
    await type(originOf(1));
    await until(() => paneText().includes("Make it bridgeable to Solana"));
    expect(urls.some((u) => u.startsWith(`/v1/setup/steps?originNetwork=0&originToken=${originOf(1)}&wallet=evm`) && u.endsWith(`&from=${EVM}`))).toBe(true);
    for (const part of ["LINK", "Chainlink", "In Solana wallets", "MetaMask · 0x5667…e597"]) expect(paneText()).toContain(part);
    expect(byText("button", "Bridge LINK to Rome Alpha")).toBeFalsy();
    expect(paneText()).not.toContain("Not yet");
    expect(calls).toHaveLength(0);
  });
  it.each([["not_claimed"], ["no_values"], [undefined]] as const)("a token not on Rome yet keeps the bridge-first card where the API says %s (not claimed, or no values with the setup switch off, or it cannot be asked)", async (answer) => {
    stub.originSteps = answer;
    await mount([alpha, sepolia]);
    await type(originOf(1));
    await until(() => paneText().includes("Not yet"));
    expect(paneText()).not.toContain("Make it bridgeable to Solana");
    expect(byText("button", "Bridge LINK to Rome Alpha")).toBeTruthy();
  });
  it("a pasted address that is no token anywhere says so", async () => {
    await mount([alpha, sepolia]);
    await type(originOf(9));
    await until(() => text().includes("No token found at that address."));
  });
  it("a pasted Solana mint opens today's card with its cost and the paying wallet, and the button names where it goes", async () => {
    const started: unknown[] = [];
    await mount([alpha, sepolia], { wallets: { evm: null, solana: SOL }, add: { start: (i: unknown) => { started.push(i); } } });
    await type(SOL_MINT);
    await until(() => paneText().includes("Add USDT to Solgate"));
    for (const part of ["USDT", "Tether", "Decimals", "6", "Supply", "Mint authority", "Freeze authority", "Cost", "≈ 0.04 SOL", "Paid with", "Phantom · BsdL…YxMX"]) expect(paneText()).toContain(part);
    // The card does not count signatures: a new mint is the wrapper factory's add and then the book's record (two), a recorded one has fewer, and the page knows which only when the API builds the steps. The signing label says "Step n of m".
    expect(paneText()).not.toMatch(/\d signatures?/);
    await click(byText("button", "Add USDT to Solgate"));
    expect(started).toEqual([{ mint: SOL_MINT }]);
  });
  it("a pasted mint not on the verified list says Unverified, and Not the verified USDT when its symbol copies a verified token's", async () => {
    const real = { address: "0x00000000000000000000000000000000000000b1", mint: "RealUsdtMint".padEnd(32, "x"), symbol: "USDT", name: "Tether", decimals: 6, addedBy: "rome", verified: true } as TokenEntry;
    const withReal = (t: TokenEntry): TokenEntry[] => [...listedTokens, t];
    await mount([alpha, sepolia], { wallets: { evm: null, solana: SOL }, tokens: withReal(real) });
    await type(SOL_MINT);
    await until(() => paneText().includes("Add USDT to Solgate"));
    expect(paneText()).toContain("Unverified");
    expect(paneText()).toContain("Not the verified USDT.");
  });
  it("a pasted mint whose symbol copies no verified token says Unverified only", async () => {
    await mount([alpha, sepolia], { wallets: { evm: null, solana: SOL } });
    await type(SOL_MINT);
    await until(() => paneText().includes("Add USDT to Solgate"));
    expect(paneText()).toContain("Unverified");
    expect(paneText()).not.toContain("Not the verified");
  });
  it("a mint with no wallet connected asks to connect one", async () => {
    const { add } = await mount([alpha, sepolia], { wallets: { evm: null, solana: null } });
    await type(SOL_MINT);
    await until(() => paneText().includes("Connect a Solana wallet"));
    await click(byText("button", "Connect a Solana wallet"));
    expect(add.connect).toHaveBeenCalled();
  });
  it("a mint an EVM wallet adds says no SOL figure it cannot know", async () => {
    await mount([alpha, sepolia], { wallets: { evm: EVM, solana: null } });
    await type(SOL_MINT);
    await until(() => paneText().includes("Add USDT to Solgate"));
    expect(paneText()).not.toContain("SOL");
    expect(paneText()).toContain("MetaMask · 0x5667…e597");
  });
  it("a mint that cannot be bridged says why", async () => {
    stub.mintFacts = { [SOL_MINT]: { mint: SOL_MINT, status: "refused", reason: "non_transferable", addedBy: null, token: null, add: null, tokenProgram: "token-2022", decimals: 6, supply: "1", mintAuthority: null, freezeAuthority: null, extensions: { permanentDelegate: null, transferFee: null, transferHook: null, nonTransferable: true }, name: "NT", symbol: "NT" } };
    await mount([alpha, sepolia]);
    await type(SOL_MINT);
    await until(() => /cannot move between wallets/.test(paneText()));
  });
});

describe("the setup, from the card to Done", () => {
  const FACTORY_ABI = parseAbi(["function begin(uint32, address, string, string, uint8, bytes32) payable returns (address)", "function beginFromSolana(uint32, address, string, string, uint8, bytes32, bytes32, uint64) returns (address)", "function metadata(uint32, address) returns (address)", "function finish(uint32, address) returns (address)"]);
  type Stage = "eligible" | "pending" | "made" | "set_up";
  const listedOnSolgate = { address: addrOf(2), adapter: ADAPTER, mint: SOL_MINT, symbol: "LINK", name: "Chainlink", decimals: 18, addedBy: "user", originNetwork: 0, originToken: originOf(2) } as TokenEntry;
  const world = (start: Stage) => {
    const w = { stage: start, calls: [] as string[] };
    const base = globalThis.fetch as unknown as (u: string, i?: RequestInit) => Promise<unknown>;
    vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(String(input), "http://x");
      if (u.pathname === "/v1/tokens") return json({ tokens: w.stage === "set_up" ? [listedOnSolgate] : [] });
      if (u.pathname === "/v1/setup/steps" && u.searchParams.get("romeToken")!.toLowerCase() === addrOf(2).toLowerCase() && w.stage !== "eligible") {
        const wallet = u.searchParams.get("wallet");
        const all = (wallet === "solana" ? solanaShown : evmShown);
        const left = all.open ? all.steps.filter((s) => (w.stage === "pending" ? s.id !== "begin" : w.stage === "made" ? s.id === "finish" : false)) : [];
        return json({ ...all, state: w.stage === "set_up" ? "set_up" : "pending", adapter: ADAPTER, steps: left, romeNetwork: ROME_NET, romeToken: addrOf(2), meta: { name: "Chainlink", symbol: "LINK", decimals: 18 }, origin: { network: 0, token: originOf(2) } });
      }
      return base(input, init);
    }));
    const signStep = async (step: StepView) => {
      const fn = decodeFunctionData({ abi: FACTORY_ABI, data: step.data as Hex }).functionName;
      w.calls.push(fn);
      w.stage = fn === "begin" || fn === "beginFromSolana" ? "pending" : fn === "metadata" ? "made" : "set_up";
      return "0xhash";
    };
    return { w, sign: signers({ evmTx: vi.fn(signStep), romeCall: vi.fn(signStep) }) };
  };
  /** The current step's own button: the wallet is asked only after this press. */
  const signButton = () => [...host.querySelectorAll("button")].find((b) => /^Sign in /.test(b.textContent ?? "") && !b.disabled);
  const pressStep = async () => { await until(() => signButton() !== undefined); await click(signButton()); };
  const open = async (r: RomeAccess, wallets?: { evm: string | null; solana: string | null }) => {
    await mount([alpha, sepolia], { access: r, ...(wallets && { wallets }) });
    await click([...host.querySelectorAll('.sg-trow')].find((e) => e.querySelector("b")?.firstChild?.textContent === "LINK"));
    await until(() => paneText().includes("Make it bridgeable to Solana"));
  };

  it("an EVM wallet pays: begin, the name, the bridge path, in three rows with no stop for a logo, then Done, and Send hands the listed token and the Rome chain to the bridge", async () => {
    const { w, sign } = world("eligible");
    const sent: [TokenEntry, number][] = [];
    await open({ ...access([alpha, sepolia], { signers: sign }), onSendToken: (t, n) => { sent.push([t, n]); } });
    await click(byText("button", "Make it bridgeable to Solana"));
    // The steps are numbered, and nothing is signed before the press of each step's own button.
    await until(() => text().includes("Step 1 of 3: Begin"));
    expect(text()).toContain("Step 2 of 3: Name it");
    expect(text()).toContain("Step 3 of 3: Finish");
    await until(() => signButton() !== undefined);
    expect(w.calls).toEqual([]);
    await pressStep();
    await until(() => w.calls.length === 1 && signButton() !== undefined);
    expect(w.calls).toEqual(["begin"]);
    await pressStep();
    await until(() => w.calls.length === 2 && signButton() !== undefined);
    expect(w.calls).toEqual(["begin", "metadata"]);
    await pressStep();
    await until(() => text().includes("Chainlink (Rome) is on Solana."));
    expect(w.calls).toEqual(["begin", "metadata", "finish"]);
    expect(sign.evmTx).toHaveBeenCalledWith(expect.objectContaining({ id: "setup-begin", to: FACTORY, value: "10000000000000000", networkId: ROME_NET }));
    expect(text()).not.toContain("Skip");
    expect(text()).toContain("LINK sent to a Solana wallet now arrives as Chainlink (Rome), for everyone.");
    await until(() => !(byText("button", "Send LINK to Solana") as HTMLButtonElement | undefined)?.disabled);
    await click(byText("button", "Send LINK to Solana"));
    expect(sent).toEqual([[listedOnSolgate, ROME_NET]]);
  });
  it("Done's other button goes back to the list, with the token just set up among My tokens only, not in the list of tokens to set up", async () => {
    const { sign } = world("eligible");
    await open(access([alpha, sepolia], { signers: sign }));
    await click(byText("button", "Make it bridgeable to Solana"));
    for (let i = 0; i < 3; i++) await pressStep();
    await until(() => text().includes("is on Solana."));
    await click(byText("button", "Add another token"));
    const mineShelf = host.querySelector('[role="group"][aria-label="Set up"]');
    expect(mineShelf?.textContent).toContain("LINK");
    expect(mineShelf?.textContent).toContain("Set up");
    const others = [...host.querySelectorAll('[role="group"][aria-label="Tokens"] .sg-trow b')].map((b) => b.firstChild?.textContent);
    expect(others).not.toContain("LINK");
    expect(symbols()).toContain("ORB");
    expect(text()).not.toContain("Making it bridgeable.");
  });
  it("a Solana wallet pays: the first call is beginFromSolana through the Solana path, then Solgate finishes with nothing to sign, and the name is the wallet's", async () => {
    const { w, sign } = world("eligible");
    await open(access([alpha, sepolia], { signers: sign }), { evm: null, solana: SOL });
    await click(byText("button", "Make it bridgeable to Solana"));
    await pressStep();
    await until(() => w.calls.length === 1);
    await until(() => text().includes("Solgate does this. Nothing to sign. A few minutes"));
    expect(sign.evmTx).not.toHaveBeenCalled();
    expect(sign.romeCall).toHaveBeenCalledWith(expect.objectContaining({ id: "setup-begin", kind: "rome-call-from-solana", to: FACTORY, value: "0", networkId: ROME_NET }));
    expect(w.calls).toEqual(["beginFromSolana"]);
    expect(text()).toContain("Step 3 of 3: Name it");
  });
  it("closing the progress goes back to the list", async () => {
    const { sign } = world("eligible");
    (sign.evmTx as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise(() => {}));
    await open(access([alpha, sepolia], { signers: sign }));
    await click(byText("button", "Make it bridgeable to Solana"));
    await until(() => text().includes("Making it bridgeable."));
    await click(host.querySelector('button[aria-label="Close"]'));
    expect(text()).not.toContain("Making it bridgeable.");
  });
});

describe("Your setups: a setup begun and not finished is never lost", () => {
  const mineOf = (i: number, left = ["metadata", "finish"]) => ({ romeNetwork: ROME_NET, romeToken: addrOf(i), origin: { network: 0, token: originOf(i) }, name: NAMES[SYMS[i - 1]!], symbol: SYMS[i - 1]!, decimals: 18, state: "pending", left });
  const signButton = () => [...host.querySelectorAll("button")].find((b) => /^Sign in /.test(b.textContent ?? "") && !b.disabled);
  const world = () => {
    const calls: string[] = [];
    const evmTx = vi.fn(async (step: StepView) => { calls.push(step.id); return "0xhash"; });
    return { calls, evmTx, sign: signers({ evmTx }) };
  };

  it("lists the wallets' unfinished setups on top, asked for the wallets connected on the page (the bridge page's own), each token once", async () => {
    stub.mine = { [EVM]: [mineOf(2)] };
    stub.begun = [2];
    await mount([alpha, sepolia]);
    await until(() => heads().includes("Your setups"));
    expect(heads()[0]).toBe("Your setups");
    expect(urls).toContain(`/v1/setup/mine?wallet=${EVM}`);
    expect(symbols().filter((x) => x === "LINK")).toHaveLength(1);
    expect(host.querySelector('[role="group"][aria-label="Your setups"]')?.textContent).toContain("Setup begun");
  });
  it("says Name left on a setup that is finished and has only its name left", async () => {
    stub.mine = { [EVM]: [{ ...mineOf(2, ["finish"]), state: "set_up" }] };
    stub.begun = [2];
    await mount([alpha, sepolia]);
    await until(() => heads().includes("Your setups"));
    const shelf = host.querySelector('[role="group"][aria-label="Your setups"]')?.textContent ?? "";
    expect(shelf).toContain("Name left");
    expect(shelf).not.toContain("Setup begun");
  });
  it("leaves another of Your setups alone while a setup is open: the tap changes nothing and asks for nothing", async () => {
    stub.mine = { [EVM]: [mineOf(2), mineOf(3)] };
    stub.begun = [2, 3];
    await mount([alpha, sepolia]);
    await until(() => heads().includes("Your setups"));
    const rowsOf = () => [...host.querySelectorAll('[aria-label="Your setups"] .sg-trow')];
    await click(rowsOf()[0]);
    await until(() => paneText().includes("Making it bridgeable."));
    const before = urls.length;
    await click(rowsOf()[1]);
    await new Promise((r) => setTimeout(r, 40));
    expect(urls.slice(before).some((u) => u.startsWith("/v1/setup/steps"))).toBe(false);
    expect(urls.some((u) => u.startsWith("/v1/setup/steps") && u.includes(`romeToken=${addrOf(3)}`))).toBe(false);
  });
  it("asks for both connected wallets, and a wallet that answers nothing or fails shows no setups", async () => {
    stub.mine = { [SOL]: [mineOf(3, [])] };
    await mount([alpha, sepolia], { wallets: { evm: EVM, solana: SOL } });
    await until(() => urls.includes(`/v1/setup/mine?wallet=${SOL}`));
    expect(urls).toContain(`/v1/setup/mine?wallet=${EVM}`);
    await until(() => heads().includes("Your setups"));
    expect(host.querySelector('[role="group"][aria-label="Your setups"]')?.textContent).toContain("ORB");
  });
  it("shows none with no wallet connected, and none while words are searched", async () => {
    stub.mine = { [EVM]: [mineOf(2)] };
    await mount([alpha, sepolia], { wallets: { evm: null, solana: null } });
    expect(urls.some((u) => u.startsWith("/v1/setup/mine"))).toBe(false);
    expect(heads()).not.toContain("Your setups");
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount([alpha, sepolia]);
    await until(() => heads().includes("Your setups"));
    await type("dai");
    await until(() => !heads().includes("Your setups"));
  });
  const doneOf = (i: number) => ({ ...mineOf(i, []), state: "set_up", adapter: ADAPTER });
  const myTokens = () => host.querySelector('[role="group"][aria-label="My tokens"]');
  const doneShelf = () => host.querySelector('[role="group"][aria-label="Set up"]');
  const bridgeButton = () => [...(doneShelf()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Bridge") as HTMLButtonElement | undefined;
  const pageList = (i: number) => ({ address: addrOf(i), adapter: ADAPTER, mint: SOL_MINT, symbol: SYMS[i - 1]!, name: NAMES[SYMS[i - 1]!], decimals: 18, addedBy: "user", originNetwork: 0, originToken: originOf(i) }) as TokenEntry;

  it("shows My tokens with both lists: the setups still to finish, and the tokens set up with their state and a Bridge", async () => {
    stub.mine = { [EVM]: [mineOf(2), doneOf(3)] };
    stub.begun = [2];
    await mount([alpha, sepolia]);
    await until(() => doneShelf() !== null);
    expect(myTokens()?.textContent).toContain("My tokens");
    expect(myTokens()?.querySelector('[aria-label="Your setups"]')?.textContent).toContain("Setup begun");
    expect(doneShelf()?.textContent).toContain("ORB");
    expect(doneShelf()?.textContent).toContain("Set up");
    expect(doneShelf()?.textContent).not.toContain("Name left");
    expect(bridgeButton()).toBeTruthy();
    // A token that is the person's own is on its own shelf only.
    expect([...host.querySelectorAll('[role="group"][aria-label="Tokens"] .sg-trow b')].map((b) => b.firstChild?.textContent)).not.toContain("ORB");
  });
  it("picking a token the wallet set up that has no logo offers the logo: pick the image, then Add logo (the card is read for the wallet that began it)", async () => {
    stub.mine = { [EVM]: [doneOf(3)] };
    stub.setUp = [3];
    await mount([alpha, sepolia]);
    await until(() => doneShelf() !== null);
    await click(doneShelf()!.querySelector('.sg-trow'));
    await until(() => paneText().includes("Add image"));
    expect(paneText()).toContain("is already set up");
    expect(paneText()).toContain("Pick the image, then press Add logo.");
    expect(urls.some((u) => u.startsWith("/v1/setup/steps") && u.includes("wallet=evm"))).toBe(true);
  });
  it("with both wallets connected, a token the Solana wallet set up is read for the Solana wallet and offers the logo", async () => {
    stub.mine = { [SOL]: [doneOf(3)] };
    stub.setUp = [3];
    await mount([alpha, sepolia], { wallets: { evm: EVM, solana: SOL } });
    await until(() => doneShelf() !== null);
    urls.length = 0;
    await click(doneShelf()!.querySelector('.sg-trow'));
    await until(() => paneText().includes("Add image"));
    expect(paneText()).toContain("is already set up");
    expect(urls.some((u) => u.startsWith("/v1/setup/steps") && u.includes("wallet=solana"))).toBe(true);
  });
  it("with both wallets connected and the lane switched back to the EVM wallet by hand, a token the Solana wallet set up offers no logo", async () => {
    stub.mine = { [SOL]: [doneOf(3)] };
    stub.setUp = [3];
    await mount([alpha, sepolia], { wallets: { evm: EVM, solana: SOL } });
    await until(() => doneShelf() !== null);
    // The payer is switched to the EVM wallet by hand on another token, then the finished token is looked up by its address: no row tap chooses the wallet for it.
    await click([...host.querySelectorAll('.sg-trow')].find((e) => e.querySelector("b")?.firstChild?.textContent === "LINK"));
    await until(() => paneText().includes("Phantom") && paneText().includes("MetaMask"));
    await click(host.querySelector('.sg-pay .sg-payopt:nth-of-type(1)'));
    urls.length = 0;
    await type(addrOf(3));
    await until(() => paneText().includes("is already set up"));
    expect(urls.some((u) => u.startsWith("/v1/setup/steps") && u.includes("wallet=evm"))).toBe(true);
    await flush();
    expect(paneText()).not.toContain("Add image");
  });
  it("offers no logo when the token has one, or when the connected wallet did not begin the setup", async () => {
    stub.mine = { [EVM]: [doneOf(3)] };
    stub.setUp = [3];
    stub.hasLogo = true;
    await mount([alpha, sepolia]);
    await until(() => doneShelf() !== null);
    await click(doneShelf()!.querySelector('.sg-trow'));
    await until(() => paneText().includes("is already set up"));
    await flush();
    expect(paneText()).not.toContain("Add image");
    await act(async () => root.unmount());
    root = createRoot(host);
    stub.hasLogo = false;
    stub.mine = {};
    await mount([alpha, sepolia]);
    await type(addrOf(3));
    await until(() => paneText().includes("is already set up"));
    await flush();
    expect(paneText()).not.toContain("Add image");
  });
  it("Bridge opens the bridge page on the token as Solgate lists it, from the page's own list, and picks nothing here", async () => {
    stub.mine = { [EVM]: [doneOf(3)] };
    const sent: unknown[] = [];
    const tokens: Array<TokenEntry> = [...listedTokens, pageList(3)];
    await mount([alpha, sepolia], { tokens, access: access([alpha, sepolia], { tokens, onSendToken: (t, n) => sent.push([t, n]) }) });
    await until(() => bridgeButton() !== undefined);
    await click(bridgeButton());
    expect(sent).toEqual([[pageList(3), ROME_NET]]);
    expect(urls.some((u) => u.startsWith("/v1/setup/steps"))).toBe(false);
  });
  it("a pasted token that is already set up says so and offers Bridge with it: the Bridge card opens on the token as Solgate lists it", async () => {
    stub.setUp = [3];
    const sent: unknown[] = [];
    const tokens: Array<TokenEntry> = [...listedTokens, pageList(3)];
    await mount([alpha, sepolia], { tokens, access: access([alpha, sepolia], { tokens, onSendToken: (t, n) => sent.push([t, n]) }) });
    await type(addrOf(3));
    await until(() => paneText().includes("is already set up"));
    const bridge = [...host.querySelectorAll(".sg-pane button")].find((b) => b.textContent?.startsWith("Bridge ")) as HTMLButtonElement | undefined;
    expect(bridge?.textContent).toMatch(/^Bridge .+ →$/);
    await click(bridge);
    expect(sent).toEqual([[pageList(3), ROME_NET]]);
  });
  it("a token whose only form is a legacy row stays in My tokens as 'Legacy: exit only', and Bridge hands over that legacy row", async () => {
    stub.mine = { [EVM]: [doneOf(3)] };
    const sent: unknown[] = [];
    const old = { ...pageList(3), legacy: true } as TokenEntry;
    const tokens: Array<TokenEntry> = [...listedTokens, old];
    await mount([alpha, sepolia], { tokens, access: access([alpha, sepolia], { tokens, onSendToken: (t, n) => sent.push([t, n]) }) });
    await until(() => bridgeButton() !== undefined);
    expect([...(doneShelf()?.querySelectorAll(".sg-tag") ?? [])].map((e) => e.textContent)).toEqual(["Legacy: exit only"]);
    await click(bridgeButton());
    expect(sent).toEqual([[old, ROME_NET]]);
  });
  it("Bridge asks the API for the token when the page's list does not hold it yet, and says so when it is still not there", async () => {
    stub.mine = { [EVM]: [doneOf(3)] };
    const sent: unknown[] = [];
    await mount([alpha, sepolia], { access: access([alpha, sepolia], { onSendToken: (t, n) => sent.push([t, n]) }) });
    await until(() => bridgeButton() !== undefined);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      await act(async () => { bridgeButton()!.click(); });
      for (let i = 0; i < 6; i++) await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    } finally {
      vi.useRealTimers();
    }
    await until(() => text().includes("not on Solgate's list yet"));
    expect(urls).toContain(`/v1/balances?token=${ADAPTER}`);
    expect(sent).toEqual([]);
  });
  it("opens a picked setup on its next step with no card in between, and signs nothing until the step's button is pressed", async () => {
    stub.mine = { [EVM]: [mineOf(2)] };
    stub.begun = [2];
    const { calls, evmTx, sign } = world();
    await mount([alpha, sepolia], { access: access([alpha, sepolia], { signers: sign }) });
    await until(() => heads().includes("Your setups"));
    await click(host.querySelector('[aria-label="Your setups"] .sg-trow'));
    await until(() => paneText().includes("Making it bridgeable."));
    expect(paneText()).toContain("Step 1 of 3: Begin");
    expect(paneText()).toContain("2 of 3");
    expect(paneText()).not.toContain("Make it bridgeable to Solana");
    await until(() => signButton() !== undefined);
    await new Promise((r) => setTimeout(r, 40));
    expect(evmTx).not.toHaveBeenCalled();
    await click(signButton());
    await until(() => calls.length === 1);
    expect(calls).toEqual(["setup-metadata"]);
  });
  const noCopyOf = (left = ["metadata", "finish"]) => ({ ...mineOf(2, left), romeToken: copyOf(ROME_NET * 100 + 90), noCopy: true });
  it("picks a no-copy setup by its origin and resumes it there: steps asked by the origin, never by the Rome address, and the next step opens", async () => {
    stub.mine = { [EVM]: [noCopyOf()] };
    stub.originSteps = "pending";
    const { calls, evmTx, sign } = world();
    await mount([alpha, sepolia], { access: access([alpha, sepolia], { signers: sign }) });
    await until(() => heads().includes("Your setups"));
    await click(host.querySelector('[aria-label="Your setups"] .sg-trow'));
    await until(() => paneText().includes("Making it bridgeable."));
    expect(urls.some((u) => u.startsWith(`/v1/setup/steps?originNetwork=0&originToken=${originOf(2)}&wallet=evm`))).toBe(true);
    expect(urls.some((u) => u.startsWith("/v1/setup/steps?romeNetwork="))).toBe(false);
    await until(() => signButton() !== undefined);
    await click(signButton());
    await until(() => calls.length === 1);
    expect(evmTx).toHaveBeenCalledTimes(1);
  });
  it("picking a no-copy setup whose answer by origin carries no Rome token (the setup switch off, an older API) never blanks the page", async () => {
    stub.mine = { [EVM]: [noCopyOf()] };
    stub.originSteps = "no_values";
    await mount([alpha, sepolia]);
    await until(() => heads().includes("Your setups"));
    await click(host.querySelector('[aria-label="Your setups"] .sg-trow'));
    await until(() => urls.some((u) => u.startsWith("/v1/setup/steps?originNetwork=0")));
    await new Promise((r) => setTimeout(r, 40));
    expect(heads()).toContain("Your setups");
    expect(host.querySelector('[aria-label="Your setups"]')?.textContent).toContain("LINK");
  });
  it("opens a Solana wallet's setup as that wallet's: the steps are asked for a Solana wallet, and its answer decides", async () => {
    stub.mine = { [SOL]: [mineOf(3)] };
    stub.begun = [3];
    await mount([alpha, sepolia], { wallets: { evm: null, solana: SOL } });
    await until(() => heads().includes("Your setups"));
    await click(host.querySelector('[aria-label="Your setups"] .sg-trow'));
    await until(() => paneText().includes("Making it bridgeable."));
    expect(urls.some((u) => u.includes("wallet=solana") && u.includes(`romeToken=${addrOf(3)}`))).toBe(true);
    expect(paneText()).toContain("Step 2 of 3: Finish");
  });
  it("says what a Solana wallet's begun setup needs when only an EVM wallet can carry it on: no steps, a plain line", async () => {
    stub.mine = { [SOL]: [mineOf(3, [])] };
    stub.solanaNeedsEvm = true;
    await mount([alpha, sepolia], { wallets: { evm: null, solana: SOL } });
    await until(() => heads().includes("Your setups"));
    await click(host.querySelector('[aria-label="Your setups"] .sg-trow'));
    await until(() => paneText().includes("Connect an EVM wallet"));
    expect(paneText()).not.toContain("Making it bridgeable.");
  });
});

describe("My tokens in pages (listPaging)", () => {
  const setupOf = (i: number, over: Record<string, unknown> = {}) => ({ romeNetwork: ROME_NET, romeToken: copyOf(9000 + i), origin: { network: 0, token: originOf(9000 + i) }, name: `Setup ${i}`, symbol: `S${i}`, decimals: 18, state: "set_up", left: [], adapter: ADAPTER, ...over });
  const pages = (count: number) => Array.from({ length: Math.ceil(count / 10) }, (_, p) => ({ setups: Array.from({ length: Math.min(10, count - p * 10) }, (_, k) => setupOf(count - p * 10 - k)), next: (p + 1) * 10 < count ? (p + 1) * 10 : null }));
  const doneShelf = () => host.querySelector('[role="group"][aria-label="Set up"]');
  const showMore = () => [...(host.querySelector('[role="group"][aria-label="My tokens"]')?.querySelectorAll("button") ?? [])].find((b) => /^(Show more|Loading)/.test(b.textContent ?? "")) as HTMLButtonElement | undefined;
  const shown = () => [...(doneShelf()?.querySelectorAll(".sg-trow b") ?? [])].map((b) => b.firstChild?.textContent);
  const on = (chains: ChainView[]) => access(chains, { listPaging: true });

  it("a wallet with 25 setups sees all of them, page by page: Show more asks by position and the button goes at the end", async () => {
    stub.minePages = { [EVM]: pages(25) };
    await mount([alpha, sepolia], { access: on([alpha, sepolia]) });
    await until(() => doneShelf() !== null);
    expect(shown()).toHaveLength(10);
    expect(urls).toContain(`/v1/setup/mine?wallet=${EVM}`);
    await click(showMore());
    await until(() => shown().length === 20);
    expect(urls).toContain(`/v1/setup/mine?wallet=${EVM}&after=10`);
    await click(showMore());
    await until(() => shown().length === 25);
    expect(urls).toContain(`/v1/setup/mine?wallet=${EVM}&after=20`);
    expect(showMore()).toBeUndefined();
    expect(shown()).toEqual(Array.from({ length: 25 }, (_, i) => `S${25 - i}`));
  });
  it("a wallet with 11 sees the 11th, and one with 10 or fewer has no button", async () => {
    stub.minePages = { [EVM]: pages(11) };
    await mount([alpha, sepolia], { access: on([alpha, sepolia]) });
    await until(() => showMore() !== undefined);
    await click(showMore());
    await until(() => shown().length === 11);
    expect(showMore()).toBeUndefined();
    await act(async () => root.unmount());
    root = createRoot(host);
    stub.minePages = { [EVM]: pages(10) };
    await mount([alpha, sepolia], { access: on([alpha, sepolia]) });
    await until(() => shown().length === 10);
    expect(showMore()).toBeUndefined();
  });
  it("an origin held on two pages shows once: the first setup stays", async () => {
    const twice = [{ setups: [setupOf(2)], next: 10 }, { setups: [setupOf(1), setupOf(2, { name: "Again", symbol: "AGAIN" })], next: null }];
    stub.minePages = { [EVM]: twice };
    await mount([alpha, sepolia], { access: on([alpha, sepolia]) });
    await until(() => showMore() !== undefined);
    await click(showMore());
    await until(() => shown().length === 2);
    expect(shown()).toEqual(["S2", "S1"]);
  });
  it("a page that fails keeps the rows, says so, and Try again reads that page", async () => {
    stub.minePages = { [EVM]: pages(15) };
    stub.minePageFails = 1;
    await mount([alpha, sepolia], { access: on([alpha, sepolia]) });
    await until(() => showMore() !== undefined);
    await click(showMore());
    await until(() => host.querySelector('[role="group"][aria-label="My tokens"] [role="alert"]') !== null);
    expect(shown()).toHaveLength(10);
    stub.minePageFails = undefined;
    await click([...host.querySelectorAll('[role="alert"] button')].find((b) => b.textContent === "Try again"));
    await until(() => shown().length === 15);
  });
  it("with listPaging off there is no button and no after, as it was", async () => {
    stub.mine = { [EVM]: Array.from({ length: 10 }, (_, i) => setupOf(i + 1)) };
    await mount([alpha, sepolia]);
    await until(() => doneShelf() !== null);
    expect(showMore()).toBeUndefined();
    expect(urls.some((u) => u.includes("after="))).toBe(false);
  });
});

describe("the page the bridge's card sent here, and several Rome chains", () => {
  it("opens on the token the card named, and says it has been used", async () => {
    const used = vi.fn();
    await mount([alpha, sepolia], { access: access([alpha, sepolia], { focus: { romeNetworkId: ROME_NET, address: addrOf(3) }, onFocusUsed: used }) });
    await until(() => paneText().includes("Make it bridgeable to Solana"));
    expect(urls.some((u) => u.includes(`romeToken=${addrOf(3)}`))).toBe(true);
    expect(used).toHaveBeenCalled();
  });
  it("opens with the address the Tokens tab sent in its box, checks it, and says it has been used", async () => {
    const used = vi.fn();
    await mount([alpha, sepolia], { prefill: addrOf(3), onPrefillUsed: used });
    expect(box().value).toBe(addrOf(3));
    await until(() => urls.some((u) => u.includes(`romeToken=${addrOf(3)}`)));
    expect(used).toHaveBeenCalled();
  });
  it("with two Rome chains offers the choice, and the second one's tokens and steps are asked by its own network id", async () => {
    await mount([alpha, beta, sepolia]);
    expect(text()).toContain("Rome chain");
    await click(byText("button", /Rome Beta/));
    expect(urls).toContain("/v1/rome/tokens?network=8&limit=50");
    await until(() => symbols().length === 7);
    await click(host.querySelector('.sg-trow'));
    expect(urls.some((u) => u.startsWith(`/v1/setup/steps?romeNetwork=8&romeToken=${addrOf(1, 8)}`))).toBe(true);
    await until(() => paneText().includes("Paid on Rome Beta") || paneText().includes("Make it bridgeable to Solana"));
  });
  it("has no choice of chain with one Rome chain", async () => {
    await mount([alpha, sepolia]);
    expect(text()).not.toContain("Rome chain");
  });
});
