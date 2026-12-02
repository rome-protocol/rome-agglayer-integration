import { describe, expect, it, vi } from "vitest";
import type { ChainView, TransferView } from "../app/api";
import { transfer } from "../status/fixtures";
import { plainAmountOf } from "../status/model";
import { ClaimError } from "./api";
import { claimKind } from "./model";
import { createClaimer, type ClaimUi } from "./run";

// AggLayer messages (fixed). The app has no message screen: a message row reads as a message and is claimed with the Claim button.

const chain = (networkId: number, kind: ChainView["kind"], name: string): ChainView => ({ networkId, name, kind, nativeSymbol: "ETH", etaSeconds: null, autoClaim: null });
const CHAINS = [chain(7, "rome", "Rome"), chain(0, "ethereum", "Ethereum Sepolia")];
const RECEIVER = "0x00000000000000000000000000000000000000d1";
const OTHER = "0x00000000000000000000000000000000000000f1";

/** An inbound message row as the API answers it: no token, the value as the amount, and a `message` object the page's type does not know. */
const inboundMessage = (over: Partial<TransferView> = {}): TransferView => {
  const row = {
    ...transfer("ready_to_claim", { direction: "in", source: { networkId: 0, name: "Ethereum Sepolia" }, destination: { networkId: 7, name: "Rome" }, amount: "0", recipient: RECEIVER }),
    message: { origin: { networkId: 0, name: "Ethereum Sepolia", address: OTHER }, dataHash: `0x${"9".repeat(64)}` },
    ...over,
  } as TransferView & Record<string, unknown>;
  delete row["token"];
  return row;
};

describe("a message row in Activity and Claim", () => {
  it("a message row says it is a message, with or without value", () => {
    expect(plainAmountOf(inboundMessage())).toBe("A message");
    expect(plainAmountOf(inboundMessage({ amount: "1000000000" }))).toBe("A message");
  });
  it("a token the API does not know still reads 'Your tokens'", () => {
    const row = transfer("ready_to_claim", { direction: "in" });
    expect(plainAmountOf({ ...row, token: { symbol: null, decimals: null } })).toBe("Your tokens");
  });
});

describe("who is offered the claim of an inbound message to Rome", () => {
  it("anyone may claim a message (its receiver is a contract, never the connected wallet, and the worker never claims one): a ready message is offered whoever is connected, with Receive on or off", () => {
    for (const receive of [true, false]) {
      for (const evm of [RECEIVER, OTHER, null]) expect(claimKind(inboundMessage(), CHAINS, receive, evm), `${receive} ${evm}`).toBe("claim");
    }
  });
  it("only while it is ready, and not a message that waits for a proof or is done", () => {
    expect(claimKind(inboundMessage({ status: "settled" }), CHAINS, false, OTHER)).toBeNull();
    expect(claimKind(inboundMessage({ status: "received" }), CHAINS, false, OTHER)).toBeNull();
  });
  it("a wallet that is not the receiver may sign it: no 'sent to another wallet' stop", async () => {
    const evmTx = vi.fn().mockResolvedValue("0xabc");
    const claimer = createClaimer({
      load: vi.fn().mockResolvedValue({ transfer: inboundMessage(), steps: [{ id: "claim", kind: "evm-tx", label: "Claim on Rome", chainId: 7, to: RECEIVER, data: "0x", value: "0" }] }),
      shownFee: () => null, signers: { evmTx, romeCall: vi.fn(), solanaInstructions: vi.fn() }, connect: vi.fn(), refresh: vi.fn(),
      onUi: vi.fn(), wallets: () => ({ evm: OTHER, solana: null }), isReceiver: vi.fn().mockResolvedValue(true),
    } as unknown as Parameters<typeof createClaimer>[0]);
    await claimer.run(inboundMessage({ id: "m2" }), "claim");
    expect(evmTx).toHaveBeenCalledTimes(1);
  });
});

describe("an outbound message is claimed on the destination chain by the connected wallet", () => {
  it("a ready message from Rome to Ethereum is offered the claim, as a token is", () => {
    const out = inboundMessage({ direction: "out", source: { networkId: 7, name: "Rome" }, destination: { networkId: 0, name: "Ethereum Sepolia" } });
    expect(claimKind(out, CHAINS, false, OTHER)).toBe("claim");
  });
});

describe("the API's words for a refused message claim show in the Claim row", () => {
  // `claim/run.ts` shows the API's own line for any refusal under 500 (the message of a ClaimError); a 5xx or an unknown error shows the generic line.
  const claimRow = async (error: Error) => {
    const ui: ClaimUi[] = [];
    const load = vi.fn().mockRejectedValue(error);
    const evmTx = vi.fn();
    const claimer = createClaimer({
      load, shownFee: () => null, signers: { evmTx, romeCall: vi.fn(), solanaInstructions: vi.fn() }, connect: vi.fn(), refresh: vi.fn(),
      onUi: (_id: string, u: ClaimUi) => void ui.push(u), wallets: () => ({ evm: RECEIVER, solana: null }), isReceiver: vi.fn().mockResolvedValue(true),
    } as unknown as Parameters<typeof createClaimer>[0]);
    const row = inboundMessage({ id: "m1" });
    await claimer.run(row, claimKind(row, CHAINS, true, RECEIVER) ?? "claim");
    expect(evmTx).not.toHaveBeenCalled();
    return ui[ui.length - 1];
  };
  const words: [string, number, string, Record<string, unknown>, string][] = [
    ["message_would_fail", 409, "The receiver would reject this message, so nothing was sent. execution reverted: MessageFailed", { reason: "receiver_rejects", chain: "Rome" }, "The claim on Rome would fail. Nothing was sent."],
    ["message_would_fail", 409, "The claim on Rome would fail, so nothing was sent. execution reverted: MessageFailed", { reason: "receiver_call_failed", chain: "Rome" }, "The claim on Rome would fail. Nothing was sent."],
    ["claim_token_first", 409, "This message came with a token and is claimed after it.", {}, "Claim the token transfer first. This message runs afterwards."],
    ["bridge_paused", 409, "Bridge 7 is paused (API text).", { chain: "Rome" }, "Rome's bridge is paused. Your tokens are safe in the bridge. Claim when it resumes."],
  ];
  for (const [code, status, apiWords, fields, line] of words) {
    it(`${code} (${status}) shows the table's line as an error, the API's words only in Details, and signs nothing`, async () => {
      const row = await claimRow(new ClaimError(status, code, apiWords, fields));
      expect(row).toMatchObject({ kind: "error", line });
      expect((row as { view: { details: string } }).view.details).toContain(code);
      expect((row as { line: string }).line).not.toContain(apiWords);
    });
  }
  it("a 503 shows the generic line, not the API's words", async () => {
    const last = await claimRow(new ClaimError(503, "upstream_unavailable", "try again"));
    expect(last).toMatchObject({ kind: "error" });
    expect((last as { line: string }).line).not.toBe("try again");
  });
});
