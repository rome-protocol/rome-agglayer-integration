import { describe, expect, it } from "vitest";
import { REFRESH_EVERY_MS, startRefresher } from "../src/api/refresh.js";

describe("registry refresher", () => {
  it("refreshes at once and then on every tick, reports a failure, and stops", async () => {
    let runs = 0;
    const errors: unknown[] = [];
    const stop = startRefresher(async () => { runs += 1; if (runs === 2) throw new Error("boom"); }, 20, (e) => errors.push(e));
    await new Promise((r) => setTimeout(r, 90));
    stop();
    const seen = runs;
    expect(seen).toBeGreaterThanOrEqual(3);
    expect(errors).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 60));
    expect(runs).toBe(seen);
  });

  it("refreshes twice inside the shorter cache lifetime, so a copy is never older than half of it", () => {
    expect(REFRESH_EVERY_MS).toBeLessThanOrEqual(150_000);
  });
});
