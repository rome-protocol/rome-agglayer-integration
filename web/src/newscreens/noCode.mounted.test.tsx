// @vitest-environment jsdom
// A send to a Rome address that is not the connected wallet and has no contract: one plain line tells that its owner claims it on the Rome chain, by the chain's name.
import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import { readCodeSize } from "../addtoken/balance";
import { noCodeLine, noCodeNote } from "./model";
import { NewScreens } from "./NewScreens";
const NO_CODE_NOTE = noCodeLine("Rome Test Chain");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};
const WALLET = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const OTHER = "0x00000000000000000000000000000000000000c1";
const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, publicRpcUrl: "https://rome.example/rpc", solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 },
];
const held = (...t: TokenEntry[]): TokenEntry[] => t;
const usdt: TokenEntry = { address: "0xaa", mint: "MintUsdt", symbol: "USDT", name: "USDT", decimals: 6, verified: true };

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
    const result = method === "eth_getCode" ? (code[params[0]!.toLowerCase()] ?? "0x") : "0x0";
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
  }));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const mount = async (custom: { lane: "evm"; side: string; address: string } | null, evm: string | null = WALLET, quote: unknown = { kind: "idle" }) => {
  await act(async () => root.render(<NewScreens {...({
    tab: "bridge", chains, tokens: held(usdt), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm, solana: null }, custom, evmChainId: 11155111,
    ethereumChainId: 11155111, romeChainId: 100, direction: "toRome", romeSide: "rome", otherId: 0, mint: usdt.mint, amount: "1.5", balance: 5_000_000n,
    quote, error: null, busy: false, onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
  } as unknown as ComponentProps<typeof NewScreens>)} />));
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};
const codeCalls = () => (fetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls.filter(([, i]) => (JSON.parse(i.body as string) as { method: string }).method === "eth_getCode");

describe("the no-contract notice on a Rome destination", () => {
  it("says it for another address with no code, and asks the Rome chain's own node", async () => {
    await mount({ lane: "evm", side: "rome:7", address: OTHER });
    expect(host.textContent).toContain(NO_CODE_NOTE);
    expect(codeCalls()[0]![0]).toBe("https://rome.example/rpc");
  });
  it("says nothing when the worker claims the deposit (the quote says autoClaim): nobody claims it by hand", async () => {
    await mount({ lane: "evm", side: "rome:7", address: OTHER }, WALLET, { kind: "ready", quote: { autoClaim: true, claimCost: null, steps: null, arrives: undefined }, amount: "1.5", symbol: "USDT" });
    expect(codeCalls().length).toBeGreaterThan(0);
    expect(host.textContent).not.toContain(NO_CODE_NOTE);
    await mount({ lane: "evm", side: "rome:7", address: OTHER }, WALLET, { kind: "ready", quote: { claimCost: null, steps: null }, amount: "1.5", symbol: "USDT" });
    expect(host.textContent).toContain(NO_CODE_NOTE);
  });
  it("says nothing for a contract", async () => {
    code[OTHER] = "0x6080604052";
    await mount({ lane: "evm", side: "rome:7", address: OTHER });
    expect(host.textContent).not.toContain(NO_CODE_NOTE);
  });
  it("says nothing, and asks nothing, when the destination is the connected wallet (whatever the case)", async () => {
    await mount({ lane: "evm", side: "rome:7", address: WALLET.toLowerCase() });
    expect(host.textContent).not.toContain(NO_CODE_NOTE);
    expect(codeCalls()).toHaveLength(0);
    await mount(null);
    expect(codeCalls()).toHaveLength(0);
  });
});

describe("the code read", () => {
  const rpc = (body: unknown, ok = true) => vi.fn(async () => ({ ok, status: ok ? 200 : 502, json: async () => body }) as unknown as Response);
  it("is the byte size of eth_getCode: 0 for no code", async () => {
    expect(await readCodeSize("https://rome.example/", OTHER, rpc({ result: "0x" }) as never)).toBe(0n);
    expect(await readCodeSize("https://rome.example/", OTHER, rpc({ result: "0x60806040" }) as never)).toBe(4n);
  });
  it("throws when the node gives no answer, so no note is shown", async () => {
    await expect(readCodeSize("https://rome.example/", OTHER, rpc({}, false) as never)).rejects.toThrow();
    await expect(readCodeSize("https://rome.example/", OTHER, rpc({ error: { message: "x" } }) as never)).rejects.toThrow();
    await expect(readCodeSize("https://rome.example/", OTHER, rpc({ result: "nope" }) as never)).rejects.toThrow();
  });
  it("the note is for no code only", () => {
    expect(noCodeNote(0n, "Rome Test Chain")).toBe(NO_CODE_NOTE);
    expect(noCodeNote(4n, "Rome Test Chain")).toBeNull();
    expect(noCodeNote(null, "Rome Test Chain")).toBeNull();
  });
});
