// @vitest-environment jsdom
// A confirmed Receive stays in this tab's session: a reload shows the signed transaction and "Arrived." again, and a page with no usable storage still works.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, StepView } from "../app/api";
import { transfer } from "../status/fixtures";
import { loadClaim } from "./api";
import type { ClaimControl } from "./control";
import { useClaims } from "./useClaims";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const SIG = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const step: StepView = { id: "receive", kind: "solana-receive", chain: "Solana", networkId: null, to: null, data: null, value: "0", label: "Claim USDT on Solana", oneTime: false, skipIf: null, receive: { parts: [] } };
const ready = transfer("ready_to_claim", { id: "r1", direction: "in", toSolanaWallet: true, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, recipient: "0xaa", amount: "25000000" });

vi.mock("./api", async (orig) => ({ ...(await orig<typeof import("./api")>()), loadClaim: vi.fn(), reportFallback: vi.fn() }));
vi.mock("./receiver", () => ({ isReceiver: vi.fn(async () => true) }));
vi.mock("../steps/signers", async (orig) => ({ ...(await orig<typeof import("../steps/signers")>()), readCallPath: vi.fn(async () => "one-signature") }));

let host: HTMLElement;
let root: Root;
let claims: ClaimControl;
const signers = { evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn(), solanaReceive: vi.fn(async () => SIG) };
function Probe() {
  claims = useClaims({ signers, wallets: () => ({ evm: null, solana: "SoLwallet" }), refresh: vi.fn(), receive: true, chains: () => [{ networkId: 1, name: "Rome Hadrian", kind: "rome", solana: "devnet" } as unknown as ChainView] });
  return null;
}
async function mount(): Promise<void> {
  root = createRoot(host);
  await act(async () => { root.render(<Probe />); });
}

beforeEach(() => {
  sessionStorage.clear();
  vi.mocked(loadClaim).mockReset();
  vi.mocked(loadClaim).mockResolvedValue({ transfer: ready, steps: [step] });
  host = document.createElement("div");
});
afterEach(() => { act(() => root.unmount()); vi.restoreAllMocks(); });

describe("a confirmed Receive survives a reload in the same tab", () => {
  it("shows Arrived with the signature after the page is mounted again", async () => {
    await mount();
    await act(async () => { claims.run(ready, "receive"); await new Promise((r) => setTimeout(r, 0)); });
    expect(claims.uiOf("r1")).toMatchObject({ kind: "done", line: "Arrived.", inWallet: true, signature: SIG });
    act(() => root.unmount());
    await mount();
    expect(claims.uiOf("r1")).toMatchObject({ kind: "done", line: "Arrived.", inWallet: true, signature: SIG });
    expect(claims.uiOf("other")).toEqual({ kind: "idle" });
  });
  it("starts idle with nothing kept, with damaged storage, and when storage throws", async () => {
    await mount();
    expect(claims.uiOf("r1")).toEqual({ kind: "idle" });
    act(() => root.unmount());
    sessionStorage.setItem("sg.claimed", "{not json");
    await mount();
    expect(claims.uiOf("r1")).toEqual({ kind: "idle" });
    act(() => root.unmount());
    sessionStorage.setItem("sg.claimed", JSON.stringify({ r1: { signature: 5 } }));
    await mount();
    expect(claims.uiOf("r1")).toEqual({ kind: "idle" });
    act(() => root.unmount());
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    await mount();
    expect(claims.uiOf("r1")).toEqual({ kind: "idle" });
    await act(async () => { claims.run(ready, "receive"); await new Promise((r) => setTimeout(r, 0)); });
    expect(claims.uiOf("r1")).toMatchObject({ kind: "done", inWallet: true, signature: SIG });
  });
});
