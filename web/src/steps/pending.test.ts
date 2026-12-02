import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetSend, pendingSends, recordTransfer, rememberSend, resendPending } from "./record";
import { createRunner, type RunState } from "./run";
import type { QuoteView, StepView, TransferView } from "../app/api";
import { loadSwitches } from "../app/api";
import { loadSwitchesWithRetry } from "../app/BridgeState";
import { withRetries } from "./retries";

const HASH = `0x${"ab".repeat(32)}`;
const input = { networkId: 7, txHash: HASH, wallets: { evm: "0xevm", solana: null } };
const row = { id: "t-1", status: "sent" };
const answer = (status: number, body: unknown) => ({ status, ok: status < 300, json: async () => body }) as unknown as Response;

/** A browser's storage in memory, and the clock of the page. */
function stubStorage(): Map<string, string> {
  const m = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, removeItem: (k: string) => { m.delete(k); } } });
  return m;
}

beforeEach(() => { stubStorage(); });
afterEach(() => vi.unstubAllGlobals());

describe("a send is written down before the API is told, and dropped once it has it", () => {
  it("is on the list while the call is made, and gone after a 201", async () => {
    let during: unknown[] = [];
    const f = vi.fn(async () => { during = pendingSends(); return answer(201, { transfer: row }); });
    await recordTransfer(input, { fetch: f as never, sleep: async () => {} });
    expect(during).toHaveLength(1);
    expect(during[0]).toMatchObject({ networkId: 7, txHash: HASH, wallets: { evm: "0xevm", solana: null } });
    expect(pendingSends()).toEqual([]);
  });
  it("stays on the list when the API never records it, so the page can post it again", async () => {
    const f = vi.fn(async () => answer(404, { error: "tx_not_found" }));
    await expect(recordTransfer(input, { fetch: f as never, sleep: async () => {} })).rejects.toThrow(/^Sent\. .*Activity/);
    expect(pendingSends()).toHaveLength(1);
  });
  it("is dropped on a 400: it is not a bridge send and never will be", async () => {
    await expect(recordTransfer(input, { fetch: vi.fn(async () => answer(400, { error: "bad_tx" })) as never, sleep: async () => {} })).rejects.toThrow();
    expect(pendingSends()).toEqual([]);
  });
  it("is listed once for one send, and a list that is not ours or too old is no list", () => {
    rememberSend(input, 1000);
    rememberSend({ ...input, txHash: HASH.toUpperCase().replace("0X", "0x") }, 1000);
    expect(pendingSends(1000)).toHaveLength(1);
    expect(pendingSends(1000 + 8 * 24 * 3600 * 1000)).toEqual([]);
    window.localStorage.setItem("solgate.pending-sends", "{nope");
    expect(pendingSends()).toEqual([]);
    forgetSend(input);
  });
  it("is no failure when the browser has no storage", async () => {
    vi.stubGlobal("window", { get localStorage(): never { throw new Error("blocked"); } });
    expect(await recordTransfer(input, { fetch: vi.fn(async () => answer(201, { transfer: row })) as never, sleep: async () => {} })).toEqual(row);
  });
});

describe("posting the unrecorded sends again", () => {
  it("posts each one and takes it off the list on a 200 or 201 or a 400, and keeps it for any other answer", async () => {
    rememberSend({ ...input, txHash: "0x01" });
    rememberSend({ ...input, txHash: "0x02" });
    rememberSend({ ...input, txHash: "0x03" });
    rememberSend({ ...input, txHash: "0x04" });
    const f = vi.fn(async (_u: string, init: RequestInit) => {
      const { txHash } = JSON.parse(init.body as string) as { txHash: string };
      return txHash === "0x01" ? answer(200, { transfer: row }) : txHash === "0x02" ? answer(400, {}) : txHash === "0x03" ? answer(503, {}) : (() => { throw new Error("offline"); })();
    });
    expect(await resendPending({ fetch: f as never })).toBe(1);
    expect(f).toHaveBeenCalledTimes(4);
    expect(pendingSends().map((p) => p.txHash)).toEqual(["0x03", "0x04"]);
  });
  it("does nothing with an empty list", async () => {
    const f = vi.fn();
    expect(await resendPending({ fetch: f as never })).toBe(0);
    expect(f).not.toHaveBeenCalled();
  });
  it("leaves alone a send a click is recording right now", async () => {
    let release!: () => void;
    const held = new Promise<Response>((r) => { release = () => r(answer(201, { transfer: row })); });
    const recording = recordTransfer(input, { fetch: vi.fn(() => held) as never, sleep: async () => {} });
    const f = vi.fn();
    expect(await resendPending({ fetch: f as never })).toBe(0);
    expect(f).not.toHaveBeenCalled();
    release();
    await recording;
  });
});

const step = (id: string, kind: StepView["kind"]): StepView => ({ id, kind, chain: "Rome Hadrian", networkId: 7, to: "0xaa", data: "0x01", value: "0", label: id, oneTime: false, skipIf: null });
const quote = (steps: StepView[]): QuoteView => ({
  direction: "out", amount: "100", token: { address: "0xaa", symbol: "wSOL", decimals: 9, originNetwork: 7, originToken: "0xaa" },
  source: { networkId: 7, name: "Rome Hadrian" }, destination: { networkId: 0, name: "Ethereum Sepolia" }, sourceGas: null, claimCost: null, unavailable: {}, steps, etaSeconds: null, stale: false,
});
const transfer: TransferView = { id: "t-1", status: "sent" };

describe("the run", () => {
  const run = async (wallets: () => { evm: string | null; solana: string | null }, record: () => Promise<TransferView>, txLink?: (n: number, h: string) => string | null, onSign?: () => void) => {
    const states: RunState[] = [];
    const evmTx = vi.fn(async () => { onSign?.(); return HASH; });
    const runner = createRunner({
      requote: async () => quote([step("send", "evm-tx")]), shownFee: () => null, todo: async (s) => s,
      signers: { evmTx, romeCall: vi.fn(), solanaInstructions: vi.fn() }, record, wallets, onState: (s) => states.push(s), ...(txLink ? { txLink } : {}),
    });
    await runner.start();
    return { states, evmTx };
  };
  it("signs and records with the wallets of the click, even if the wallet changes account while the steps run", async () => {
    let evm = "0xfirst";
    const record = vi.fn(async (i: { wallets: { evm: string | null } }) => { void i; return transfer; });
    const wallets = vi.fn(() => ({ evm, solana: null }));
    // The account is switched while the step is being signed, so the record is made after the switch.
    const { evmTx } = await run(wallets, record as never, undefined, () => { evm = "0xsecond"; });
    expect(evmTx).toHaveBeenCalledWith(expect.anything(), expect.anything(), "0xfirst");
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]![0].wallets.evm).toBe("0xfirst");
    expect(wallets).toHaveBeenCalledTimes(1);
  });
  it("puts the send's explorer link in the failure line when it could not be recorded", async () => {
    const link = vi.fn((n: number, h: string) => `https://explorer.example/${n}/tx/${h}`);
    const { states } = await run(() => ({ evm: "0xevm", solana: null }), async () => { throw new Error("down"); }, link);
    expect(states.at(-1)).toMatchObject({ kind: "failed", sent: true, link: `https://explorer.example/7/tx/${HASH}` });
    expect(link).toHaveBeenCalledWith(7, HASH);
  });
  it("shows no link from a chain that lists no explorer", async () => {
    const { states } = await run(() => ({ evm: "0xevm", solana: null }), async () => { throw new Error("down"); }, () => null);
    expect(states.at(-1)).not.toHaveProperty("link");
  });
  it("shows no link when the failure comes before the send was signed", async () => {
    const link = vi.fn((n: number, h: string) => `https://explorer.example/${n}/tx/${h}`);
    const record = vi.fn(async () => transfer);
    const states: RunState[] = [];
    const runner = createRunner({
      requote: async () => quote([step("send", "evm-tx")]), shownFee: () => null, todo: async (s) => s,
      signers: { evmTx: vi.fn(async () => { throw new Error("rejected"); }), romeCall: vi.fn(), solanaInstructions: vi.fn() }, record, wallets: () => ({ evm: "0xevm", solana: null }), onState: (s) => states.push(s), txLink: link,
    });
    await runner.start();
    expect(states.at(-1)).toMatchObject({ kind: "failed" });
    expect(states.at(-1)).not.toHaveProperty("link");
    expect(link).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });
});

describe("reading again after a brief fault", () => {
  it("tries again after each wait and gives the answer once one comes", async () => {
    let n = 0;
    const waits: number[] = [];
    expect(await withRetries(async () => { if (++n < 3) throw new Error("down"); return "ok"; }, [10, 20, 30], () => true, async (ms) => { waits.push(ms); })).toBe("ok");
    expect(waits).toEqual([10, 20]);
  });
  it("throws the last failure when the waits are spent, and at once when the page no longer wants the answer", async () => {
    const read = vi.fn(async () => { throw new Error("down"); });
    await expect(withRetries(read, [1, 1], () => true, async () => {})).rejects.toThrow("down");
    expect(read).toHaveBeenCalledTimes(3);
    read.mockClear();
    await expect(withRetries(read, [1, 1], () => false, async () => {})).rejects.toThrow("down");
    expect(read).toHaveBeenCalledTimes(1);
  });
  it("reads the switches again before they count as failed", async () => {
    vi.useFakeTimers();
    let n = 0;
    const read = vi.fn(async () => { if (++n < 3) throw new Error("down"); return { outbound: true, inbound: true }; });
    const got = loadSwitchesWithRetry(read as unknown as typeof loadSwitches);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await got).toEqual({ outbound: true, inbound: true });
    expect(read).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });
});
