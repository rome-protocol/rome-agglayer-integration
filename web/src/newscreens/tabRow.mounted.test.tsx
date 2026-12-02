// @vitest-environment jsdom
// The tab row's sliding pill follows the open tab, also when it is More (the button sits in its own wrapper), and when the counts arrive after the first paint.
import type { ComponentProps } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { NewScreens } from "./NewScreens";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};
const none: never[] = [];
const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 },
];
const props = (counts?: { claim: number; activity: number; claimMore: boolean; activityMore: boolean }) => ({
  tab: "add", chains, ...Object.fromEntries([["tokens", none]]), loadFailed: false, bridge: { kind: "ready", switches: { outbound: true, inbound: true } }, wallets: { evm: null, solana: null }, custom: null, evmChainId: null,
  ethereumChainId: 11155111, romeChainId: 100, direction: "fromRome", romeSide: "solana", otherId: 0, mint: "", amount: "", balance: null,
  quote: { kind: "idle" }, error: null, busy: false, counts, onTab: noop, onDirection: noop, onRomeSide: noop, onOther: noop, onMint: noop, onAmount: noop, onAction: noop,
}) as unknown as ComponentProps<typeof NewScreens>;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // jsdom has no layout: the open tab is 100 px wide and sits 450 px into the row (its wrapper 400 px, the button 50 px in it).
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("sg-moretab") ? 400 : 50; });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(100);
  // the open tab's button sits in More's wrapper, which sits in the row (offsetLeft is relative to offsetParent): the sum runs through the wrapper
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) { return this.parentElement?.closest<HTMLElement>(".sg-moretab, .sg-tabs") ?? null; });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); });

describe("the tab row", () => {
  it("puts the pill behind More while a page of its menu is open, and keeps it there when the counts arrive", async () => {
    await act(async () => root.render(<NewScreens {...props()} />));
    const pill = () => host.querySelector<HTMLElement>(".sg-pill-bg");
    expect(host.querySelector('.sg-moretab > [aria-current="page"]')).not.toBeNull();
    expect(pill()?.style.left).toBe("450px");
    expect(pill()?.style.right).toBe("50px");
    await act(async () => root.render(<NewScreens {...props({ claim: 8, activity: 1, claimMore: false, activityMore: false })} />));
    expect(host.querySelectorAll(".sg-pill-bg")).toHaveLength(1);
    expect(pill()?.style.left).toBe("450px");
  });
});
