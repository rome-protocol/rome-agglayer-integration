// @vitest-environment jsdom
// The setup page's steps as the person meets them: numbered, each with its own button, no wallet popup before a press, a progress with the time it has taken, Solgate's steps with no button, and a begun setup opening on its next step.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChainView, TokenEntry } from "../app/api";
import { BORN, evmBySolgatePending, evmPending, evmShown, ROME_TOKEN, solanaRelay, solanaRelayNamed, solanaRelayPending } from "./fixtures";
import { Progress, SetupRun, type SetupRunProps } from "./SetupFlow";
import type { SetupAnswer } from "./api";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const alpha: ChainView = { networkId: 7, name: "Rome Alpha", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null, chainId: 107, explorerUrl: "https://rome.example" };
let host: HTMLElement;
let root: Root;
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const until = async (done: () => boolean) => { for (let i = 0; i < 400 && !done(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); }); expect(done()).toBe(true); };
const text = () => host.textContent ?? "";
const signButton = () => [...host.querySelectorAll("button")].find((b) => /^Sign in /.test(b.textContent ?? "") && !b.disabled) as HTMLButtonElement | undefined;
const press = async () => { await until(() => signButton() !== undefined); await act(async () => { signButton()!.click(); }); };

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); });

const signers = () => ({ evmTx: vi.fn(async () => "0xhash"), romeCall: vi.fn(async () => "0xhash"), solanaInstructions: vi.fn() });
const props = (over: Partial<SetupRunProps> & { s?: ReturnType<typeof signers> } = {}): SetupRunProps => {
  const { s = signers(), ...rest } = over;
  return {
    found: { address: ROME_TOKEN, name: "Chainlink", symbol: "LINK", decimals: 18, balance: null }, chain: alpha, origin: BORN, comesFrom: "Ethereum Sepolia", tag: { kind: "rome", chain: alpha }, answer: evmShown, lane: "evm",
    ctx: { wallet: "0x5667", rome: { networkId: 7, name: "Rome Alpha", chainId: 107 }, signers: s }, walletName: "MetaMask", logo: false, file: null, reload: async () => evmShown,
    readEntry: async () => null, solanaLink: () => null, onSend: () => {}, onAnother: () => {}, onClose: () => {}, pollMs: 1, ...rest,
  };
};
const mount = async (p: SetupRunProps) => { await act(async () => root.render(<SetupRun {...p} />)); await flush(); };

describe("Done: the token's listing on Solgate", () => {
  const entry = { mint: "4Qm7Zk2pRtYh8WvXc3nLd9sBfJgAeU6iNoPqTrMwK5aH", name: "Chainlink", symbol: "LINK" } as TokenEntry;
  // Solgate finishes the setup (no press): the page goes on to Done on its own.
  const finishedBy: SetupAnswer = { ...evmBySolgatePending, state: "set_up", steps: [] };
  const run = (readEntry: SetupRunProps["readEntry"]) => { let reads = 0; return props({ answer: evmBySolgatePending, reload: async () => (++reads > 3 ? finishedBy : evmBySolgatePending), readEntry }); };
  const send = () => [...host.querySelectorAll("button")].find((b) => /^Send LINK to Solana/.test(b.textContent ?? "")) as HTMLButtonElement;
  it("says Solgate is listing it while the reads go on, with Send held", async () => {
    await mount(run(() => new Promise<TokenEntry | null>(() => {})));
    await until(() => text().includes("is on Solana."));
    expect(text()).toContain("Listing it on Solgate…");
    expect(send().disabled).toBe(true);
  });
  it("says so when the reads stop without the token, and Try again reads it again until Send is there", async () => {
    const readEntry = vi.fn<SetupRunProps["readEntry"]>().mockResolvedValueOnce(null).mockResolvedValueOnce(entry);
    await mount(run(readEntry));
    await until(() => text().includes("Solgate has not listed it yet."));
    expect(text()).not.toContain("Listing it on Solgate…");
    expect(send().disabled).toBe(true);
    await act(async () => { ([...host.querySelectorAll("button")].find((b) => b.textContent === "Try again") as HTMLButtonElement).click(); });
    await until(() => !send().disabled);
    expect(readEntry).toHaveBeenCalledTimes(2);
    expect(text()).not.toMatch(/Listing it on Solgate|has not listed it yet/);
  });
  it("says so when the read itself fails", async () => {
    await mount(run(async () => { throw new Error("down"); }));
    await until(() => text().includes("Solgate has not listed it yet."));
  });
});

describe("the steps, one press each", () => {
  it("lists the whole journey as numbered steps and opens no wallet popup by itself: the first step waits for its button", async () => {
    const s = signers();
    await mount(props({ s }));
    await until(() => signButton() !== undefined);
    for (const line of ["Step 1 of 3: Begin", "Step 2 of 3: Name it", "Step 3 of 3: Finish"]) expect(text()).toContain(line);
    await new Promise((r) => setTimeout(r, 60));
    expect(s.evmTx).not.toHaveBeenCalled();
    expect(host.querySelectorAll("button.sg-cta")).toHaveLength(1);
  });
  it("asks the wallet after the press, and shows a progress with what is happening and the time while the wallet and the chain work", async () => {
    const s = signers();
    let sent: () => void = () => {};
    s.evmTx.mockImplementation(() => new Promise<string>((resolve) => { sent = () => resolve("0xhash"); }));
    await mount(props({ s }));
    await press();
    await until(() => s.evmTx.mock.calls.length === 1);
    expect(s.evmTx).toHaveBeenCalledWith(expect.objectContaining({ id: "setup-begin" }));
    expect(text()).toContain("Confirm in MetaMask. Then it goes on chain.");
    expect(host.querySelector(".sg-su-elapsed")?.textContent).toMatch(/^\d+:\d\d$/);
    expect(host.querySelector(".sg-su-elapsed")?.getAttribute("aria-hidden")).toBe("true");
    expect(host.querySelector('[role="status"]')).toBeTruthy();
    expect(signButton()).toBeUndefined();
    sent();
    await flush();
  });
  it("moves on to the next step's own button after a step lands, and does not ask the wallet again by itself", async () => {
    const s = signers();
    let begun = false;
    s.evmTx.mockImplementation(async () => { begun = true; return "0xhash"; });
    await mount(props({ s, reload: async () => (begun ? evmPending : evmShown) }));
    await press();
    await until(() => text().includes("Step 2 of 3: Name it") && signButton() !== undefined && s.evmTx.mock.calls.length === 1);
    await new Promise((r) => setTimeout(r, 60));
    expect(s.evmTx).toHaveBeenCalledTimes(1);
    await press();
    await until(() => s.evmTx.mock.calls.length === 2);
    expect(s.evmTx.mock.calls.map((c) => (c as unknown as [{ id: string }])[0].id)).toEqual(["setup-begin", "setup-metadata"]);
  });
  it("opens a begun setup on its next step: the begin step is done, nothing is signed again, and the first button is the name", async () => {
    const s = signers();
    await mount(props({ s, answer: evmPending, reload: async () => evmPending }));
    await until(() => signButton() !== undefined);
    expect(text()).toContain("Step 1 of 3: Begin");
    expect(text()).toContain("2 of 3");
    await press();
    await until(() => s.evmTx.mock.calls.length === 1);
    expect(s.evmTx).toHaveBeenCalledWith(expect.objectContaining({ id: "setup-metadata" }));
  });
  it("asks for a new press after a failure: Try again checks the step, and the wallet is asked only when its button is pressed", async () => {
    const s = signers();
    s.evmTx.mockRejectedValueOnce(Object.assign(new Error("rejected"), { code: 4001 })).mockResolvedValue("0xhash");
    await mount(props({ s }));
    await press();
    await until(() => host.querySelector('[role="alert"]') !== null);
    expect(text()).toContain("Try again");
    await act(async () => { ([...host.querySelectorAll("button")].find((b) => b.textContent === "Try again") as HTMLButtonElement).click(); });
    await until(() => signButton() !== undefined);
    await new Promise((r) => setTimeout(r, 40));
    expect(s.evmTx).toHaveBeenCalledTimes(1);
  });
  it("has no button on the steps Solgate sends: they say so and show the progress, and nothing is signed", async () => {
    const s = signers();
    await mount(props({ s, answer: evmBySolgatePending, reload: async () => evmBySolgatePending }));
    await until(() => text().includes("Solgate is on it. Nothing to sign."));
    expect(text()).toContain("Solgate does this. Nothing to sign");
    expect(signButton()).toBeUndefined();
    expect(host.querySelectorAll("button.sg-cta")).toHaveLength(0);
    expect(s.evmTx).not.toHaveBeenCalled();
    expect(s.romeCall).not.toHaveBeenCalled();
  });
  it("a Solana wallet with the relay on: the begin press, then Solgate's finish with no button and the relay wait, then the name's own button", async () => {
    const s = signers();
    let relayDone = false;
    // Before the begin press the API shows nothing begun; after it, the finish waits for the relay, then the name is all that is left.
    const reload = async (): Promise<SetupAnswer> => (s.romeCall.mock.calls.length === 0 ? solanaRelay : relayDone ? solanaRelayNamed : solanaRelayPending);
    await mount(props({ s, answer: solanaRelay, lane: "solana", walletName: "Phantom", reload, ctx: { wallet: "11111111111111111111111111111112", rome: { networkId: 7, name: "Rome Alpha", chainId: 107 }, signers: s } }));
    await until(() => signButton() !== undefined);
    expect(text()).toContain("Step 1 of 3: Begin");
    expect(text()).toContain("Step 2 of 3: Finish");
    expect(text()).toContain("Step 3 of 3: Name it");
    expect(text()).toContain("Solgate does this. Nothing to sign");
    await press();
    await until(() => text().includes("Solgate is on it. Nothing to sign."));
    expect(signButton()).toBeUndefined();
    expect(text()).toContain("Solgate does this. Nothing to sign");
    expect(s.romeCall).toHaveBeenCalledTimes(1);
    relayDone = true;
    await until(() => signButton() !== undefined);
    expect(s.romeCall).toHaveBeenCalledTimes(1);
    expect(s.evmTx).not.toHaveBeenCalled();
    await press();
    await until(() => s.romeCall.mock.calls.length === 2);
    expect((s.romeCall.mock.calls as unknown as [{ id: string }][]).map((x) => x[0].id)).toEqual(["setup-begin", "setup-metadata"]);
  });
  it("a Solana wallet whose finish the API stops marking Solgate's shows the refusal with Try again, and does not sit at the checking text", async () => {
    const s = signers();
    const dropped: SetupAnswer = { ...solanaRelayPending, steps: [], reason: "evm_wallet" };
    await mount(props({ s, answer: solanaRelayPending, lane: "solana", walletName: "Phantom", reload: async () => dropped, ctx: { wallet: "11111111111111111111111111111112", rome: { networkId: 7, name: "Rome Alpha", chainId: 107 }, signers: s } }));
    await until(() => text().includes("Finish with any EVM wallet."));
    expect(text()).toContain("Try again");
    expect(text()).not.toContain("Checking where this step stands");
    expect(s.romeCall).not.toHaveBeenCalled();
    expect(s.evmTx).not.toHaveBeenCalled();
  });
  it("goes on to Done when Solgate has finished the setup, with no press", async () => {
    const done: SetupAnswer = { ...evmBySolgatePending, state: "set_up", steps: [] };
    let reads = 0;
    await mount(props({ answer: evmBySolgatePending, reload: async () => (++reads > 3 ? done : evmBySolgatePending) }));
    await until(() => text().includes("is on Solana."));
  });
});

describe("the progress's clock", () => {
  it("counts the time the step has taken, second by second", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    await act(async () => root.render(<Progress text="Sent. Waiting for Rome to show it." since={Date.now()} />));
    expect(host.querySelector(".sg-su-elapsed")?.textContent).toBe("0:00");
    await act(async () => { vi.advanceTimersByTime(7_000); });
    expect(host.querySelector(".sg-su-elapsed")?.textContent).toBe("0:07");
    await act(async () => { vi.advanceTimersByTime(65_000); });
    expect(host.querySelector(".sg-su-elapsed")?.textContent).toBe("1:12");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Sent. Waiting for Rome to show it.");
  });
});
