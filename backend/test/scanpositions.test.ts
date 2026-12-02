import { describe, expect, it } from "vitest";
import { migrateUp } from "../src/db/migrate.js";
import { createScanPositions } from "../src/db/scanpositions.js";
import { haveServices, useTestDb } from "./helpers.js";

describe("scan positions", () => {
  it("refuses a place that is not a whole number of blocks, without touching the database", async () => {
    const pool = { query: () => Promise.reject(new Error("must not be called")) };
    const positions = createScanPositions(pool as never);
    for (const bad of [-1, 1.5, Number.NaN, 2 ** 60]) await expect(positions.save("k", bad)).rejects.toThrow(/whole number/);
  });
});

describe.skipIf(!haveServices)("scan positions in Postgres", () => {
  const db = useTestDb();

  it("keeps the place per key, replaces it on a later save, and reads nothing for a key never saved", async () => {
    await migrateUp(db.pool());
    const positions = createScanPositions(db.pool());
    expect(await positions.load("deposits:7:0xb1")).toBeUndefined();
    await positions.save("deposits:7:0xb1", 120);
    await positions.save("deposits:9:0xb2", 5);
    await positions.save("deposits:7:0xb1", 4_000_000_000);
    expect(await positions.load("deposits:7:0xb1")).toBe(4_000_000_000);
    expect(await positions.load("deposits:9:0xb2")).toBe(5);
  });
});
