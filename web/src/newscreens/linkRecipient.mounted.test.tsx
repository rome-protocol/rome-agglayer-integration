// @vitest-environment jsdom
// A link's address on the card: the note under the To box with the whole address and Use my wallet, the facts of the route kept (2 steps, the claim row) and the words that promise the sender's wallet dropped, and the no-contract line.
import { PublicKey } from "@solana/web3.js";
import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import type { CustomRecipient } from "../app/bridgeModel";
import { NewScreens } from "./NewScreens";
import { noCodeLine } from "./model";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};
const WALLET = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const OTHER = "0x00000000000000000000000000000000000000c1";
// Two Solana addresses of no one: 32 bytes of one value each, as base58 text.
const SOL_WALLET = new PublicKey(new Uint8Array(32).fill(1)).toBase58();
const SOL_OTHER = new PublicKey(new Uint8Array(32).fill(2)).toBase58();
const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, publicRpcUrl: "https://rome.example/rpc", solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 75, name: "Ostia", kind: "agglayer", nativeSymbol: "ETH", etaSeconds: null, autoClaim: false, chainId: 75075 },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 },
];
const usdt: TokenEntry = { address: "0xaa", mint: "MintUsdt", symbol: "USDT", name: "USDT", decimals: 6, verified: true };
const tokens: Array<TokenEntry> = [usdt];

let host: HTMLElement;
let root: Root;
let code: Record<string, string>;
beforeEach(() => {
  code = {};
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    const { method, params } = JSON.parse(init.body as string) as { method: string; params: string[] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: method === "eth_getCode" ? (code[params[0]!.toLowerCase()] ?? "0x") : "0x0" }));
  }));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

interface Over { custom: CustomRecipient | null; wallets?: { evm: string | null; solana: string | null }; direction?: "toRome" | "fromRome"; romeSide?: "rome" | "solana"; otherId?: number; receive?: boolean; onUseMyWallet?: () => void; quote?: unknown }
const mount = async (o: Over) => {
  await act(async () => root.render(<NewScreens {...({
    tab: "bridge", chains, tokens, loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true, ...(o.receive && { receive: true }) } }, wallets: o.wallets ?? { evm: WALLET, solana: null }, custom: o.custom, evmChainId: 75075,
    ethereumChainId: 11155111, romeChainId: 100, direction: o.direction ?? "toRome", romeSide: o.romeSide ?? "rome", otherId: o.otherId ?? 75, mint: usdt.mint, amount: "1.5", balance: 5_000_000n,
    quote: o.quote ?? { kind: "idle" }, error: null, busy: false, detailsOpen: true, onUseMyWallet: o.onUseMyWallet, onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
  } as unknown as ComponentProps<typeof NewScreens>)} />));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};
const text = () => host.textContent ?? "";
const note = () => host.querySelector<HTMLElement>(".sg-linknote");
const detail = (name: string) => [...host.querySelectorAll("dl.sg-facts > div")].find((d) => d.querySelector("dt")?.textContent === name)?.querySelector("dd")?.textContent;
// A quote that is in, with a claim cost on the Rome chain: the wallet holds 0 there (the fetch stub answers 0x0), so the own wallet's card shows the short-gas line.
const quoted = { kind: "ready", quote: { arrives: "1500000000", claimCost: { cost: "1000000000000000" } } };
const toRome = (address: string): CustomRecipient => ({ lane: "evm", address, side: "rome:7" });

describe("the note under the To box", () => {
  it("shows the whole address, says it is not the connected wallet, and offers Use my wallet", async () => {
    const use = vi.fn();
    await mount({ custom: toRome(OTHER), onUseMyWallet: use });
    expect(note()?.textContent).toContain("Sending to an address from a link");
    expect(note()?.querySelector(".sg-linkaddr")?.textContent).toBe(OTHER);
    expect(note()?.textContent).toContain("It is not your connected wallet. Check it before you sign. A send cannot be undone.");
    const button = note()!.querySelector<HTMLButtonElement>("button")!;
    expect(button.textContent).toBe("Use my wallet");
    await act(async () => button.click());
    expect(use).toHaveBeenCalledTimes(1);
  });
  it("sits before the button, outside Details, and is open without Details", async () => {
    await mount({ custom: toRome(OTHER) });
    expect(note()!.compareDocumentPosition(host.querySelector("button.sg-cta")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note()!.closest("dl")).toBeNull();
  });
  it("with no wallet of that kind connected has no button and no 'not your connected wallet'", async () => {
    await mount({ custom: toRome(OTHER), wallets: { evm: null, solana: SOL_WALLET } });
    expect(note()?.textContent).toContain("Check it before you sign. A send cannot be undone.");
    expect(note()?.textContent).not.toContain("not your connected wallet");
    expect(note()?.querySelector("button")).toBeNull();
  });
  it("is not there for the connected wallet's own address, whatever the case: the recipient is the wallet", async () => {
    await mount({ custom: toRome(WALLET.toLowerCase()) });
    expect(note()).toBeNull();
    expect(text()).not.toContain("from a link");
  });
  it("reads a Solana address as a Solana address, in full", async () => {
    await mount({ custom: { lane: "solana", address: SOL_OTHER, side: "solana" }, wallets: { evm: WALLET, solana: SOL_WALLET }, romeSide: "solana", direction: "toRome" });
    expect(note()?.textContent).toContain("Sending to a Solana address from a link");
    expect(note()?.querySelector(".sg-linkaddr")?.textContent).toBe(SOL_OTHER);
  });
  it("is not there without a link's address", async () => {
    await mount({ custom: null });
    expect(note()).toBeNull();
  });
  it("uses no word the copy rules forbid", async () => {
    await mount({ custom: toRome(OTHER) });
    expect(note()?.textContent).not.toMatch(/pending|receive|\bRome is\b|switch/i);
  });
});

describe("the card keeps the facts of the route for a link's address", () => {
  it("Ostia to a Rome chain: the 2 steps line and the claim row stay, as 'By the receiving wallet', with no 'from your wallet' on the claim and no short-gas line", async () => {
    await mount({ custom: toRome(OTHER), quote: quoted });
    expect(text()).toContain("2 steps · send now, claim on Rome Test Chain");
    expect(detail("Claim on Rome Test Chain")).toBe("By the receiving wallet");
    expect(text()).toContain("then claim");
    expect(text()).not.toContain("Not enough gas");
  });
  it("the same quote on the connected wallet's own claim does show the short-gas line, so its absence for a link's address means something", async () => {
    await mount({ custom: null, quote: quoted });
    expect(text()).toContain("Not enough gas on Rome Test Chain to claim");
  });
  it("the connected wallet's own claim is as it was: from your wallet", async () => {
    await mount({ custom: null });
    expect(text()).toContain("2 steps · send now, claim on Rome Test Chain");
    expect(detail("Claim on Rome Test Chain")).toBe("From your wallet");
  });
  it("Ostia to a Solana address: the Claim on Solana row says the receiving wallet claims", async () => {
    await mount({ custom: { lane: "solana", address: SOL_OTHER, side: "solana" }, wallets: { evm: WALLET, solana: SOL_WALLET }, romeSide: "solana", direction: "toRome", receive: true });
    expect(text()).toContain("2 steps · send now, claim on Solana");
    expect(detail("Claim on Solana")).toBe("By the receiving wallet");
  });
  it("to an AggLayer chain from Rome, the claim row says the same", async () => {
    await mount({ custom: { lane: "evm", address: OTHER, side: "other:75" }, direction: "fromRome", romeSide: "rome" });
    expect(detail("Claim on Ostia")).toBe("By the receiving wallet");
    expect(detail("Network fee")).toContain("From your wallet");
  });
});

describe("the no-contract line", () => {
  it("says the owner claims it on the Rome chain, by the chain's name, for a link's address with no code", async () => {
    await mount({ custom: toRome(OTHER) });
    expect(text()).toContain("No contract at this address. Its owner claims it on Rome Test Chain.");
    expect(noCodeLine("Rome Hadrian")).toBe("No contract at this address. Its owner claims it on Rome Hadrian.");
    expect(text()).not.toContain("own token account");
  });
  it("says nothing for a contract", async () => {
    code[OTHER] = "0x6080604052";
    await mount({ custom: toRome(OTHER) });
    expect(text()).not.toContain("No contract at this address");
  });
});
