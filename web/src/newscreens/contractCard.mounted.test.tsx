// @vitest-environment jsdom
// The Look up card (messagesScreens), the address, the chains it is on, what each chain's own code says, the counts and the last message.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import type { ClaimControl } from "../claim/control";
import type { CodeFacts, MessageView } from "../messages/api";
import { message } from "../messages/fixtures";
import type { StepSigners } from "../steps/run";
import { NewMessages } from "./MessagesPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const chains: ChainView[] = [
  { networkId: 74, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, explorerUrl: "https://explorer.rome.example/", solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111, explorerUrl: "https://sepolia.example" },
  { networkId: 37, name: "Katana Bokuto", kind: "agglayer", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 737373 },
];
const EVM = "0x5667b3700b4a021cc475157cbf3de2d756fae597";
const RECEIVER = "0x67326ebaf507ac3990e0206f094fee20f2eebc1c";
const minutesAgo = (n: number): string => new Date(Date.now() - n * 60_000).toISOString();

type Code = Record<number, CodeFacts | "fail">;
/** The API: the two lookup lists, and the code answer by network. */
function api(o: { from?: MessageView[]; to?: MessageView[]; fromNext?: string | null; code?: Code }) {
  const f = vi.fn(async (url: string) => {
    const u = new URL(url, "https://x.invalid");
    if (u.pathname === "/v1/messages/code") {
      const said = o.code?.[Number(u.searchParams.get("network"))];
      return said === undefined || said === "fail" ? new Response("{}", { status: 503 }) : new Response(JSON.stringify(said));
    }
    const q = u.searchParams;
    if (q.has("sender")) return new Response(JSON.stringify({ items: o.from ?? [], next: o.fromNext ?? null }));
    if (q.has("receiver")) return new Response(JSON.stringify({ items: o.to ?? [], next: null }));
    return new Response(JSON.stringify({ items: [], next: null }));
  });
  vi.stubGlobal("fetch", f);
  return f;
}
const codeCalls = (f: ReturnType<typeof api>): string[] => f.mock.calls.map((c) => String(c[0])).filter((u) => u.includes("/v1/messages/code"));
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const claims = { uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), evm: EVM } as unknown as ClaimControl;
const signers = () => ({ evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn() }) as unknown as StepSigners;
const lookup = async (screens = true, address = RECEIVER) => {
  await act(async () => root.render(<NewMessages chains={chains} wallets={{ evm: EVM, solana: null }} claims={claims} signers={signers()} networks={[0, 37]} screens={screens} />));
  await flush();
  if (screens) { await act(async () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === "Look up")!.click()); await flush(); }
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Contract address"]')!;
  await act(async () => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!; set.call(input, address); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => { host.querySelector("form.sg-msg-look")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await flush();
  await flush();
};
const card = () => host.querySelector<HTMLElement>(".sg-ccard");
/** Each chain row as its name and what its code says (the chain mark is a letter when it has no logo). */
const chainRows = (): string[] => [...host.querySelectorAll(".sg-ccard-chain")].map((li) => (li.querySelector(".name")?.textContent ?? "") + (li.querySelector(".says")?.textContent ?? ""));
const cardText = () => card()?.textContent ?? "";

describe("the card of a contract with messages", () => {
  const rows = (): { from: MessageView[]; to: MessageView[] } => ({
    from: [message({ id: "f1", source: { networkId: 74, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, createdAt: minutesAgo(90) }), message({ id: "f2", source: { networkId: 74, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, status: "claimed", createdAt: minutesAgo(200) })],
    to: [message({ id: "t1", source: { networkId: 74, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, createdAt: minutesAgo(3) }), message({ id: "t2", status: "claimed", createdAt: minutesAgo(30) }), message({ id: "t3", status: "claimed", createdAt: minutesAgo(40) }), message({ id: "t4", status: "claimed", createdAt: minutesAgo(50) }), message({ id: "t5", status: "claimed", createdAt: minutesAgo(60) })],
  });

  it("names each chain it was seen on with what its code says, the counts, the last message and how many are ready", async () => {
    const f = api({ ...rows(), code: { 74: { hasCode: true, hasHandler: true }, 0: { hasCode: false, hasHandler: false } } });
    await lookup();
    expect(card()).not.toBeNull();
    expect(chainRows()).toEqual(["Rome HadrianContract · Has a message handler", "Ethereum SepoliaNo contract"]);
    expect(cardText()).toContain("2 sent from it · 5 sent to it · last message 3 min ago");
    expect(cardText()).toContain("1 ready to claim");
    expect(cardText()).not.toMatch(/safe|trusted|verified|risky/i);
    // one read of the code answer for each chain it was seen on, once each
    expect(codeCalls(f).sort()).toEqual([`/v1/messages/code?network=0&address=${RECEIVER}`, `/v1/messages/code?network=74&address=${RECEIVER}`].sort());
    expect([...host.querySelectorAll<HTMLAnchorElement>(".sg-ccard-chain a.out")].map((a) => a.getAttribute("href"))).toEqual([`https://explorer.rome.example/address/${RECEIVER}`, `https://sepolia.example/address/${RECEIVER}`]);
  });

  it("says 20+ when a list goes on, and keeps the headings' counts", async () => {
    api({ ...rows(), fromNext: "CUR", code: {} });
    await lookup();
    expect(cardText()).toContain("2+ sent from it");
  });

  it("says a contract without a handler in its code, and tells that a proxy may not show it", async () => {
    api({ ...rows(), code: { 74: { hasCode: true, hasHandler: false }, 0: { hasCode: true, hasHandler: false } } });
    await lookup();
    expect(cardText()).toContain("Contract · No message handler in its code");
    const tip = [...host.querySelectorAll<HTMLElement>(".sg-ccard .tip")].find((t) => t.textContent === "No message handler in its code")!;
    expect(tip).toBeDefined();
    await act(async () => { tip.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); tip.dispatchEvent(new FocusEvent("focusin", { bubbles: true })); });
    expect(tip.querySelector('[role="tooltip"]')?.textContent).toBe("A contract behind a proxy may not show it.");
  });

  it("a failed code read leaves no line, and the rows and counts still show; a null answer shows only what Solgate saw", async () => {
    api({ ...rows(), code: { 74: "fail", 0: { hasCode: null, hasHandler: null } } });
    await lookup();
    expect(chainRows()).toEqual(["Rome Hadrian", "Ethereum Sepolia"]);
    expect(cardText()).not.toMatch(/could not|failed/i);
    expect(cardText()).toContain("2 sent from it · 5 sent to it");
    expect(host.querySelectorAll("section[aria-label='Sent from it'] li").length).toBeGreaterThan(0);
  });
});

describe("the card of an address", () => {
  it("a wallet: no contract on a chain, and no handler line", async () => {
    api({ from: [message({ id: "f1", source: { networkId: 0, name: "Ethereum Sepolia" } })], to: [], code: { 0: { hasCode: false, hasHandler: false } } });
    await lookup();
    expect(chainRows()).toEqual(["Ethereum SepoliaNo contract"]);
    expect(cardText()).not.toMatch(/handler/);
  });

  it("with no rows: says so, and asks the chains the form offers", async () => {
    const f = api({ code: { 74: { hasCode: true, hasHandler: true }, 0: { hasCode: false, hasHandler: false }, 37: "fail" } });
    await lookup();
    expect(cardText()).toContain("No messages from or to this address yet.");
    expect(cardText()).not.toContain("sent from it");
    expect(codeCalls(f)).toHaveLength(3);
    expect(chainRows()).toEqual(["Rome HadrianContract · Has a message handler", "Ethereum SepoliaNo contract", "Katana Bokuto"]);
  });

  it("a failed list leaves the card with its address and nothing it did not read", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
    await lookup();
    expect(card()).not.toBeNull();
    expect(host.querySelectorAll(".sg-ccard-chain")).toHaveLength(0);
    expect(cardText()).not.toContain("sent from it");
  });
});

describe("with messagesScreens off", () => {
  it("the lookup has no card, and the code answer is never asked", async () => {
    const f = api({ from: [message()], to: [message()], code: { 74: { hasCode: true, hasHandler: true } } });
    await lookup(false);
    expect(card()).toBeNull();
    expect(codeCalls(f)).toEqual([]);
  });
});
