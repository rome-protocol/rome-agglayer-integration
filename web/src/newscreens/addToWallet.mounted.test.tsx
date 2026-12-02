// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";

const chain = { id: 200010 };
const handlers = new Set<() => void>();
const watch = vi.fn<(a: unknown) => Promise<boolean>>(async () => true);
vi.mock("../wallet/evm", () => ({
  readEvmChainId: vi.fn(async () => chain.id),
  subscribeEvmChain: vi.fn((cb: () => void) => { handlers.add(cb); return () => handlers.delete(cb); }),
  watchEvmAsset: (a: unknown) => watch(a),
}));
const { AddToWallet, placesOf } = await import("./AddToWallet");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); chain.id = 200010; handlers.clear(); watch.mockClear(); watch.mockImplementation(async () => true); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const mount = async (node: React.ReactNode) => { await act(async () => root.render(node)); };
const button = () => host.querySelector<HTMLButtonElement>("button.sg-addw");

const places = [{ chainId: 200010, address: "0x00000000000000000000000000000000000000d1", symbol: "ABCDEFGHIJKLM", decimals: 6 }, { chainId: 11155111, address: "0x00000000000000000000000000000000000000e1", symbol: "TK", decimals: 18 }];

describe("Add to wallet", () => {
  it("shows for a connected EVM wallet on a network the token has an address on, with the symbol cut to 11, and asks the wallet for it with an absolute image", async () => {
    await mount(<AddToWallet wallet="0xabc" places={places} logo="/v1/logos/tk1" />);
    expect(button()?.getAttribute("aria-label")).toBe("Add ABCDEFGHIJK to wallet");
    expect(host.querySelector(".tip")?.className).toContain("tip-below");
    await act(async () => { button()!.click(); });
    expect(watch).toHaveBeenCalledWith({ address: places[0]!.address, symbol: "ABCDEFGHIJK", decimals: 6, image: `${window.location.origin}/v1/logos/tk1` });
  });
  it("gives no image when the token has no logo", async () => {
    await mount(<AddToWallet wallet="0xabc" places={places} />);
    await act(async () => { button()!.click(); });
    expect(watch.mock.calls[0]![0]).not.toHaveProperty("image");
  });
  it("is not there without an EVM wallet, or when the wallet is on a network the token has no address on", async () => {
    await mount(<AddToWallet wallet={null} places={places} />);
    expect(button()).toBeNull();
    chain.id = 1;
    await mount(<AddToWallet wallet="0xabc" places={places} />);
    expect(button()).toBeNull();
  });
  it("follows the wallet to another network", async () => {
    chain.id = 1;
    await mount(<AddToWallet wallet="0xabc" places={places} />);
    expect(button()).toBeNull();
    chain.id = 11155111;
    await act(async () => { handlers.forEach((h) => h()); });
    expect(button()).not.toBeNull();
  });
  it("sends the decimals of the copy on the network the wallet is on", async () => {
    chain.id = 11155111;
    await mount(<AddToWallet wallet="0xabc" places={places} />);
    await act(async () => { button()!.click(); });
    expect(watch.mock.calls[0]![0]).toMatchObject({ address: places[1]!.address, decimals: 18 });
  });
  it("puts the button in a line of its own only while the button shows", async () => {
    await mount(<AddToWallet wallet="0xabc" places={places} wrap="sg-flight-line" />);
    expect(host.querySelector(".sg-flight-line button.sg-addw")).not.toBeNull();
    chain.id = 1;
    await mount(<AddToWallet wallet="0xabc" places={places} wrap="sg-flight-line" />);
    await act(async () => { handlers.forEach((h) => h()); });
    expect(host.querySelector(".sg-flight-line")).toBeNull();
    expect(host.innerHTML).toBe("");
  });
  it("is silent when the person cancels and shows one plain line for any other error", async () => {
    await mount(<AddToWallet wallet="0xabc" places={places} />);
    watch.mockImplementation(async () => false);
    await act(async () => { button()!.click(); });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    watch.mockImplementation(async () => { throw new Error("boom"); });
    await act(async () => { button()!.click(); });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("cannot add tokens here. Add ABCDEFGHIJK manually using this address.");
  });
});

describe("where a token has an address", () => {
  const c = (networkId: number, kind: ChainView["kind"], chainId: number | null) => ({ networkId, name: `c${networkId}`, kind, chainId, etaSeconds: null, autoClaim: null, nativeSymbol: null }) as ChainView;
  const token = { address: "0x00000000000000000000000000000000000000d1", symbol: "DAI", decimals: 18, splDecimals: 9, originNetwork: 0, originToken: "0x00000000000000000000000000000000000000e1", originSymbol: "DAI0", evm: { "5": "0x00000000000000000000000000000000000000f1", "7": null } };
  it("is its copy on a Rome chain, its own where it was born, the bridge's copy elsewhere; none for a chain with no address yet or no chain id", () => {
    const chains = [c(1, "rome", 200010), c(0, "ethereum", 11155111), c(5, "agglayer", 999), c(7, "agglayer", 777), c(9, "agglayer", null)];
    expect(placesOf(token, chains).map((p) => [p.chainId, p.address.slice(-2), p.symbol])).toEqual([[200010, "d1", "DAI"], [11155111, "e1", "DAI0"], [999, "f1", "DAI0"]]);
    // The Rome wrapper holds Solana units; the origin's copy and the bridge's copy keep the origin's.
    expect(placesOf(token, chains).map((p) => [p.chainId, p.decimals])).toEqual([[200010, 9], [11155111, 18], [999, 18]]);
    expect(placesOf({ address: token.address, symbol: token.symbol, decimals: 18, originNetwork: 0 }, chains)[0]!.decimals).toBe(18);
    expect(placesOf(undefined, chains)).toEqual([]);
  });
});
