// @vitest-environment jsdom
// The Messages page behind the existing messages switch (AGGLAYER_MESSAGES, no new switch): ON puts Messages in the More menu of the app's bar and the guide's bar and ?tab=messages opens the page;
// OFF has no entry and ?tab=messages is the Bridge. Also the address, the title and the switches answer.
import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeStateProvider, type BridgeStateValue } from "../app/BridgeState";
import { loadSwitches, type ChainView, type Switches } from "../app/api";
import { messagesNetworksOf, messagesOn, messagesScreensOn, messagesSolanaOn, shownTab, tabHref, tabOf, TAB_LINKS, TAB_TITLES } from "../app/tabUrl";
import { GuidePageView } from "../guide/GuidePage";
import { NewScreens } from "./NewScreens";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 },
];
const ready = (switches: Partial<Switches>): BridgeStateValue => ({ kind: "ready", switches: { outbound: true, inbound: true, ...switches } });
const props = (o: { tab?: string; bridge?: BridgeStateValue; onTab?: (t: string) => void } = {}) => ({
  tab: o.tab ?? "bridge", chains, ...Object.fromEntries([["tokens", []]]), loadFailed: false, bridge: o.bridge ?? ready({ messages: true }), wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: "", amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false, onTab: o.onTab ?? (() => {}), onDirection: () => {}, onRomeSide: () => {}, onOther: () => {}, onMint: () => {}, onAmount: () => {}, onAction: () => {},
}) as unknown as ComponentProps<typeof NewScreens>;

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ items: [], next: null })))); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const openMore = async () => { await act(async () => host.querySelector<HTMLButtonElement>(".sg-moretab > button")!.click()); };
const lines = () => [...host.querySelectorAll<HTMLElement>('.sg-moretab [role="menuitem"]')].map((e) => e.textContent);

describe("the switch ON", () => {
  it("puts Messages in the bar's More menu, between the pages and Add a token, and a click opens the tab", async () => {
    const seen: string[] = [];
    await act(async () => root.render(<NewScreens {...props({ onTab: (t) => seen.push(t) })} />));
    await openMore();
    expect(lines()).toEqual(["Messages", "Add a token"]);
    await act(async () => host.querySelectorAll<HTMLElement>('.sg-moretab [role="menuitem"]')[0]!.click());
    expect(seen).toEqual(["messages"]);
  });
  it("lists Tokens, Messages and Add a token when the Tokens page is on too", async () => {
    await act(async () => root.render(<NewScreens {...props({ bridge: ready({ messages: true, tokensPage: true }) })} />));
    await openMore();
    expect(lines()).toEqual(["Tokens", "Messages", "Add a token"]);
  });
  it("shows the page on ?tab=messages, with More the current tab", async () => {
    await act(async () => root.render(<NewScreens {...props({ tab: "messages" })} />));
    expect(host.querySelector("h1")?.textContent).toBe("Messages.");
    expect(host.querySelector(".sg-moretab > button")?.getAttribute("aria-current")).toBe("page");
  });
  it("waits while the switches are read: the tab is held, and no entry in the menu yet", async () => {
    await act(async () => root.render(<NewScreens {...props({ tab: "messages", bridge: { kind: "loading" } })} />));
    expect(host.querySelector("[role=status]")?.textContent).toBe("Loading…");
    expect(host.querySelector("section[aria-label=Messages]")?.getAttribute("aria-busy")).toBe("true");
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    await openMore();
    expect(lines()).toEqual(["Add a token"]);
  });
});

describe("the switch OFF", () => {
  it("has no Messages entry, and ?tab=messages is the Bridge, with the switch off or the switches unreadable", async () => {
    for (const bridge of [ready({}), { kind: "failed" } as const]) {
      await act(async () => root.render(<NewScreens {...props({ tab: "messages", bridge })} />));
      expect(host.querySelector("h1")?.textContent, bridge.kind).not.toBe("Messages.");
      expect(host.querySelector(".sg-moretab > button")?.getAttribute("aria-current"), bridge.kind).toBeNull();
      await openMore();
      expect(lines(), bridge.kind).toEqual(["Add a token"]);
      await openMore();
    }
  });
  it("counts only a switch that says true, and holds the tab only while the switches load", () => {
    expect(messagesOn(ready({ messages: true }))).toBe(true);
    expect(messagesOn(ready({}))).toBe(false);
    expect(messagesOn({ kind: "loading" })).toBe(false);
    expect(messagesOn({ kind: "failed" })).toBe(false);
    expect(shownTab("messages", ready({}))).toBe("bridge");
    expect(shownTab("messages", { kind: "failed" })).toBe("bridge");
    expect(shownTab("messages", { kind: "loading" })).toBe("messages");
    expect(shownTab("messages", ready({ messages: true }))).toBe("messages");
    expect(shownTab("tokens", ready({ messages: true }))).toBe("bridge");
    for (const t of ["claim", "activity", "add", "bridge"] as const) expect(shownTab(t, ready({}))).toBe(t);
  });
});

describe("the switches answer", () => {
  const answer = (body: object) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  it("reads messages only when it is exactly true", async () => {
    expect((await loadSwitches(answer({ outbound: true, inbound: true, messages: true }))).messages).toBe(true);
    for (const v of [false, "true", 1, null]) expect((await loadSwitches(answer({ outbound: true, inbound: true, messages: v }))).messages, String(v)).toBeUndefined();
    expect((await loadSwitches(answer({ outbound: true, inbound: true }))).messages).toBeUndefined();
  });
});

describe("the Solana-wallet switch (messagesSolanaWallet)", () => {
  const answer = (body: object) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  it("is read only when it is exactly true, and counts only with the messages switch on", async () => {
    expect((await loadSwitches(answer({ outbound: true, inbound: true, messagesSolanaWallet: true }))).messagesSolanaWallet).toBe(true);
    for (const v of [false, "true", 1, null]) expect((await loadSwitches(answer({ outbound: true, inbound: true, messagesSolanaWallet: v }))).messagesSolanaWallet, String(v)).toBeUndefined();
    expect(messagesSolanaOn(ready({ messages: true, messagesSolanaWallet: true }))).toBe(true);
    expect(messagesSolanaOn(ready({ messages: true }))).toBe(false);
    expect(messagesSolanaOn(ready({ messagesSolanaWallet: true }))).toBe(false);
    expect(messagesSolanaOn({ kind: "loading" })).toBe(false);
    expect(messagesSolanaOn({ kind: "failed" })).toBe(false);
  });
  it("reaches the page: a Solana wallet alone sends out of Rome with the switch on, and is told it needs an EVM wallet with it off", async () => {
    const signers = { evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn() };
    for (const on of [true, false]) {
      const bridge = ready(on ? { messages: true, messagesSolanaWallet: true, messagesNetworks: [0] } : { messages: true, messagesNetworks: [0] });
      await act(async () => root.render(<NewScreens {...props({ tab: "messages", bridge })} {...({ wallets: { evm: null, solana: "SolW" }, signers } as object)} />));
      const from = host.querySelector<HTMLSelectElement>("form.sg-msg-send select")!;
      await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(from, "7"); from.dispatchEvent(new Event("change", { bubbles: true })); });
      expect(host.querySelector("form.sg-msg-send")?.textContent?.includes("needs an EVM wallet"), String(on)).toBe(!on);
    }
  });
});

describe("the networks the send form may offer (messagesNetworks)", () => {
  const answer = (body: object) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
  it("is read as a list of whole network ids and counts only with the messages switch on", async () => {
    expect((await loadSwitches(answer({ outbound: true, inbound: true, messagesNetworks: [0, 37] }))).messagesNetworks).toEqual([0, 37]);
    expect((await loadSwitches(answer({ outbound: true, inbound: true, messagesNetworks: [0, "x", -1, 1.5, null, 37] }))).messagesNetworks).toEqual([0, 37]);
    for (const v of [[], "0", 0, null, {}]) expect((await loadSwitches(answer({ outbound: true, inbound: true, messagesNetworks: v }))).messagesNetworks, JSON.stringify(v)).toBeUndefined();
    expect(messagesNetworksOf(ready({ messages: true, messagesNetworks: [0] }))).toEqual([0]);
    expect(messagesNetworksOf(ready({ messagesNetworks: [0] }))).toEqual([]);
    expect(messagesNetworksOf(ready({ messages: true }))).toEqual([]);
    expect(messagesNetworksOf({ kind: "loading" })).toEqual([]);
  });
  it("reaches the page: without it the page has no send form", async () => {
    const signers = { evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn() };
    await act(async () => root.render(<NewScreens {...props({ tab: "messages", bridge: ready({ messages: true }) })} {...({ wallets: { evm: null, solana: "SolW" }, signers } as object)} />));
    expect(host.querySelector("form.sg-msg-send")).toBeNull();
    await act(async () => root.render(<NewScreens {...props({ tab: "messages", bridge: ready({ messages: true, messagesNetworks: [0] }) })} {...({ wallets: { evm: null, solana: "SolW" }, signers } as object)} />));
    expect(host.querySelector("form.sg-msg-send")).not.toBeNull();
  });
});

describe("the address and the title", () => {
  it("?tab=messages is the tab, TAB_LINKS and the title name it", () => {
    expect(tabOf("?tab=messages")).toBe("messages");
    expect(TAB_LINKS.messages).toBe("/?tab=messages");
    expect(TAB_TITLES.messages).toBe("Messages · Solgate");
    expect(tabHref("messages", "/?transfer=abc")).toBe("/?transfer=abc&tab=messages");
    expect(tabHref("bridge", "/?tab=messages")).toBe("/");
  });
});

describe("the guide's bar", () => {
  it("has Messages in More, as a link to the page, only when the switches say so", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ outbound: true, inbound: true, messages: true }), { status: 200, headers: { "content-type": "application/json" } })));
    await act(async () => root.render(<BridgeStateProvider><GuidePageView chains={chains} /></BridgeStateProvider>));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await openMore();
    expect(lines()).toEqual(["Messages", "Add a token"]);
    expect(host.querySelector('.sg-moretab [role="menuitem"]')?.getAttribute("href")).toBe("/?tab=messages");
  });
  it("has no Messages link before the switches are read, or with the switch off", async () => {
    await act(async () => root.render(<GuidePageView chains={chains} />));
    await openMore();
    expect(lines()).toEqual(["Add a token"]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ outbound: true, inbound: true }), { status: 200, headers: { "content-type": "application/json" } })));
    await act(async () => root.render(<BridgeStateProvider><GuidePageView chains={chains} /></BridgeStateProvider>));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    await openMore();
    expect(lines()).toEqual(["Add a token"]);
  });
});

describe("messagesScreens and claimDetails (the Messages page redesign's two switches)", () => {
  const answer = (body: Record<string, unknown>) => (async () => new Response(JSON.stringify({ outbound: true, inbound: true, ...body }))) as unknown as typeof fetch;
  it("are read only when the answer says true, and left out otherwise", async () => {
    const on = await loadSwitches(answer({ messages: true, messagesScreens: true, claimDetails: true }));
    expect([on.messagesScreens, on.claimDetails]).toEqual([true, true]);
    const off = await loadSwitches(answer({ messages: true, messagesScreens: false, claimDetails: "true" }));
    expect([off.messagesScreens, off.claimDetails]).toEqual([undefined, undefined]);
    expect(Object.keys(await loadSwitches(answer({ messages: true })))).not.toContain("messagesScreens");
  });
  it("the redesign is on only with the messages switch on too, and not with claimDetails alone", () => {
    expect(messagesScreensOn(ready({ messages: true, messagesScreens: true }))).toBe(true);
    expect(messagesScreensOn(ready({ messagesScreens: true }))).toBe(false);
    expect(messagesScreensOn(ready({ messages: true }))).toBe(false);
    expect(messagesScreensOn(ready({ messages: true, claimDetails: true }))).toBe(false);
    expect(messagesScreensOn({ kind: "loading" })).toBe(false);
  });
});
