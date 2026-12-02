// @vitest-environment jsdom
// A claim made in either place refreshes both. A Solana wallet's claim is signed by the page's own claimer, so it must tell the app (which reads the ready messages once) and not only the page.
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView } from "../app/api";
import type { ClaimControl } from "../claim/control";
import { message } from "../messages/fixtures";
import type { ClaimableMessages } from "../messages/useClaimableMessages";
import type { StepSigners } from "../steps/run";
import { NewMessages } from "./MessagesPage";

// The page's Solana claimer, stood in for: a click on Claim marks the message done, as a signed claim does.
vi.mock("../messages/useSend", async (orig) => {
  const real = await orig<typeof import("../messages/useSend")>();
  return {
    ...real,
    useSolanaClaims: (page: { wallets: { evm: string | null; solana: string | null } }): ClaimControl => {
      const [done, setDone] = useState<Record<string, boolean>>({});
      return {
        uiOf: (id: string) => (done[id] ? { kind: "done", line: "Claimed.", track: "waiting" } : { kind: "idle" }),
        busy: false, evm: page.wallets.evm, solana: page.wallets.solana,
        run: (t: { id: string }) => setDone((d) => ({ ...d, [t.id]: true })),
      } as unknown as ClaimControl;
    },
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const chains: ChainView[] = [
  { networkId: 74, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 100, solana: { cluster: "devnet", explorerUrl: "https://sol.example" } },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null, chainId: 11155111 },
];
const SOL = "BsdLEA9FRPDp9djDJxYfy38miUyUHUQhBrcu39YJYxMX";
const READY = message({ id: "m-ready", sender: { networkId: 0, address: SOL, solanaWallet: true } });
const signers = () => ({ evmTx: vi.fn(), romeCall: vi.fn(), solanaInstructions: vi.fn() }) as unknown as StepSigners;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const claimableReads = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter((c) => new URL(String(c[0]), "https://x.invalid").searchParams.get("status") === "claimable").length;
const claim = async () => { await act(async () => [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Claim")!.click()); await flush(); };

function api() {
  const f = vi.fn(async (url: string) => {
    const q = new URL(url, "https://x.invalid").searchParams;
    return new Response(JSON.stringify({ items: q.has("sender") || q.get("status") === "claimable" ? [READY] : [], next: null }));
  });
  vi.stubGlobal("fetch", f);
  return f;
}

describe("a Solana wallet's claim on the Sent tab", () => {
  it("tells the app, which reads the ready messages once for the page and the Claim tab", async () => {
    api();
    const ready: ClaimableMessages = { kind: "ready", items: [READY], more: false };
    const moved = vi.fn();
    await act(async () => root.render(<NewMessages chains={chains} wallets={{ evm: null, solana: SOL }} claims={undefined} signers={signers()} solana networks={[0]} screens readyMessages={ready} onReadyMoved={moved} />));
    await flush();
    await act(async () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent?.startsWith("Sent"))!.click());
    await flush();
    expect(moved).not.toHaveBeenCalled();
    await claim();
    expect(moved).toHaveBeenCalledTimes(1);
  });

  it("makes a page that reads the ready messages itself read them again", async () => {
    const f = api();
    await act(async () => root.render(<NewMessages chains={chains} wallets={{ evm: null, solana: SOL }} claims={undefined} signers={signers()} solana networks={[0]} screens />));
    await flush();
    await act(async () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent?.startsWith("Sent"))!.click());
    await flush();
    const before = claimableReads(f);
    expect(before).toBeGreaterThan(0);
    await claim();
    expect(claimableReads(f)).toBeGreaterThan(before);
  });
});
