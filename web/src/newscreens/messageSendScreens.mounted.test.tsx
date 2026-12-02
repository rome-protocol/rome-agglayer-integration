// @vitest-environment jsdom
// The Send tab of the Messages redesign (messagesScreens): what the form shows and does on its own tab. The form with the switch off is tested in messageSend.mounted.test.tsx.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { message } from "../messages/fixtures";
import type { StepSigners } from "../steps/run";
import { NewMessages, type MessagesPageProps } from "./MessagesPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const chains: ChainView[] = [
  { networkId: 74, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.scan.example" },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111, explorerUrl: "https://sepolia.scan.example" },
  { networkId: 37, name: "Katana Bokuto", kind: "agglayer", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 129399 },
];
const EVM = "0x5667b3700b4a021cc475157cbf3de2d756fae597";
const CONTRACT = "0x67326ebaf507ac3990e0206f094fee20f2eebc1c";
const step = (over: Record<string, unknown> = {}) => ({ id: "send", kind: "evm-tx", chain: "Ethereum Sepolia", networkId: 0, to: "0xb1", data: "0x01", value: "0", label: "Send a message to Rome Hadrian", oneTime: false, skipIf: null, ...over });

/** The API: the send builder, the record, and the lists. */
function api() {
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url, "https://x.invalid");
    if (init?.method === "POST" && u.pathname === "/v1/messages/send") return new Response(JSON.stringify({ steps: [step()], origin: EVM }));
    if (init?.method === "POST" && u.pathname === "/v1/messages") return new Response(JSON.stringify({ created: true, messages: [message({ id: "new" })] }), { status: 201 });
    return new Response(JSON.stringify({ items: [], next: null }));
  });
  vi.stubGlobal("fetch", f);
  return f;
}
const calls = (f: ReturnType<typeof api>, method: string, path: string) => f.mock.calls.filter((c) => (c[1]?.method ?? "GET") === method && new URL(String(c[0]), "https://x.invalid").pathname === path);
const signers = () => ({ evmTx: vi.fn(async () => "0xhash"), romeCall: vi.fn(async () => "0xrome"), solanaInstructions: vi.fn() }) as unknown as StepSigners & { evmTx: ReturnType<typeof vi.fn> };
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const mount = async (over: Partial<MessagesPageProps> = {}) => {
  await act(async () => root.render(<NewMessages chains={chains} wallets={{ evm: EVM, solana: null }} signers={signers()} networks={[0, 37]} screens {...over} />));
  await flush();
};
const text = () => host.textContent ?? "";
const form = () => host.querySelector<HTMLFormElement>("form.sg-msg-send")!;
const field = (label: string) => [...host.querySelectorAll<HTMLLabelElement>("form.sg-msg-send label")].find((l) => l.querySelector(".sg-mono-label")?.textContent === label)!;
const send = () => form().querySelector<HTMLButtonElement>("button.sg-cta")!;
const message_ = () => form().querySelector<HTMLTextAreaElement>("textarea")!;
const typeInto = async (label: string, value: string) => {
  const el = label === "Message" ? message_() : field(label).querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea")!;
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
};
const endButton = (label: "From" | "To") => host.querySelector<HTMLButtonElement>(`form.sg-msg-send button.sg-endbtn[aria-label^="${label}:"]`)!;
const dialogTiles = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] .sg-tile')];
const dialogNames = () => dialogTiles().map((t) => t.querySelector("b")?.textContent);
const press = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const pick = async (label: "From" | "To", name: string) => { await press(endButton(label)); await press(dialogTiles().find((t) => t.querySelector("b")?.textContent === name)!); };
const fill = async (data = "Hello") => { await typeInto("Contract", CONTRACT); await typeInto("Message", data); };

describe("the Send tab", () => {
  it("is the form alone, with no heading of its own (the tab names it)", async () => {
    api();
    await mount();
    expect(form()).not.toBeNull();
    expect(host.querySelector("section[aria-label='Send a message'] .sg-sechead")).toBeNull();
  });
  it("after a send lands it says Sent, It shows in your messages, with a link that opens the Sent tab; the form is emptied", async () => {
    const f = api();
    await mount();
    await fill();
    await act(async () => { send().click(); });
    await flush();
    expect(calls(f, "POST", "/v1/messages")).toHaveLength(1);
    expect(text()).toContain("Sent. It shows in your messages.");
    const link = [...host.querySelectorAll<HTMLButtonElement>("form.sg-msg-send button.sg-ilink")].find((b) => b.textContent === "your messages")!;
    expect(link).toBeDefined();
    await act(async () => link.click());
    await flush();
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.startsWith("Sent")).toBe(true);
    expect(host.querySelector("form.sg-msg-send")).toBeNull();
  });
  it("with the switch off the form keeps its heading and the line has no link", async () => {
    api();
    await mount({ screens: false });
    expect(host.querySelector("section[aria-label='Send a message'] .sg-sechead h2")?.textContent).toBe("Send a message");
    await fill("0x1234");
    await act(async () => { send().click(); });
    await flush();
    expect(text()).toContain("Sent. It shows in your messages.");
    expect(host.querySelector("form.sg-msg-send button.sg-ilink")).toBeNull();
  });
});

describe("the From and To pickers", () => {
  it("are the app's chain picker, not native dropdowns: a button each, showing the chain chosen", async () => {
    api();
    await mount();
    expect(form().querySelectorAll("select")).toHaveLength(0);
    expect(endButton("From").getAttribute("aria-label")).toBe("From: Ethereum Sepolia, EVM wallets");
    expect(endButton("To").getAttribute("aria-label")).toBe("To: Rome Hadrian");
  });
  it("From opens Message from. with every chain the deploy offers, as tiles; To opens Message to. with the chains on the other side of Rome", async () => {
    api();
    await mount();
    await press(endButton("From"));
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Message from.");
    // Solana is an entry too; with the Solana-wallet switch off it reads "Not yet open" and cannot be picked
    expect(dialogNames()).toEqual(["Rome Hadrian", "Ethereum Sepolia", "Katana Bokuto", "Solana"]);
    await press(document.querySelector('[role="dialog"] button[aria-label="Close"]')!);
    await press(endButton("To"));
    expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Message to.");
    expect(dialogNames()).toEqual(["Rome Hadrian", "Solana"]);
  });
  it("picking a From that makes the To impossible resets To; a From of another chain keeps it", async () => {
    api();
    await mount();
    await pick("From", "Rome Hadrian");
    expect(endButton("From").getAttribute("aria-label")).toBe("From: Rome Hadrian, EVM wallets");
    expect(endButton("To").getAttribute("aria-label")).toBe("To: Ethereum Sepolia");
    await pick("To", "Katana Bokuto");
    expect(endButton("To").getAttribute("aria-label")).toBe("To: Katana Bokuto");
    await pick("From", "Ethereum Sepolia");
    expect(endButton("To").getAttribute("aria-label")).toBe("To: Rome Hadrian");
  });
  it("sends between the chains picked", async () => {
    const f = api();
    await mount();
    await pick("From", "Katana Bokuto");
    await fill();
    await act(async () => { send().click(); });
    await flush();
    expect(JSON.parse(String(calls(f, "POST", "/v1/messages/send")[0]![1]!.body))).toMatchObject({ from: 37, to: 74 });
  });
  it("both are off while a send is under way", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => (init?.method === "POST" ? new Promise<Response>(() => {}) : new Response(JSON.stringify({ items: [], next: null })))));
    await mount();
    await fill();
    await act(async () => { send().click(); });
    await flush();
    expect(endButton("From").disabled).toBe(true);
    expect(endButton("To").disabled).toBe(true);
  });
  it("with the switch off the form keeps its two dropdowns", async () => {
    api();
    await mount({ screens: false });
    expect(form().querySelectorAll("select")).toHaveLength(2);
    expect(form().querySelector("button.sg-endbtn")).toBeNull();
  });
});

const link = (label: string) => [...form().querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label);
const sentData = (f: ReturnType<typeof api>): unknown => (JSON.parse(String(calls(f, "POST", "/v1/messages/send")[0]![1]!.body)) as { data: string }).data;

describe("the plain-text message field", () => {
  it("takes text: the label Message, the placeholder Write your message, and the count in bytes under it", async () => {
    api();
    await mount();
    expect(form().querySelector("label[for]")?.textContent).toBe("Message");
    expect(message_().placeholder).toBe("Write your message");
    expect(text()).toContain("0 of 8,192 bytes");
    await typeInto("Message", "Hello");
    expect(text()).toContain("5 of 8,192 bytes");
    expect(form().querySelector(".sg-row-err")).toBeNull();
    expect(link("Send raw bytes")).toBeDefined();
  });
  it("counts bytes, not letters: an accent is 2", async () => {
    api();
    await mount();
    await typeInto("Message", "é");
    expect(text()).toContain("2 of 8,192 bytes");
  });
  it("sends the hex of the text's UTF-8 bytes", async () => {
    const f = api();
    await mount();
    await fill("Hello é");
    await act(async () => { send().click(); });
    await flush();
    expect(sentData(f)).toBe("0x48656c6c6f20c3a9");
  });
  it("is not sent while empty: the button waits for something to be typed", async () => {
    const f = api();
    await mount();
    await typeInto("Contract", CONTRACT);
    expect(send().disabled).toBe(true);
    await act(async () => { send().click(); });
    expect(calls(f, "POST", "/v1/messages/send")).toHaveLength(0);
    await typeInto("Message", "   ");
    expect(send().disabled).toBe(true);
  });
  it("at 8,192 bytes it is fine, and at 8,193 it says That message is too big and does not send", async () => {
    api();
    await mount();
    await fill("a".repeat(8192));
    expect(form().querySelector(".sg-row-err")).toBeNull();
    expect(send().disabled).toBe(false);
    await typeInto("Message", "a".repeat(8193));
    expect(form().querySelector(".sg-row-err")?.textContent).toBe("That message is too big. The most is 8,192 bytes.");
    expect(send().disabled).toBe(true);
  });
  it("the raw link turns the field into the old one: 0x placeholder, its help line, and the text typed becomes its hex", async () => {
    api();
    await mount();
    await typeInto("Message", "Hello");
    await act(async () => link("Send raw bytes")!.click());
    expect(message_().value).toBe("0x48656c6c6f");
    expect(message_().placeholder).toBe("0x…");
    expect(text()).toContain("The bytes the contract reads, starting 0x. Up to 8,192 bytes.");
    expect(text()).not.toContain("of 8,192 bytes");
    expect(link("Send text")).toBeDefined();
    expect(link("Send raw bytes")).toBeUndefined();
  });
  it("raw mode checks as the old field did: whole bytes after 0x, and sends them as typed", async () => {
    const f = api();
    await mount();
    await act(async () => link("Send raw bytes")!.click());
    await typeInto("Contract", CONTRACT);
    await typeInto("Message", "Hello");
    expect(form().querySelector(".sg-row-err")?.textContent).toBe("A message starts with 0x and is whole bytes.");
    expect(send().disabled).toBe(true);
    await typeInto("Message", "0x1234");
    expect(form().querySelector(".sg-row-err")).toBeNull();
    await act(async () => { send().click(); });
    await flush();
    expect(sentData(f)).toBe("0x1234");
  });
  it("Send text brings valid UTF-8 back as text; otherwise the link is off and the field stays raw", async () => {
    api();
    await mount();
    await act(async () => link("Send raw bytes")!.click());
    await typeInto("Message", "0xc3a9");
    await act(async () => link("Send text")!.click());
    expect(message_().value).toBe("é");
    await act(async () => link("Send raw bytes")!.click());
    await typeInto("Message", "0xff");
    expect(link("Send text")!.disabled).toBe(true);
    await act(async () => link("Send text")!.click());
    expect(message_().value).toBe("0xff");
    expect(message_().placeholder).toBe("0x…");
  });
  it("an empty raw field goes back to text", async () => {
    api();
    await mount();
    await act(async () => link("Send raw bytes")!.click());
    expect(link("Send text")!.disabled).toBe(false);
    await act(async () => link("Send text")!.click());
    expect(message_().placeholder).toBe("Write your message");
  });
  it("a pasted whole-byte 0x value in the text field says This looks like raw bytes. and offers Send it as raw bytes", async () => {
    api();
    await mount();
    expect(text()).not.toContain("This looks like raw bytes.");
    await typeInto("Message", "Hello");
    expect(text()).not.toContain("This looks like raw bytes.");
    await typeInto("Message", "0x123");
    expect(text()).not.toContain("This looks like raw bytes.");
    await typeInto("Message", "0x");
    expect(text()).not.toContain("This looks like raw bytes.");
    await typeInto("Message", " 0x1234 ");
    expect(text()).toContain("This looks like raw bytes.");
    expect(link("Send it as raw bytes")).toBeDefined();
  });
  it("Send it as raw bytes keeps the pasted value as the bytes; the toggle above it still turns the text into its hex", async () => {
    const f = api();
    await mount();
    await typeInto("Contract", CONTRACT);
    await typeInto("Message", "0x1234");
    await act(async () => link("Send it as raw bytes")!.click());
    expect(message_().value).toBe("0x1234");
    expect(message_().placeholder).toBe("0x…");
    expect(link("Send text")).toBeDefined();
    expect(text()).not.toContain("This looks like raw bytes.");
    await act(async () => { send().click(); });
    await flush();
    expect(sentData(f)).toBe("0x1234");
  });
  it("the hint changes nothing until it is clicked: the text is sent as its characters", async () => {
    const f = api();
    await mount();
    await fill("0x1234");
    expect(text()).toContain("This looks like raw bytes.");
    await act(async () => { send().click(); });
    await flush();
    expect(sentData(f)).toBe("0x307831323334");
  });
  it("after a send the message is emptied, in either mode", async () => {
    api();
    await mount();
    await fill("Hello");
    await act(async () => { send().click(); });
    await flush();
    expect(message_().value).toBe("");
  });
  it("with the switch off the field is the old one: 0x placeholder, hex only, no link", async () => {
    api();
    await mount({ screens: false });
    expect(message_().placeholder).toBe("0x…");
    expect(link("Send raw bytes")).toBeUndefined();
    await typeInto("Contract", CONTRACT);
    await typeInto("Message", "Hello");
    expect(form().querySelector(".sg-row-err")?.textContent).toBe("A message starts with 0x and is whole bytes.");
  });
});
