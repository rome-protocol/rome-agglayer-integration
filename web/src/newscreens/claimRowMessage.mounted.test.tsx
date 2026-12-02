// @vitest-environment jsdom
// A refused claim of a message reads the same on the Claim tab as on Sent ("a claim made in either place reads the same").
// A message row on the Claim tab, with messagesScreens on, takes the Messages page's words for B7a; with it off, the token table's words as before.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import type { ClaimControl } from "../claim/control";
import type { ClaimUi } from "../claim/run";
import { buildView } from "../errors/view";
import { asTransfer } from "../messages/model";
import { message } from "../messages/fixtures";
import { NewLists } from "./Lists";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const chains: ChainView[] = [
  { networkId: 74, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 },
];
const control = (ui: ClaimUi): ClaimControl => ({ uiOf: () => ui, busy: false, run: vi.fn(), toActivity: undefined, receive: true, evm: "0x5667b3700b4a021cc475157cbf3de2d756fae597" }) as ClaimControl;
const shown = async (value: string, row: "B7a" | "B7b", params: Record<string, string>, messageTo: boolean): Promise<string> => {
  const t = asTransfer(message({ id: "m-claim", value }), chains);
  const view = buildView(row, { chain: "Rome Hadrian", ...params });
  await act(async () => { root.render(<NewLists tab="claim" history={{ kind: "ready", transfers: [t], partial: false }} chains={chains} open activeId={null} onOpen={() => {}} claims={control({ kind: "error", line: view.message, view })} messageTo={messageTo} />); });
  return host.querySelector(`[data-row=${row}]`)?.textContent ?? "";
};

describe("a message row on the Claim tab, messagesScreens on", () => {
  it("a value message into Rome reads the Messages page's line, with no blame on the receiver and nothing about tokens", async () => {
    const line = await shown("1000000000000000", "B7a", {}, true);
    expect(line).toContain("The claim on Rome Hadrian would fail. Nothing was sent.");
    expect(line).not.toMatch(/receiv|tokens/i);
  });
  it("a message with no value reads the contract's line", async () => {
    expect(await shown("0", "B7a", {}, true)).toContain("The contract on Rome Hadrian would reject this message. Nothing was sent.");
  });
  it("B7b with any reason, escrow_short included, reads the plain line", async () => {
    const line = await shown("1000000000000000", "B7b", { reason: "escrow_short" }, true);
    expect(line).toContain("This message would fail on Rome Hadrian. Nothing was sent.");
    expect(line).not.toMatch(/more ETH than the bridge holds/i);
  });
});

describe("a message row on the Claim tab, messagesScreens off", () => {
  it("reads the token table's words as before", async () => {
    expect(await shown("1000000000000000", "B7a", {}, false)).toBe(buildView("B7a", { chain: "Rome Hadrian" }).message);
  });
});
