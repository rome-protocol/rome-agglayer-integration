// After the fund-move step landed, the whole amount is in the wallet's Rome account. A cancel or a failure of a later step must say so, never "Nothing was sent".
import { describe, expect, it, vi } from "vitest";
import type { QuoteView, StepView, TransferView } from "../app/api";
import { afterMove } from "../errors/afterMove";
import { TABLE } from "../errors/table";
import { RowError } from "../wallet/errors";
import { createRunner, type RunState, type StepSigners } from "./run";

const step = (id: string, kind: StepView["kind"], over: Partial<StepView> = {}): StepView => ({
  id, kind, chain: "Rome Hadrian", networkId: 7, to: "0xaa", data: "0x01", value: "0", label: `label ${id}`, oneTime: false, skipIf: null, ...over,
});
const quote = (steps: StepView[]): QuoteView => ({
  direction: "out", amount: "1500000", token: { address: "0xaa", symbol: "USDC", decimals: 6, originNetwork: 7, originToken: "0xaa" },
  source: { networkId: 7, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, sourceGas: null, claimCost: null, unavailable: {}, steps, etaSeconds: null, stale: false,
});
const transfer: TransferView = { id: "t-1", status: "sent" };
const fund = step("fund-move", "solana-instructions", { to: null, data: null, params: { op: "fund-move" } });
const steps = [fund, step("grant-token", "rome-call-from-solana", { relayOnRefusal: false }), step("send", "rome-call-from-solana", { relayOnRefusal: false })];

async function run(failAt: string | null, fail: () => Error = () => new RowError("A33")): Promise<RunState> {
  const states: RunState[] = [];
  const signers: StepSigners = {
    evmTx: vi.fn(async () => "0xh"),
    romeCall: vi.fn(async (s) => { if (s.id === failAt) throw fail(); return `0xhash-${s.id}`; }),
    solanaInstructions: vi.fn(async (s) => { if (s.id === failAt) throw fail(); }),
  };
  const runner = createRunner({ requote: async () => quote(steps), shownFee: () => null, todo: async (s) => s, signers, record: async () => transfer, wallets: () => ({ evm: null, solana: "Sol1" }), onState: (s) => states.push(s) });
  await runner.start();
  return states.at(-1)!;
}

describe("a run that stops after the fund-move step landed", () => {
  it("says where the amount is when a later step is cancelled, and that Bridge again sends it", async () => {
    const last = await run("grant-token");
    expect(last).toMatchObject({ kind: "failed", cancelled: true, sent: false });
    const message = (last as Extract<RunState, { kind: "failed" }>).message;
    expect(message).toBe("You cancelled in your wallet. 1.5 USDC is in your Rome account, not sent. Bridge again to send it.");
    expect(message).not.toContain("Nothing was sent");
  });
  it("says it too when the send step is the one cancelled", async () => {
    const message = (await run("send") as Extract<RunState, { kind: "failed" }>).message;
    expect(message).toContain("1.5 USDC is in your Rome account, not sent. Bridge again to send it.");
  });
  it("replaces 'did not move; only the network fee was spent' and 'Nothing moved' the same way", async () => {
    const fee = (await run("grant-token", () => new Error("custom program error: 0x1")) as Extract<RunState, { kind: "failed" }>).message;
    expect(fee).toContain("is in your Rome account, not sent. Bridge again to send it.");
    expect(fee).not.toMatch(/did not move|Nothing was sent/);
    const expired = (await run("grant-token", () => new Error("blockhash not found")) as Extract<RunState, { kind: "failed" }>).message;
    expect(expired).toBe("The transaction expired before sending. 1.5 USDC is in your Rome account, not sent. Bridge again to send it.");
  });
  it("keeps 'Nothing was sent' when the fund-move step itself is cancelled: nothing moved", async () => {
    const message = (await run("fund-move") as Extract<RunState, { kind: "failed" }>).message;
    expect(message).toBe("You cancelled in your wallet. Nothing was sent.");
  });
  it("a wallet-guard refusal (A40, 'so nothing was sent') after the fund-move says where the amount is, not that nothing was sent", async () => {
    for (const at of ["grant-token", "send"]) {
      const message = (await run(at, () => new RowError("A40")) as Extract<RunState, { kind: "failed" }>).message;
      expect(message).toBe("Your wallet changed this transaction. Use another wallet. 1.5 USDC is in your Rome account, not sent. Bridge again to send it.");
      expect(message).not.toMatch(/nothing was sent/i);
    }
  });
  it("the same refusal on the fund-move step itself keeps its own line: nothing moved", async () => {
    const message = (await run("fund-move", () => new RowError("A40")) as Extract<RunState, { kind: "failed" }>).message;
    expect(message).toBe("Your wallet changed this transaction, so nothing was sent. Use another wallet.");
  });
  it("no line of the table keeps a 'nothing was sent' or 'did not move' sentence once the funds moved", () => {
    const p = { wallet: "Phantom", chain: "Ethereum Sepolia", sym: "USDC", amt: "1.5", reports: "on" };
    for (const [id, entry] of Object.entries(TABLE)) {
      const line = typeof entry.say === "function" ? entry.say(p) : entry.say;
      if (!line) continue;
      const filled = line.replace(/\{(\w+)\}/g, (_, k: string) => (p as Record<string, string>)[k] ?? k);
      if (!/nothing (?:was sent|moved)|did not move/i.test(filled)) continue;
      expect(afterMove(filled, "fund", p), id).not.toMatch(/nothing (?:was sent|moved)|did not move/i);
    }
  });
});
