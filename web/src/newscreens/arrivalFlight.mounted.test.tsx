// @vitest-environment jsdom
// The transfer view (Flight):
// The Arrived card's "Transaction" link is the arrival's own tx or is left out (never the settlement or the first send); step I of a Solana wallet's send does not say "Solana" while linking to the Rome explorer.
// "Bridge X back" and the card's logo come from the token list by the same lookup the Claim rows use (origin, Rome address, listedKey); a token the list cannot name has no Bridge back button.
// A ready claim into Rome that this wallet cannot make says so (Ready to claim, who can claim), never "Arriving." and "Your move" with nothing to press.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry, TransferView } from "../app/api";
import type { ClaimControl } from "../claim/control";
import { transfer } from "../status/fixtures";
import { Flight } from "./Flight";
import { flightSteps } from "./model";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const view = (o: Partial<ChainView> & Pick<ChainView, "networkId" | "name" | "kind">): ChainView => ({ nativeSymbol: null, etaSeconds: null, autoClaim: null, ...o });
const chains = [
  view({ networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", chainId: 100, explorerUrl: "https://rome.example", solana: { cluster: "devnet", explorerUrl: "https://sol.example" } }),
  view({ networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", chainId: 11155111, explorerUrl: "https://eth.example", etaInSeconds: 360 }),
];
const EVM = "0x5667a1B2c3D4e5F60718293a4B5c6D7e8F90e597";
const OTHER = "0x00000000000000000000000000000000000000aa";
const SEND = "https://eth.example/tx/0xsend";
const SETTLE = "https://eth.example/tx/0xsettle";
const READY = "https://rome.example/tx/0xready";
const ARRIVAL = "https://rome.example/tx/0xarrival";
const at = (n: number) => `2026-10-30T08:0${n}:00Z`;
const stage = (status: TransferView["status"], n: number, explorerUrl?: string) => ({ status, txHash: `0x${n}`, at: at(n), explorerUrl: explorerUrl ?? null });

/** A deposit from Ethereum that has arrived on Rome, whose arrival stage carries no tx of its own (the API's known gap). */
const arrivedDeposit = (arrivalLink?: string): TransferView =>
  transfer("claimed", { id: "d1", direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, recipient: EVM, toSolanaWallet: false,
    stages: [stage("sent", 0, SEND), stage("settled", 1, SETTLE), stage("ready_to_claim", 2, READY), stage("claimed", 3, arrivalLink)] });

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const claims = (over: Partial<ClaimControl> = {}): ClaimControl => ({ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), toActivity: undefined, receive: true, evm: EVM, ...over });
const mount = async (t: TransferView, o: { list?: TokenEntry[]; arrivedActions?: boolean; evm?: string | null; claims?: ClaimControl | undefined; onBack?: (mint: string | null) => void; onConnect?: () => void } = {}) => {
  await act(async () => {
    root.render(<Flight state={{ id: t.id, transfer: t, problem: null }} chains={chains} tokens={o.list ?? []} wallets={{ evm: o.evm === undefined ? EVM : o.evm, solana: null }} walletNames={{ evm: "Test Wallet", solana: null }} walletIcons={{ evm: null, solana: null }}
      claims={"claims" in o ? o.claims : claims()} arrivedActions={o.arrivedActions ?? true} onClose={() => {}} {...(o.onConnect ? { onConnect: o.onConnect } : {})} {...(o.onBack ? { onBridgeBack: (mint: string | null) => o.onBack!(mint) } : {})} />);
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
};
const text = () => host.textContent ?? "";
const links = () => [...host.querySelectorAll<HTMLAnchorElement>("a")];
const named = (re: RegExp) => links().filter((a) => re.test(a.textContent ?? ""));
const button = (re: RegExp) => [...host.querySelectorAll<HTMLElement>("button")].find((b) => re.test(b.textContent ?? ""));

describe("the Arrived card's transaction link", () => {
  it("is left out when the arrival stage has no tx of its own (Transaction, with the card's actions on)", async () => {
    await mount(arrivedDeposit(), { arrivedActions: true });
    expect(text()).toContain("Arrived.");
    expect(named(/^Transaction/)).toHaveLength(0);
    // The step list keeps each step's own link; the card itself offers none of them.
    expect(links().filter((a) => !a.closest("ol")).map((a) => a.href)).not.toEqual(expect.arrayContaining([SETTLE]));
    expect(links().filter((a) => !a.closest("ol")).some((a) => [SEND, SETTLE, READY].includes(a.href))).toBe(false);
  });
  it("is left out when the arrival stage has no tx of its own (View on explorer, with the actions off)", async () => {
    await mount(arrivedDeposit(), { arrivedActions: false });
    expect(named(/View on explorer/)).toHaveLength(0);
  });
  it("opens the arrival's own tx when the record has one", async () => {
    await mount(arrivedDeposit(ARRIVAL), { arrivedActions: true });
    const tx = named(/^Transaction/);
    expect(tx).toHaveLength(1);
    expect(tx[0]!.href).toBe(ARRIVAL);
    await mount(arrivedDeposit(ARRIVAL), { arrivedActions: false });
    expect(named(/View on explorer/)[0]!.href).toBe(ARRIVAL);
  });
  it("names the chain of step I for a Solana wallet's send, whose link is a Rome tx: not Sent on Solana", () => {
    const t = transfer("sent", { direction: "out", fromSolanaWallet: true, source: { networkId: 1, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, stages: [stage("sent", 0, READY)] });
    const [first] = flightSteps(t, chains);
    expect(first!.link).toBe(READY);
    expect(first!.label).toBe("Sent on Rome Hadrian");
  });
  it("keeps Sent on Solana when the record gives no link for step I", () => {
    const t = transfer("sent", { direction: "out", fromSolanaWallet: true, source: { networkId: 1, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, stages: [stage("sent", 0)] });
    expect(flightSteps(t, chains)[0]!.label).toBe("Sent on Solana");
  });
});

describe("Bridge back and the logo come from the same lookup as the Claim rows", () => {
  const SOL_LISTED = "0x800b00000000000000000000000000000000cccc";
  const WSOL = "0x39f364aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const sol: TokenEntry = { address: SOL_LISTED, mint: "MintSol", symbol: "SOL", name: "Solana", decimals: 9, verified: true, logo: "/v1/logos/sol" };
  const wsol = (over: Partial<TransferView["token"]> = {}): TransferView =>
    transfer("claimed", { id: "w1", direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, recipient: EVM, toSolanaWallet: false, amount: "1000000000",
      token: { symbol: "wSOL", decimals: 9, originNetwork: 74, address: WSOL, listedKey: `74:${SOL_LISTED}`, ...over } });
  it("opens the form on the listed token's mint and draws its logo, for a token the record names by listedKey (an earlier wrapper)", async () => {
    const back = vi.fn();
    await mount(wsol(), { list: [sol], onBack: back });
    expect(host.innerHTML).toMatch(/<img[^>]*src="[^"]*\/v1\/logos\/sol"/);
    await act(async () => { button(/Bridge .* back/)!.click(); });
    expect(back).toHaveBeenCalledWith("MintSol");
  });
  it("has no Bridge back button and no mint to open when the list cannot name the token (TROME on mainnet)", async () => {
    const back = vi.fn();
    const unlisted = wsol({ symbol: "TROME" });
    delete unlisted.token!.listedKey;
    await mount(unlisted, { list: [sol], onBack: back });
    expect(button(/Bridge .* back/)).toBeUndefined();
    expect(back).not.toHaveBeenCalled();
  });
});

describe("a ready claim this wallet cannot make", () => {
  const ready = (over: Partial<TransferView> = {}): TransferView =>
    transfer("ready_to_claim", { id: "r1", direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, recipient: EVM, toSolanaWallet: false, ...over });
  it("reads Ready to claim and says who can claim, with no Your move and no Arriving", async () => {
    await mount(ready(), { evm: OTHER, claims: claims({ evm: OTHER }) });
    expect(text()).toContain("Ready to claim.");
    expect(text()).not.toContain("Arriving.");
    expect(text()).not.toContain("Your move");
    expect(text()).toContain("Only 0x5667…e597 can claim this. Connect that wallet to claim.");
    expect(button(/^Claim/)).toBeUndefined();
  });
  it("offers to connect an EVM wallet when none is connected", async () => {
    const connect = vi.fn();
    await mount(ready(), { evm: null, claims: claims({ evm: null }), onConnect: connect });
    expect(text()).toContain("Ready to claim.");
    await act(async () => { button(/Connect an EVM wallet/)!.click(); });
    expect(connect).toHaveBeenCalled();
  });
  it("is as it was for the recipient's own wallet: the Claim button, no line about another wallet", async () => {
    await mount(ready());
    expect(text()).toContain("Ready to claim.");
    expect(button(/^Claim on Rome Hadrian/)).toBeDefined();
    expect(text()).not.toContain("can claim this");
  });
  it("says nothing of the kind with Receive off", async () => {
    await mount(ready(), { evm: OTHER, claims: claims({ evm: OTHER, receive: false }) });
    expect(text()).not.toContain("can claim this");
  });
  // The API marks autoClaim only on sent, certified and settled rows, never at Ready to claim: a deposit the worker could claim but left (or one opened from another wallet) reads as any Ready to claim does.
  it("reads the same for an ETH deposit at Ready to claim opened from another wallet (the API never marks autoClaim there)", async () => {
    await mount(ready({ token: { symbol: "ETH", decimals: 18, originNetwork: 0, address: "0x0000000000000000000000000000000000000000" } }), { evm: OTHER, claims: claims({ evm: OTHER }) });
    expect(text()).toContain("Only 0x5667…e597 can claim this. Connect that wallet to claim.");
  });
});
