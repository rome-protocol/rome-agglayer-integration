// @vitest-environment jsdom
// The Messages page, mounted: your messages with Claim, the lookup for a contract, the developer block; no send form. Every state: nothing yet, the list, ready to claim, Arrived, refused.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import type { ClaimControl } from "../claim/control";
import type { ClaimUi } from "../claim/run";
import { buildView } from "../errors/view";
import type { MessageView } from "../messages/api";
import { message } from "../messages/fixtures";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import { NewMessages, type MessagesPageProps } from "./MessagesPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const chains: ChainView[] = [
  { networkId: 74, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 },
];
const EVM = "0x5667b3700b4a021cc475157cbf3de2d756fae597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const CONTRACT = "0x67326ebaf507ac3990e0206f094fee20f2eebc1c";
const OUT = { source: { networkId: 74, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" } };

type Answers = { sender?: MessageView[]; receiver?: MessageView[]; next?: string | null; fail?: boolean };
/** The API: the messages by the end asked about; a cursor answers the second page, `next` on the first. */
function api(a: Answers = {}, second: MessageView[] = []) {
  const f = vi.fn(async (url: string) => {
    if (a.fail) return new Response(JSON.stringify({ error: "upstream_unavailable", message: "x" }), { status: 503 });
    const q = new URL(url, "https://x.invalid").searchParams;
    const items = q.get("cursor") ? second : (q.has("sender") ? a.sender : a.receiver) ?? [];
    return new Response(JSON.stringify({ items, next: q.get("cursor") ? null : a.next ?? null }));
  });
  vi.stubGlobal("fetch", f);
  return f;
}
const urls = (f: ReturnType<typeof api>): string[] => f.mock.calls.map((c) => String(c[0]));

const control = (uis: Record<string, ClaimUi> = {}, over: Partial<ClaimControl> = {}): ClaimControl & { run: ReturnType<typeof vi.fn> } =>
  ({ uiOf: (id: string) => uis[id] ?? { kind: "idle" }, busy: false, run: vi.fn(), evm: EVM, ...over }) as ClaimControl & { run: ReturnType<typeof vi.fn> };
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const mount = async (over: Partial<MessagesPageProps> = {}) => {
  await act(async () => root.render(<NewMessages chains={chains} wallets={{ evm: EVM, solana: null }} claims={control()} {...over} />));
  await flush();
};
const text = () => host.textContent ?? "";
const rows = () => [...host.querySelectorAll<HTMLElement>("li .sg-lrow")];
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
const type = async (value: string) => {
  const input = host.querySelector<HTMLInputElement>("input")!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
};
const submit = async () => { await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }); await flush(); };

describe("the page", () => {
  it("has the title, the lede and no send form", async () => {
    api();
    await mount();
    expect(host.querySelector("h1")?.textContent).toBe("Messages.");
    expect(text()).toContain("See the messages you sent, look up the messages sent from or to a contract, and claim them.");
    expect(host.querySelectorAll("textarea")).toHaveLength(0);
    expect(button("Send message")).toBeUndefined();
  });
  it("says Anyone can claim a message, whoever claims pays the fee", async () => {
    api();
    await mount();
    expect(text()).toContain("Anyone can claim a message. Whoever claims pays the fee.");
  });
  it("has the developer block: what the API does, the API reference, what the SDK has today and the install line", async () => {
    api();
    await mount();
    expect(text()).toContain("Build with messages");
    expect(text()).toContain("Your contracts can send messages through the bridge and handle the ones sent to them. The API lists them, builds the send and hands you the claim. It never signs.");
    const links = [...host.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toEqual([["API reference", "/v1/messages/openapi.yaml"]]);
    expect(text()).not.toContain("Guide");
    expect(text()).toContain("The SDK has the on-chain helpers and the API client in v0.7.0.");
    expect(host.querySelector("code")?.textContent).toBe("npm install github:rome-protocol/rome-sdk-ts#v0.7.0 viem @solana/web3.js @solana/spl-token");
  });
});

describe("Sent from this wallet: the states", () => {
  it("with no wallet it asks for one, reads nothing, and the button opens the wallet chooser", async () => {
    const f = api();
    await mount({ wallets: { evm: null, solana: null } });
    expect(text()).toContain("Connect a wallet to see the messages sent from it.");
    expect(urls(f)).toEqual([]);
    const seen = vi.fn();
    window.addEventListener(CONNECT_EVENT, seen);
    await act(async () => { button("Connect a wallet")!.click(); });
    window.removeEventListener(CONNECT_EVENT, seen);
    expect(seen).toHaveBeenCalledTimes(1);
  });
  it("says Loading… while the list is read", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    await act(async () => root.render(<NewMessages chains={chains} wallets={{ evm: EVM, solana: null }} claims={control()} />));
    expect(host.querySelector("[role=status]")?.textContent).toBe("Loading…");
  });
  it("empty: No messages yet, and that messages sent from this wallet show here", async () => {
    const f = api();
    await mount();
    expect(urls(f)).toEqual([`/v1/messages?sender=${EVM}&limit=20`]);
    expect(text()).toContain("No messages yet.");
    expect(text()).toContain("Messages sent from this wallet show here.");
    expect(rows()).toHaveLength(0);
  });
  it("could not be read: says so and Try again reads it again", async () => {
    const f = api({ fail: true });
    await mount();
    expect(text()).toContain("The messages could not be read.");
    const before = f.mock.calls.length;
    await act(async () => { button("Try again")!.click(); });
    await flush();
    expect(f.mock.calls.length).toBe(before + 1);
  });
  it("the list: a row per message, newest first, with its route, status word and the short hash of its data", async () => {
    api({ sender: [message({ id: "old", status: "claimed", createdAt: "2026-11-01T00:00:00Z" }), message({ id: "new", status: "ready_to_claim", createdAt: "2026-11-02T00:00:00Z" })] });
    await mount();
    const r = rows();
    expect(r).toHaveLength(2);
    expect(r[0]!.textContent).toContain("A message");
    expect(r[0]!.textContent).toContain("Ready to claim");
    expect(r[0]!.textContent).toContain("Sepolia→Rome Hadrian");
    expect(r[0]!.textContent).toContain("Data 0xabab…abab");
    expect(r[1]!.textContent).toContain("Arrived");
  });
  it("Show more reads the page after the cursor and adds its rows", async () => {
    const f = api({ sender: [message({ id: "a", createdAt: "2026-11-02T00:00:00Z" })], next: "CUR" }, [message({ id: "b", createdAt: "2026-11-01T00:00:00Z" })]);
    await mount();
    expect(rows()).toHaveLength(1);
    await act(async () => { button("Show more")!.click(); });
    await flush();
    expect(urls(f)[1]).toBe(`/v1/messages?sender=${EVM}&limit=20&cursor=CUR`);
    expect(rows()).toHaveLength(2);
    expect(button("Show more")).toBeUndefined();
  });
  it("with both wallets connected it reads both and shows each message once", async () => {
    const same = message({ id: "same" });
    const f = api({ sender: [same] });
    await mount({ wallets: { evm: EVM, solana: SOL } });
    expect(urls(f)).toEqual([`/v1/messages?sender=${EVM}&limit=20`, `/v1/messages?sender=${SOL}&limit=20`]);
    expect(rows()).toHaveLength(1);
  });
});

describe("Claim", () => {
  it("a ready message has Claim, and a click claims that message through the claim pipeline", async () => {
    api({ sender: [message({ id: "m-ready" })] });
    const claims = control();
    await mount({ claims });
    const claim = button("Claim")!;
    expect(claim).toBeDefined();
    await act(async () => { claim.click(); });
    expect(claims.run).toHaveBeenCalledTimes(1);
    expect(claims.run.mock.calls[0]![0]).toMatchObject({ id: "m-ready", status: "ready_to_claim", message: { dataHash: `0x${"ab".repeat(32)}` } });
    expect(claims.run.mock.calls[0]![1]).toBe("claim");
  });
  it("claims on a chain outside Rome too (a message sent out of Rome)", async () => {
    api({ sender: [message({ id: "m-out", ...OUT })] });
    await mount();
    expect(button("Claim")).toBeDefined();
  });
  it("only a ready message has Claim: not one still on its way, nor one that arrived", async () => {
    api({ sender: [message({ id: "a", status: "sent" }), message({ id: "b", status: "settled" }), message({ id: "c", status: "claimed" }), message({ id: "d", status: "received" })] });
    await mount();
    expect(button("Claim")).toBeUndefined();
    expect(rows().map((r) => r.textContent)).toEqual(expect.arrayContaining([expect.stringContaining("Sent"), expect.stringContaining("Confirmed"), expect.stringContaining("Arrived")]));
  });
  it("shows Working… on the button while its claim is under way, and no other button works meanwhile", async () => {
    api({ sender: [message({ id: "m-ready" })] });
    await mount({ claims: control({ "m-ready": { kind: "busy", line: "Checking your wallet and the fee." } }, { busy: true }) });
    const claim = host.querySelector<HTMLButtonElement>("button.sg-act")!;
    expect(claim.textContent).toBe("Working…");
    expect(claim.disabled).toBe(true);
  });
  it("a claim signed here reads Arrived with its line, the button is gone, and the list is read again", async () => {
    const f = api({ sender: [message({ id: "m-ready" })] });
    await mount({ claims: control({ "m-ready": { kind: "done", line: "Arrived on Rome Hadrian.", track: "waiting" } }) });
    expect(button("Claim")).toBeUndefined();
    expect(rows()[0]!.textContent).toContain("Arrived");
    expect(text()).toContain("Arrived on Rome Hadrian.");
    expect(f.mock.calls.length).toBeGreaterThan(1);
  });
  it("refused by the receiver (message_would_fail): the line names the cause and that nothing was sent, and the button stays for a new try", async () => {
    api({ sender: [message({ id: "m-ready" })] });
    const view = buildView("B7a", { chain: "Rome Hadrian" });
    await mount({ claims: control({ "m-ready": { kind: "error", line: view.message, view } }) });
    expect(host.querySelector("[data-row=B7a]")?.textContent).toContain("The contract on Rome Hadrian would reject this message. Nothing was sent.");
    expect(button("Claim")).toBeDefined();
  });
  describe("B7a on a message", () => {
    const shown = async (m: MessageView): Promise<string> => {
      const view = buildView("B7a", { chain: m.destination.name });
      api({ sender: [m] });
      await mount({ claims: control({ [m.id]: { kind: "error", line: view.message, view } }) });
      return host.querySelector("[data-row=B7a]")?.textContent ?? "";
    };
    it("a message into Rome with value does not say the receiver rejects it", async () => {
      const line = await shown(message({ id: "in-value", value: "1000000000000000" }));
      expect(line).toContain("The claim on Rome Hadrian would fail. Nothing was sent.");
      expect(line).not.toContain("would reject");
    });
    it("a value message out of Rome keeps the receiver's words", async () => {
      expect(await shown(message({ id: "out-value", ...OUT, value: "1000000000000000" }))).toContain("The contract on Ethereum Sepolia would reject this message. Nothing was sent.");
    });
    it("a zero-value message into Rome keeps the receiver's words", async () => {
      expect(await shown(message({ id: "in-zero", value: "0" }))).toContain("The contract on Rome Hadrian would reject this message. Nothing was sent.");
    });
  });
  it("every refusal a message claim can meet reads in the page's own words: no 'receiving', no 'tokens are safe'", async () => {
    const views = [
      buildView("B7a", { chain: "Rome Hadrian" }), buildView("B7b", { chain: "Rome Hadrian" }), buildView("B7c", { chain: "Rome Hadrian" }), buildView("B7d", { chain: "Rome Hadrian" }),
      buildView("C18b", { chain: "Rome Hadrian" }), buildView("C18c", { chain: "Rome Hadrian" }), buildView("B3", { chain: "Rome Hadrian" }), buildView("B4", {}), buildView("B5a", { chain: "Rome Hadrian", step: "Claim" }),
    ];
    for (const view of views) {
      api({ sender: [message({ id: "m-ready" })] });
      await mount({ claims: control({ "m-ready": { kind: "error", line: view.message, view } }) });
      const shown = host.querySelector(`[data-row=${view.row}]`)?.textContent ?? "";
      expect(shown, view.row).not.toBe("");
      expect(shown, view.row).not.toMatch(/receiv/i);
      expect(shown, view.row).not.toMatch(/tokens are safe/i);
    }
  });
  it("a Solana wallet alone cannot claim: one line says so, with no button, on another chain and, with the Solana-wallet switch off, into Rome too", async () => {
    api({ sender: [message({ id: "out", ...OUT }), message({ id: "in" })] });
    await mount({ wallets: { evm: null, solana: SOL }, claims: control({}, { evm: null, solana: SOL }) });
    const out = rows().find((r) => r.textContent!.includes("Claim on Ethereum Sepolia needs an EVM wallet."))!;
    expect(out).toBeDefined();
    expect(out.querySelector("button")).toBeNull();
    const into = rows().find((r) => r.textContent!.includes("Claim on Rome Hadrian needs an EVM wallet."))!;
    expect(into).toBeDefined();
    expect(into.querySelector("button")).toBeNull();
  });
});

describe("Look up a contract", () => {
  it("says what it does, and reads nothing before an address is given", async () => {
    const f = api();
    await mount();
    expect(text()).toContain("Look up a contract");
    expect(text()).toContain("Enter a contract address to see the messages sent from it and to it.");
    expect(urls(f)).toEqual([`/v1/messages?sender=${EVM}&limit=20`]);
  });
  it("an address that is not a contract address is refused where it is typed, and nothing is read", async () => {
    const f = api();
    await mount();
    await type("0x12");
    await submit();
    expect(host.querySelector("[role=alert]")?.textContent).toBe("That is not a contract address.");
    expect(urls(f)).toHaveLength(1);
  });
  it("reads the messages sent from the contract and to it, in two lists", async () => {
    const f = api({ sender: [message({ id: "from-it" })], receiver: [message({ id: "to-it", status: "claimed" }), message({ id: "to-it-2", status: "sent" })] });
    await mount({ wallets: { evm: null, solana: null } });
    await type(` ${CONTRACT} `);
    await submit();
    expect(urls(f)).toEqual(expect.arrayContaining([`/v1/messages?sender=${CONTRACT}&limit=20`, `/v1/messages?receiver=${CONTRACT}&limit=20`]));
    const from = host.querySelector("section[aria-label='Sent from it']")!;
    const to = host.querySelector("section[aria-label='Sent to it']")!;
    expect(from.querySelectorAll("li .sg-lrow")).toHaveLength(1);
    expect(to.querySelectorAll("li .sg-lrow")).toHaveLength(2);
    expect(to.textContent).toContain("Arrived");
  });
  it("a contract with no messages says No messages. under each list", async () => {
    api();
    await mount({ wallets: { evm: null, solana: null } });
    await type(CONTRACT);
    await submit();
    expect(host.querySelector("section[aria-label='Sent from it']")?.textContent).toContain("No messages.");
    expect(host.querySelector("section[aria-label='Sent to it']")?.textContent).toContain("No messages.");
  });
  it("Claim works from the lookup, for a message sent to the contract", async () => {
    api({ receiver: [message({ id: "to-it" })] });
    const claims = control();
    await mount({ wallets: { evm: EVM, solana: null }, claims });
    await type(CONTRACT);
    await submit();
    await act(async () => { host.querySelector("section[aria-label='Sent to it'] button.sg-act")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    expect(claims.run).toHaveBeenCalledTimes(1);
    expect(claims.run.mock.calls[0]![0]).toMatchObject({ id: "to-it" });
  });
});
