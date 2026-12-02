import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError, type TransferStatus, type TransferView } from "../app/api";
import { MAX_BACKOFF_MS, POLL_MS, nextDelay, startPolling, type PollEvent } from "./poll";

const t = (status: TransferStatus, over: Partial<TransferView> = {}): TransferView => ({ id: "t-1", status, ...over });
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** Runs the queued microtasks so a resolved load has been handled. */
const settle = () => vi.advanceTimersByTimeAsync(0);

function run(answers: (TransferView | Error)[]) {
  const events: PollEvent[] = [];
  const load = vi.fn(async () => {
    const a = answers.shift() ?? answers.at(-1) ?? t("sent");
    if (a instanceof Error) throw a;
    return a;
  });
  const stop = startPolling("t-1", { load, onEvent: (e) => events.push(e) });
  return { events, load, stop };
}

describe("polling a transfer", () => {
  it("reads at once, then every 10 s while the transfer is not finished", async () => {
    const { load, events } = run([t("sent"), t("certified"), t("settled")]);
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(POLL_MS - 1);
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(load).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(load).toHaveBeenCalledTimes(3);
    expect(events.map((e) => e.kind === "transfer" && e.transfer.status)).toEqual(["sent", "certified", "settled"]);
    expect(POLL_MS).toBe(10_000);
  });
  it.each(["claimed", "received"] as const)("stops once the transfer is %s", async (end) => {
    const { load, events } = run([t("settled"), t(end)]);
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(events).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10 * POLL_MS);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("stops at ready to claim: the transfer waits for the person, and nothing on the network will change it", async () => {
    const { load } = run([t("settled"), t("ready_to_claim")]);
    await settle();
    await vi.advanceTimersByTimeAsync(POLL_MS);
    await vi.advanceTimersByTimeAsync(10 * POLL_MS);
    expect(load).toHaveBeenCalledTimes(2);
  });
  it("stops at a Solana receiver's claimed transfer and at one on the Rome chain: they wait for the person's move", async () => {
    for (const waiting of [t("claimed", { toSolanaWallet: true }), t("in_rome_account", { toSolanaWallet: true })]) {
      const { load } = run([t("settled"), waiting]);
      await settle();
      await vi.advanceTimersByTimeAsync(10 * POLL_MS);
      expect(load, waiting.status).toHaveBeenCalledTimes(2);
    }
  });
  it("does not read while the page is hidden, and reads at once when it is shown again", async () => {
    let hidden = false;
    const events: PollEvent[] = [];
    const load = vi.fn(async () => t("sent"));
    const stop = startPolling("t-1", { load, onEvent: (e) => events.push(e), hidden: () => hidden });
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    hidden = true;
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);
    expect(load).toHaveBeenCalledTimes(1);
    hidden = false;
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(load).toHaveBeenCalledTimes(2);
    stop();
  });
  it("stops when the page stops it, and an answer on its way is dropped", async () => {
    const { load, events, stop } = run([t("sent")]);
    await settle();
    stop();
    await vi.advanceTimersByTimeAsync(5 * POLL_MS);
    expect(load).toHaveBeenCalledTimes(1);
    const second = run([t("sent")]);
    second.stop();
    await settle();
    expect(second.events).toEqual([]);
    expect(events).toHaveLength(1);
  });
  it("backs off on errors, doubling to a ceiling, and resets after an answer", async () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(nextDelay)).toEqual([POLL_MS, 20_000, 40_000, 80_000, MAX_BACKOFF_MS, MAX_BACKOFF_MS, MAX_BACKOFF_MS]);
    const boom = new Error("down");
    const { load, events } = run([boom, boom, t("sent"), boom]);
    await settle();
    expect(events).toEqual([{ kind: "error", failures: 1 }]);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(load).toHaveBeenCalledTimes(2);
    expect(events.at(-1)).toEqual({ kind: "error", failures: 2 });
    await vi.advanceTimersByTimeAsync(39_999);
    expect(load).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(load).toHaveBeenCalledTimes(3);
    expect(events.at(-1)).toMatchObject({ kind: "transfer" });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(load).toHaveBeenCalledTimes(4);
    expect(events.at(-1)).toEqual({ kind: "error", failures: 1 });
  });
  it("a transfer the API does not know is reported once and not polled again", async () => {
    const { load, events } = run([new HttpError("/v1/transfers/t-1", 404)]);
    await settle();
    await vi.advanceTimersByTimeAsync(10 * POLL_MS);
    expect(events).toEqual([{ kind: "missing" }]);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it("a server fault is an error to back off from, not a missing transfer", async () => {
    const { events } = run([new HttpError("/v1/transfers/t-1", 503)]);
    await settle();
    expect(events).toEqual([{ kind: "error", failures: 1 }]);
  });
});
