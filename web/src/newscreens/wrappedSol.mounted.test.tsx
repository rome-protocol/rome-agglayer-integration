// @vitest-environment jsdom
// 8.4: a Solana wallet that claims SOL back from another chain gets wrapped SOL, the SPL token. The Arrived card and the Claim row's done line say so and say how to get SOL.
// The line shows for a Solana-wallet transfer of the wrapped SOL mint, behind messagesScreens, and not for another token or an EVM wallet; the words do not change with a switch (the switch decides whether the line is there).
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry, TransferView } from "../app/api";
import { NATIVE_SOL_MINT } from "../app/balances";
import { arrivesAsWrappedSol, SAY } from "../claim/model";
import type { ClaimControl } from "../claim/control";
import { transfer } from "../status/fixtures";
import { Flight } from "./Flight";
import { NewLists } from "./Lists";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const view = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const chains = [
  view({ networkId: 7, name: "Rome Hadrian", kind: "rome", explorerUrl: "https://rome.example", solana: { cluster: "devnet", explorerUrl: "https://sol.example" } }),
  view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", explorerUrl: "https://eth.example" }),
];
const ROSOL = "0x00000000000000000000000000000000000000c1";
const OTHER = "0x00000000000000000000000000000000000000c2";
const LINE = "Arrived as wrapped SOL. To get SOL, unwrap it in your Solana wallet.";
const list: TokenEntry[] = [
  { address: ROSOL, mint: NATIVE_SOL_MINT, symbol: "roSOL", name: "Wrapped SOL (Rome)", decimals: 9, addedBy: "rome", verified: true },
  { address: OTHER, mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", symbol: "USDC", name: "USDC", decimals: 6, addedBy: "rome", verified: true },
];
/** A transfer of a token from Ethereum into a Solana wallet on Rome, as far along as `status` says. */
const intoSolana = (status: TransferView["status"], address: string, over: Partial<TransferView> = {}): TransferView =>
  transfer(status, { id: `s-${status}-${address.slice(-2)}`, direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Hadrian" }, token: { symbol: "SOL", decimals: 9, originNetwork: 7, address }, amount: "1000000000", recipient: "0xaa", toSolanaWallet: true, ...over });

describe("arrivesAsWrappedSol", () => {
  it("is a transfer into a Solana wallet whose token is the wrapped SOL mint", () => {
    expect(arrivesAsWrappedSol(intoSolana("received", ROSOL), NATIVE_SOL_MINT)).toBe(true);
  });
  it("is not another token, an EVM wallet, a send out, or a token the list does not name", () => {
    expect(arrivesAsWrappedSol(intoSolana("received", OTHER), "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU")).toBe(false);
    expect(arrivesAsWrappedSol(intoSolana("received", ROSOL, { toSolanaWallet: false }), NATIVE_SOL_MINT)).toBe(false);
    expect(arrivesAsWrappedSol(intoSolana("received", ROSOL, { direction: "out" }), NATIVE_SOL_MINT)).toBe(false);
    expect(arrivesAsWrappedSol(intoSolana("received", ROSOL), undefined)).toBe(false);
  });
  it("has the words of the design", () => {
    expect(SAY.wrappedSol).toBe(LINE);
  });
});

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const claims = (over: Partial<ClaimControl> = {}): ClaimControl => ({ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), toActivity: undefined, receive: true, evm: null, ...over });
const text = () => host.textContent ?? "";

describe("the Arrived card", () => {
  const mount = async (t: TransferView, screens: boolean) => {
    await act(async () => { root.render(<Flight state={{ id: t.id, transfer: t, problem: null }} chains={chains} tokens={list} wallets={{ evm: null, solana: "SoLaNa" }} claims={claims()} wrappedSolLine={screens} onClose={() => {}} />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  };
  it("adds the line for a Solana wallet's wrapped SOL, with messagesScreens on", async () => {
    await mount(intoSolana("received", ROSOL), true);
    expect(text()).toContain("Arrived.");
    expect(text()).toContain(LINE);
  });
  it("is as it was with the switch off, for another token and for an EVM wallet", async () => {
    await mount(intoSolana("received", ROSOL), false);
    expect(text()).not.toContain("wrapped SOL");
    await mount(intoSolana("received", OTHER), true);
    expect(text()).not.toContain("wrapped SOL");
    await mount(intoSolana("claimed", ROSOL, { toSolanaWallet: false, recipient: "0xaa" }), true);
    expect(text()).not.toContain("wrapped SOL");
  });
  it("is not said before the tokens have arrived", async () => {
    await mount(intoSolana("claimed", ROSOL), true);
    expect(text()).not.toContain("wrapped SOL");
  });
});

describe("the Claim row", () => {
  const mount = async (transfers: TransferView[], screens: boolean, c: ClaimControl = claims()) => {
    await act(async () => { root.render(<NewLists tab="claim" history={{ kind: "ready", transfers, partial: false }} chains={chains} tokens={list} open activeId={null} onOpen={() => {}} claims={c} messageTo={screens} />); });
  };
  it("adds the line under a done Claim row of wrapped SOL for a Solana wallet, with messagesScreens on", async () => {
    await mount([intoSolana("received", ROSOL)], true);
    expect(text()).toContain(LINE);
  });
  it("adds it after the click's own done line, for a row the page signed", async () => {
    const t = intoSolana("claimed", ROSOL);
    await mount([t], true, claims({ uiOf: () => ({ kind: "done", line: "Arrived.", inWallet: true }) as never }));
    expect(text()).toContain("Arrived.");
    expect(text()).toContain(LINE);
  });
  it("is not there with the switch off, for another token, or for a row still waiting to be claimed or moved", async () => {
    await mount([intoSolana("received", ROSOL)], false);
    expect(text()).not.toContain("wrapped SOL");
    await mount([intoSolana("received", OTHER)], true);
    expect(text()).not.toContain("wrapped SOL");
    await mount([intoSolana("claimed", ROSOL)], true);
    expect(text()).not.toContain("wrapped SOL");
  });
});
