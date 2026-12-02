// @vitest-environment jsdom
// The Messages page of the redesign (messagesScreens): the tabs Send, Sent and Look up, the Sent groups, the Claim button shared with the Claim tab, the folded developer block.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import type { ClaimControl } from "../claim/control";
import type { MessageView } from "../messages/api";
import { message } from "../messages/fixtures";
import { textToData } from "../messages/messageText";
import type { ClaimableMessages } from "../messages/useClaimableMessages";
import type { StepSigners } from "../steps/run";
import { NewMessages, type MessagesPageProps } from "./MessagesPage";
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
const OUT = { source: { networkId: 74, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" } };

type Answers = { sender?: MessageView[]; claimable?: MessageView[]; claimableNext?: string | null; next?: string | null; fail?: boolean };
/** The API: the messages the page reads. The `status=claimable` read has its own answer. */
function api(a: Answers = {}) {
  const f = vi.fn(async (url: string) => {
    const q = new URL(url, "https://x.invalid").searchParams;
    if (a.fail) return new Response(JSON.stringify({ error: "upstream_unavailable", message: "x" }), { status: 503 });
    if (q.get("status") === "claimable") return new Response(JSON.stringify({ items: a.claimable ?? [], next: a.claimableNext ?? null }));
    return new Response(JSON.stringify({ items: q.has("sender") || q.has("receiver") ? a.sender ?? [] : [], next: a.next ?? null }));
  });
  vi.stubGlobal("fetch", f);
  return f;
}
const urls = (f: ReturnType<typeof api>): string[] => f.mock.calls.map((c) => String(c[0]));
const control = (uis: Record<string, { kind: "done"; line: string; track: "waiting" }> = {}): ClaimControl & { run: ReturnType<typeof vi.fn> } =>
  ({ uiOf: (id: string) => uis[id] ?? { kind: "idle" }, busy: false, run: vi.fn(), evm: EVM }) as unknown as ClaimControl & { run: ReturnType<typeof vi.fn> };
const signers = () => ({ evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn() }) as unknown as StepSigners;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const mount = async (over: Partial<MessagesPageProps> = {}) => {
  await act(async () => root.render(<NewMessages chains={chains} wallets={{ evm: EVM, solana: null }} claims={control()} signers={signers()} networks={[0]} screens {...over} />));
  await flush();
};
const text = () => host.textContent ?? "";
const tabs = () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')];
const tab = (name: string) => tabs().find((t) => t.textContent?.startsWith(name))!;
const open = async (name: string) => { await act(async () => tab(name).click()); await flush(); };
const rows = () => [...host.querySelectorAll<HTMLElement>("li .sg-lrow")];
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
const group = (name: string) => host.querySelector<HTMLElement>(`section[aria-label="${name}"]`);

describe("the tabs for a keyboard and a screen reader", () => {
  const key = (el: HTMLElement, k: string) => act(async () => { el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });
  it("each tab has an id and aria-controls, and the panel is named by the chosen tab", async () => {
    api();
    await mount();
    const panel = host.querySelector<HTMLElement>('[role="tabpanel"]')!;
    expect(panel.hasAttribute("aria-label")).toBe(false);
    for (const t of tabs()) {
      expect(t.id).not.toBe("");
      expect(t.getAttribute("aria-controls")).toBe(panel.id);
    }
    expect(new Set(tabs().map((t) => t.id)).size).toBe(3);
    expect(panel.getAttribute("aria-labelledby")).toBe(tab("Send").id);
    await open("Look up");
    expect(host.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe(tab("Look up").id);
  });
  it("only the chosen tab is in the tab order", async () => {
    api();
    await mount();
    expect(tabs().map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    await open("Sent");
    expect(tabs().map((t) => t.tabIndex)).toEqual([-1, 0, -1]);
  });
  it("ArrowRight and ArrowLeft move to the next and the previous tab, choose it and focus it, and wrap around", async () => {
    api();
    await mount();
    await key(tab("Send"), "ArrowRight");
    expect(tab("Sent").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab("Sent"));
    await key(tab("Sent"), "ArrowRight");
    expect(tab("Look up").getAttribute("aria-selected")).toBe("true");
    await key(tab("Look up"), "ArrowRight");
    expect(tab("Send").getAttribute("aria-selected")).toBe("true");
    await key(tab("Send"), "ArrowLeft");
    expect(tab("Look up").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab("Look up"));
    await key(tab("Look up"), "ArrowLeft");
    expect(tab("Sent").getAttribute("aria-selected")).toBe("true");
  });
  it("moves among the two tabs when the Send tab is not there", async () => {
    api();
    await mount({ signers: undefined });
    await key(tab("Sent"), "ArrowRight");
    expect(tab("Look up").getAttribute("aria-selected")).toBe("true");
    await key(tab("Look up"), "ArrowRight");
    expect(tab("Sent").getAttribute("aria-selected")).toBe("true");
  });
  it("another key does nothing", async () => {
    api();
    await mount();
    await key(tab("Send"), "a");
    expect(tab("Send").getAttribute("aria-selected")).toBe("true");
  });
});

describe("the tabs", () => {
  it("are Send, Sent and Look up, in the top bar's pill row, and the page says what it is for", async () => {
    api();
    await mount();
    expect(tabs().map((t) => t.textContent)).toEqual(["Send", "Sent", "Look up"]);
    expect(host.querySelector('[role="tablist"]')?.className).toBe("sg-mtabs");
    expect(host.querySelector("h1")?.textContent).toBe("Messages.");
    expect(text()).toContain("Send a message to a contract on another chain, and claim the ones that are ready.");
  });
  it("open on Send when the form is on offer, with the send form in it and no lookup or list beside it", async () => {
    api();
    await mount();
    expect(tab("Send").getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector("form.sg-msg-send")).not.toBeNull();
    expect(group("Look up a contract")).toBeNull();
    expect(host.querySelector('[aria-label="Sent from this wallet"]')).toBeNull();
  });
  it("open on Sent when the form is not on offer, and the Send tab is not there (no dormant tab)", async () => {
    api();
    await mount({ signers: undefined });
    expect(tabs().map((t) => t.textContent)).toEqual(["Sent", "Look up"]);
    expect(tab("Sent").getAttribute("aria-selected")).toBe("true");
    await mount({ networks: [] });
    expect(tabs().map((t) => t.textContent)).toEqual(["Sent", "Look up"]);
  });
  it("a click opens that tab, and the others' pages are gone", async () => {
    api();
    await mount();
    await open("Look up");
    expect(host.querySelector("form.sg-msg-send")).toBeNull();
    expect(group("Look up a contract")).not.toBeNull();
    await open("Sent");
    expect(group("Look up a contract")).toBeNull();
    expect(text()).toContain("No messages yet.");
  });
  it("Sent carries the number of the messages ready to claim", async () => {
    api({ claimable: [message({ id: "a" }), message({ id: "b" })] });
    await mount();
    expect(tab("Sent").textContent).toBe("Sent 2");
  });
  it("Sent carries no number at zero", async () => {
    api();
    await mount();
    expect(tab("Sent").textContent).toBe("Sent");
  });
  it("Sent says 20+ when the ready read goes on past its page of 20", async () => {
    api({ claimable: Array.from({ length: 20 }, (_, i) => message({ id: `m${i}` })), claimableNext: "C" });
    await mount();
    expect(tab("Sent").textContent).toBe("Sent 20+");
  });
  it("the page uses the app's one read of the ready messages when it is given, and asks for none itself", async () => {
    const f = api({ claimable: [message({ id: "own" })] });
    const shared: ClaimableMessages = { kind: "ready", items: [message({ id: "shared-1" }), message({ id: "shared-2" }), message({ id: "shared-3" })], more: false };
    await mount({ readyMessages: shared });
    expect(urls(f).some((u) => u.includes("status=claimable"))).toBe(false);
    expect(tab("Sent").textContent).toBe("Sent 3");
  });
  it("a reload opens the default tab: the tab is the page's own state, not in the address", async () => {
    api();
    await mount();
    await open("Look up");
    await act(async () => root.unmount());
    root = createRoot(host);
    await mount();
    expect(tab("Send").getAttribute("aria-selected")).toBe("true");
  });
});

describe("Sent", () => {
  it("has the three groups: Ready to claim from its own read, On the way, and Arrived folded", async () => {
    api({
      claimable: [message({ id: "r1", createdAt: "2026-11-05T00:00:00Z" })],
      sender: [message({ id: "r1", createdAt: "2026-11-05T00:00:00Z" }), message({ id: "w1", status: "sent", createdAt: "2026-11-04T00:00:00Z" }), message({ id: "w2", status: "settled", createdAt: "2026-11-03T00:00:00Z" }), message({ id: "a1", status: "claimed", createdAt: "2026-11-02T00:00:00Z" }), message({ id: "a2", status: "received", createdAt: "2026-11-01T00:00:00Z" })],
    });
    await mount();
    await open("Sent");
    expect(group("Ready to claim")!.querySelectorAll("li")).toHaveLength(1);
    expect(group("Ready to claim")!.querySelector("h2")?.textContent).toBe("Ready to claim1");
    expect(group("On the way")!.querySelectorAll("li")).toHaveLength(2);
    expect(group("On the way")!.querySelector("h2")?.textContent).toBe("On the way2");
    expect(group("Arrived")!.querySelector("h2")?.textContent).toBe("Arrived2");
    expect(group("Arrived")!.querySelectorAll("li")).toHaveLength(0);
    expect(button("Show 2 arrived")).toBeDefined();
    expect(text()).toContain("Anyone can claim a message. Whoever claims pays the fee.");
  });
  it("opens Arrived with one click, and a row in Ready to claim is in no other group", async () => {
    api({ claimable: [message({ id: "r1" })], sender: [message({ id: "r1" }), message({ id: "a1", status: "claimed" })] });
    await mount();
    await open("Sent");
    await act(async () => button("Show 1 arrived")!.click());
    expect(group("Arrived")!.querySelectorAll("li")).toHaveLength(1);
    expect(group("Arrived")!.textContent).toContain("Arrived");
    expect(group("On the way")).toBeNull();
    expect(rows()).toHaveLength(2);
  });
  it("a ready message older than the first page of the newest-first read is still in Ready to claim", async () => {
    api({ claimable: [message({ id: "old", createdAt: "2026-01-01T00:00:00Z" })], sender: [message({ id: "new", status: "sent", createdAt: "2026-11-01T00:00:00Z" })] });
    await mount();
    await open("Sent");
    expect(group("Ready to claim")!.querySelectorAll("li")).toHaveLength(1);
    expect(group("On the way")!.querySelectorAll("li")).toHaveLength(1);
  });
  it("a row says who the message is for and what it says, not the hash of its data; it carries the route and the status", async () => {
    api({ claimable: [message({ id: "m", data: textToData("Hello") })], sender: [message({ id: "m", data: textToData("Hello") })] });
    await mount();
    await open("Sent");
    const r = rows()[0]!.textContent!;
    expect(r).toContain("A message to 0x6732…bc1c");
    expect(r).toContain("Ready to claim");
    expect(r).toContain("Sepolia→Rome Hadrian");
    expect(r).toContain('"Hello"');
    expect(r).not.toContain("Data 0x");
  });
  it("says N bytes for data that is not text, and nothing while the data is not indexed", async () => {
    api({ sender: [message({ id: "b", status: "sent", data: `0x${"00".repeat(31)}01`, createdAt: "2026-11-02T00:00:00Z" }), message({ id: "n", status: "sent", data: null, createdAt: "2026-11-01T00:00:00Z" })] });
    await mount();
    await open("Sent");
    expect(rows()[0]!.textContent).toContain("32 bytes");
    expect(rows()[1]!.querySelector(".sg-mtext")).toBeNull();
  });
  it("the Claim button is the one claim control: a click claims that message", async () => {
    api({ claimable: [message({ id: "m-ready" })], sender: [message({ id: "m-ready" })] });
    const claims = control();
    await mount({ claims });
    await open("Sent");
    await act(async () => button("Claim")!.click());
    expect(claims.run).toHaveBeenCalledTimes(1);
    expect(claims.run.mock.calls[0]![0]).toMatchObject({ id: "m-ready" });
    expect(claims.run.mock.calls[0]![1]).toBe("claim");
  });
  it("a claim signed here reads Arrived and the lists are read again", async () => {
    const f = api({ claimable: [message({ id: "m-ready" })], sender: [message({ id: "m-ready" })] });
    await mount({ claims: control({ "m-ready": { kind: "done", line: "Arrived on Rome Hadrian.", track: "waiting" } }) });
    await open("Sent");
    expect(button("Claim")).toBeUndefined();
    expect(text()).toContain("Arrived on Rome Hadrian.");
    expect(f.mock.calls.length).toBeGreaterThan(2);
  });
  it("an outbound message to Ethereum has Claim too, and the route reads Rome Hadrian to Ethereum Sepolia", async () => {
    api({ claimable: [message({ id: "o", ...OUT })], sender: [message({ id: "o", ...OUT })] });
    await mount();
    await open("Sent");
    expect(button("Claim")).toBeDefined();
    expect(rows()[0]!.textContent).toContain("Rome Hadrian→Sepolia");
  });
  it("Show more reads the page after and adds its rows", async () => {
    const f = api({ sender: [message({ id: "a", status: "sent" })], next: "CUR" });
    await mount();
    await open("Sent");
    await act(async () => button("Show more")!.click());
    await flush();
    expect(urls(f).some((u) => u.includes("cursor=CUR"))).toBe(true);
  });
  it("with no wallet it asks for one and reads nothing", async () => {
    const f = api();
    await mount({ wallets: { evm: null, solana: null } });
    await open("Sent");
    expect(text()).toContain("Connect a wallet to see the messages sent from it.");
    expect(urls(f)).toEqual([]);
    expect(tab("Sent").textContent).toBe("Sent");
  });
  it("could not be read: says so, with Try again", async () => {
    api({ fail: true });
    await mount();
    await open("Sent");
    expect(text()).toContain("The messages could not be read.");
    expect(button("Try again")).toBeDefined();
  });
  it("empty: No messages yet", async () => {
    api();
    await mount();
    await open("Sent");
    expect(text()).toContain("No messages yet.");
    expect(text()).toContain("Messages sent from this wallet show here.");
  });
});

describe("Look up", () => {
  it("is the lookup alone, and the two lists carry their counts in the heading", async () => {
    api({ sender: [message({ id: "a" }), message({ id: "b" })] });
    await mount();
    await open("Look up");
    const input = host.querySelector<HTMLInputElement>("input")!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "0x67326ebaf507ac3990e0206f094fee20f2eebc1c"); input.dispatchEvent(new Event("input", { bubbles: true })); });
    await act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await flush();
    expect(group("Sent from it")!.querySelector("h2")?.textContent).toBe("Sent from it2");
    expect(group("Sent to it")!.querySelector("h2")?.textContent).toBe("Sent to it2");
  });
});

describe("the developer block", () => {
  it("is one folded line at the foot, Building with messages? and the API reference, with the same words inside the fold", async () => {
    api();
    await mount();
    const foot = host.querySelector("section.sg-build")!;
    expect(foot.textContent).toBe("Building with messages?API reference");
    expect([...foot.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")])).toEqual([["API reference", "/v1/messages/openapi.yaml"]]);
    expect(host.querySelector("code")).toBeNull();
    await act(async () => button("Building with messages?")!.click());
    expect(text()).toContain("Your contracts can send messages through the bridge and handle the ones sent to them. The API lists them, builds the send and hands you the claim. It never signs.");
    expect(text()).toContain("The SDK has the on-chain helpers and the API client in v0.7.0.");
    expect(host.querySelector("code")?.textContent).toBe("npm install github:rome-protocol/rome-sdk-ts#v0.7.0 viem @solana/web3.js @solana/spl-token");
    expect(host.lastElementChild?.lastElementChild).toBe(foot);
  });
});

describe("the redesign's styles are the page's own", () => {
  const css = readFileSync(join(import.meta.dirname, "screens.css"), "utf8");
  it("every rule of the tab row, the groups and the fold is under .sg-msg", () => {
    const rules = css.split("\n").filter((l) => /\.sg-(mtabs|mtab|mtab-page|build|build-line|build-more|mtext)\b/.test(l) && /\{/.test(l));
    expect(rules.length).toBeGreaterThan(5);
    // (the media rule's own lines are indented: they are checked by messagesCss.test.ts)
    expect(rules.filter((l) => !l.startsWith(".sg-msg ") && !l.startsWith("  .sg-msg "))).toEqual([]);
  });
});
