import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WalletChooserView } from "./WalletChooser";
import type { WalletOption } from "./controller";

const options: WalletOption[] = [
  { id: "a", name: "Wallet A", lane: "solana" },
  { id: "b", name: "Wallet B", lane: "solana", unsupported: "Wallet B cannot sign Solana transactions here." },
  { id: "c", name: "Wallet C", lane: "evm" },
];

describe("the wallet chooser", () => {
  it("lists a wallet that cannot sign on Solana, greyed, with its reason: never hidden", () => {
    const html = renderToStaticMarkup(<WalletChooserView options={options} onPick={() => {}} />);
    expect(html).toContain("Wallet B");
    expect(html).toContain("Wallet B cannot sign Solana transactions here.");
    expect(html).toMatch(/<button type="button" class="wallet" disabled="" aria-describedby="why-solana-b">/);
    expect(html).toMatch(/<button type="button" class="wallet">[^]*Wallet A/);
  });
  it("says there is no wallet of a kind, with the next step, when none is found", () => {
    const html = renderToStaticMarkup(<WalletChooserView options={[]} onPick={() => {}} />);
    expect(html).toContain("No Solana wallet found. Install Phantom or Solflare, then reload.");
    expect(html).toContain("No EVM wallet found. Install one, then reload.");
  });
  it("turns every button off, and says so, while a connection is under way", () => {
    const html = renderToStaticMarkup(<WalletChooserView options={options} onPick={() => {}} busy />);
    expect(html.match(/disabled=""/g)?.length).toBe(3);
    expect(html).toContain("Connecting…");
  });
});
