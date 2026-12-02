// @vitest-environment jsdom
// Solana in the picker and the wallet the From entry decides (messagesScreens).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { message } from "../messages/fixtures";
import type { StepSigners } from "../steps/run";
import { CONNECT_EVENT } from "../wallet/connectEvent";
import { NewMessages, type MessagesPageProps } from "./MessagesPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const chain = (networkId: number, name: string, kind: ChainView["kind"], over: Partial<ChainView> = {}): ChainView => ({ networkId, name, kind, nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 100 + networkId, ...over });
const SOLANA = { cluster: "devnet", explorerUrl: "https://sol.example" };
const hadrian = [chain(74, "Rome Hadrian", "rome", { solana: SOLANA }), chain(0, "Ethereum Sepolia", "ethereum"), chain(37, "Katana Bokuto", "agglayer")];
const rubicon = [chain(1, "Rome Rubicon", "rome", { solana: SOLANA }), chain(0, "Ethereum", "ethereum")];
const EVM = "0x5667b3700b4a021cc475157cbf3de2d756fae597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const CONTRACT = "0x67326ebaf507ac3990e0206f094fee20f2eebc1c";
const step = (over: Record<string, unknown> = {}) => ({ id: "send", kind: "evm-tx", chain: "Ethereum Sepolia", networkId: 0, to: "0xb1", data: "0x01", value: "0", label: "Send a message to Rome Hadrian", oneTime: false, skipIf: null, ...over });

function api(sendAnswer?: () => Response) {
  const f = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url, "https://x.invalid");
    if (init?.method === "POST" && u.pathname === "/v1/messages/send") return sendAnswer?.() ?? new Response(JSON.stringify({ steps: [step()], origin: EVM }));
    if (init?.method === "POST" && u.pathname === "/v1/messages") return new Response(JSON.stringify({ created: true, messages: [message({ id: "new" })] }), { status: 201 });
    return new Response(JSON.stringify({ items: [], next: null }));
  });
  vi.stubGlobal("fetch", f);
  return f;
}
const calls = (f: ReturnType<typeof api>, method: string, path: string) => f.mock.calls.filter((c) => (c[1]?.method ?? "GET") === method && new URL(String(c[0]), "https://x.invalid").pathname === path);
const signers = () => ({ evmTx: vi.fn(async () => "0xhash"), romeCall: vi.fn(async () => "0xrome"), solanaInstructions: vi.fn() }) as unknown as StepSigners & { evmTx: ReturnType<typeof vi.fn>; romeCall: ReturnType<typeof vi.fn> };
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const mount = async (over: Partial<MessagesPageProps> = {}) => {
  await act(async () => root.render(<NewMessages chains={hadrian} wallets={{ evm: EVM, solana: null }} signers={signers()} networks={[0, 37]} solana screens {...over} />));
  await flush();
};
const text = () => host.textContent ?? "";
const form = () => host.querySelector<HTMLFormElement>("form.sg-msg-send")!;
const send = () => form().querySelector<HTMLButtonElement>("button.sg-cta")!;
const by = () => form().querySelector(".sg-msg-by")?.textContent;
const endButton = (label: "From" | "To") => form().querySelector<HTMLButtonElement>(`button.sg-endbtn[aria-label^="${label}:"]`)!;
const tiles = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] .sg-tile')];
const tile = (name: string) => tiles().find((t) => t.querySelector("b")?.textContent === name)!;
const small = (name: string) => tile(name).querySelector("small")?.textContent ?? null;
const press = (el: Element) => act(async () => { (el as HTMLElement).click(); });
const open = async (label: "From" | "To") => press(endButton(label));
const pick = async (label: "From" | "To", name: string) => { await open(label); await press(tile(name)); };
const typeInto = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => { Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value); el.dispatchEvent(new Event("input", { bubbles: true })); });
};
const fill = async () => { await typeInto(form().querySelector<HTMLInputElement>("input.mono")!, CONTRACT); await typeInto(form().querySelector<HTMLTextAreaElement>("textarea")!, "Hello"); };
const click = async () => { await act(async () => { send().click(); }); await flush(); };
const connects = (): unknown[] => { const seen: unknown[] = []; window.addEventListener(CONNECT_EVENT, (e) => seen.push((e as CustomEvent).detail), { once: false }); return seen; };

describe("Solana is a choice in From and To", () => {
  it("Hadrian today: From lists the chains, the Rome chain and Solana, all open; the small line is the connected wallet's name, or the kind", async () => {
    api();
    await mount({ wallets: { evm: EVM, solana: SOL }, walletNames: { evm: "MetaMask", solana: "Phantom" } });
    await open("From");
    expect(tiles().map((t) => t.querySelector("b")?.textContent)).toEqual(["Rome Hadrian", "Ethereum Sepolia", "Katana Bokuto", "Solana"]);
    expect(tiles().every((t) => !t.disabled)).toBe(true);
    expect(["Rome Hadrian", "Ethereum Sepolia", "Katana Bokuto", "Solana"].map(small)).toEqual(["MetaMask", "MetaMask", "MetaMask", "Phantom"]);
  });

  it("with no wallet connected the entries say EVM wallets and Solana wallets", async () => {
    api();
    await mount({ wallets: { evm: null, solana: null } });
    await open("From");
    expect(["Rome Hadrian", "Ethereum Sepolia", "Solana"].map(small)).toEqual(["EVM wallets", "EVM wallets", "Solana wallets"]);
  });

  it("Rubicon today (Solana switch off): Solana reads Not yet open in From and in To, and cannot be picked", async () => {
    api();
    await mount({ chains: rubicon, networks: [0], solana: false, wallets: { evm: EVM, solana: SOL } });
    await open("From");
    expect(tiles().map((t) => t.querySelector("b")?.textContent)).toEqual(["Rome Rubicon", "Ethereum", "Solana"]);
    expect(tile("Solana").disabled).toBe(true);
    expect(small("Solana")).toBe("Not yet open");
    await press(tile("Solana"));
    expect(endButton("From").getAttribute("aria-label")).toBe("From: Ethereum, EVM wallets");
    await press(document.querySelector('[role="dialog"] button[aria-label="Close"]')!);
    await open("To");
    expect(tiles().map((t) => t.querySelector("b")?.textContent)).toEqual(["Rome Rubicon", "Solana"]);
    expect(tile("Solana").disabled).toBe(true);
    expect(small("Solana")).toBe("Not yet open");
  });

  it("the entry's name and line do not change with the switch: on, Solana is the same entry, open", async () => {
    api();
    await mount({ chains: rubicon, networks: [0], solana: true });
    await open("To");
    expect(tiles().map((t) => t.querySelector("b")?.textContent)).toEqual(["Rome Rubicon", "Solana"]);
    expect(tile("Solana").disabled).toBe(false);
  });

  it("from Rome or from Solana the To list is the other chains", async () => {
    api();
    await mount({ wallets: { evm: EVM, solana: SOL } });
    await pick("From", "Solana");
    await open("To");
    expect(tiles().map((t) => t.querySelector("b")?.textContent)).toEqual(["Ethereum Sepolia", "Katana Bokuto"]);
  });

  it("with two Rome chains there is one Solana entry for each, with the Rome chain's name in its small line", async () => {
    api();
    const two = [...hadrian, chain(75, "Rome Alpha", "rome", { solana: SOLANA })];
    await mount({ chains: two, wallets: { evm: null, solana: null } });
    await open("From");
    const solana = tiles().filter((t) => t.querySelector("b")?.textContent === "Solana");
    expect(solana.map((t) => t.querySelector("small")?.textContent)).toEqual(["Solana wallets · Rome Hadrian", "Solana wallets · Rome Alpha"]);
  });
});

describe("From Solana and To Solana send as designed", () => {
  it("From Solana: the Solana wallet signs the call on the Rome chain, one v1 call, recorded with the wallet; the EVM wallet is not used", async () => {
    const f = api(() => new Response(JSON.stringify({ steps: [step({ kind: "rome-call-from-solana", chain: "Rome Hadrian", networkId: 74 })], origin: EVM })));
    const s = signers();
    await mount({ wallets: { evm: EVM, solana: SOL }, signers: s });
    await pick("From", "Solana");
    await fill();
    expect(by()).toBe("Sent by BsdL…YxMX.");
    // the line changes with the pick, so a screen reader is told
    expect(form().querySelector(".sg-msg-by")?.getAttribute("role")).toBe("status");
    expect(send().textContent).toBe("Send message");
    await click();
    expect(JSON.parse(String(calls(f, "POST", "/v1/messages/send")[0]![1]!.body))).toMatchObject({ from: 74, to: 0, wallet: SOL });
    expect(s.romeCall).toHaveBeenCalledTimes(1);
    expect(s.evmTx).not.toHaveBeenCalled();
    expect(JSON.parse(String(calls(f, "POST", "/v1/messages")[0]![1]!.body))).toEqual({ networkId: 74, txHash: "0xrome", solanaWallet: SOL });
  });

  it("To Solana: the message goes To the Rome chain, and the Contract line says it is a contract that acts on Solana", async () => {
    const f = api();
    await mount({ wallets: { evm: EVM, solana: null } });
    await pick("To", "Solana");
    expect(text()).toContain("The contract on Rome Hadrian that acts on Solana.");
    await fill();
    await click();
    expect(JSON.parse(String(calls(f, "POST", "/v1/messages/send")[0]![1]!.body))).toMatchObject({ from: 0, to: 74, wallet: EVM });
  });

  it("To the Rome chain keeps its own line", async () => {
    api();
    await mount();
    expect(text()).toContain("The contract on Rome Hadrian that reads the message.");
  });
});

describe("the From entry decides the wallet, and the form says which one before the button", () => {
  it("both connected: the default is an EVM entry and the line names the EVM address; picking Solana changes the line, and picking back changes it again", async () => {
    api();
    await mount({ wallets: { evm: EVM, solana: SOL } });
    expect(endButton("From").getAttribute("aria-label")).toBe("From: Ethereum Sepolia, EVM wallets");
    expect(by()).toBe("Sent by 0x5667…e597.");
    await pick("From", "Solana");
    expect(by()).toBe("Sent by BsdL…YxMX.");
    await pick("From", "Katana Bokuto");
    expect(by()).toBe("Sent by 0x5667…e597.");
  });

  it("the default never changes under the person after they pick", async () => {
    api();
    await mount({ wallets: { evm: null, solana: null } });
    await pick("From", "Katana Bokuto");
    await mount({ wallets: { evm: EVM, solana: SOL } });
    expect(endButton("From").getAttribute("aria-label")).toBe("From: Katana Bokuto, EVM wallets");
  });

  it("a Solana wallet alone starts on the Solana entry and can send", async () => {
    api();
    await mount({ wallets: { evm: null, solana: SOL } });
    expect(endButton("From").getAttribute("aria-label")).toBe("From: Solana, Solana wallets");
    expect(send().textContent).toBe("Send message");
  });

  it("with Solana not open a Solana wallet alone is asked for an EVM wallet", async () => {
    api();
    await mount({ wallets: { evm: null, solana: SOL }, solana: false });
    expect(endButton("From").getAttribute("aria-label")).toBe("From: Ethereum Sepolia, EVM wallets");
    expect(send().textContent).toBe("Connect an EVM wallet");
    expect(by()).toBe("Sending from Ethereum Sepolia needs an EVM wallet.");
  });

  it("an EVM entry with only a Solana wallet: the button asks for an EVM wallet, opens the connect dialog for EVM only, and a line says why", async () => {
    api();
    await mount({ wallets: { evm: null, solana: SOL } });
    await pick("From", "Ethereum Sepolia");
    expect(by()).toBe("Sending from Ethereum Sepolia needs an EVM wallet.");
    expect(send().textContent).toBe("Connect an EVM wallet");
    const seen = connects();
    await click();
    expect(seen).toEqual([{ lane: "evm" }]);
  });

  it("the Solana entry with only an EVM wallet: Connect a Solana wallet, the dialog for Solana only, and the line says why", async () => {
    api();
    await mount({ wallets: { evm: EVM, solana: null } });
    await pick("From", "Solana");
    expect(by()).toBe("Sending from Solana needs a Solana wallet.");
    expect(send().textContent).toBe("Connect a Solana wallet");
    const seen = connects();
    await click();
    expect(seen).toEqual([{ lane: "solana" }]);
  });

  it("no wallet at all: the default chain asks for an EVM wallet, and the line is there", async () => {
    const f = api();
    await mount({ wallets: { evm: null, solana: null } });
    expect(send().textContent).toBe("Connect an EVM wallet");
    expect(by()).toBe("Sending from Ethereum Sepolia needs an EVM wallet.");
    await click();
    expect(calls(f, "POST", "/v1/messages/send")).toHaveLength(0);
  });

  it("the line follows the Rome chain's name when it is From", async () => {
    api();
    await mount({ wallets: { evm: null, solana: null } });
    await pick("From", "Rome Hadrian");
    expect(by()).toBe("Sending from Rome Hadrian needs an EVM wallet.");
  });
});
