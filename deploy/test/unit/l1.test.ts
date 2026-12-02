import { encodeAbiParameters } from "viem";
import { describe, expect, it } from "vitest";
import { checkL1GasToken, diffGasToken, type GasTokenView } from "../../src/l1.ts";

const TOKEN = "0x00000000000000000000000000000000000000d1";
const meta = (name: string, symbol: string, decimals: number) =>
  encodeAbiParameters([{ type: "string" }, { type: "string" }, { type: "uint8" }], [name, symbol, decimals]);
const PLACEHOLDER = meta("Rome Gas Placeholder", "RGP", 18);
const ZERO = "0x0000000000000000000000000000000000000000";

const l1: GasTokenView = { address: TOKEN, network: 0, metadata: PLACEHOLDER };

describe("diffGasToken (the readback after deploy)", () => {
  it("is empty when L1 and L2 agree", () => {
    expect(diffGasToken(l1, { ...l1 })).toEqual([]);
    expect(diffGasToken(l1, { ...l1, address: TOKEN.toUpperCase().replace("0X", "0x") as `0x${string}` })).toEqual([]);
  });

  it("names every field that differs", () => {
    const d = diffGasToken(l1, { address: ZERO, network: 5, metadata: meta("Rome Gas Placeholder", "RGP", 6) });
    expect(d.join("\n")).toMatch(/address/);
    expect(d.join("\n")).toMatch(/network/);
    expect(d.join("\n")).toMatch(/metadata/);
    expect(d).toHaveLength(3);
  });

  it("compares metadata byte for byte, not by content", () => {
    // The same name and symbol with the strings laid out differently decode alike but are not equal bytes.
    const odd = `${PLACEHOLDER}00` as `0x${string}`;
    expect(diffGasToken(l1, { ...l1, metadata: odd })).toHaveLength(1);
  });
});

describe("checkL1GasToken (before any gas is spent)", () => {
  const good = {
    hasCode: true, bridgeMetadata: PLACEHOLDER, wrapped: { network: 0, address: ZERO as `0x${string}` },
    totalSupply: 0n, decimals: 18, aggchain: { address: TOKEN as `0x${string}`, network: 0 },
  };
  const want = { address: TOKEN as `0x${string}`, network: 0, metadata: PLACEHOLDER };

  it("passes for the placeholder", () => {
    expect(checkL1GasToken(good, want, true)).toEqual([]);
  });

  it("fails when the L1 bridge reports other metadata bytes", () => {
    const errs = checkL1GasToken({ ...good, bridgeMetadata: meta("Rome Gas Placeholder", "RGP", 6) }, want, true);
    expect(errs.join("\n")).toMatch(/metadata[\s\S]*L1 bridge/);
  });

  it("fails when the token has no code on L1", () => {
    expect(checkL1GasToken({ ...good, hasCode: false, bridgeMetadata: undefined }, want, true).join("\n")).toMatch(/no code/);
  });

  it("on Rome, fails a token that has a supply or is not 18 decimals", () => {
    expect(checkL1GasToken({ ...good, totalSupply: 1n }, want, true).join("\n")).toMatch(/total supply/);
    expect(checkL1GasToken({ ...good, decimals: 6 }, want, true).join("\n")).toMatch(/decimals/);
    // Off Rome the supply rule does not apply.
    expect(checkL1GasToken({ ...good, totalSupply: 1n }, want, false)).toEqual([]);
  });

  it("fails when the L1 aggchain declares another gas token", () => {
    const errs = checkL1GasToken({ ...good, aggchain: { address: ZERO, network: 0 } }, want, true);
    expect(errs.join("\n")).toMatch(/aggchain/);
  });

  it("fails when the L1 bridge says the token is a wrapper of something else", () => {
    const errs = checkL1GasToken({ ...good, wrapped: { network: 3, address: "0x00000000000000000000000000000000000000e1" } }, want, true);
    expect(errs.join("\n")).toMatch(/wrapped/);
  });
});
