import { describe, expect, it } from "vitest";
import { fakeReads, harness, leaf, ROME, transfer } from "./worker-helpers.js";

// AggLayer messages (AGGLAYER_MESSAGES): the worker tracks a message to the end and never claims one (the auto-claim is not built). A token is claimed as before.
const message = (over: Parameters<typeof transfer>[0] = {}) => transfer({ leafType: 1, dataHash: `0x${"9".repeat(64)}`, ...over });
const CLAIMED = `${ROME}/0/4`; // the harness's key for the row's deposit on Rome

describe("the worker and a message to Rome", () => {
  it("moves it sent -> certified -> settled -> ready_to_claim and then waits, and sends no claim, with Receive off and the in switch on", async () => {
    const h = harness([message({ status: "sent" })]);
    for (let i = 0; i < 4; i++) await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.claimer.claim).not.toHaveBeenCalled();
    expect(h.claimer.inFlight).not.toHaveBeenCalled();
    expect(h.sent).toEqual([]);
    expect(h.calls.attention).toEqual([]);
  });

  it("the same with Receive on, and the same from a row already settled, whatever the in switch says", async () => {
    for (const receive of [true, false]) for (const inbound of [true, false]) {
      const h = harness([message({ status: "settled" })], { receiveEnabled: () => receive, inboundEnabled: () => inbound });
      await h.worker.tick();
      await h.worker.tick();
      expect(h.claimer.claim, `receive ${receive} inbound ${inbound}`).not.toHaveBeenCalled();
      expect(h.rows[0]!.status).toBe("ready_to_claim");
    }
  });

  it("reads no proof for it: only the claim step of the API builds one", async () => {
    const h = harness([message({ status: "ready_to_claim" })]);
    await h.worker.tick();
    expect(h.reads.claimProof).not.toHaveBeenCalled();
    expect(h.destination.romeBalance).not.toHaveBeenCalled();
  });

  it("when the chain shows the claim (someone else sent it) the row goes on to claimed and received, with no balance read for a Solana wallet's tokens", async () => {
    const h = harness([message({ status: "ready_to_claim" })]);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    h.claimed.add(CLAIMED);
    await h.worker.tick();
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
    expect(h.claimer.claim).not.toHaveBeenCalled();
    expect(h.destination.romeBalance).not.toHaveBeenCalled();
  });

  it("a message that waits is not a failing row: no attention, however many ticks pass", async () => {
    const h = harness([message({ status: "ready_to_claim" })]);
    for (let i = 0; i < 6; i++) await h.worker.tick();
    expect(h.calls.attention).toEqual([]);
    expect(h.worker.tracked().failing).toBe(0);
  });
});

describe("a message out of Rome to a chain whose operator claims", () => {
  // Network 9 claims for its users (autoClaim true). A message is not claimed by that bot (it is for the receiver's allowlist), so it must reach its claim step.
  const out = (over: Parameters<typeof transfer>[0] = {}) => message({ direction: "out", originNetwork: ROME, destinationNetwork: 9, status: "settled", ...over });
  const services = () => {
    const own = fakeReads({ bridge: async () => leaf({ originNetwork: ROME, destinationNetwork: 9, leafType: 1 }) });
    const theirs = fakeReads();
    return (n: number) => (n === 9 ? theirs : own);
  };

  it("does not wait at settled for the operator: it moves to ready_to_claim, where the API serves its claim step", async () => {
    const h = harness([out()], { readsFor: services(), autoClaim: (n) => n === 9 });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.claimer.claim).not.toHaveBeenCalled();
  });

  it("a token to the same chain still waits at settled for the operator's claim", async () => {
    const h = harness([out({ leafType: 0, dataHash: null })], { readsFor: services(), autoClaim: (n) => n === 9 });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("settled");
  });

  it("a message to a chain that does not claim for the user is unchanged", async () => {
    const h = harness([out()], { readsFor: services(), autoClaim: () => false });
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim");
  });
});

describe("a token beside it is what it was", () => {
  it("a settled token to Rome with Receive off is still claimed by the worker", async () => {
    const h = harness([transfer({ status: "settled" })]);
    await h.worker.tick();
    expect(h.claimer.claim).toHaveBeenCalledTimes(1);
  });
});

describe("a message that waits on a person for a long time (AGGLAYER_MESSAGE_IDLE_AFTER_HOURS)", () => {
  // The harness's clock starts at 1,000,000 ms and its rows are created at 0, so a row is "older" than 500,000 ms and not older than 5,000,000 ms.
  const options = (idleAfter: number) => ({ batchSize: 50, tickTimeoutMs: 60_000, maxAttempts: 3, backoffBaseMs: 1000, backoffCapMs: 4000, proofIntervalMs: 500, visiblePolls: 3, pollMs: 10, idleMs: 0, waitIdleMs: 0, messageIdleAfterMs: idleAfter, messageIdleEveryMs: HOUR, messageKeyShortIdleMs: 10 * 60_000 });
  const HOUR = 3_600_000;
  const gauge = (text: string) => Number(/^agglayer_worker_message_idle_rows (\S+)$/m.exec(text)?.[1]);

  it("is looked at once an hour: nothing is asked in between, and the row stays open", async () => {
    const h = harness([message({ status: "ready_to_claim" })], { options: options(500_000) });
    await h.worker.tick();
    const asked = h.destination.isClaimed.mock.calls.length;
    expect(asked).toBeGreaterThan(0);
    for (let i = 0; i < 5; i++) {
      h.clock.advance(60_000);
      await h.worker.tick();
    }
    expect(h.destination.isClaimed).toHaveBeenCalledTimes(asked);
    expect(h.rows[0]!.status).toBe("ready_to_claim");
    expect(h.calls.attention).toEqual([]);
    h.clock.advance(HOUR);
    await h.worker.tick();
    expect(h.destination.isClaimed.mock.calls.length).toBeGreaterThan(asked);
    expect(h.rows[0]!.status).toBe("ready_to_claim");
  });

  it("a claim found later still moves it on, at the next hourly look", async () => {
    const h = harness([message({ status: "ready_to_claim" })], { options: options(500_000) });
    await h.worker.tick();
    h.claimed.add(CLAIMED);
    h.clock.advance(60_000);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("ready_to_claim"); // not looked at yet
    h.clock.advance(HOUR);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
  });

  it("a young message is looked at every visit, as before", async () => {
    const h = harness([message({ status: "ready_to_claim" })], { options: options(5_000_000) });
    await h.worker.tick();
    const asked = h.destination.isClaimed.mock.calls.length;
    await h.worker.tick();
    await h.worker.tick();
    expect(h.destination.isClaimed.mock.calls.length).toBe(asked * 3);
  });

  it("a token that waits on its person (to another chain) is not slowed, however old", async () => {
    const own = fakeReads();
    const h = harness([transfer({ destinationNetwork: 9, status: "ready_to_claim" })], { options: options(500_000), readsFor: () => own });
    await h.worker.tick();
    const asked = h.destination.isClaimed.mock.calls.length;
    await h.worker.tick();
    expect(h.destination.isClaimed.mock.calls.length).toBe(asked * 2);
  });

  it("is a gauge of the idle message rows, and the row leaves it when it moves", async () => {
    const h = harness([message({ status: "ready_to_claim" })], { options: options(500_000) });
    expect(gauge(h.worker.metrics())).toBe(0);
    await h.worker.tick();
    expect(gauge(h.worker.metrics())).toBe(1);
    h.claimed.add(CLAIMED);
    h.clock.advance(HOUR);
    await h.worker.tick();
    expect(h.rows[0]!.status).toBe("received");
    expect(gauge(h.worker.metrics())).toBe(0);
  });

  it("the default is a day: a message a few hours old is looked at as before, one two days old once an hour", async () => {
    const withoutIt: Record<string, number> = { ...options(0) };
    delete withoutIt["messageIdleAfterMs"];
    const day = 24 * HOUR;
    const young = harness([message({ status: "ready_to_claim", createdAt: new Date(2 * day - 5 * HOUR) })], { options: withoutIt });
    young.clock.advance(2 * day);
    await young.worker.tick();
    const asked = young.destination.isClaimed.mock.calls.length;
    await young.worker.tick();
    expect(young.destination.isClaimed.mock.calls.length).toBe(asked * 2);
    const old = harness([message({ status: "ready_to_claim", createdAt: new Date(0) })], { options: withoutIt });
    old.clock.advance(2 * day);
    await old.worker.tick();
    const seen = old.destination.isClaimed.mock.calls.length;
    await old.worker.tick();
    expect(old.destination.isClaimed.mock.calls.length).toBe(seen);
  });
});
