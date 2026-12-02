import { describe, expect, it } from "vitest";
import { checkHeadroom, computeHeadroom, U64_MAX } from "../../src/headroom.ts";

const spec = { originNetwork: 0, originToken: "0x00000000000000000000000000000000000000e1" as const, originDecimals: 18, splDecimals: 9 };

describe("computeHeadroom", () => {
  it("scales the origin supply to the SPL decimals and compares it with u64::MAX / divisor", () => {
    const h = computeHeadroom(1_000_000n * 10n ** 18n, 18, 9, 100n);
    expect(h.splSupply).toBe(1_000_000n * 10n ** 9n);
    expect(h.threshold).toBe(U64_MAX / 100n);
    expect(h.ok).toBe(true);
    expect(h.multiple).toBe(U64_MAX / (1_000_000n * 10n ** 9n));
  });
  it("is below the threshold at or above u64::MAX / divisor, and rounds the SPL supply up", () => {
    const t = U64_MAX / 100n;
    expect(computeHeadroom(t, 0, 0, 100n).ok).toBe(false);
    expect(computeHeadroom(t - 1n, 0, 0, 100n).ok).toBe(true);
    expect(computeHeadroom(1n, 18, 9, 100n).splSupply).toBe(1n);
  });
  it("the threshold is the setting", () => {
    const s = 10n ** 17n;
    expect(computeHeadroom(s, 0, 0, 100n).ok).toBe(true);
    expect(computeHeadroom(s, 0, 0, 1000n).ok).toBe(false);
    expect(() => computeHeadroom(1n, 0, 0, 0n)).toThrow(/positive/);
  });
});

describe("checkHeadroom", () => {
  const log: string[] = [];
  it("prints the headroom and passes a small supply", async () => {
    log.length = 0;
    const h = await checkHeadroom(async () => 10n ** 24n, spec, "tkn", 100n, false, (l) => log.push(l));
    expect(h.ok).toBe(true);
    expect(log.join("\n")).toContain("origin totalSupply");
    expect(log.join("\n")).toContain("headroom: ok");
  });
  it("refuses a supply below the headroom unless --accept-headroom is given", async () => {
    const big = async () => 10n ** 30n;
    await expect(checkHeadroom(big, spec, "tkn", 100n, false, () => undefined)).rejects.toThrow(/--accept-headroom/);
    log.length = 0;
    const h = await checkHeadroom(big, spec, "tkn", 100n, true, (l) => log.push(l));
    expect(h.ok).toBe(false);
    expect(log.join("\n")).toContain("accepted with --accept-headroom");
  });
  it("a supply that cannot be read stops the run, the flag included", async () => {
    await expect(checkHeadroom(async () => { throw new Error("no origin RPC"); }, spec, "tkn", 100n, true, () => undefined)).rejects.toThrow(/no origin RPC/);
  });
});
