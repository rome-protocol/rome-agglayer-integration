// @vitest-environment jsdom
// Receive and its fee line, mounted: the button is off until the fee line has been rendered, a click before that signs nothing, and after it the click signs exactly the fee shown.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, StepView } from "../app/api";
import type { ClaimControl } from "../claim/control";
import { useClaims } from "../claim/useClaims";
import { transfer } from "../status/fixtures";
import { Flight } from "./Flight";
import { forgetFees, shownReceiveFee } from "./flightFacts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const chains: ChainView[] = [
  { networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" }, explorerUrl: "https://rome.example", bridge: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: 1080, autoClaim: null, chainId: 11155111, explorerUrl: "https://eth.example", bridge: { name: "AggLayer", by: "Polygon" } },
];
const arrived = transfer("ready_to_claim", { id: "r1", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, token: { symbol: "USDT", decimals: 6 }, amount: "25000000", recipient: "0xaa" });
const receiveStep = { id: "receive", kind: "solana-receive", label: "Receive", fee: { lamports: "200000", recipient: "Rcpt" } } as unknown as StepView;
const answer = () => ({ transfer: arrived, steps: [receiveStep] });

const api = vi.hoisted(() => ({ loadClaim: vi.fn(), loadTransfer: vi.fn() }));
vi.mock("../claim/api", async (orig) => ({ ...(await orig<typeof import("../claim/api")>()), loadClaim: api.loadClaim, reportFallback: vi.fn() }));
vi.mock("../app/api", async (orig) => ({ ...(await orig<typeof import("../app/api")>()), loadTransfer: api.loadTransfer }));
vi.mock("../claim/receiver", () => ({ isReceiver: vi.fn(async () => true) }));
vi.mock("../steps/signers", async (orig) => ({ ...(await orig<typeof import("../steps/signers")>()), readCallPath: vi.fn(async () => "one-signature") }));

const signers = { evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn(), solanaReceive: vi.fn(async () => undefined) };
let host: HTMLElement;
let root: Root;
let claims: ClaimControl;
function Probe() {
  claims = useClaims({ signers, wallets: () => ({ evm: null, solana: SOL }), refresh: vi.fn(), receive: true, fee: true, solanaName: "Phantom" });
  return <Flight state={{ id: "r1", transfer: arrived, problem: null }} chains={chains} wallets={{ evm: null, solana: SOL }} walletNames={{ evm: null, solana: "Phantom" }} claims={claims} />;
}
let connect: (wallet: string | null) => void = () => undefined;
/** The same panel with the Solana wallet connected after the page opens. */
function LateProbe() {
  const [solana, setSolana] = useState<string | null>(null);
  connect = setSolana;
  claims = useClaims({ signers, wallets: () => ({ evm: null, solana }), refresh: vi.fn(), receive: true, fee: true, solanaName: "Phantom" });
  return <Flight state={{ id: "r1", transfer: arrived, problem: null }} chains={chains} wallets={{ evm: null, solana }} walletNames={{ evm: null, solana: "Phantom" }} claims={claims} />;
}
const button = () => host.querySelector("button.sg-cta") as HTMLButtonElement;
/** Lets every pending promise run (the click goes through several awaits). */
const flush = async () => { for (let i = 0; i < 8; i++) await vi.advanceTimersByTimeAsync(0); };

beforeEach(() => {
  vi.useFakeTimers();
  forgetFees();
  api.loadClaim.mockReset();
  api.loadTransfer.mockReset().mockResolvedValue(arrived);
  signers.solanaReceive.mockClear();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); vi.useRealTimers(); });

describe("Receive waits for its fee line", () => {
  it("is off while the fee is being read, and a click does nothing; once the line is rendered it is on and signs", async () => {
    let release: () => void = () => undefined;
    api.loadClaim.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(answer()); }));
    api.loadClaim.mockImplementation(async () => answer());
    await act(async () => { root.render(<Probe />); });
    expect(button().disabled).toBe(true);
    expect(host.textContent).not.toContain("Bridge fee:");
    await act(async () => { button().click(); await flush(); });
    expect(signers.solanaReceive).not.toHaveBeenCalled();
    expect(api.loadClaim).toHaveBeenCalledTimes(1);
    await act(async () => { release(); await flush(); });
    expect(host.textContent).toContain("Bridge fee: 0.0002 SOL");
    expect(button().disabled).toBe(false);
    await act(async () => { button().click(); await flush(); });
    expect(signers.solanaReceive).toHaveBeenCalledTimes(1);
  });
  it("a click that gets through before the line was rendered still signs nothing: no fee has been authorized", async () => {
    api.loadClaim.mockImplementationOnce(() => new Promise(() => undefined));
    api.loadClaim.mockImplementation(async () => answer());
    await act(async () => { root.render(<Probe />); });
    await act(async () => { claims.run(arrived, "receive"); await flush(); });
    expect(signers.solanaReceive).not.toHaveBeenCalled();
    expect(claims.uiOf("r1")).toMatchObject({ kind: "error", line: expect.stringContaining("The bridge fee changed") });
  });
  it("a fee line that could not be read is asked for again, and Receive stays off meanwhile", async () => {
    api.loadClaim.mockRejectedValueOnce(new Error("down"));
    api.loadClaim.mockImplementation(async () => answer());
    await act(async () => { root.render(<Probe />); });
    expect(button().disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); await flush(); });
    expect(host.textContent).toContain("Bridge fee: 0.0002 SOL");
    expect(button().disabled).toBe(false);
  });
});

describe("the fee line is on screen whenever a click can sign", () => {
  it("a Receive clicked with no wallet shows its info line; the wallet is then connected and the fee read: the fee line is in the panel before any click can sign, and a click signs only after it", async () => {
    let release: () => void = () => undefined;
    api.loadClaim.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve(answer()); }));
    api.loadClaim.mockImplementation(async () => answer());
    await act(async () => { root.render(<LateProbe />); });
    await act(async () => { button().click(); await flush(); });
    expect(claims.uiOf("r1")).toMatchObject({ kind: "info" });
    expect(host.textContent).toContain("Connect your Solana wallet to claim.");
    await act(async () => { connect(SOL); await flush(); });
    // The fee is still being read: no line, the button is off, and a click signs nothing.
    expect(host.textContent).not.toContain("Bridge fee:");
    expect(button().disabled).toBe(true);
    await act(async () => { button().click(); await flush(); });
    expect(signers.solanaReceive).not.toHaveBeenCalled();
    // The fee is read: the line is on screen under the info line, and only now does a click sign.
    await act(async () => { release(); await flush(); });
    expect(host.textContent).toContain("Connect your Solana wallet to claim.");
    expect(host.textContent).toContain("Bridge fee: 0.0002 SOL");
    expect(button().disabled).toBe(false);
    await act(async () => { button().click(); await flush(); });
    expect(signers.solanaReceive).toHaveBeenCalledTimes(1);
  });
  it("the fee is authorized while its line is on screen and no longer once the line has left it", async () => {
    api.loadClaim.mockImplementation(async () => answer());
    await act(async () => { root.render(<Probe />); });
    await act(async () => { await flush(); });
    expect(host.textContent).toContain("Bridge fee: 0.0002 SOL");
    expect(shownReceiveFee(SOL)).toEqual({ lamports: "200000", recipient: "Rcpt" });
    act(() => root.unmount());
    expect(shownReceiveFee(SOL)).toBeUndefined();
    root = createRoot(host);
  });
});
