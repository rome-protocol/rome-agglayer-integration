import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChainView, StepView } from "../app/api";
import { transfer } from "../status/fixtures";
import { Flight } from "../newscreens/Flight";
import { NewLists } from "../newscreens/Lists";
import type { ClaimControl } from "./control";
import { claimKind, claimLabel, SAY } from "./model";
import { createClaimer, type ClaimUi } from "./run";

// An EVM wallet's transfer into Rome, with Receive ON: the worker no longer claims it, so the person does, with the same "Claim on <chain>" button an Ethereum claim has.
const chains: ChainView[] = [
  { networkId: 1, name: "Rome Hadrian", kind: "rome", nativeSymbol: "USDC", etaSeconds: null, autoClaim: null },
  { networkId: 0, name: "Ethereum Sepolia", kind: "ethereum", nativeSymbol: "ETH", etaSeconds: null, autoClaim: null },
  { networkId: 9, name: "Base Sepolia", kind: "agglayer", nativeSymbol: "ETH", etaSeconds: null, autoClaim: true },
];
const intoRome = transfer("ready_to_claim", { id: "e1", direction: "in", toSolanaWallet: false, source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 1, name: "Rome Hadrian" }, recipient: "0x00000000000000000000000000000000000000Aa", amount: "25000000" });
/** The connected EVM wallet, as a wallet names itself (lower case); the record may hold it in another case. */
const WALLET = "0x00000000000000000000000000000000000000aa";
const OTHER = "0x00000000000000000000000000000000000000bb";
const claimOnRome: StepView = { id: "claim", kind: "evm-tx", chain: "Rome Hadrian", networkId: 1, to: "0xbridge", data: "0xcafe", value: "0", label: "Claim on Rome Hadrian", oneTime: false, skipIf: null };

describe("what a transfer into Rome offers an EVM wallet", () => {
  it("is the existing Claim button, named for Rome, when Receive is ON and the transfer has arrived", () => {
    expect(claimKind(intoRome, chains, true, WALLET)).toBe("claim");
    expect(claimLabel(intoRome, "claim")).toBe("Claim on Rome Hadrian");
  });
  it("is offered only to the connected EVM wallet the transfer was sent to, in any letter case: nothing with no wallet, another wallet, or a record with no recipient", () => {
    expect(claimKind(intoRome, chains, true)).toBeNull();
    expect(claimKind(intoRome, chains, true, null)).toBeNull();
    expect(claimKind(intoRome, chains, true, OTHER)).toBeNull();
    expect(claimKind(intoRome, chains, true, WALLET.toUpperCase().replace("0X", "0x"))).toBe("claim");
    const noRecipient = { ...intoRome } as Partial<typeof intoRome>;
    delete noRecipient.recipient;
    expect(claimKind(noRecipient as typeof intoRome, chains, true, WALLET)).toBeNull();
    // An Ethereum claim is as it was: no wallet check, since a send out may name any address on the other chain.
    expect(claimKind(transfer("ready_to_claim"), chains, true, OTHER)).toBe("claim");
  });
  it("is nothing with Receive OFF (the worker claims, as it always did), whatever else is true", () => {
    expect(claimKind(intoRome, chains, false, WALLET)).toBeNull();
    expect(claimKind(intoRome, chains, undefined, WALLET)).toBeNull();
    const older = { ...intoRome } as Partial<typeof intoRome>;
    delete older.toSolanaWallet;
    expect(claimKind(older as typeof intoRome, chains, false, WALLET)).toBeNull();
  });
  it("is nothing before it has arrived, or after the claim, and nothing for a chain the page does not know", () => {
    for (const s of ["sent", "certified", "settled", "claimed", "received"] as const) expect(claimKind(transfer(s, { ...intoRome, status: s }), chains, true, WALLET)).toBeNull();
    expect(claimKind(intoRome, null, true, WALLET)).toBeNull();
    expect(claimKind(intoRome, [], true, WALLET)).toBeNull();
  });
  it("leaves the other kinds as they are: a Solana receiver still gets Receive, Ethereum still gets Claim, and a chain that claims for the person gets nothing", () => {
    expect(claimKind({ ...intoRome, toSolanaWallet: true }, chains, true, WALLET)).toBe("receive");
    expect(claimKind(transfer("ready_to_claim"), chains, true)).toBe("claim");
    expect(claimKind(transfer("ready_to_claim"), chains, false)).toBe("claim");
    expect(claimKind(transfer("ready_to_claim", { destination: { networkId: 9, name: "Base Sepolia" } }), chains, true)).toBeNull();
  });
});

describe("on the screens", () => {
  const control = (receive: boolean, evm: string | null = WALLET): ClaimControl => ({ uiOf: () => ({ kind: "idle" }), busy: false, run: vi.fn(), receive, evm });
  const plain = (h: string) => h.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  it("the transfer's page and the Claim list show Claim on Rome Hadrian, with the same button and the line an Ethereum claim has, and no Receive wording", () => {
    const page = renderToStaticMarkup(<Flight state={{ id: intoRome.id, transfer: intoRome, problem: null }} chains={chains} wallets={{ evm: WALLET, solana: null }} claims={control(true)} />);
    expect(page).toContain(">Claim on Rome Hadrian</button>");
    expect(plain(page)).toContain("One signature in your wallet. Network fee from your wallet.");
    expect(plain(page)).not.toMatch(/Receive|approval|Bridge fee/);
    const list = renderToStaticMarkup(<NewLists tab="claim" history={{ kind: "ready", transfers: [intoRome], partial: false }} chains={chains} open activeId={null} onOpen={() => {}} claims={control(true)} />);
    expect(list).toContain('aria-label="Claim on Rome Hadrian">Claim</button>');
    expect(plain(list)).not.toMatch(/Receive|approval|Bridge fee/);
  });
  it("another EVM wallet, or none, has no button on either screen", () => {
    for (const evm of [OTHER, null]) {
      const page = renderToStaticMarkup(<Flight state={{ id: intoRome.id, transfer: intoRome, problem: null }} chains={chains} wallets={{ evm, solana: null }} claims={control(true, evm)} />);
      expect(page).not.toContain("<button");
      const list = renderToStaticMarkup(<NewLists tab="claim" history={{ kind: "ready", transfers: [intoRome], partial: false }} chains={chains} open activeId={null} onOpen={() => {}} claims={control(true, evm)} />);
      expect(list).not.toContain("<button");
    }
  });
  it("with Receive OFF the same transfer has no button on either screen", () => {
    const page = renderToStaticMarkup(<Flight state={{ id: intoRome.id, transfer: intoRome, problem: null }} chains={chains} wallets={{ evm: WALLET, solana: null }} claims={control(false)} />);
    expect(page).not.toContain("<button");
    const list = renderToStaticMarkup(<NewLists tab="claim" history={{ kind: "ready", transfers: [intoRome], partial: false }} chains={chains} open activeId={null} onOpen={() => {}} claims={control(false)} />);
    expect(list).not.toContain("<button");
  });
});

function setup(over: { evm?: string | null; solana?: string | null } = {}) {
  const ui: ClaimUi[] = [];
  const signers = { evmTx: vi.fn().mockResolvedValue("0xhash"), romeCall: vi.fn(), solanaInstructions: vi.fn(), solanaReceive: vi.fn() };
  const deps = {
    load: vi.fn(), shownFee: () => null, signers, connect: vi.fn(), refresh: vi.fn(), report: vi.fn(), callPath: vi.fn(), isReceiver: vi.fn(), onUi: vi.fn((_id: string, u: ClaimUi) => { ui.push(u); }),
    wallets: () => ({ evm: WALLET, solana: null, ...over }),
  };
  return { deps, ui, signers, claimer: createClaimer(deps), last: () => ui[ui.length - 1] };
}

beforeEach(() => vi.resetAllMocks());

describe("the claim click for an EVM wallet on Rome runs the API's claim step", () => {
  it("asks the API with no Solana wallet, signs its one EVM step in the EVM wallet, and refreshes the record", async () => {
    const s = setup({ solana: "SoLwallet" });
    s.deps.load.mockResolvedValue({ transfer: intoRome, steps: [claimOnRome] });
    await s.claimer.run(intoRome, "claim");
    expect(s.deps.load).toHaveBeenCalledWith("e1", undefined);
    expect(s.signers.evmTx).toHaveBeenCalledTimes(1);
    expect(s.deps.isReceiver).not.toHaveBeenCalled();
    expect(s.deps.callPath).not.toHaveBeenCalled();
    expect(s.last()).toEqual({ kind: "done", line: SAY.claimedOn("Rome Hadrian") });
    expect(s.deps.refresh).toHaveBeenCalledWith("e1");
    expect(s.deps.report).not.toHaveBeenCalled();
  });
  it("checks the wallet again at the click: a wallet changed since the button showed gets a plain line, no request and no signature", async () => {
    const s = setup({ evm: OTHER });
    s.deps.load.mockResolvedValue({ transfer: intoRome, steps: [claimOnRome] });
    await s.claimer.run(intoRome, "claim");
    expect(s.deps.load).not.toHaveBeenCalled();
    expect(s.signers.evmTx).not.toHaveBeenCalled();
    expect(s.last()).toMatchObject({ kind: "info", view: { row: "A30", params: { variant: "recipient" } } });
    // A send out to Ethereum names any address there: no such check.
    const out = setup({ evm: OTHER });
    out.deps.load.mockResolvedValue({ transfer: transfer("ready_to_claim"), steps: [{ ...claimOnRome, chain: "Ethereum Sepolia", networkId: 0 }] });
    await out.claimer.run(transfer("ready_to_claim"), "claim");
    expect(out.signers.evmTx).toHaveBeenCalledTimes(1);
  });
  it("checks the wallet once more just before signing: a wallet changed while the steps loaded signs nothing", async () => {
    const over = { evm: WALLET as string | null };
    const s = setup(over);
    s.deps.load.mockImplementation(async () => { over.evm = OTHER; return { transfer: intoRome, steps: [claimOnRome] }; });
    await s.claimer.run(intoRome, "claim");
    expect(s.deps.load).toHaveBeenCalledTimes(1);
    expect(s.signers.evmTx).not.toHaveBeenCalled();
    expect(s.last()).toMatchObject({ kind: "info", view: { row: "A30" } });
    expect(s.deps.refresh).not.toHaveBeenCalled();
  });
  it("opens the EVM chooser when no EVM wallet is connected, and signs nothing", async () => {
    const s = setup({ evm: null });
    s.deps.load.mockResolvedValue({ transfer: intoRome, steps: [claimOnRome] });
    await s.claimer.run(intoRome, "claim");
    expect(s.deps.connect).toHaveBeenCalledWith("evm");
    expect(s.signers.evmTx).not.toHaveBeenCalled();
    expect(s.last()).toMatchObject({ kind: "info", line: "Connect your EVM wallet to claim." });
  });
  it("shows the API's message when the claim was already made, and refuses a step of another kind", async () => {
    const done = setup();
    done.deps.load.mockResolvedValue({ transfer: intoRome, steps: [], state: "claimed", message: "This transfer was already claimed on Rome Hadrian." });
    await done.claimer.run(intoRome, "claim");
    expect(done.last()).toEqual({ kind: "done", line: "Already arrived on Rome Hadrian." });
    const odd = setup();
    odd.deps.load.mockResolvedValue({ transfer: intoRome, steps: [{ ...claimOnRome, kind: "rome-call-from-solana" }] });
    await odd.claimer.run(intoRome, "claim");
    expect(odd.signers.evmTx).not.toHaveBeenCalled();
    expect(odd.last()).toMatchObject({ kind: "error", line: "Solgate could not prepare this step. Nothing was sent. Reload." });
  });
});
