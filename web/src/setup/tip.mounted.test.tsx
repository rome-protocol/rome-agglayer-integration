// @vitest-environment jsdom
// The short card's tooltips (the cost split, what a token with more places becomes) are the page's one tooltip (newscreens/Tip.tsx): the words show on hover and on focus.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChainView } from "../app/api";
import { evmShown, ROME_TOKEN, solanaShown } from "./fixtures";
import { MakeCard, type MakeCardProps } from "./SetupFlow";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const noop = () => {};
const alpha: ChainView = { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, explorerUrl: "https://rome.example" };
const meta = { name: "Chainlink", symbol: "LINK", decimals: 18 };
const EVM = "0x5667aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae597";
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const card = async (over: Partial<MakeCardProps> = {}) => {
  await act(async () => root.render(
    <MakeCard meta={meta} address={ROME_TOKEN} rome={alpha} comesFrom="Ethereum Sepolia" answer={evmShown} other={null} lane="evm" wallets={{ evm: EVM, solana: null }} walletNames={{ evm: "MetaMask", solana: null }}
      logo file={null} fileError={null} short={null} onChoose={noop} onLane={noop} onStart={noop} onConnect={noop} {...over} />,
  ));
};
/** The words of the tooltip of the nth dotted figure, once it is hovered. */
const hover = async (n: number): Promise<string | undefined> => {
  const tips = [...host.querySelectorAll<HTMLElement>(".tip-cue")];
  await act(async () => { tips[n]?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
  return host.querySelector('[role="tooltip"]')?.textContent ?? undefined;
};

describe("the short card's tooltips", () => {
  it("split the cost on the figure: the setup fee, the network fees and where they are paid", async () => {
    await card();
    const cost = [...host.querySelectorAll<HTMLElement>(".tip-cue")].findIndex((e) => /≈ 1\.2 USDC/.test(e.textContent ?? ""));
    expect(await hover(cost)).toBe("Setup fee 0.01 USDC\nNetwork fees about 1.2 USDC\nPaid on Rome Alpha");
  });
  it("split a Solana payer's cost in SOL", async () => {
    await card({ answer: solanaShown, lane: "solana", wallets: { evm: null, solana: SOL }, walletNames: { evm: null, solana: "Phantom" } });
    const cost = [...host.querySelectorAll<HTMLElement>(".tip-cue")].findIndex((e) => /SOL/.test(e.textContent ?? ""));
    expect(await hover(cost)).toBe("Setup fee 0.08 SOL\nSolgate opens the bridge path, paid from the setup fee\nNetwork fees about 0.07 SOL");
  });
  it("say what a token with more places than Solana holds becomes, and nothing for one that fits", async () => {
    await card();
    const shows = [...host.querySelectorAll<HTMLElement>(".tip-cue")].findIndex((e) => /\(Rome\) · LINK/.test(e.textContent ?? ""));
    expect(await hover(shows)).toMatch(/^18 decimals here, 9 on Solana\.\nA Solana token holds 9 at most\./);
    await card({ meta: { ...meta, decimals: 6 } });
    expect(host.textContent).not.toContain("decimals here");
  });
  it("name the Rome chain by the name it was given, and Rome for a blank one", async () => {
    await card({ rome: { ...alpha, name: "Rome Beta" } });
    const cost = [...host.querySelectorAll<HTMLElement>(".tip-cue")].findIndex((e) => /USDC/.test(e.textContent ?? ""));
    expect(await hover(cost)).toContain("Paid on Rome Beta");
    await card({ rome: { ...alpha, name: " " } });
    const again = [...host.querySelectorAll<HTMLElement>(".tip-cue")].findIndex((e) => /USDC/.test(e.textContent ?? ""));
    expect(await hover(again)).toContain("Paid on Rome");
  });
});
