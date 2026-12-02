import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { buildApp, closeOnSignals, READY_MEMO_MS, SHUTDOWN_GRACE_MS } from "../src/app.js";
import { apiConfig } from "./api-helpers.js";

const config = () => apiConfig();
const report = (ok: boolean) => ({ ok, postgres: { ok }, redis: { ok } }) as never;

describe("GET /v1/ready, the public readiness probe", () => {
  it("is 200 {ok:true} while Postgres and Redis answer, and only that: no details", async () => {
    const app = buildApp(config(), { health: async () => report(true) });
    const res = await app.inject({ method: "GET", url: "/v1/ready" });
    expect([res.statusCode, res.json(), res.headers["cache-control"]]).toEqual([200, { ok: true }, "no-store"]);
  });

  it("is 503 {ok:false} when one is down, when the check itself throws, and without the data layer", async () => {
    for (const deps of [{ health: async () => report(false) }, { health: async () => { throw new Error("redis down"); } }, {}]) {
      const res = await buildApp(config(), deps).inject({ method: "GET", url: "/v1/ready" });
      expect([res.statusCode, res.json()]).toEqual([503, { ok: false }]);
    }
  });

  it("keeps the answer for a moment: many probes ask the data layer once, and the next one after it asks again", async () => {
    vi.useFakeTimers();
    try {
      const health = vi.fn(async () => report(true));
      const app = buildApp(config(), { health });
      const hits = await Promise.all(Array.from({ length: 5 }, () => app.inject({ method: "GET", url: "/v1/ready" })));
      expect(hits.map((h) => h.statusCode)).toEqual([200, 200, 200, 200, 200]);
      expect(health).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(READY_MEMO_MS);
      await app.inject({ method: "GET", url: "/v1/ready" });
      expect(health).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves /readyz and /healthz as they were", async () => {
    const app = buildApp(config(), { health: async () => report(true) });
    expect((await app.inject({ method: "GET", url: "/healthz" })).json()).toEqual({ ok: true });
    expect((await app.inject({ method: "GET", url: "/readyz" })).json()).toMatchObject({ ok: true, postgres: { ok: true } });
  });
});

describe("closeOnSignals", () => {
  const fake = (close: () => Promise<void>) => ({ close, log: { info: vi.fn(), error: vi.fn() } }) as never;

  it("closes the server on SIGTERM and exits 0 once it has closed, and only once for two signals", async () => {
    const proc = new EventEmitter();
    const exit = vi.fn();
    const close = vi.fn(async () => undefined);
    closeOnSignals(fake(close), { proc, exit });
    proc.emit("SIGTERM");
    proc.emit("SIGINT");
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("exits 1 when the close fails, and when requests in flight keep it open past the grace", async () => {
    const failed = new EventEmitter();
    const exitFailed = vi.fn();
    closeOnSignals(fake(async () => { throw new Error("boom"); }), { proc: failed, exit: exitFailed });
    failed.emit("SIGTERM");
    await vi.waitFor(() => expect(exitFailed).toHaveBeenCalledWith(1));

    vi.useFakeTimers();
    try {
      const stuck = new EventEmitter();
      const exitStuck = vi.fn();
      closeOnSignals(fake(() => new Promise<void>(() => undefined)), { proc: stuck, exit: exitStuck });
      stuck.emit("SIGTERM");
      expect(exitStuck).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(SHUTDOWN_GRACE_MS);
      expect(exitStuck).toHaveBeenCalledWith(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for a SIGTERM: nothing happens before it", () => {
    const proc = new EventEmitter();
    const exit = vi.fn();
    closeOnSignals(fake(async () => undefined), { proc, exit });
    expect(exit).not.toHaveBeenCalled();
    expect(proc.listenerCount("SIGTERM")).toBe(1);
  });
});
