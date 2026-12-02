import { syntheticAddress } from "@rome-protocol/sdk";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import { isReceiver } from "../claim/receiver";
import { followed } from "../status/fixtures";
import { afterLine, moveStepCount, receiverShown } from "./flightFacts";
import { Flight } from "./Flight";
import { FoundCard } from "./TokenPicker";

const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const OTHER_SOL = "5dX9Ttq3pJmZk2NwQe7YbVhCr4LsGfAu8RoHxn6iEjKd";
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const RECEIVER = "0x1234a1B2c3D4e5F60718293a4B5c6D7e8F90abcd";
const chains: ChainView[] = [
  { networkId: 7, name: "Rome Test Chain", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const claims = { uiOf: () => ({ kind: "idle" as const }), busy: false, run: () => {} };

describe("the transfer's own receiver", () => {
  it("shows the receiver an EVM transfer names, and not the connected EVM wallet", () => {
    const state = followed("ready_to_claim", { recipient: RECEIVER });
    const out = renderToStaticMarkup(<Flight state={state} chains={chains} wallets={{ evm: EVM, solana: null }} claims={claims} />);
    expect(out).toContain('<span class="w">to</span> 0x1234…abcd');
    expect(out).not.toContain("0x5667…e597");
  });
  it("shows no address for a Solana transfer until the connected wallet is the receiver, never the connected wallet", () => {
    const state = followed("in_rome_account", { direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome Test Chain" }, recipient: syntheticAddress(OTHER_SOL) });
    const out = renderToStaticMarkup(<Flight state={state} chains={chains} wallets={{ evm: null, solana: SOL }} claims={claims} />);
    expect(out).toContain("to a Solana wallet");
    expect(out).not.toContain("BsdL…YxMX");
  });
  it("decides from the record: an EVM receiver is shown; a Solana one only when the wallet is the receiver", () => {
    expect(receiverShown({ recipient: RECEIVER }, false, null, false)).toBe(RECEIVER);
    expect(receiverShown({}, false, SOL, true)).toBeNull();
    expect(receiverShown({ recipient: "0xaa" }, true, SOL, false)).toBeNull();
    expect(receiverShown({ recipient: "0xaa" }, true, null, true)).toBeNull();
    expect(receiverShown({ recipient: "0xaa" }, true, SOL, true)).toBe(SOL);
  });
  it("tells the wallet the record names from another one, by the Rome address the key derives", async () => {
    const receiver = syntheticAddress(SOL);
    expect(await isReceiver(SOL, receiver)).toBe(true);
    expect(await isReceiver(SOL, receiver.toUpperCase().replace("0X", "0x"))).toBe(true);
    expect(await isReceiver(OTHER_SOL, receiver)).toBe(false);
  });
});

describe("the signatures line", () => {
  it("keeps one signature for a Move of one step, or when the steps are not known", () => {
    expect(afterLine("move", true, "Phantom", 1)).toBe("One signature in Phantom. Solana fee from your wallet.");
    expect(afterLine("move", true, "Phantom", null)).toBe("One signature in Phantom. Solana fee from your wallet.");
    expect(afterLine("move", true, null, 0)).toBe("One signature in your wallet. Solana fee from your wallet.");
  });
  it("counts the signatures when the steps API lists more than one for a Move", () => {
    expect(afterLine("move", true, "Phantom", 2)).toBe("2 signatures in Phantom. Solana fees from your wallet.");
    expect(afterLine("move", true, null, 3)).toBe("3 signatures in your wallet. Solana fees from your wallet.");
  });
  it("leaves a claim on another chain as it was", () => {
    expect(afterLine("claim", false, "MetaMask", null)).toBe("One signature in MetaMask. Network fee from your wallet.");
  });
  it("reads the count from the steps the API returns for that transfer and wallet, and nothing when it cannot", async () => {
    const load = vi.fn().mockResolvedValue({ steps: [{}, {}] });
    expect(await moveStepCount(load, "t1", SOL)).toBe(2);
    expect(load).toHaveBeenCalledWith("t1", SOL);
    expect(await moveStepCount(vi.fn().mockResolvedValue({ steps: [] }), "t1", SOL)).toBe(0);
    expect(await moveStepCount(vi.fn().mockRejectedValue(new Error("down")), "t1", SOL)).toBeNull();
  });
});

describe("what the picker says a new token will show in the wallet", () => {
  const found = (name: string, symbol: string) => renderToStaticMarkup(<FoundCard found={{ address: RECEIVER, name, symbol, decimals: 6, balance: null }} chain={chains[1]!} tag={{ kind: "other", chain: chains[1]! }} onUse={() => {}} />);
  it("shows the name and symbol after the builder's cuts", () => {
    const out = found("Tether USD", "USDT");
    expect(out).toContain("Tether USD (Rome) · USDT");
    const long = found("W".repeat(40), "LONGSYMBOL12");
    expect(long).toContain(`<dd>${"W".repeat(25)} (Rome) · LONGSYMBOL</dd>`);
  });
  it("says to bridge it to a Rome chain first, and no longer says Rome sets up the Solana version, nor promises no step before you send", () => {
    const out = found("Tether USD", "USDT");
    expect(out).toContain("Bridge it to Rome first, then make it bridgeable to Solana.");
    expect(out).not.toContain("Rome pays for that setup");
    expect(out).not.toContain("No step before you send");
  });
});
