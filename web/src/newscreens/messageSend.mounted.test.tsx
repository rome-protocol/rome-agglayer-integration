// @vitest-environment jsdom
// The Messages page's send form, mounted: its fields and words, the checks as typed, a send from an EVM wallet both ways, the Solana wallet behind its own switch, and the Solana wallet's claim.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { message } from "../messages/fixtures";
import type { StepSigners } from "../steps/run";
import { PossiblySent, RowError } from "../wallet/errors";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import { MessagesLoading, NewMessages, type MessagesPageProps } from "./MessagesPage";

const LEDE = "Send a message to a contract on another chain. See the messages you sent, look up the messages sent from or to a contract, and claim them.";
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
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const CONTRACT = "0x67326ebaf507ac3990e0206f094fee20f2eebc1c";
const DATA = "0x1234";

const step = (over: Record<string, unknown> = {}) => ({ id: "send", kind: "evm-tx", chain: "Ethereum Sepolia", networkId: 0, to: "0xb1", data: "0x01", value: "0", label: "Send a message to Rome Hadrian", oneTime: false, skipIf: null, ...over });

interface Net { sendAnswer?: () => Response; recordAnswer?: () => Response | Promise<Response>; claimAnswer?: () => Response; list?: unknown[] }
/** The API by route and method. */
function api(n: Net = {}) {
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url, "https://x.invalid");
    if (init?.method === "POST" && u.pathname === "/v1/messages/send") return n.sendAnswer?.() ?? new Response(JSON.stringify({ steps: [step()], origin: EVM }));
    if (init?.method === "POST" && u.pathname === "/v1/messages") return n.recordAnswer?.() ?? new Response(JSON.stringify({ created: true, messages: [message({ id: "new" })] }), { status: 201 });
    if (u.pathname.endsWith("/claim")) return n.claimAnswer?.() ?? new Response(JSON.stringify({ steps: [step({ id: "claim:m-in", kind: "rome-call-from-solana", chain: "Rome Hadrian", networkId: 74, label: "Claim on Rome Hadrian" })] }));
    return new Response(JSON.stringify({ items: n.list ?? [], next: null }));
  });
  vi.stubGlobal("fetch", f);
  return f;
}
const calls = (f: ReturnType<typeof api>, method: string, path: string) => f.mock.calls.filter((c) => (c[1]?.method ?? "GET") === method && new URL(String(c[0]), "https://x.invalid").pathname === path);

const signers = (over: Partial<StepSigners> = {}) => ({ evmTx: vi.fn(async () => "0xhash"), romeCall: vi.fn(async () => "0xrome"), solanaInstructions: vi.fn(), ...over }) as StepSigners & { evmTx: ReturnType<typeof vi.fn>; romeCall: ReturnType<typeof vi.fn> };
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const mount = async (over: Partial<MessagesPageProps> = {}) => {
  await act(async () => root.render(<NewMessages chains={chains} wallets={{ evm: EVM, solana: null }} signers={signers()} networks={[0, 37]} {...over} />));
  await flush();
};
const text = () => host.textContent ?? "";
const form = () => host.querySelector<HTMLFormElement>("form.sg-msg-send")!;
const field = (label: string) => [...host.querySelectorAll<HTMLLabelElement>("form.sg-msg-send label")].find((l) => l.querySelector(".sg-mono-label")?.textContent === label)!;
const input = (label: string) => field(label).querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea")!;
const select = (label: string) => field(label).querySelector<HTMLSelectElement>("select")!;
const send = () => form().querySelector<HTMLButtonElement>("button.sg-cta")!;
const options = (label: string) => [...select(label).options].map((o) => o.textContent);
const typeInto = async (label: string, value: string) => {
  const el = input(label);
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
};
const choose = async (label: string, value: string) => {
  const el = select(label);
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value); el.dispatchEvent(new Event("change", { bubbles: true })); });
};
const fill = async () => { await typeInto("Contract", CONTRACT); await typeInto("Message", DATA); };
const click = async () => { await act(async () => { send().click(); }); await flush(); };

describe("the form", () => {
  it("is there when the page has its signers, with the words of the proposal", async () => {
    api();
    await mount();
    expect(host.querySelector("section[aria-label='Send a message']")).not.toBeNull();
    expect(text()).toContain("Send a message to a contract on another chain. See the messages you sent");
    expect([...host.querySelectorAll(".sg-msg-field .sg-mono-label")].map((e) => e.textContent)).toEqual(["From", "To", "Contract", "Message"]);
    expect(text()).toContain("The contract on Rome Hadrian that reads the message.");
    expect(text()).toContain("The bytes the contract reads, starting 0x. Up to 8,192 bytes.");
    expect(send().textContent).toBe("Send message");
  });
  it("is not there without the page's signers (scope A: no send)", async () => {
    api();
    await mount({ signers: undefined });
    expect(host.querySelector("form.sg-msg-send")).toBeNull();
    expect([...host.querySelectorAll("h2")].map((h) => h.textContent)).not.toContain("Send a message");
  });
  it("starts from the other chain into Rome; From Rome the To list holds the other chains, and back", async () => {
    api();
    await mount();
    expect((select("From")).value).toBe("0");
    expect(options("From")).toEqual(["Rome Hadrian", "Ethereum Sepolia", "Katana Bokuto"]);
    expect(options("To")).toEqual(["Rome Hadrian"]);
    await choose("From", "74");
    expect(options("To")).toEqual(["Ethereum Sepolia", "Katana Bokuto"]);
    await typeInto("Contract", CONTRACT);
    expect(text()).toContain("The contract on Ethereum Sepolia that reads the message.");
    await choose("To", "37");
    expect(text()).toContain("The contract on Katana Bokuto that reads the message.");
    await choose("From", "0");
    expect(options("To")).toEqual(["Rome Hadrian"]);
  });
  it("checks what is typed: the zero address, a contract that is not one, a message with no 0x or half a byte, a message too big", async () => {
    api();
    await mount();
    expect(send().disabled).toBe(true);
    await typeInto("Contract", `0x${"0".repeat(40)}`);
    expect(text()).toContain("Pick a contract. The zero address won't work.");
    await typeInto("Contract", "0x12");
    expect(text()).toContain("That is not a contract address.");
    await typeInto("Contract", CONTRACT);
    await typeInto("Message", "1234");
    expect(text()).toContain("A message starts with 0x and is whole bytes.");
    await typeInto("Message", "0x123");
    expect(text()).toContain("A message starts with 0x and is whole bytes.");
    await typeInto("Message", `0x${"ab".repeat(8193)}`);
    expect(text()).toContain("That message is too big. The most is 8,192 bytes.");
    expect(send().disabled).toBe(true);
    await typeInto("Message", DATA);
    expect(host.querySelectorAll("form.sg-msg-send [role=alert]")).toHaveLength(0);
    expect(send().disabled).toBe(false);
  });
  it("uses no word the copy rules keep out: no 'receive', no 'hex'", async () => {
    api();
    await mount();
    await fill();
    expect(form().textContent).not.toMatch(/receiv|\bhex\b/i);
  });
});

describe("a send from an EVM wallet", () => {
  it("into Rome: asks the API for the steps, the EVM wallet signs, the API is told, the page says Sent and reads its lists again", async () => {
    const f = api();
    const s = signers();
    await mount({ signers: s });
    await fill();
    const before = calls(f, "GET", "/v1/messages").length;
    await click();
    const built = calls(f, "POST", "/v1/messages/send");
    expect(built).toHaveLength(1);
    expect(JSON.parse(String(built[0]![1]!.body))).toEqual({ from: 0, to: 74, receiver: CONTRACT, data: DATA, wallet: EVM });
    expect(s.evmTx).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(calls(f, "POST", "/v1/messages")[0]![1]!.body))).toEqual({ networkId: 0, txHash: "0xhash" });
    expect(text()).toContain("Sent. It shows in your messages.");
    expect(host.querySelector<HTMLAnchorElement>("a[href='https://sepolia.scan.example/tx/0xhash']")?.textContent).toBe("View transaction");
    expect(calls(f, "GET", "/v1/messages").length).toBeGreaterThan(before);
  });
  it("after a send the Message is cleared and the button is held until a message is typed: one more click cannot send the same message again", async () => {
    const f = api();
    await mount();
    await fill();
    await click();
    expect(text()).toContain("Sent. It shows in your messages.");
    expect(input("Message").value).toBe("");
    expect(input("Contract").value).toBe(CONTRACT);
    expect(send().disabled).toBe(true);
    await click();
    expect(calls(f, "POST", "/v1/messages/send")).toHaveLength(1);
    await typeInto("Message", "0x56");
    expect(send().disabled).toBe(false);
  });
  it("a send that landed and then went wrong is not offered again either: the Message is cleared", async () => {
    api();
    await mount({ signers: signers({ evmTx: vi.fn(async () => "") as StepSigners["evmTx"] }) });
    await fill();
    await click();
    expect(host.querySelector("form.sg-msg-send .sg-row-err")).not.toBeNull();
    expect(input("Message").value).toBe("");
    expect(send().disabled).toBe(true);
  });
  it("out of Rome: the same, recorded under the Rome network", async () => {
    const f = api({ sendAnswer: () => new Response(JSON.stringify({ steps: [step({ chain: "Rome Hadrian", networkId: 74 })], origin: EVM })) });
    await mount();
    await choose("From", "74");
    await fill();
    await click();
    expect(JSON.parse(String(calls(f, "POST", "/v1/messages/send")[0]![1]!.body))).toMatchObject({ from: 74, to: 0, wallet: EVM });
    expect(JSON.parse(String(calls(f, "POST", "/v1/messages")[0]![1]!.body))).toEqual({ networkId: 74, txHash: "0xhash" });
  });
  it("says what the button is doing: the wallet is asked, then the API is told", async () => {
    api();
    let answer: (h: string) => void = () => {};
    const s = signers({ evmTx: vi.fn((_s, hooks) => new Promise<string>((r) => { hooks?.walletAsked(); answer = r; })) as StepSigners["evmTx"] });
    await mount({ signers: s });
    await fill();
    await click();
    expect(send().textContent).toBe("Confirm in your wallet (1 of 1)");
    expect(send().disabled).toBe(true);
    await act(async () => { answer("0xhash"); });
    await flush();
    expect(send().textContent).toBe("Send message");
  });
  it("while the API is told, the button already says Sent: the person's own transaction is done", async () => {
    let release: (r: Response) => void = () => {};
    api({ recordAnswer: () => new Promise<Response>((r) => { release = r; }) });
    await mount();
    await fill();
    await click();
    expect(send().textContent).toBe("Sent. Adding it to your messages…");
    expect(send().disabled).toBe(true);
    await act(async () => { release(new Response(JSON.stringify({ created: true, messages: [message({ id: "new" })] }), { status: 201 })); });
    await flush();
    expect(send().textContent).toBe("Send message");
  });
  it("a receiver with no code is said while the wallet is asked, and the send goes on", async () => {
    api({ sendAnswer: () => new Response(JSON.stringify({ steps: [step()], origin: EVM, warnings: ["receiver_has_no_code"] })) });
    const s = signers();
    await mount({ signers: s });
    await fill();
    await click();
    expect(text()).toContain("There is no contract at this address on Rome Hadrian. The message would arrive and do nothing.");
    expect(s.evmTx).toHaveBeenCalledTimes(1);
  });
  it("the wallet is cancelled: the line says nothing was sent, and the button offers the send again", async () => {
    const f = api();
    await mount({ signers: signers({ evmTx: vi.fn(async () => { throw new RowError("A1"); }) as StepSigners["evmTx"] }) });
    await fill();
    await click();
    expect(host.querySelector("form.sg-msg-send .sg-row-err")?.textContent).toContain("Nothing was sent.");
    expect(calls(f, "POST", "/v1/messages")).toHaveLength(0);
    expect(send().disabled).toBe(false);
  });
  it("the API refuses the send (the node would fail it): the words say so and nothing is signed", async () => {
    const s = signers();
    api({ sendAnswer: () => new Response(JSON.stringify({ error: "send_would_fail", message: "x" }), { status: 409 }) });
    await mount({ signers: s });
    await fill();
    await click();
    expect(host.querySelector("form.sg-msg-send .sg-row-err")?.textContent).toContain("This message would fail on Ethereum Sepolia. Nothing was sent.");
    expect(s.evmTx).not.toHaveBeenCalled();
  });
  it("editing a field after the answer takes the answer away", async () => {
    api();
    await mount();
    await fill();
    await click();
    expect(text()).toContain("Sent. It shows in your messages.");
    await typeInto("Message", "0x56");
    expect(text()).not.toContain("Sent. It shows in your messages.");
  });
  it("the API has no row yet after a minute: just Sent, with the link to the transaction, and nothing about how long it takes", async () => {
    api({ recordAnswer: () => new Response("{}", { status: 404 }) });
    await mount();
    await fill();
    vi.useFakeTimers();
    try {
      await act(async () => { send().click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(70_000); });
      expect(text()).not.toContain("It shows in your messages");
      expect(text()).not.toMatch(/minute|moment|few seconds/i);
      expect(host.querySelector("form.sg-msg-send p[role=status]")?.textContent).toMatch(/^Sent\./);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a send whose receipt never came", () => {
  it("the wallet hashed it, the API has no record after a minute: it does not say Sent. It says to check the wallet, keeps the link, clears the Message and offers no Try again", async () => {
    api({ recordAnswer: () => new Response("{}", { status: 404 }) });
    await mount({ signers: signers({ evmTx: vi.fn(async () => { throw new PossiblySent("0xmaybe"); }) }) });
    await fill();
    vi.useFakeTimers();
    try {
      await act(async () => { send().click(); });
      await act(async () => { await vi.advanceTimersByTimeAsync(70_000); });
    } finally {
      vi.useRealTimers();
    }
    await flush();
    const note = host.querySelector("form.sg-msg-send .sg-row-err")!;
    expect(note.textContent).toMatch(/before sending again/);
    expect(form().textContent).not.toMatch(/Sent\./);
    expect(note.querySelector<HTMLAnchorElement>("a[href='https://sepolia.scan.example/tx/0xmaybe']")?.textContent).toBe("View transaction");
    expect(input("Message").value).toBe("");
    expect(send().disabled).toBe(true);
    expect([...note.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Try again");
  });
});

describe("the chains the form offers (only the networks the deploy names)", () => {
  it("offers Rome and the named chains only: an untested chain is in neither list", async () => {
    api();
    await mount({ networks: [0] });
    expect(options("From")).toEqual(["Rome Hadrian", "Ethereum Sepolia"]);
    expect(options("To")).toEqual(["Rome Hadrian"]);
    await choose("From", "74");
    expect(options("To")).toEqual(["Ethereum Sepolia"]);
    expect(text()).not.toContain("Katana Bokuto");
  });
  it("names no chain (the setting is empty or absent): no form and no Send a message section; the lede is the same as with the form", async () => {
    api();
    for (const networks of [[], undefined]) {
      await mount({ networks });
      expect(host.querySelector("form.sg-msg-send"), String(networks)).toBeNull();
      expect([...host.querySelectorAll("h2")].map((h) => h.textContent), String(networks)).not.toContain("Send a message");
      expect(host.querySelector(".sg-lede")?.textContent, String(networks)).toBe(LEDE);
      expect(host.querySelector("section[aria-label='Messages']")).not.toBeNull();
    }
  });
  it("a named id the chain list does not hold offers nothing; the Rome chain is never the only end", async () => {
    api();
    await mount({ networks: [999] });
    expect(host.querySelector("form.sg-msg-send")).toBeNull();
  });
});

describe("no wallet, or the wrong kind", () => {
  it("with no wallet the button asks for one and opens the chooser", async () => {
    const f = api();
    await mount({ wallets: { evm: null, solana: null } });
    await fill();
    expect(send().textContent).toBe("Connect a wallet");
    expect(send().disabled).toBe(false);
    const seen = vi.fn();
    window.addEventListener(CONNECT_EVENT, seen);
    await click();
    window.removeEventListener(CONNECT_EVENT, seen);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(calls(f, "POST", "/v1/messages/send")).toHaveLength(0);
  });
  it("a Solana wallet alone is told sending from the chain needs an EVM wallet, and the button opens the chooser on EVM", async () => {
    const f = api();
    await mount({ wallets: { evm: null, solana: SOL } });
    expect(text()).toContain("Sending from Ethereum Sepolia needs an EVM wallet.");
    expect(send().textContent).toBe("Connect an EVM wallet");
    const seen = vi.fn((e: Event) => (e as CustomEvent).detail);
    window.addEventListener(CONNECT_EVENT, seen);
    await click();
    window.removeEventListener(CONNECT_EVENT, seen);
    expect(seen).toHaveReturnedWith({ lane: "evm" });
    expect(calls(f, "POST", "/v1/messages/send")).toHaveLength(0);
  });
});

describe("a Solana wallet behind its own switch", () => {
  const out = async (over: Partial<MessagesPageProps>) => {
    await mount({ wallets: { evm: null, solana: SOL }, ...over });
    await choose("From", "74");
    await fill();
  };
  it("switch off: out of Rome it needs an EVM wallet too, and nothing is asked of the API", async () => {
    const f = api();
    await out({ solana: false });
    expect(text()).toContain("Sending from Rome Hadrian needs an EVM wallet.");
    await click();
    expect(calls(f, "POST", "/v1/messages/send")).toHaveLength(0);
  });
  it("switch on: out of Rome the Solana wallet sends, one v1 call, recorded with the wallet", async () => {
    const f = api({ sendAnswer: () => new Response(JSON.stringify({ steps: [step({ kind: "rome-call-from-solana", chain: "Rome Hadrian", networkId: 74 })], origin: EVM })) });
    const s = signers();
    await out({ solana: true, signers: s });
    expect(text()).not.toContain("needs an EVM wallet");
    expect(send().textContent).toBe("Send message");
    await click();
    expect(JSON.parse(String(calls(f, "POST", "/v1/messages/send")[0]![1]!.body))).toMatchObject({ from: 74, to: 0, wallet: SOL });
    expect(s.romeCall).toHaveBeenCalledTimes(1);
    expect(s.evmTx).not.toHaveBeenCalled();
    expect(JSON.parse(String(calls(f, "POST", "/v1/messages")[0]![1]!.body))).toEqual({ networkId: 74, txHash: "0xrome", solanaWallet: SOL });
    expect(text()).toContain("Sent. It shows in your messages.");
  });
  it("switch on: a message too large for one Solana-wallet transaction says it needs an EVM wallet, with no Reload and no Report, and nothing is signed", async () => {
    const f = api({ sendAnswer: () => new Response(JSON.stringify({ error: "message_too_large_for_solana_wallet", message: "This message's data is too large for a Solana wallet to send or claim in one transaction. Use an EVM wallet." }), { status: 400 }) });
    const s = signers();
    await out({ solana: true, signers: s });
    await click();
    expect(calls(f, "POST", "/v1/messages/send")).toHaveLength(1);
    const line = host.querySelector("form.sg-msg-send .sg-row-err")!;
    expect(line.textContent).toContain("This message is too big for a Solana wallet to send. It needs an EVM wallet. Nothing was sent.");
    expect(line.textContent).not.toMatch(/reload|report|prepare/i);
    expect(line.querySelector("button")).toBeNull();
    expect(s.romeCall).not.toHaveBeenCalled();
  });
  it("switch on: into Rome it still needs an EVM wallet, on the other chain", async () => {
    api();
    await mount({ wallets: { evm: null, solana: SOL }, solana: true });
    await fill();
    expect(text()).toContain("Sending from Ethereum Sepolia needs an EVM wallet.");
  });
  it("with an EVM wallet too, the EVM wallet sends", async () => {
    const f = api({ sendAnswer: () => new Response(JSON.stringify({ steps: [step({ chain: "Rome Hadrian", networkId: 74 })], origin: EVM })) });
    const s = signers();
    await mount({ wallets: { evm: EVM, solana: SOL }, solana: true, signers: s });
    await choose("From", "74");
    await fill();
    await click();
    expect(JSON.parse(String(calls(f, "POST", "/v1/messages/send")[0]![1]!.body))).toMatchObject({ wallet: EVM });
    expect(s.evmTx).toHaveBeenCalledTimes(1);
  });
});

describe("Claim by a Solana wallet", () => {
  const into = message({ id: "m-in" });
  const out = message({ id: "m-out", source: { networkId: 74, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" } });
  const rowOf = (needle: string) => [...host.querySelectorAll<HTMLElement>("li .sg-lrow")].find((r) => r.textContent!.includes(needle))!;
  it("switch off: a ready message into Rome has no Claim for a Solana wallet alone, only the line that it needs an EVM wallet", async () => {
    api({ list: [into] });
    await mount({ wallets: { evm: null, solana: SOL }, solana: false });
    expect(rowOf("Sepolia").querySelector("button")).toBeNull();
    expect(rowOf("Sepolia").textContent).toContain("Claim on Rome Hadrian needs an EVM wallet.");
  });
  it("switch on: Claim is there, takes the claim step for the Solana wallet, signs it as one call and says Arrived", async () => {
    const f = api({ list: [into] });
    const s = signers();
    await mount({ wallets: { evm: null, solana: SOL }, solana: true, signers: s });
    const claim = rowOf("Sepolia").querySelector<HTMLButtonElement>("button")!;
    expect(claim.textContent).toBe("Claim");
    await act(async () => { claim.click(); });
    await flush();
    expect(calls(f, "GET", "/v1/messages/m-in/claim").map((c) => new URL(String(c[0]), "https://x.invalid").search)).toEqual([`?solanaWallet=${SOL}`]);
    expect(s.romeCall).toHaveBeenCalledTimes(1);
    expect(text()).toContain("Arrived on Rome Hadrian.");
  });
  it("switch on: a claim too large for one Solana-wallet transaction says Claim needs an EVM wallet, with no Reload and no Report, and nothing is signed", async () => {
    api({ list: [into], claimAnswer: () => new Response(JSON.stringify({ error: "message_too_large_for_solana_wallet", message: "Use an EVM wallet." }), { status: 400 }) });
    const s = signers();
    await mount({ wallets: { evm: null, solana: SOL }, solana: true, signers: s });
    await act(async () => { rowOf("Sepolia").querySelector<HTMLButtonElement>("button")!.click(); });
    await flush();
    const row = rowOf("Sepolia");
    expect(row.textContent).toContain("Claim on Rome Hadrian needs an EVM wallet.");
    expect(row.textContent).not.toMatch(/reload|report|prepare/i);
    expect(row.querySelector(".sg-row-err button")).toBeNull();
    expect(s.romeCall).not.toHaveBeenCalled();
  });
  it("switch on: a claim that fails with an error the table does not know has no Open Activity button, because the Solana wallet has no Activity to open", async () => {
    api({ list: [into] });
    const s = signers({ romeCall: vi.fn(async () => { throw new Error("x"); }) });
    await mount({ wallets: { evm: null, solana: SOL }, solana: true, signers: s });
    await act(async () => { rowOf("Sepolia").querySelector<HTMLButtonElement>("button")!.click(); });
    await flush();
    const row = rowOf("Sepolia");
    expect(row.querySelector(".sg-row-err")).not.toBeNull();
    expect([...row.querySelectorAll("button")].map((b) => b.textContent)).not.toContain("Open Activity");
    expect(row.textContent).not.toContain("Open Activity");
  });
  it("switch on: a message out of Rome is still claimed on the other chain by an EVM wallet only", async () => {
    api({ list: [out] });
    await mount({ wallets: { evm: null, solana: SOL }, solana: true });
    expect(rowOf("Rome Hadrian").querySelector("button")).toBeNull();
    expect(rowOf("Rome Hadrian").textContent).toContain("Claim on Ethereum Sepolia needs an EVM wallet.");
  });
  it("switch on with an EVM wallet: Claim goes through the Claim tab's pipeline, as before", async () => {
    api({ list: [into] });
    const run = vi.fn();
    await mount({ wallets: { evm: EVM, solana: SOL }, solana: true, claims: { uiOf: () => ({ kind: "idle" }), busy: false, run, evm: EVM } });
    await act(async () => { rowOf("Sepolia").querySelector<HTMLButtonElement>("button")!.click(); });
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("the lede does not depend on a setting", () => {
  it("is the full line with the form, without it, and while the switches load", async () => {
    api();
    await mount({ networks: [0] });
    expect(host.querySelector("form.sg-msg-send")).not.toBeNull();
    expect(host.querySelector(".sg-lede")?.textContent).toBe(LEDE);
    await mount({ networks: undefined });
    expect(host.querySelector(".sg-lede")?.textContent).toBe(LEDE);
    await act(async () => root.render(<MessagesLoading />));
    expect(host.querySelector(".sg-lede")?.textContent).toBe(LEDE);
  });
});
